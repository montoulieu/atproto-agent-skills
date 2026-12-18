// Space policy definitions, URI/record helpers, access/scope/ownership guards,
// cursor pagination, and owner metadata queries shared across Space modules.

import { parseSpaceUri, formatSpaceUri } from '../aturi.mjs'
import { spaceScopeAllows, spaceScopes, spaceCreateKeys, scopeMissing } from '../scope.mjs'
import { XrpcError } from '../xrpc.mjs'
import { AtagentError } from '../errors.mjs'

const PERSONAL = 'com.atproto.personalspace.policy'
const MEMBERS = 'com.atproto.memberspace.policy'
const MANAGED = 'com.atproto.managedspace.policy'

/** Collection NSID for a Space's published policy record. */
export const POLICY_RECORD = 'com.atproto.space.policy'

/** Collection NSID for a Space's published member records. */
export const MEMBER_RECORD = 'com.atproto.memberspace.member'

/** Maximum number of cursor pages followed before aborting a listing. */
export const MAX_PAGES = 200

// Records a server writes into the owner's part of a Space to publish its
// policy and member list. "space show" reports them; listings leave them out.
const BOOKKEEPING = [POLICY_RECORD, MEMBER_RECORD]

/**
 * Build a predicate filtering records to a single collection or excluding
 * Space bookkeeping records when no collection is specified.
 *
 * @param {string | undefined} collection - Optional collection NSID filter.
 * @returns {(record: { collection: string }) => boolean}
 */
export const wanted = (collection) => (r) => (collection ? r.collection === collection : !BOOKKEEPING.includes(r.collection))

/**
 * Classify a Space policy object as `'personal'`, `'members'`, `'managed'`, or `'unknown'`.
 *
 * @param {{ $type?: string } | null | undefined} policy - Space policy object.
 * @returns {'personal' | 'members' | 'managed' | 'unknown'}
 */
export const kindOf = (policy) => ({ [PERSONAL]: 'personal', [MEMBERS]: 'members', [MANAGED]: 'managed' })[policy?.$type] ?? 'unknown'

/**
 * Check whether an error is an `XrpcError` with a specific protocol error name.
 *
 * @param {unknown} err - Caught error value.
 * @param {string} name - Expected XRPC error identifier.
 * @returns {boolean}
 */
export const isXrpc = (err, name) => err instanceof XrpcError && err.error === name

/**
 * Format a list of allowed Space keys for user-facing error messages.
 *
 * @param {string[]} keys - Allowed Space keys.
 * @returns {string}
 */
export const quoted = (keys) => `${keys.length === 1 ? 'key' : 'keys'} ${keys.map((k) => `"${k}"`).join(', ')}`

/**
 * Build the policy object to send when creating or updating a Space.
 * A Space that already has a member list keeps every setting not explicitly changed.
 *
 * @param {string} kind - Target policy kind (`'personal'` or `'members'`).
 * @param {{ hideMembers?: boolean, showMembers?: boolean, anyoneCanRead?: boolean }} [opts]
 * @param {object | null} [prev] - Existing policy to preserve unspecified fields from.
 * @returns {object}
 */
export function policyFor(kind, { hideMembers, showMembers, anyoneCanRead } = {}, prev) {
  if (kind === 'personal') {
    if (anyoneCanRead) throw new AtagentError('Usage', 'A personal Space cannot be opened to anyone.', 'Only a Space with a member list can: --members --anyone-can-read --public')
    return { $type: PERSONAL }
  }
  if (kind !== 'members') throw new AtagentError('Usage', `Unknown kind of Space: ${kind}`, 'A Space is "personal" (the owner only) or has "members".')
  const kept = kindOf(prev) === 'members' ? prev : null
  const policy = { ...kept, $type: MEMBERS }
  // Hiding the member list never hides the policy: a member has to be able to
  // see whether the Space is open to anyone before writing into it.
  if (hideMembers) Object.assign(policy, { publishPolicy: true, publishMembers: false })
  else if (showMembers || !kept) Object.assign(policy, { publishPolicy: true, publishMembers: true })
  if (anyoneCanRead !== undefined) policy.publicRead = anyoneCanRead
  return policy
}

/**
 * Require explicit public acknowledgement before enabling `publicRead` on a Space.
 *
 * @param {{ publicRead?: boolean }} policy - Proposed policy.
 * @param {{ publicRead?: boolean } | null} prev - Previous policy, if any.
 * @param {boolean | undefined} ackPublic - Whether the caller passed `--public`.
 * @param {string} space - Canonical `at:space/...` URI.
 */
export function requireOpenAck(policy, prev, ackPublic, space) {
  if (policy.publicRead !== true || prev?.publicRead === true || ackPublic) return
  throw new AtagentError(
    'PublicNotAcknowledged',
    `Opening ${space} lets any account read everything in it, what is there now and what is added later.`,
    'Tell the person that nothing in this Space will be private and get their yes, then add --public.',
  )
}

/**
 * Describe in plain English who may read a Space under the given policy.
 *
 * @param {{ $type?: string, publicRead?: boolean, managingApp?: string } | null | undefined} policy
 * @param {string} owner - Owner DID of the Space.
 * @returns {string}
 */
export function whoCanRead(policy, owner) {
  switch (kindOf(policy)) {
    case 'personal':
      return `Only the owner (${owner}).`
    case 'members':
      return policy.publicRead ? 'Anyone: this Space is open for any account to read.' : 'The owner and the members listed with read access.'
    case 'managed':
      return `Decided by the app that manages it (${policy.managingApp}).`
    default:
      return 'Unknown.'
  }
}

/**
 * Extract the canonical Space identity (`space`, `authority`, `type`, `skey`)
 * from either a Space URI or a record URI inside a Space.
 *
 * @param {string} space - Space or Space-record URI.
 * @returns {{ space: string, authority: string, type: string, skey: string }}
 */
export function spaceOf(space) {
  const parsed = parseSpaceUri(space)
  return { space: parsed.space, authority: parsed.authority, type: parsed.type, skey: parsed.skey }
}

/**
 * Verify that the session's OAuth scope permits reading the Space (`'read'` or `'read_self'`).
 *
 * @param {object} session - Active account session.
 * @param {{ space: string, authority: string, type: string, skey: string }} where - Parsed Space identity.
 * @param {'read' | 'read_self'} action - Required read action.
 * @param {{ suggestMine?: boolean }} [opts] - Whether to mention `--mine` in the hint.
 */
export function requireRead(session, where, action, { suggestMine = false } = {}) {
  if (spaceScopeAllows(session.scope, session.did, { ...where, action })) return
  if (action === 'read') {
    throw scopeMissing(session, `reading everyone's records in ${where.space}`, spaceScopes({ ...where, read: 'all' }), suggestMine ? "For this account's own records only, add --mine." : undefined)
  }
  throw scopeMissing(session, `reading ${where.space}`, spaceScopes({ ...where, read: 'own' }))
}

/**
 * Verify that the session's OAuth scope permits a Space management operation
 * (`'create'`, `'update'`, or `'delete'`).
 *
 * @param {object} session - Active account session.
 * @param {{ space: string, authority: string, type: string, skey: string }} where - Parsed Space identity.
 * @param {'create' | 'update' | 'delete'} op - Management operation.
 * @param {{ keyGiven?: boolean }} [opts] - False when the Space key was generated locally.
 */
export function requireManage(session, where, op, { keyGiven = true } = {}) {
  if (spaceScopeAllows(session.scope, session.did, { ...where, manage: op })) return
  const what = { create: `creating ${where.space}`, update: `changing ${where.space}`, delete: `deleting ${where.space}` }[op]
  const narrow = keyGiven ? { type: where.type, skey: where.skey } : { type: where.type }
  const held = op === 'create' ? spaceCreateKeys(session.scope, session.did, where.type) : null
  const also = held?.length ? `For making ${where.type} Spaces, this sign-in covers only the ${quoted(held)}.` : undefined
  throw scopeMissing(session, keyGiven ? what : `creating ${where.type} Spaces`, spaceScopes({ ...narrow, manage: [op] }), also)
}

/**
 * Assert that the signed-in session owns the given Space.
 *
 * @param {object} session - Active account session.
 * @param {{ space: string, authority: string }} where - Parsed Space identity.
 * @param {string} what - Action phrase for the error message.
 */
export function requireOwner(session, where, what) {
  if (where.authority === session.did) return
  throw new AtagentError('NotSpaceOwner', `Only the owner of a Space can ${what}. ${where.space} belongs to ${where.authority}, and you are signed in as ${session.did}.`)
}

/**
 * Construct a `SpaceNotFound` error for a missing Space.
 *
 * @param {{ space: string, type: string, skey: string }} where - Parsed Space identity.
 * @returns {AtagentError}
 */
export const noSuchSpace = (where) =>
  new AtagentError('SpaceNotFound', `There is no Space at ${where.space}.`, `Check the address: atagent space ls. To make it: atagent space create ${where.type} --key ${where.skey}`)

/**
 * Follow a cursor-paginated query to completion, aborting after `MAX_PAGES`.
 *
 * @template T
 * @param {(cursor?: string) => Promise<{ cursor?: string }>} fetchPage - Page fetcher.
 * @param {(page: any) => T[] | undefined} pick - Extracts items from each page.
 * @returns {Promise<T[]>}
 */
export async function allPages(fetchPage, pick) {
  const out = []
  let cursor
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await fetchPage(cursor)
    const items = pick(page) ?? []
    out.push(...items)
    if (!page?.cursor || page.cursor === cursor || items.length === 0) return out
    cursor = page.cursor
  }
  throw new AtagentError('ListTooLong', `The list did not end after ${MAX_PAGES} pages (${out.length} entries).`, 'Nothing is shown, because a cut-off list would look complete. Narrow it: a collection, --mine or --author.')
}

/**
 * Split a `"collection/rkey"` repo path into its collection NSID and record key.
 *
 * @param {string} path - Slash-separated record path.
 * @returns {{ collection: string, rkey: string }}
 */
export function splitPath(path) {
  const at = path.lastIndexOf('/')
  return { collection: path.slice(0, at), rkey: path.slice(at + 1) }
}

/**
 * Format a Space record object with its canonical `at:space/` URI.
 *
 * @param {{ authority: string, type: string, skey: string }} where - Parsed Space identity.
 * @param {string} author - Record author DID.
 * @param {{ collection: string, rkey: string, cid: unknown, value: unknown }} entry - Record fields.
 * @returns {{ uri: string, author: string, collection: string, rkey: string, cid: string, value: unknown }}
 */
export function toRecord(where, author, { collection, rkey, cid, value }) {
  return { uri: formatSpaceUri({ ...where, author, collection, rkey }), author, collection, rkey, cid: String(cid), value }
}

/**
 * Fetch the full member list of a member-policy Space using the owner's session.
 *
 * @param {object} session - Owner account session.
 * @param {{ space: string, type: string, skey: string }} where - Parsed Space identity.
 * @returns {Promise<Array<{ did: string, read: boolean, write: boolean }>>}
 */
export async function memberList(session, where) {
  try {
    return await allPages(
      (cursor) => session.call('query', 'com.atproto.memberspace.listMembers', { params: { space: where.space, limit: 1000, ...(cursor ? { cursor } : {}) } }),
      (page) => page.members,
    )
  } catch (err) {
    if (isXrpc(err, 'PolicyMismatch')) {
      throw new AtagentError('NotShared', `${where.space} is a personal Space: it has no member list.`, `To share it, give it one first: atagent space policy ${where.space} --members`)
    }
    if (isXrpc(err, 'SpaceNotFound')) throw noSuchSpace(where)
    throw err
  }
}

/**
 * Fetch the current policy of an owned Space from the owner's server.
 *
 * @param {object} session - Owner account session.
 * @param {{ space: string, type: string, skey: string }} where - Parsed Space identity.
 * @returns {Promise<object>}
 */
export async function currentPolicy(session, where) {
  try {
    return (await session.call('query', 'com.atproto.space.getSpace', { params: { space: where.space } })).policy
  } catch (err) {
    if (isXrpc(err, 'SpaceNotFound')) throw noSuchSpace(where)
    throw err
  }
}
