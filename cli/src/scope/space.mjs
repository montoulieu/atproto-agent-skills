// OAuth permission scopes for Spaces (private, access-controlled repositories).
//
// Grammar (atproto Spaces proposal):
//   space:<type>[?authority=<did|*>][&skey=<key|*>][&collection=<nsid|*>...][&action=...][&manage=...]
// Omitted parameters default to: authority = signed-in account's own Spaces,
// skey = any key, action = read + create + update + delete, and collection =
// the collections the Space type declares. Reading is all-or-nothing for a
// Space: "read" covers every member's records, "read_self" only the account's own.

import { AtagentError } from '../errors.mjs'
import { isDid, isNsid, isRecordKey } from '../syntax.mjs'

/** All valid `action` parameter values for a Space scope. */
export const SPACE_ACTIONS = ['read_self', 'read', 'create', 'update', 'delete']

const SPACE_DEFAULT_ACTIONS = ['read', 'create', 'update', 'delete']

/** All valid `manage` parameter values for a Space scope. */
export const MANAGE_OPS = ['create', 'update', 'delete']

/**
 * Builds the narrowest Space scope strings for one Space (or, with no
 * `authority` and `skey`, for the signed-in account's own Spaces of `type`).
 * Any write also requests `read_self` so the tool can read its own writes back.
 *
 * @param {{
 *   type: string,
 *   authority?: string,
 *   skey?: string,
 *   read?: 'all' | 'own',
 *   write?: Array<{ collection: string, actions?: string[] }>,
 *   manage?: string[],
 * }} options
 * @returns {string[]}
 */
export function spaceScopes({ type, authority, skey, read, write = [], manage = [] }) {
  // Each part lands in a query string, so none may carry "&", "=" or a space.
  if (!isNsid(type)) throw new AtagentError('Usage', `Not a Space type: ${type}`, 'A Space type is a name like com.example.lists.list.')
  if (authority !== undefined && authority !== '*' && !isDid(authority)) throw new AtagentError('Usage', `Not a DID: ${authority}`)
  if (skey !== undefined && skey !== '*' && !isRecordKey(skey)) {
    throw new AtagentError('Usage', `Not a usable Space key: "${skey}"`, 'A key is letters, digits and . _ : ~ - only, with no spaces. For example: --key groceries')
  }
  const strange = write.map((w) => w.collection).find((c) => c !== '*' && !isNsid(c))
  if (strange !== undefined) throw new AtagentError('Usage', `Not a collection: ${strange}`)
  const where = [...(authority ? [`authority=${authority}`] : []), ...(skey ? [`skey=${skey}`] : [])]
  const readAction = read === 'all' ? 'read' : 'read_self'
  const manageParams = MANAGE_OPS.filter((op) => manage.includes(op)).map((op) => `manage=${op}`)

  // Collections that share the same set of actions go into one scope string.
  const groups = new Map()
  for (const { collection, actions = ['create', 'update', 'delete'] } of write) {
    const key = SPACE_ACTIONS.filter((a) => actions.includes(a)).join(' ')
    groups.set(key, [...new Set([...(groups.get(key) ?? []), collection])])
  }
  const build = (collections, actions, extra = []) => {
    const params = [...where, ...collections.map((c) => `collection=${c}`), ...actions.map((a) => `action=${a}`), ...extra]
    return `space:${type}${params.length ? '?' + params.join('&') : ''}`
  }

  const out = []
  let first = true
  for (const [key, collections] of groups) {
    out.push(build(collections, [readAction, ...key.split(' ')], first ? manageParams : []))
    first = false
  }
  if (!out.length && (read || manageParams.length)) out.push(build([], [readAction], manageParams))
  return out
}

/**
 * Parses a single `space:` scope token into its structured grant fields.
 *
 * @param {string} scope
 * @returns {{
 *   type: string,
 *   authority: string,
 *   skey: string,
 *   collections: string[] | null,
 *   actions: string[],
 *   manage: string[],
 * } | null}
 */
export function parseSpaceScope(scope) {
  const match = /^space:([^?]+)(?:\?(.*))?$/.exec(scope)
  if (!match) return null
  const params = new URLSearchParams(match[2] ?? '')
  const actions = params.getAll('action')
  const collections = params.getAll('collection')
  return {
    type: match[1],
    authority: params.get('authority') ?? 'self',
    skey: params.get('skey') ?? '*',
    collections: collections.length ? collections : null,
    actions: actions.length ? actions : SPACE_DEFAULT_ACTIONS,
    manage: params.getAll('manage'),
  }
}

function coversSpace(grant, did, { authority, type, skey }) {
  if (grant.type !== '*' && grant.type !== type) return false
  const owner = grant.authority === 'self' ? did : grant.authority
  if (owner !== '*' && owner !== authority) return false
  return grant.skey === '*' || grant.skey === skey
}

function spaceGrants(granted) {
  return String(granted ?? '')
    .split(/\s+/)
    .map(parseSpaceScope)
    .filter(Boolean)
}

/**
 * Returns whether `granted` covers an operation on a target Space.
 *
 * @param {string | null | undefined} granted
 * @param {string} did - Signed-in account's DID (resolves implicit `self` authority).
 * @param {{ authority: string, type: string, skey: string, action?: string, collection?: string, manage?: string }} target
 * @param {string[]} [declared] - Collections declared by the Space type for bare grants.
 * @returns {boolean}
 */
export function spaceScopeAllows(granted, did, target, declared = []) {
  for (const grant of spaceGrants(granted)) {
    if (!coversSpace(grant, did, target)) continue
    if (target.manage) {
      if (grant.manage.includes(target.manage)) return true
      continue
    }
    if (target.action === 'read') {
      if (grant.actions.includes('read')) return true
      continue
    }
    if (target.action === 'read_self') {
      if (grant.actions.includes('read') || grant.actions.includes('read_self')) return true
      continue
    }
    if (!grant.actions.includes(target.action)) continue
    const collections = grant.collections ?? declared
    if (collections.includes('*') || collections.includes(target.collection)) return true
  }
  return false
}

/**
 * Returns `true` when a grant covering `target` names no collection, so the
 * Space type's declaration decides which collections it may write.
 *
 * @param {string | null | undefined} granted
 * @param {string} did
 * @param {{ authority: string, type: string, skey: string }} target
 * @returns {boolean}
 */
export function hasBareSpaceGrant(granted, did, target) {
  return spaceGrants(granted).some((grant) => grant.collections === null && grant.type !== '*' && coversSpace(grant, did, target))
}

/**
 * Returns the Space keys under which a sign-in may create Spaces of `type`:
 * `null` when any key is allowed, or a sorted list of specifically named keys
 * (empty when creation is not granted).
 *
 * @param {string | null | undefined} granted
 * @param {string} did
 * @param {string} type
 * @returns {string[] | null}
 */
export function spaceCreateKeys(granted, did, type) {
  const keys = new Set()
  for (const grant of spaceGrants(granted)) {
    if (!grant.manage.includes('create')) continue
    if (!coversSpace(grant, did, { authority: did, type, skey: grant.skey })) continue
    if (grant.skey === '*') return null
    keys.add(grant.skey)
  }
  return [...keys].sort()
}

/**
 * Summarizes which Spaces a sign-in can reach for listing:
 * - `filters`: server listing filters, one per grant covering every key of a
 *   type with read/read_self access (a server refuses wider listings).
 * - `named`: Spaces named outright with an owner and key (no listing call needed).
 *
 * @param {string | null | undefined} granted
 * @param {string} did
 * @returns {{ filters: Array<{ spaceType?: string, spaceDid?: string }>, named: Array<{ authority: string, type: string, skey: string }> }}
 */
export function spaceGrantReach(granted, did) {
  const filters = new Map()
  const named = new Map()
  for (const grant of spaceGrants(granted)) {
    if (!grant.actions.includes('read') && !grant.actions.includes('read_self')) continue
    const authority = grant.authority === 'self' ? did : grant.authority
    if (grant.skey === '*') {
      const filter = { ...(grant.type === '*' ? {} : { spaceType: grant.type }), ...(authority === '*' ? {} : { spaceDid: authority }) }
      filters.set(JSON.stringify(filter), filter)
    } else if (grant.type !== '*' && authority !== '*') {
      named.set(`${authority}/${grant.type}/${grant.skey}`, { authority, type: grant.type, skey: grant.skey })
    }
  }
  return { filters: [...filters.values()], named: [...named.values()] }
}
