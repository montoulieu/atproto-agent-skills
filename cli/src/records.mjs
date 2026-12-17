// Guarded writes: to the public repository, or to a Space (private data).
//
// Every write goes through the same gates, in this order:
//   1. it is the signed-in account's own record
//   2. the caller has said where it goes: acknowledged as public, or a Space
//   3. the grant covers this collection and action there
//   4. the record fits its Lexicon
// and then: the record key is made here, the write is read back, and it is
// logged with whatever it replaced so it can be undone.
//
// A Space owned by someone else adds two checks, because a server accepts a
// write to any such Space, whether or not it exists or lists the writer: the
// Space must be reachable before the write, and afterwards the result says
// whether the Space counts this account as a writer.
//
// deps: { session, validate, log, declaredCollections?, openSpace? }
//   session             { did, scope, call(kind, nsid, { params, body }) }
//   validate            async ({ collection, record }) => { valid, error?, unresolved? }
//   log                 async (entry) => entry with an id
//   declaredCollections async (spaceType) => the collections that type declares
//   openSpace           async (space) => { writers() }, or throws SpaceUnreachable

import { parseAtUri, formatAtUri, parseSpaceUri, formatSpaceUri, isSpaceUri } from './aturi.mjs'
import { newTid } from './tid.mjs'
import { scopeAllows, scopeFor, spaceScopeAllows, spaceScopes, hasBareSpaceGrant, scopeMissing } from './scope.mjs'
import { XrpcError, isRecordNotFound } from './xrpc.mjs'
import { undoPlan, UNDO_WINDOW_MS } from './journal.mjs'
import { AtagentError } from './errors.mjs'
import { isNsid, isRecordKey, isTid } from './syntax.mjs'

function sameJson(a, b) {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && sameJson(a[k], b[k]))
}

// Where a record lives, and how to reach it there. Both places offer the same
// operations so the gates above are written once.
function publicPlace(session) {
  return {
    space: null,
    foreign: false,
    uri: ({ collection, rkey }) => formatAtUri({ repo: session.did, collection, rkey }),
    request: (target, extra) => ({ repo: session.did, ...target, ...extra }),
    requireAck(ackPublic, what) {
      if (ackPublic) return
      throw new AtagentError(
        'PublicNotAcknowledged',
        `${what} is a public write: anyone can read it, and copies can outlive a delete.`,
        'Tell the person it is public and get their yes (unless they asked for exactly this), then pass --public. For a private record, name a Space instead: --space <at:space/...>.',
      )
    },
    async requireScope(collection, action) {
      if (scopeAllows(session.scope, { collection, action })) return
      const missing = scopeFor({ write: [{ collection, actions: [action] }] }).replace(/^atproto\s*/, '')
      throw scopeMissing(session, `"${action}" on ${collection}`, [missing])
    },
    read: (target) => session.call('query', 'com.atproto.repo.getRecord', { params: { repo: session.did, ...target } }),
    create: (target, record) => session.call('procedure', 'com.atproto.repo.createRecord', { body: { repo: session.did, ...target, record } }),
    put: (target, record, swap) =>
      session.call('procedure', 'com.atproto.repo.putRecord', { body: { repo: session.did, ...target, record, swapRecord: swap } }),
    del: (target, swap) => session.call('procedure', 'com.atproto.repo.deleteRecord', { body: { repo: session.did, ...target, swapRecord: swap } }),
  }
}

// A member's record in someone else's Space is as private as that Space's
// owner makes it. When the tool cannot see the owner's policy, say why.
function visibilityUnknown(session, where, access) {
  const ack = 'If the person accepts that anyone might be able to read this record, add --public to the same command.'
  const reasons = {
    'no-read-permission': [
      'this sign-in covers only the account\'s own records there, not the owner\'s policy',
      `Let the tool check: atagent login ${session.handle ?? session.did} --space ${where.space} --read (the person approves reading every member's records in it). ${ack}`,
    ],
    'not-published': ['its owner does not publish the policy', `Ask the person to check with the owner (${where.authority}) who can read it. ${ack}`],
    unreachable: [`the owner's server could not be read just now (${access.detail ?? 'no answer'})`, 'Nothing was sent. Try again in a moment.'],
  }
  const [reason, hint] = reasons[access.why] ?? ['nothing here can look it up', ack]
  return new AtagentError(
    'SpaceVisibilityUnknown',
    `This tool cannot see who may read ${where.space}: ${reason}. Its owner may have opened it to every account, so a record here is not known to be private.`,
    hint,
  )
}

function spacePlace(session, space, deps) {
  const where = parseSpaceUri(space)
  const base = { space: where.space, repo: session.did }
  const allows = async (op) => {
    if (spaceScopeAllows(session.scope, session.did, { ...where, ...op })) return true
    if (!op.collection || !hasBareSpaceGrant(session.scope, session.did, where)) return false
    const declared =
      (await deps.declaredCollections?.(where.type).catch((err) => {
        // A lookup that failed is not a type that declares nothing.
        if (err?.code === 'LexiconLookupFailed') throw err
        return []
      })) ?? []
    return spaceScopeAllows(session.scope, session.did, { ...where, ...op }, declared)
  }
  return {
    space: where.space,
    foreign: where.authority !== session.did,
    canReadAll: () => spaceScopeAllows(session.scope, session.did, { ...where, action: 'read' }),
    uri: ({ collection, rkey }) => formatSpaceUri({ ...where, author: session.did, collection, rkey }),
    request: (target, extra) => ({ ...base, ...target, ...extra }),
    requireAck() {},
    // A Space that anyone may read is not private, so a write there takes the
    // same acknowledgement as a public one. Asked after the scope check,
    // because finding out takes a network call.
    async checkOpen(ackPublic) {
      const access = deps.spaceAccess ? await deps.spaceAccess(where.space) : { open: 'unknown', why: 'unchecked' }
      // Only a Space seen to be closed is private. One the tool cannot see
      // into is treated like an open one: nothing goes in unacknowledged.
      if (access.open !== true && access.open !== false) {
        if (!ackPublic) throw visibilityUnknown(session, where, access)
        this.whoCanRead = 'Unknown: this tool could not see who may read this Space. Its owner decides, and may have opened it to anyone.'
        return
      }
      if (access.open === true) {
        if (!ackPublic) {
          throw new AtagentError(
            'SpaceIsOpen',
            `Anyone can read ${where.space}: its owner has opened it to every account. A record here is not private.`,
            'Tell the person that anyone can read it, get their yes (unless they asked for exactly this), then add --public to the same command.',
          )
        }
        this.whoCanRead = access.whoCanRead
        return
      }
      if (ackPublic) {
        throw new AtagentError(
          'PublicOrSpace',
          'A record goes to the public repository or to a Space, not both.',
          'Pass --public or --space, not the two together. --public with --space is only for a Space that anyone may read.',
        )
      }
    },
    // A write is read back, so it needs "read_self" too.
    async requireScope(collection, action) {
      if ((await allows({ action, collection })) && (await allows({ action: 'read_self' }))) return
      const missing = spaceScopes({ ...where, write: [{ collection, actions: [action] }] })
      throw scopeMissing(session, `"${action}" on ${collection} in ${where.space}`, missing)
    },
    read: (target) => session.call('query', 'com.atproto.space.getRecord', { params: { ...base, ...target } }),
    create: (target, record) => session.call('procedure', 'com.atproto.space.createRecord', { body: { ...base, ...target, record } }),
    // Space writes have no compare-and-swap; the caller has just read the record.
    put: (target, record) => session.call('procedure', 'com.atproto.space.putRecord', { body: { ...base, ...target, record } }),
    del: (target) => session.call('procedure', 'com.atproto.space.deleteRecord', { body: { ...base, ...target } }),
  }
}

// The place and the record a record address points at, after checking that the
// record is the signed-in account's own.
function locate(uri, deps) {
  const { session } = deps
  if (isSpaceUri(uri)) {
    const parsed = parseSpaceUri(uri)
    if (!parsed.author) {
      throw new AtagentError('InvalidUri', `Not a record address: ${uri}`, 'A record in a Space is at:space/<owner>/<type>/<key>/<author>/<collection>/<record key>.')
    }
    if (parsed.author !== session.did) {
      throw new AtagentError('NotYourRepo', `That record belongs to ${parsed.author}, and you are signed in as ${session.did}. Each member can change only their own records in a Space.`)
    }
    return { place: spacePlace(session, parsed.space, deps), target: { collection: parsed.collection, rkey: parsed.rkey } }
  }
  const parsed = parseAtUri(uri)
  if (!parsed.collection || !parsed.rkey) throw new AtagentError('InvalidUri', `Not a record URI: ${uri}`)
  if (parsed.repo !== session.did) {
    throw new AtagentError('NotYourRepo', `That record belongs to ${parsed.repo}, and you are signed in as ${session.did}.`)
  }
  return { place: publicPlace(session), target: { collection: parsed.collection, rkey: parsed.rkey } }
}

async function checkRecord({ collection, record, skipValidation }, deps) {
  if (!isNsid(collection)) throw new AtagentError('InvalidRecord', `Not a collection NSID: ${collection}`)
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new AtagentError('InvalidRecord', 'The record must be a JSON object.')
  }
  if (record.$type !== undefined && record.$type !== collection) {
    throw new AtagentError('InvalidRecord', `The record's $type is "${record.$type}" but the collection is "${collection}".`)
  }
  const typed = { $type: collection, ...record }
  if (skipValidation) return { record: typed, validated: false }

  const result = await deps.validate({ collection, record: typed })
  if (result.valid) {
    const note = result.unpublished?.length
      ? { unpublishedSchemas: result.unpublished, schemaNote: 'Checked against a local schema file, because no published schema was found for these. Other apps cannot check this record.' }
      : {}
    return { record: typed, validated: true, keyType: result.keyType, ...note, ...(result.undeclared ? { undeclaredFields: result.undeclared } : {}) }
  }
  if (result.lookupFailed) {
    throw new AtagentError(
      'LexiconLookupFailed',
      `The Lexicon for ${collection} could not be looked up just now: ${result.error}`,
      'Nothing was sent. Try again in a moment. A local schema file cannot stand in for a published schema that could not be reached.',
    )
  }
  if (result.unresolved) {
    throw new AtagentError(
      'LexiconUnresolved',
      `Could not find the Lexicon for ${collection}: ${result.error}`,
      'Check the NSID. If the schema is real but not published, pass it with --schema <file>. Use --no-validate only when the person accepts an unchecked write.',
    )
  }
  const detail = result.errors?.length > 1 ? result.errors.join('; ') : result.error
  throw new AtagentError('InvalidRecord', `The record does not fit ${collection}: ${detail}`)
}

// A new record says when it was made. An agent that does not look at the
// clock makes a time up, so a time far from the clock is refused, with the
// time to use. Only "createdAt", by convention; its format is the schema's job.
const CLOCK_SLACK_MS = 10 * 60 * 1000

function span(ms) {
  const minutes = Math.round(ms / 60_000)
  if (minutes < 120) return `${minutes} minutes`
  const hours = Math.round(minutes / 60)
  return hours < 72 ? `${hours} hours` : `${Math.round(hours / 24)} days`
}

export function createdAtProblem(record, asDated, deps = {}) {
  if (asDated || typeof record?.createdAt !== 'string') return null
  const made = Date.parse(record.createdAt)
  if (Number.isNaN(made)) return null
  const now = deps.now?.() ?? new Date()
  const off = made - now.getTime()
  if (Math.abs(off) <= CLOCK_SLACK_MS) return null
  const clock = now.toISOString().replace(/\.\d{3}Z$/, 'Z')
  return {
    message: `createdAt is ${record.createdAt}, ${span(Math.abs(off))} ${off < 0 ? 'before' : 'after'} the clock (${clock}).`,
    hint: `Nothing was sent. For a record made now, set createdAt to ${clock} (in a shell: date -u +%Y-%m-%dT%H:%M:%SZ). If it really was made at that time, as in an import, pass --as-dated.`,
  }
}

function checkCreatedAt(record, asDated, deps) {
  const problem = createdAtProblem(record, asDated, deps)
  if (problem) throw new AtagentError('TimestampOff', problem.message, problem.hint)
}

async function readCurrent(place, target) {
  try {
    return await place.read(target)
  } catch (err) {
    if (isRecordNotFound(err)) return null
    // In a Space, an account that has written nothing yet has no repo there.
    if (place.space && err instanceof XrpcError && err.error === 'RepoNotFound') return null
    throw err
  }
}

// A 4xx answer is a definite "no". Anything else (dropped connection, timeout,
// 5xx) leaves the outcome unknown, so the caller must look before retrying.
const isDefiniteRefusal = (err) => err instanceof XrpcError && err.status >= 400 && err.status < 500

async function logWrite(deps, entry) {
  try {
    const logged = await deps.log(entry)
    return { logId: logged.id }
  } catch (err) {
    return { logId: null, logError: err.message }
  }
}

const loggedAs = (attempt) => (attempt.logId ? ` (the attempt is log entry ${attempt.logId})` : '')

function refused(err, what, place) {
  if (place.space && err.error === 'SpaceNotFound') {
    const { type, skey } = parseSpaceUri(place.space)
    return new AtagentError('SpaceNotFound', `There is no Space at ${place.space}.`, `Check the address: atagent space ls. To make it: atagent space create ${type} --key ${skey}`)
  }
  return new AtagentError('WriteRefused', `The server refused to ${what}: ${err.message}`, err.error ? `Server error: ${err.error}` : undefined)
}

// Before a write to someone else's Space: make sure the Space is there and
// this account may read it. Returns a handle for the check after the write,
// or null when the grant cannot read the whole Space (then nothing can be
// checked).
async function openForeign(place, deps) {
  if (!place.foreign || !place.canReadAll() || !deps.openSpace) return null
  return deps.openSpace(place.space)
}

async function seenByOthers(place, opened, deps) {
  if (!place.foreign) return {}
  const did = deps.session.did
  if (!opened) {
    return {
      seenByOthers: 'unchecked',
      warning: `Could not check that other members will see this: the sign-in cannot read the whole Space. A server accepts a write to any Space, even one that does not list ${did} as a writer.`,
    }
  }
  let listed
  try {
    listed = (await opened.writers()).includes(did)
  } catch (err) {
    return { seenByOthers: 'unchecked', warning: `Could not check that other members will see this: ${err.message}` }
  }
  if (listed) return { seenByOthers: true }
  return {
    seenByOthers: false,
    warning: `The record is saved on your own server, but the Space does not list ${did} as a writer, so other members will not see it. Its owner has to add this account with write access: atagent space add ${place.space} ${did}`,
  }
}

export const UNDECLARED_NOTE = 'The schema does not define these fields, so nothing checked them and an app that goes by the schema will ignore them. Check the spelling against "atagent lex", or tell the person.'

const schemaNote = (checked) => ({
  ...(checked.unpublishedSchemas ? { unpublishedSchemas: checked.unpublishedSchemas, schemaNote: checked.schemaNote } : {}),
  ...(checked.undeclaredFields ? { undeclaredFields: checked.undeclaredFields, fieldNote: UNDECLARED_NOTE } : {}),
})

// The record is not the version the caller had in mind: an undo of an older
// write, or a change based on an older read.
const changedSince = (uri, expected, now, undoes) =>
  new AtagentError(
    'ChangedSince',
    undoes ? `${uri} has changed since that write (now ${now}).` : `${uri} is not at the version you gave (${expected}); it is now ${now}.`,
    'Nothing was sent. Look at the current record before deciding what to do.',
  )

const badKey = (message, hint) => new AtagentError('InvalidRecordKey', message, `Nothing was sent. ${hint}`)

// The schema says what kind of key its records take. "literal:self" means one
// record per account, at exactly that key.
function recordKeyFor(collection, given, keyType) {
  const literal = keyType?.startsWith('literal:') ? keyType.slice('literal:'.length) : null
  const rkey = given ?? literal ?? newTid()
  if (!isRecordKey(rkey)) throw badKey(`Not a valid record key: "${rkey}"`, 'A key is letters, digits and . _ : ~ - only, up to 512, with no spaces or slashes.')
  if (literal !== null && rkey !== literal) throw badKey(`${collection} holds one record per account, at the key "${literal}".`, `Pass --rkey ${literal}, or leave --rkey out.`)
  if (keyType === 'tid' && !isTid(rkey)) throw badKey(`${collection} takes a time-based key (a TID), not "${rkey}".`, 'Leave --rkey out and one is made.')
  if (keyType === 'nsid' && !isNsid(rkey)) throw badKey(`${collection} takes a name like com.example.thing as its key, not "${rkey}".`, 'Pass such a name with --rkey.')
  return { rkey, chosen: given !== undefined || literal !== null }
}

export async function createRecord({ collection, rkey: givenKey, record, space, ackPublic, skipValidation, asDated, dryRun, undoes }, deps) {
  const { session } = deps
  const place = space ? spacePlace(session, space, deps) : publicPlace(session)
  place.requireAck(ackPublic, `Creating a ${collection} record`)
  await place.requireScope(collection, 'create')
  await place.checkOpen?.(ackPublic)
  const checked = await checkRecord({ collection, record, skipValidation }, deps)
  // Putting a deleted record back keeps the time it had.
  if (!undoes) checkCreatedAt(checked.record, asDated, deps)
  const as = session.did
  const { rkey: madeKey, chosen: rkey } = recordKeyFor(collection, givenKey, checked.keyType)
  const target = { collection, rkey: madeKey }
  const uri = place.uri(target)
  const where = place.space ? { space: place.space, ...(place.whoCanRead ? { whoCanRead: place.whoCanRead } : {}) } : {}

  // A caller-chosen key may already be taken: saving the same thing twice is
  // not an error, and overwriting something else is not a create.
  if (rkey) {
    const existing = await readCurrent(place, target)
    if (existing) {
      if (sameJson(existing.value, checked.record)) {
        return { uri, cid: existing.cid, as, ...where, alreadyPresent: true, verified: true }
      }
      throw new AtagentError('RecordExists', `A different record already exists at ${uri}.`, 'Use "atagent put" to change it.')
    }
  }

  const request = place.request(target, { record: checked.record })
  if (dryRun) return { dryRun: true, as, request, validated: checked.validated, ...schemaNote(checked) }

  const opened = await openForeign(place, deps)

  let written
  let reconciled = false
  try {
    written = await place.create(target, checked.record)
  } catch (err) {
    if (isDefiniteRefusal(err)) throw refused(err, 'create the record', place)
    const found = await readCurrent(place, target).catch(() => undefined)
    if (found === undefined) {
      const attempt = await logWrite(deps, { op: 'create', as, uri, cid: null, prev: null, outcome: 'unknown', ...(undoes ? { undoes } : {}) })
      throw new AtagentError(
        'OutcomeUnknown',
        `The connection failed and the record could not be checked: ${err.message}`,
        `It may or may not have been written${loggedAs(attempt)}. Before retrying, look for it: atagent get ${uri}`,
      )
    }
    if (found === null) {
      throw new AtagentError('WriteNotApplied', `The connection failed before the record was written: ${err.message}`, 'Nothing was written. It is safe to try again.')
    }
    written = { uri: found.uri, cid: found.cid }
    reconciled = true
  }

  const readback = await readCurrent(place, target).catch(() => null)
  const verified = readback?.cid === written.cid
  const log = await logWrite(deps, { op: 'create', as, uri, cid: written.cid, prev: null, ...(undoes ? { undoes } : {}) })
  const seen = await seenByOthers(place, opened, deps)
  return { uri, cid: written.cid, as, ...where, verified, validated: checked.validated, ...schemaNote(checked), ...(reconciled ? { reconciled } : {}), ...seen, ...log }
}

export async function updateRecord({ uri, record, ackPublic, skipValidation, dryRun, expectCid, undoes }, deps) {
  const { session } = deps
  const { place, target } = locate(uri, deps)
  place.requireAck(ackPublic, `Changing ${uri}`)
  await place.requireScope(target.collection, 'update')
  await place.checkOpen?.(ackPublic)
  const checked = await checkRecord({ collection: target.collection, record, skipValidation }, deps)
  const where = place.space ? { space: place.space, ...(place.whoCanRead ? { whoCanRead: place.whoCanRead } : {}) } : {}

  const current = await readCurrent(place, target)
  if (!current) throw new AtagentError('RecordNotFound', `There is no record at ${uri}.`, 'Use "atagent create" to make one.')
  if (expectCid && current.cid !== expectCid) {
    throw changedSince(uri, expectCid, current.cid, undoes)
  }

  const request = place.request(target, { record: checked.record, ...(place.space ? {} : { swapRecord: current.cid }) })
  if (dryRun) return { dryRun: true, as: session.did, request, replaces: current.value }

  const opened = await openForeign(place, deps)

  let written
  try {
    written = await place.put(target, checked.record, current.cid)
  } catch (err) {
    if (isDefiniteRefusal(err)) throw refused(err, 'change the record', place)
    const found = await readCurrent(place, target).catch(() => undefined)
    if (!found || !sameJson(found.value, checked.record)) {
      // Read back and still the old value: it did not happen. Otherwise nobody knows.
      if (found && found.cid === current.cid) throw new AtagentError('WriteNotApplied', `The connection failed before ${uri} was changed: ${err.message}`, 'Nothing changed. It is safe to try again.')
      const attempt = await logWrite(deps, { op: 'update', as: session.did, uri, cid: null, prev: { cid: current.cid, value: current.value }, outcome: 'unknown', ...(undoes ? { undoes } : {}) })
      throw new AtagentError('OutcomeUnknown', `The connection failed while changing ${uri}: ${err.message}`, `It may or may not have changed${loggedAs(attempt)}. Look at it before retrying: atagent get ${uri}`)
    }
    written = { uri, cid: found.cid }
  }

  const readback = await readCurrent(place, target).catch(() => null)
  const verified = readback?.cid === written.cid
  const log = await logWrite(deps, {
    op: 'update',
    as: session.did,
    uri,
    cid: written.cid,
    prev: { cid: current.cid, value: current.value },
    ...(undoes ? { undoes } : {}),
  })
  const seen = await seenByOthers(place, opened, deps)
  return { uri, cid: written.cid, as: session.did, ...where, verified, validated: checked.validated, ...schemaNote(checked), ...seen, ...log }
}

export async function deleteRecord({ uri, ackPublic, dryRun, expectCid, undoes }, deps) {
  const { session } = deps
  const { place, target } = locate(uri, deps)
  place.requireAck(ackPublic, `Deleting ${uri}`)
  await place.requireScope(target.collection, 'delete')
  const where = place.space ? { space: place.space } : {}

  const current = await readCurrent(place, target)
  if (!current) throw new AtagentError('RecordNotFound', `There is no record at ${uri}.`)
  if (expectCid && current.cid !== expectCid) {
    throw changedSince(uri, expectCid, current.cid, undoes)
  }

  const request = place.request(target, place.space ? {} : { swapRecord: current.cid })
  if (dryRun) return { dryRun: true, as: session.did, request, removes: current.value }

  try {
    await place.del(target, current.cid)
  } catch (err) {
    if (isDefiniteRefusal(err)) throw refused(err, 'delete the record', place)
    const found = await readCurrent(place, target).catch(() => undefined)
    if (found !== null) {
      if (found && found.cid === current.cid) throw new AtagentError('WriteNotApplied', `The connection failed before ${uri} was deleted: ${err.message}`, 'Nothing changed. It is safe to try again.')
      const attempt = await logWrite(deps, { op: 'delete', as: session.did, uri, cid: null, prev: { cid: current.cid, value: current.value }, outcome: 'unknown', ...(undoes ? { undoes } : {}) })
      throw new AtagentError('OutcomeUnknown', `The connection failed while deleting ${uri}: ${err.message}`, `It may or may not be gone${loggedAs(attempt)}. Look at it before retrying: atagent get ${uri}`)
    }
  }

  const verified = (await readCurrent(place, target).catch(() => undefined)) === null
  const log = await logWrite(deps, {
    op: 'delete',
    as: session.did,
    uri,
    cid: null,
    prev: { cid: current.cid, value: current.value },
    ...(undoes ? { undoes } : {}),
  })
  return { uri, as: session.did, ...where, deleted: true, verified, ...log }
}

function undoExpired(entry) {
  const why =
    entry.prev.dropped === 'forgotten'
      ? 'it was dropped from the log at the person\'s request (atagent log forget)'
      : `the log keeps old values for ${UNDO_WINDOW_MS / 86_400_000} days, and this write is older`
  const inSpace = isSpaceUri(entry.uri)
  const { collection, rkey, space } = inSpace ? parseSpaceUri(entry.uri) : parseAtUri(entry.uri)
  const hint =
    entry.op === 'update'
      ? `Nothing was sent. Look at the record as it is now: atagent get ${entry.uri}. If the person has the old version (a copy, or the app it came from), write it back with "atagent put".`
      : `Nothing was sent. The record stays deleted. If the person has a copy of it, make it again: atagent create ${collection} <file> ${inSpace ? `--space ${space}` : '--public'} --rkey ${rkey}`
  return new AtagentError('UndoExpired', `Log entry ${entry.id} cannot be undone: the value ${entry.uri} had before it is gone, because ${why}.`, hint)
}

// Reverse one logged write. Refuses if the record is no longer at the version
// that write left it at.
export async function undoEntry({ entry, ackPublic, dryRun }, deps) {
  if (entry.as !== deps.session.did) {
    throw new AtagentError('NotYourRepo', `That record belongs to ${entry.as}, and you are signed in as ${deps.session.did}.`)
  }
  if (entry.outcome === 'unknown') {
    throw new AtagentError('OutcomeUnknown', `Nobody knows whether that write happened: the connection failed and the record could not be checked.`, `Look at the record and decide from what is there: atagent get ${entry.uri}`)
  }
  // Without the version that was written there is no telling whether the
  // record has been changed since, so nothing is reversed blind.
  if ((entry.op === 'create' || entry.op === 'update') && !entry.cid) {
    throw new AtagentError('CannotUndo', `The log entry ${entry.id} does not say which version was written, so a later change could not be told apart from it.`, `Look at the record and change it by hand if the person wants: atagent get ${entry.uri}`)
  }
  // Putting the old value back needs the old value, and the log keeps it
  // only for a while.
  if ((entry.op === 'update' || entry.op === 'delete') && entry.prev && entry.prev.value == null) throw undoExpired(entry)
  const plan = undoPlan(entry)
  const common = { ackPublic, dryRun, undoes: entry.id, skipValidation: true }
  let result
  if (plan.op === 'delete') {
    result = await deleteRecord({ uri: plan.uri, expectCid: plan.expectCid, ...common }, deps)
  } else if (plan.op === 'update') {
    result = await updateRecord({ uri: plan.uri, record: plan.record, expectCid: plan.expectCid, ...common }, deps)
  } else if (isSpaceUri(plan.uri)) {
    const { space, collection, rkey } = parseSpaceUri(plan.uri)
    result = await createRecord({ collection, rkey, record: plan.record, space, ...common }, deps)
  } else {
    const { collection, rkey } = parseAtUri(plan.uri)
    result = await createRecord({ collection, rkey, record: plan.record, ...common }, deps)
  }
  const restoreNote = !dryRun && plan.op !== 'delete' ? { validationNote: 'Skipped: restoring the previous value from the log.' } : {}
  return dryRun ? { wouldUndo: entry.id, ...result } : { undid: entry.id, ...result, ...restoreNote }
}
