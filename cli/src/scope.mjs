// OAuth permission scopes: public-repository writes, and Spaces (further down).
// Grammar (atproto permission spec): repo:<collection>?action=create&action=update
// or repo?collection=a&collection=b&action=create. No action means all three.

import { AtagentError } from './errors.mjs'
import { isDid, isNsid, isRecordKey } from './syntax.mjs'

const ALL_ACTIONS = ['create', 'update', 'delete']

export function scopeFor({ write = [] } = {}) {
  const parts = ['atproto']
  for (const { collection, actions = ALL_ACTIONS } of write) {
    const wanted = ALL_ACTIONS.filter((a) => actions.includes(a))
    const query = wanted.length === ALL_ACTIONS.length ? '' : '?' + wanted.map((a) => `action=${a}`).join('&')
    parts.push(`repo:${collection}${query}`)
  }
  return parts.join(' ')
}

function parseRepoScope(scope) {
  const match = /^repo(?::([^?]*))?(?:\?(.*))?$/.exec(scope)
  if (!match) return null
  const params = new URLSearchParams(match[2] ?? '')
  const collections = match[1] !== undefined ? [match[1]] : params.getAll('collection')
  const actions = params.getAll('action')
  return { collections, actions: actions.length ? actions : ALL_ACTIONS }
}

export function scopeAllows(granted, { collection, action }) {
  for (const scope of String(granted ?? '').split(/\s+/)) {
    if (scope === 'transition:generic') return true
    const repo = parseRepoScope(scope)
    if (!repo) continue
    const collectionOk = repo.collections.includes('*') || repo.collections.includes(collection)
    if (collectionOk && repo.actions.includes(action)) return true
  }
  return false
}

// The permissions already granted plus the ones newly asked for, without
// repeats. Used when signing in again, because a new sign-in replaces the old
// grant and would otherwise drop what the account had.
export function mergeScopes(granted, requested) {
  const parts = [...(granted ?? '').split(/\s+/), ...(requested ?? '').split(/\s+/)].filter((p) => p && p !== 'atproto')
  return ['atproto', ...new Set(parts)].join(' ')
}

// Permissions for Spaces (private data).
// Grammar (atproto Spaces proposal):
//   space:<type>[?authority=<did|*>][&skey=<key|*>][&collection=<nsid|*>...][&action=...][&manage=...]
// Left out, authority means the signed-in account's own Spaces, skey means any
// key, action means read + create + update + delete, and collection means the
// collections the Space type declares. Reading is all-or-nothing for a Space:
// "read" covers every member's records, "read_self" only the account's own.

const SPACE_ACTIONS = ['read_self', 'read', 'create', 'update', 'delete']
const SPACE_DEFAULT_ACTIONS = ['read', 'create', 'update', 'delete']
const MANAGE_OPS = ['create', 'update', 'delete']

// The narrowest scope strings for one Space (or, with no authority and key,
// for the account's own Spaces of a type).
//   read    'all' | 'own' | undefined
//   write   [{ collection, actions }]
//   manage  ['create' | 'update' | 'delete']
// Any write also asks for read_self: the tool reads its own writes back.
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

function parseSpaceScope(scope) {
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

// Does the grant cover this operation on this Space?
//   target    { authority, type, skey } plus either { action, collection } or { manage }
//   declared  the collections the Space type declares, which is what a grant
//             with no collection of its own may write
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

// True when a grant for this Space names no collection, so the Space type's
// declaration decides what it may write.
export function hasBareSpaceGrant(granted, did, target) {
  return spaceGrants(granted).some((grant) => grant.collections === null && grant.type !== '*' && coversSpace(grant, did, target))
}

// The keys under which a sign-in may make Spaces of a type: null when any key
// is allowed, else the keys its grants name (none when it may make nothing).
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

// A new sign-in replaces the old grant, so the hint asks for what is already
// held plus the one missing permission.
export function scopeMissing(session, what, missing, also) {
  const held = (session.scope ?? '').split(/\s+/).filter((part) => part && part !== 'atproto')
  const needed = ['atproto', ...new Set([...held, ...missing])].join(' ')
  return new AtagentError(
    'ScopeMissing',
    `The current sign-in does not allow ${what}.`,
    `The person has to approve this. Ask them, then sign in again: atagent login ${session.handle ?? session.did} --scope "${needed}"${also ? ` ${also}` : ''}`,
  )
}

// What a sign-in says about which Spaces it reaches, for listing them.
//   filters  what to ask the server for: one per grant that covers every key
//            of a type and lets the account read at least its own records. A
//            server refuses a listing the grant does not wholly cover, so it
//            is asked grant by grant, never wider.
//   named    Spaces a grant names outright (an owner and a key). No server
//            call is needed, or allowed, for those.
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

// Permissions for calling a service's own API through the account's server,
// and for uploading files.
// Grammar (atproto permission spec):
//   rpc:<method>?aud=<did>%23<service id>     or  rpc?lxm=<a>&lxm=<b>&aud=...
//   blob:<type>/<subtype|*>                   or  blob?accept=<a>&accept=<b>

const SERVICE = /^did:[a-z]+:[A-Za-z0-9._:%-]+#[A-Za-z0-9_-]+$/
const MIME = /^(\*\/\*|[A-Za-z0-9.+-]+\/(\*|[A-Za-z0-9.+-]+))$/

export const isServiceRef = (text) => typeof text === 'string' && SERVICE.test(text)

export function rpcScopes({ methods = [], aud }) {
  if (!isServiceRef(aud)) {
    throw new AtagentError('Usage', '--rpc needs --aud: the one service the method may be sent to.', 'A service is a DID and a service id, such as did:web:api.example.com#example_appview. "atagent whois <did>" shows the services a DID names.')
  }
  return methods.map((nsid) => {
    if (!isNsid(nsid)) throw new AtagentError('Usage', `Not a method name: ${nsid}`, 'A method is a name like app.example.feed.getThings.')
    return `rpc:${nsid}?aud=${aud.replace('#', '%23')}`
  })
}

function parseRpcScope(scope) {
  const match = /^rpc(?::([^?]*))?(?:\?(.*))?$/.exec(scope)
  if (!match) return null
  const params = new URLSearchParams(match[2] ?? '')
  return { methods: match[1] !== undefined ? [match[1]] : params.getAll('lxm'), auds: params.getAll('aud') }
}

export function rpcAllows(granted, { nsid, aud }) {
  for (const scope of String(granted ?? '').split(/\s+/)) {
    // The old all-in-one grants: every app call, except chat, which has its own.
    if (scope === 'transition:generic' && !nsid.startsWith('chat.bsky.')) return true
    if (scope === 'transition:chat.bsky' && nsid.startsWith('chat.bsky.')) return true
    const rpc = parseRpcScope(scope)
    if (!rpc || rpc.auds.length !== 1) continue
    const methodOk = rpc.methods.includes('*') || rpc.methods.includes(nsid)
    if (methodOk && (rpc.auds[0] === '*' || rpc.auds[0] === aud)) return true
  }
  return false
}

// The same refusal for one method on one service. The hint names it with
// --rpc and --aud; signing in again keeps everything else already granted.
export function rpcScopeMissing(session, { nsid, aud, what, also }) {
  return new AtagentError(
    'ScopeMissing',
    `The current sign-in does not allow ${what ?? `calling ${nsid} on ${aud}`}.`,
    `The person has to approve this. Ask them, then sign in again: atagent login ${session.handle ?? session.did} --rpc ${nsid} --aud ${aud}${also ? `. ${also}` : ''}`,
  )
}

// Permission sets (atproto permission spec). A grant can name a set an app
// publishes, include:<nsid>?aud=<did>%23<service id>; what it allows is in the
// set's Lexicon (type "permission-set"), resolved like any other. An rpc
// permission there with inheritAud takes the include's aud; one with its own
// aud keeps it. One with both, or with inheritAud and no aud to inherit, is
// invalid and ignored. Sets allow no wildcard methods.

// Every include: grant, read once for both questions asked of them below:
// the set's name, and each aud the grant gives (one, normally).
function includeGrants(granted) {
  const out = []
  for (const scope of String(granted ?? '').split(/\s+/)) {
    const match = /^include:([^?]+)(?:\?(.*))?$/.exec(scope)
    if (match) out.push({ set: match[1], auds: new URLSearchParams(match[2] ?? '').getAll('aud') })
  }
  return out
}

// The sets granted, each with its audience, for a caller that reads the
// set's published schema to see what it covers.
export function includedSets(granted) {
  return includeGrants(granted)
    .filter(({ set }) => isNsid(set))
    .map(({ set, auds }) => ({ nsid: set, aud: auds[0] }))
}

export function permissionSetAllowsRpc(set, includeAud, { nsid, aud }) {
  if (set?.type !== 'permission-set' || !Array.isArray(set.permissions)) return false
  for (const permission of set.permissions) {
    if (permission?.type !== 'permission' || permission.resource !== 'rpc') continue
    if (!Array.isArray(permission.lxm) || !permission.lxm.includes(nsid)) continue
    let allowed
    if (permission.inheritAud === true) {
      if (permission.aud !== undefined || !includeAud) continue
      allowed = includeAud
    } else {
      allowed = permission.aud
    }
    if (allowed === '*' || allowed === aud) return true
  }
  return false
}

// A permission set an app publishes, granted by name:
//   include:<set nsid>[?aud=<did>%23<service id>]
// The person's server expands it at sign-in, so the grant may come back as
// the set's own name or as the rpc: permissions inside it (rpcAllows reads
// those). Which methods a set covers is in its published schema; the caller
// knows that and asks here only whether the set was granted. A set whose
// permissions take the audience from the grant (aud) counts only for that
// service; one that names its own audience is asked for with no aud.
export function includeAllows(granted, { set, aud }) {
  return includeGrants(granted).some(
    (grant) => grant.set === set && (aud === undefined || (grant.auds.length === 1 && (grant.auds[0] === '*' || grant.auds[0] === aud))),
  )
}

export function blobScopes(kinds = []) {
  return kinds.map((kind) => {
    if (!MIME.test(kind)) throw new AtagentError('Usage', `Not a kind of file: ${kind}`, '--blob takes a media type such as image/*, image/png or video/mp4.')
    return `blob:${kind}`
  })
}

function parseBlobScope(scope) {
  const match = /^blob(?::([^?]*))?(?:\?(.*))?$/.exec(scope)
  if (!match) return null
  return match[1] !== undefined ? [match[1]] : new URLSearchParams(match[2] ?? '').getAll('accept')
}

export function blobAllows(granted, mime) {
  const [type] = String(mime).split('/')
  for (const scope of String(granted ?? '').split(/\s+/)) {
    if (scope === 'transition:generic') return true
    const accepts = parseBlobScope(scope)
    if (accepts?.some((accept) => accept === '*/*' || accept === mime || accept === `${type}/*`)) return true
  }
  return false
}

// A permission string typed by hand is checked before anyone is asked to
// approve it: it must be one the protocol defines, must not reach the account
// itself, and a wide one needs the person to have asked for that.
const KINDS = ['repo', 'space', 'rpc', 'blob', 'include']
const TRANSITIONS = ['transition:generic', 'transition:chat.bsky', 'transition:email']

function invalidScope(token, why) {
  return new AtagentError('InvalidScope', `Not a permission this tool can ask for: ${token}${why ? ` (${why})` : ''}`, `Permissions are "atproto" plus any of these kinds: ${KINDS.join(', ')}. "atagent help scope" has the flags that build them.`)
}

export function checkScopes(text, { broad = false } = {}) {
  const tokens = String(text ?? '').split(/\s+/).filter(Boolean)
  const wide = []
  for (const token of tokens) {
    if (token === 'atproto') continue
    const kind = /^[a-z]+/.exec(token)?.[0]
    if (kind === 'transition') {
      if (!TRANSITIONS.includes(token)) throw invalidScope(token)
      if (token !== 'transition:email') wide.push(token)
      continue
    }
    if (kind === 'account' || kind === 'identity') {
      throw new AtagentError(
        'AccountLevel',
        `${token} is a permission over the account itself: its email, handle, keys or its whole repository.`,
        'atagent never asks for that. Changes to the account are for the person to make themselves, in their app or with their hosting provider.',
      )
    }
    if (!KINDS.includes(kind) || !/^[a-z]+([:?]|$)/.test(token)) throw invalidScope(token)
    const params = new URLSearchParams(token.includes('?') ? token.slice(token.indexOf('?') + 1) : '')
    if (kind === 'repo') {
      const repo = parseRepoScope(token)
      if (!repo.collections.length || !repo.collections.every((c) => c === '*' || isNsid(c))) throw invalidScope(token, 'the collection is not a name like com.example.thing')
      const bad = params.getAll('action').find((a) => !ALL_ACTIONS.includes(a))
      if (bad) throw invalidScope(token, `"${bad}" is not create, update or delete`)
      if (repo.collections.includes('*')) wide.push(token)
    } else if (kind === 'rpc') {
      const rpc = parseRpcScope(token)
      const aud = rpc.auds[0]
      if (!rpc.methods.length || !rpc.methods.every((m) => m === '*' || isNsid(m))) throw invalidScope(token, 'the method is not a name like app.example.getThings')
      if (rpc.auds.length !== 1 || (aud !== '*' && !isServiceRef(aud))) throw invalidScope(token, 'it must name one service: ?aud=<did>%23<service id>')
      if (rpc.methods.includes('*') && aud === '*') throw invalidScope(token, 'every method on every service is never granted')
      if (rpc.methods.includes('*') || aud === '*') wide.push(token)
    } else if (kind === 'blob') {
      const accepts = parseBlobScope(token)
      if (!accepts.length || !accepts.every((a) => MIME.test(a))) throw invalidScope(token, 'it takes a media type such as image/*')
    } else if (kind === 'space') {
      const space = parseSpaceScope(token)
      if (!space || !(space.type === '*' || isNsid(space.type))) throw invalidScope(token, 'the Space type is not a name like com.example.lists.list')
      const badAction = params.getAll('action').find((a) => !SPACE_ACTIONS.includes(a))
      const badManage = params.getAll('manage').find((m) => !MANAGE_OPS.includes(m))
      if (badAction || badManage) throw invalidScope(token, `"${badAction ?? badManage}" is not something a Space permission allows`)
      if (space.type === '*') wide.push(token)
    } else if (!isNsid(token.slice('include:'.length).split('?')[0])) {
      throw invalidScope(token, 'include: takes the name of a permission set')
    }
  }
  if (wide.length && !broad) {
    throw new AtagentError(
      'BroadScope',
      `This asks for wide access: ${wide.join(', ')}. It covers far more than one job.`,
      'Ask for the narrow permission instead (atagent help scope). If the person has said they want this much, add --broad.',
    )
  }
  const rest = tokens.filter((t) => t !== 'atproto')
  return ['atproto', ...rest].join(' ')
}

export function scopeDiffNote(granted, requested) {
  const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ')
  if (!requested || !granted || norm(granted) === norm(requested)) return null
  return 'The server normalized or narrowed the granted scope compared to requestedScope.'
}
