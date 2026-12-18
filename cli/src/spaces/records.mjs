// Read-only Space operations: listing and reading Space records, listing
// reachable Spaces, inspecting Space metadata, and checking Space read access.

import { parseSpaceUri, formatSpaceUri } from '../aturi.mjs'
import { spaceScopeAllows, spaceGrantReach } from '../scope.mjs'
import { isRecordNotFound } from '../xrpc.mjs'
import { AtagentError } from '../errors.mjs'
import {
  POLICY_RECORD,
  MEMBER_RECORD,
  wanted,
  kindOf,
  isXrpc,
  whoCanRead,
  spaceOf,
  requireRead,
  noSuchSpace,
  allPages,
  toRecord,
  memberList,
  currentPolicy,
} from './policy.mjs'
import { openSpace } from './open.mjs'

// This account's own records in a Space come from its own server, with its
// own sign-in. No credential is involved.
async function ownRecords(session, where, collection) {
  const nsid = 'com.atproto.space.listRecords'
  try {
    const rows = await allPages(
      (cursor) => session.call('query', nsid, { params: { space: where.space, repo: session.did, ...(collection ? { collection } : {}), limit: 100, ...(cursor ? { cursor } : {}) } }),
      (page) => page.records,
    )
    return rows.map((row) => toRecord(where, session.did, row))
  } catch (err) {
    if (isXrpc(err, 'RepoNotFound')) return []
    if (isXrpc(err, 'SpaceNotFound')) throw noSuchSpace(where)
    throw err
  }
}

/**
 * List records in a Space: everyone's verified records, or with `mine` (or an
 * `author` equal to the session DID) only this account's own records.
 * Authors whose records could not be fetched or verified are reported in `incomplete`.
 *
 * @param {{ space: string, session: object, net: object, collection?: string, author?: string, mine?: boolean }} opts
 * @returns {Promise<object>} Listing result with `space`, `records`, and optional `writers`, `incomplete`, `withoutRecords`, or `only`.
 */
export async function listSpaceRecords({ space, session, net, collection, author, mine }) {
  const where = spaceOf(space)
  if (mine || author === session.did) {
    requireRead(session, where, 'read_self')
    return { space: where.space, only: 'own records', records: (await ownRecords(session, where, collection)).filter(wanted(collection)) }
  }

  const reader = await openSpace({ space: where.space, session, net })
  const writers = await reader.writers()
  // The owner first, then the others in a stable order.
  const authors = author ? [author] : [...writers].sort((a, b) => (b === where.authority) - (a === where.authority) || (a < b ? -1 : 1))
  if (author) await reader.requireWriter(author)
  const results = await Promise.all(
    authors.map(async (did) => {
      try {
        const found = await reader.repoOrNull(did)
        return found ? { records: found } : { empty: did }
      } catch (err) {
        return { problem: { author: did, problem: err.message } }
      }
    }),
  )
  const records = results.flatMap((r) => r.records ?? []).filter(wanted(collection))
  const incomplete = results.flatMap((r) => (r.problem ? [r.problem] : []))
  // Listed as writers, yet their own server holds nothing for this Space:
  // they deleted everything, or their server is not showing it.
  const withoutRecords = results.flatMap((r) => (r.empty ? [r.empty] : []))
  return { space: where.space, writers, records, ...(incomplete.length ? { incomplete } : {}), ...(withoutRecords.length ? { withoutRecords } : {}) }
}

/**
 * Fetch a single record from a Space by its full `at:space/` record URI.
 * Reads directly from the signed-in account's PDS for own records, or via a
 * verified Space credential for another author's record.
 *
 * @param {{ uri: string, session: object, net: object }} opts
 * @returns {Promise<object>} Space record object.
 */
export async function getSpaceRecord({ uri, session, net }) {
  const parsed = parseSpaceUri(uri)
  if (!parsed.author) throw new AtagentError('InvalidUri', `Not a record address: ${uri}`, 'A record in a Space is at:space/<owner>/<type>/<key>/<author>/<collection>/<record key>. To list a Space: atagent ls <space>.')
  const where = spaceOf(uri)
  if (parsed.author !== session.did) {
    const reader = await openSpace({ space: where.space, session, net, suggestMine: false })
    return reader.record(parsed.author, parsed.collection, parsed.rkey)
  }
  requireRead(session, where, 'read_self')
  try {
    const found = await session.call('query', 'com.atproto.space.getRecord', { params: { space: where.space, repo: session.did, collection: parsed.collection, rkey: parsed.rkey } })
    return toRecord(where, session.did, { collection: parsed.collection, rkey: parsed.rkey, cid: found.cid, value: found.value })
  } catch (err) {
    if (isRecordNotFound(err) || isXrpc(err, 'RepoNotFound')) throw new AtagentError('RecordNotFound', `There is no record at ${uri}.`)
    if (isXrpc(err, 'SpaceNotFound')) throw noSuchSpace(where)
    throw err
  }
}

/**
 * List the Spaces reachable under the current sign-in: those named directly in
 * the grant (`from: 'sign-in'`) and those discovered from the server under
 * type-wide grants (`from: 'server'`).
 *
 * @param {{ session: object }} opts
 * @returns {Promise<{ spaces: object[], note?: string }>}
 */
export async function listSpaces({ session }) {
  const { filters, named } = spaceGrantReach(session.scope, session.did)
  if (filters.length === 0 && named.length === 0) {
    throw new AtagentError(
      'ScopeMissing',
      'The current sign-in has no permission for any Space.',
      `The person has to approve access to a Space, or to a type of Space. Ask them, then: atagent login ${session.handle ?? session.did} --space <at:space/... or a Space type>`,
    )
  }
  const found = new Map()
  const add = (where, from) => found.set(where.space, { space: where.space, type: where.type, owner: where.authority, key: where.skey, own: where.authority === session.did, from })
  for (const target of named) add(spaceOf(formatSpaceUri(target)), 'sign-in')
  for (const filter of filters) {
    const views = await allPages(
      (cursor) => session.call('query', 'com.atproto.space.listSpaces', { params: { ...filter, limit: 100, ...(cursor ? { cursor } : {}) } }),
      (page) => page.spaces,
    )
    for (const view of views) {
      const where = spaceOf(view.space)
      if (spaceScopeAllows(session.scope, session.did, { ...where, action: 'read_self' })) add(where, 'server')
    }
  }
  const ownOnly = filters.length > 0 && filters.every((f) => f.spaceDid === session.did) && named.every((n) => n.authority === session.did)
  const note = ownOnly
    ? 'This sign-in covers only your own Spaces. Spaces shared by others are not listed unless the grant covers them (--authority "*" or their Space address).'
    : undefined
  return { spaces: [...found.values()].sort((a, b) => (a.space < b.space ? -1 : 1)), ...(note ? { note } : {}) }
}

/**
 * Inspect a Space's kind, policy, member list, and active writers.
 * The owner sees everything; other members see policy and member list only if
 * the owner publishes them.
 *
 * @param {{ space: string, session: object, net: object }} opts
 * @returns {Promise<object>} Space summary object.
 */
export async function showSpace({ space, session, net }) {
  const where = spaceOf(space)
  const own = where.authority === session.did
  const canReadAll = spaceScopeAllows(session.scope, session.did, { ...where, action: 'read' })
  const out = { space: where.space, type: where.type, owner: where.authority, key: where.skey }

  if (own) {
    requireRead(session, where, 'read_self')
    const policy = await currentPolicy(session, where)
    Object.assign(out, { youAre: 'owner', kind: kindOf(policy), policy, whoCanRead: whoCanRead(policy, where.authority) })
    if (out.kind === 'members') {
      out.members = (await memberList(session, where)).map(({ did, read, write }) => ({ did, read, write }))
      out.membersCanSeeList = Boolean(policy.publishMembers)
    }
    if (canReadAll) out.writers = await (await openSpace({ space: where.space, session, net })).writers()
    return out
  }

  if (!canReadAll) {
    requireRead(session, where, 'read_self')
    return { ...out, youAre: 'unknown', kind: 'unknown', note: 'This sign-in reads only its own records here, so it cannot tell who else is in the Space. Only the owner can see the policy and member list, unless they publish them.' }
  }

  const reader = await openSpace({ space: where.space, session, net })
  Object.assign(out, { youAre: 'member', writers: await reader.writers() })
  let published
  try {
    published = await reader.repo(where.authority)
  } catch (err) {
    return { ...out, kind: 'unknown', note: `The owner's published policy and member list could not be read just now: ${err.message}` }
  }
  const policy = published.find((r) => r.collection === POLICY_RECORD && r.rkey === 'self')?.value?.policy
  if (!policy) {
    return { ...out, kind: 'unknown', note: 'Only the owner can see the policy and member list of this Space; they have not published them.' }
  }
  Object.assign(out, { kind: kindOf(policy), policy, whoCanRead: whoCanRead(policy, where.authority) })
  const members = published.filter((r) => r.collection === MEMBER_RECORD)
  if (out.kind === 'members' && (policy.publishMembers || members.length)) {
    out.members = members.map((r) => ({ did: r.rkey, read: r.value.read === true, write: r.value.write === true }))
  }
  return out
}

/**
 * Determine whether anyone at all may read a Space.
 * The owner can always tell; a member can tell only when the owner publishes
 * the policy, returning `{ open: 'unknown', why }` otherwise.
 *
 * @param {{ space: string, session: object, net: object, open?: (space: string) => Promise<object> }} opts
 * @returns {Promise<{ open: boolean, whoCanRead: string } | { open: 'unknown', why: string, detail?: string }>}
 */
export async function spaceAccess({ space, session, net, open = (s) => openSpace({ space: s, session, net }) }) {
  const where = spaceOf(space)
  let policy
  if (where.authority === session.did) {
    policy = await currentPolicy(session, where)
  } else {
    // "unknown" is an answer the caller must act on: a Space nobody can see
    // into is not known to be private. `why` says what stood in the way.
    if (!spaceScopeAllows(session.scope, session.did, { ...where, action: 'read' })) return { open: 'unknown', why: 'no-read-permission' }
    const reader = await open(where.space)
    let published
    try {
      published = await reader.repo(where.authority)
    } catch (err) {
      return { open: 'unknown', why: 'unreachable', detail: err.message }
    }
    policy = published.find((r) => r.collection === POLICY_RECORD && r.rkey === 'self')?.value?.policy
    if (!policy) return { open: 'unknown', why: 'not-published' }
  }
  return { open: policy.publicRead === true, whoCanRead: whoCanRead(policy, where.authority) }
}
