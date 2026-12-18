// Storage place adapters for guarded record writes (public repositories and
// private Spaces), target URI location, current-record reads, and foreign
// Space visibility/writer checks.

import { parseAtUri, formatAtUri, parseSpaceUri, formatSpaceUri, isSpaceUri } from '../aturi.mjs'
import { scopeAllows, scopeFor, spaceScopeAllows, spaceScopes, hasBareSpaceGrant, scopeMissing } from '../scope.mjs'
import { XrpcError, isRecordNotFound } from '../xrpc.mjs'
import { AtagentError } from '../errors.mjs'

/**
 * Builds the storage place adapter for the signed-in account's public
 * repository, exposing uniform ack, scope, URI, and CRUD operations.
 *
 * @param {object} session Signed-in session (`{ did, scope, call }`).
 * @returns {object} Place adapter targeting the public repository.
 */
export function publicPlace(session) {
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

/**
 * Builds the storage place adapter for a Space (`at:space/...`), enforcing
 * Space-scoped grants, open/unknown visibility acknowledgements, and Space
 * record XRPC endpoints.
 *
 * @param {object} session Signed-in session (`{ did, scope, handle?, call }`).
 * @param {string} space Space URI (`at:space/<authority>/<type>/<skey>`).
 * @param {object} deps Optional helpers (`declaredCollections`, `spaceAccess`).
 * @returns {object} Place adapter targeting the Space.
 */
export function spacePlace(session, space, deps) {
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

/**
 * Resolves a record URI (`at://` or `at:space/`) into its storage place and
 * `{ collection, rkey }` target, refusing records owned by another account.
 *
 * @param {string} uri Record address.
 * @param {object} deps Dependencies including `session`.
 * @returns {{ place: object, target: { collection: string, rkey: string } }}
 */
export function locate(uri, deps) {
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

/**
 * Reads the current record at `target` from `place`, returning `null` if it
 * does not exist (or if the account has no Space repo yet).
 *
 * @param {object} place Storage place adapter.
 * @param {{ collection: string, rkey: string }} target Record target.
 * @returns {Promise<object|null>} Current record response or `null`.
 */
export async function readCurrent(place, target) {
  try {
    return await place.read(target)
  } catch (err) {
    if (isRecordNotFound(err)) return null
    // In a Space, an account that has written nothing yet has no repo there.
    if (place.space && err instanceof XrpcError && err.error === 'RepoNotFound') return null
    throw err
  }
}

/**
 * Opens a Space owned by someone else before a write so reachability is
 * verified and writer membership can be checked afterwards.
 *
 * @param {object} place Storage place adapter.
 * @param {object} deps Dependencies optionally providing `openSpace`.
 * @returns {Promise<object|null>} Space handle or `null` if not applicable.
 */
export async function openForeign(place, deps) {
  if (!place.foreign || !place.canReadAll() || !deps.openSpace) return null
  return deps.openSpace(place.space)
}

/**
 * Reports whether other members of a foreign Space will see the write, based
 * on whether the Space lists the signed-in account as a writer.
 *
 * @param {object} place Storage place adapter.
 * @param {object|null} opened Handle returned by `openForeign`.
 * @param {object} deps Dependencies including `session`.
 * @returns {Promise<object>} Visibility fields (`seenByOthers`, optional `warning`).
 */
export async function seenByOthers(place, opened, deps) {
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
