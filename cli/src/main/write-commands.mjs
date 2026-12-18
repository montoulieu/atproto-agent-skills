// Repository and Space record write, journal log/forget, and undo command
// handlers, including schema publication safeguards.

import { parseAtUri, isSpaceUri, parseSpaceUri } from '../aturi.mjs'
import { isDid, isNsid } from '../syntax.mjs'
import { readEntries, shownEntries, heldValues, dropValues } from '../journal.mjs'
import { createRecord, updateRecord, deleteRecord, undoEntry } from '../records.mjs'
import { AtagentError, UsageError } from '../errors.mjs'
import * as oauth from '../oauth.mjs'
import { parseDuration, parseSince, readJsonInput, loadSchemas } from './parse.mjs'

const LOG_FORGET_USAGE = `Usage: atagent log forget <log-id> --confirm
       atagent log forget --older-than 7d|12h --confirm`

// A schema (a com.atproto.lexicon.schema record) is published only with
// "atagent schema publish", which checks DNS and refuses a breaking change.
// Taking one back can break the apps that rely on it, so that needs a yes.
const SCHEMA_COLLECTION = 'com.atproto.lexicon.schema'
const isSchemaCollection = (collection) => typeof collection === 'string' && collection.toLowerCase() === SCHEMA_COLLECTION

// The collection a record address names. A malformed address is reported
// where it is used, as before.
function collectionIn(uri) {
  try {
    return isSpaceUri(uri) ? parseSpaceUri(uri).collection : parseAtUri(uri).collection
  } catch {
    return undefined
  }
}

function refuseSchemaWrite(collection) {
  if (!isSchemaCollection(collection)) return
  throw new AtagentError(
    'UseSchemaPublish',
    `A schema (a ${SCHEMA_COLLECTION} record) is not written with create or put.`,
    'Nothing was sent. Publish it with: atagent schema publish <file> --as <who> --confirm. That checks that DNS names this account as the publisher of the name, and refuses a version that would break the published one; create and put check neither.',
  )
}

// message: what the step does to the schema, for the person to decide on.
function refuseSchemaTakeBack(uri, message, flags) {
  if (!isSchemaCollection(collectionIn(uri)) || flags.confirm || flags['dry-run']) return
  throw new AtagentError(
    'ConfirmNeeded',
    message,
    'Apps may rely on it: records written to it can stop checking, and code built on it can break. Anyone who read it may keep a copy. Make sure the person wants this, then run it again with --public --confirm.',
  )
}

const undoSchemaMessage = (entry) =>
  ({
    create: `Undoing ${entry.id} withdraws the published schema at ${entry.uri}.`,
    update: `Undoing ${entry.id} puts back an earlier version of the published schema at ${entry.uri}.`,
  })[entry.op] ?? `Undoing ${entry.id} publishes the schema at ${entry.uri} again, without the checks "atagent schema publish" makes.`

// What reverses a logged change to a Space. These are not undone automatically:
// each one changes who can read something.
function spaceUndoHint(entry) {
  const back = (access) => (access?.write === true ? ' --can-write' : '')
  switch (entry.action) {
    case 'create':
      return `To remove the Space: atagent space delete ${entry.uri} --confirm`
    case 'add':
      return entry.prev
        ? `To give the member back what they had: atagent space add ${entry.uri} ${entry.member}${back(entry.prev)}`
        : `To take the member off again: atagent space remove ${entry.uri} ${entry.member} --confirm`
    case 'remove':
      return `To add the member back: atagent space add ${entry.uri} ${entry.member}${back(entry.prev)}`
    case 'policy':
      return `To change it back: atagent space policy ${entry.uri} --${entry.prev?.$type === 'com.atproto.memberspace.policy' ? 'members' : 'personal'}. A member list that was dropped has to be added again by hand.`
    default:
      return 'A deleted Space cannot be brought back.'
  }
}

// Drop old values from the log now, before the undo window ends. The
// entries stay; the writes they record can no longer be undone.
async function forgetValues(id, flags, rt) {
  const span = flags['older-than']
  if (Boolean(id) === (span !== undefined)) throw new UsageError(`${LOG_FORGET_USAGE}\nGive a log id or --older-than, one of the two.`)
  const stray = ['since', 'as', 'values'].find((name) => flags[name] !== undefined)
  if (stray) throw new UsageError(`${LOG_FORGET_USAGE}\n--${stray} does not go with "log forget". It covers every account in this machine's log.`)
  let before
  if (span !== undefined) {
    const ms = parseDuration(span)
    if (ms === null) throw new UsageError(`--older-than takes a span like 7d or 12h, not: ${span}`)
    before = new Date((rt.io.now?.() ?? new Date()).getTime() - ms)
  }
  const s = await rt.getStore()
  if (id && readEntries(s, { id }).length === 0) throw new AtagentError('NoSuchLogEntry', `There is no log entry ${id}.`, 'List them: atagent log')
  const held = heldValues(s, { id, before })
  const which = id ? `log entry ${id}` : `writes older than ${span}`
  if (held.length === 0) {
    return { dropped: 0, ids: [], note: `No old value is kept for ${which}, so there was nothing to drop. Only a change or a delete keeps one.` }
  }
  if (!flags.confirm) {
    throw new AtagentError(
      'ConfirmNeeded',
      `Dropping the old ${held.length === 1 ? 'value' : 'values'} kept for ${which} (${held.length} ${held.length === 1 ? 'write' : 'writes'}) means ${held.length === 1 ? 'that write' : 'those writes'} can never be undone.`,
      'Tell the person that undo will no longer work for them and get their yes, then add --confirm.',
    )
  }
  const dropped = dropValues(s, { id, before, reason: 'forgotten' })
  return { dropped: dropped.length, ids: dropped, note: 'The entries stay in the log, with the version each write replaced, so "what did you write?" still has an answer. These writes can no longer be undone.' }
}

/**
 * Create a new record in a public repository or Space.
 *
 * @param {string[]} args - Command arguments.
 * @param {Record<string, any>} flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleCreate(args, flags, rt) {
  const [collection, source] = args
  if (!isNsid(collection)) throw new UsageError('Usage: atagent create <collection> <file|-> --public   or   --space <space>')
  refuseSchemaWrite(collection)
  const record = await readJsonInput(source, rt.io)
  const session = await rt.getSession(flags.as).catch((err) => {
    if (flags['dry-run'] && err?.code === 'NotSignedIn') {
      err.hint = `${err.hint}. To check a record without signing in: atagent validate ${collection} <file|->`
    }
    throw err
  })
  await rt.withinBudget(session)
  const deps = await rt.writeDeps(session, await loadSchemas(flags.schema))
  rt.print(
    await createRecord(
      { collection, rkey: flags.rkey, record, space: flags.space, ackPublic: flags.public, skipValidation: flags['no-validate'], asDated: flags['as-dated'], dryRun: flags['dry-run'] },
      deps,
    ),
  )
  return 0
}

/**
 * Replace an existing record in a public repository or Space.
 *
 * @param {string[]} args - Command arguments.
 * @param {Record<string, any>} flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handlePut(args, flags, rt) {
  const [uri, source] = args
  if (!uri) throw new UsageError('Usage: atagent put <at-uri> <file|-> --public')
  refuseSchemaWrite(collectionIn(uri))
  const record = await readJsonInput(source, rt.io)
  const session = await rt.getSession(flags.as)
  await rt.withinBudget(session)
  const deps = await rt.writeDeps(session, await loadSchemas(flags.schema))
  rt.print(await updateRecord({ uri, record, ackPublic: flags.public, skipValidation: flags['no-validate'], dryRun: flags['dry-run'], expectCid: flags['if-cid'] }, deps))
  return 0
}

/**
 * Delete a record from a public repository or Space.
 *
 * @param {string[]} args - Command arguments.
 * @param {Record<string, any>} flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleDelete(args, flags, rt) {
  if (!args[0]) throw new UsageError('Usage: atagent delete <at-uri> --public')
  refuseSchemaTakeBack(args[0], `Deleting ${args[0]} withdraws a published schema.`, flags)
  const session = await rt.getSession(flags.as)
  await rt.withinBudget(session)
  const deps = await rt.writeDeps(session, [])
  rt.print(await deleteRecord({ uri: args[0], ackPublic: flags.public, dryRun: flags['dry-run'], expectCid: flags['if-cid'] }, deps))
  return 0
}

/**
 * Display write log entries or forget stored previous values ("log forget").
 *
 * @param {string[]} args - Command arguments.
 * @param {Record<string, any>} flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleLog(args, flags, rt) {
  if (args[0] === 'forget') {
    rt.print(await forgetValues(args[1], flags, rt))
    return 0
  }
  if (flags['older-than'] !== undefined) throw new UsageError(`--older-than goes with "atagent log forget".\n${LOG_FORGET_USAGE}`)
  const s = await rt.getStore()
  let as
  if (flags.as) as = isDid(flags.as) ? flags.as : oauth.pickAccount(s, flags.as).did
  rt.print(shownEntries(readEntries(s, { as, since: flags.since ? parseSince(flags.since) : undefined }), { values: flags.values }))
  return 0
}

/**
 * Undo a previously logged record write by its log entry id.
 *
 * @param {string[]} args - Command arguments.
 * @param {Record<string, any>} flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleUndo(args, flags, rt) {
  if (!args[0]) throw new UsageError('Usage: atagent undo <log-id> --public')
  const [entry] = readEntries(await rt.getStore(), { id: args[0] })
  if (!entry) throw new AtagentError('NoSuchLogEntry', `There is no log entry ${args[0]}.`, 'List them: atagent log')
  if (entry.op === 'call') throw new AtagentError('CannotUndo', 'A raw call cannot be undone by this tool.')
  if (entry.op === 'space') throw new AtagentError('CannotUndo', 'A change to a Space is not undone automatically, because it changes who can read what.', spaceUndoHint(entry))
  refuseSchemaTakeBack(entry.uri, undoSchemaMessage(entry), flags)
  const session = await rt.getSession(flags.as ?? entry.as)
  await rt.withinBudget(session)
  const deps = await rt.writeDeps(session, [])
  rt.print(await undoEntry({ entry, ackPublic: flags.public, dryRun: flags['dry-run'] }, deps))
  return 0
}

/** Dispatch map of record write, log, and undo commands. */
export const WRITE_COMMANDS = {
  create: handleCreate,
  put: handlePut,
  delete: handleDelete,
  log: handleLog,
  undo: handleUndo,
}
