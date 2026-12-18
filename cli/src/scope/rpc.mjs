// OAuth permission scopes for RPC calls, permission sets (`include:`), and
// blob uploads, plus service-reference validation.
//
// Grammar (atproto permission spec):
//   rpc:<method>?aud=<did>%23<service id>     or  rpc?lxm=<a>&lxm=<b>&aud=...
//   include:<set nsid>[?aud=<did>%23<service id>]
//   blob:<type>/<subtype|*>                   or  blob?accept=<a>&accept=<b>

import { AtagentError } from '../errors.mjs'
import { isNsid } from '../syntax.mjs'

const SERVICE = /^did:[a-z]+:[A-Za-z0-9._:%-]+#[A-Za-z0-9_-]+$/

/** Matches an allowed MIME media type or wildcard pattern for `blob:` scopes. */
export const MIME = /^(\*\/\*|[A-Za-z0-9.+-]+\/(\*|[A-Za-z0-9.+-]+))$/

/**
 * Returns whether `text` is a valid service reference (`did:<method>:<id>#<serviceId>`).
 *
 * @param {unknown} text
 * @returns {boolean}
 */
export const isServiceRef = (text) => typeof text === 'string' && SERVICE.test(text)

/**
 * Builds `rpc:` scope tokens for each method NSID targeting a single service `aud`.
 *
 * @param {{ methods?: string[], aud?: string }} options
 * @returns {string[]}
 */
export function rpcScopes({ methods = [], aud }) {
  if (!isServiceRef(aud)) {
    throw new AtagentError('Usage', '--rpc needs --aud: the one service the method may be sent to.', 'A service is a DID and a service id, such as did:web:api.example.com#example_appview. "atagent whois <did>" shows the services a DID names.')
  }
  return methods.map((nsid) => {
    if (!isNsid(nsid)) throw new AtagentError('Usage', `Not a method name: ${nsid}`, 'A method is a name like app.example.feed.getThings.')
    return `rpc:${nsid}?aud=${aud.replace('#', '%23')}`
  })
}

/**
 * Parses a single `rpc` scope token into its method names and audience values.
 *
 * @param {string} scope
 * @returns {{ methods: string[], auds: string[] } | null}
 */
export function parseRpcScope(scope) {
  const match = /^rpc(?::([^?]*))?(?:\?(.*))?$/.exec(scope)
  if (!match) return null
  const params = new URLSearchParams(match[2] ?? '')
  return { methods: match[1] !== undefined ? [match[1]] : params.getAll('lxm'), auds: params.getAll('aud') }
}

/**
 * Returns whether `granted` allows calling RPC method `nsid` on service `aud`.
 *
 * @param {string | null | undefined} granted
 * @param {{ nsid: string, aud: string }} target
 * @returns {boolean}
 */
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

/**
 * Builds a `ScopeMissing` error for one RPC method on one service, with a login
 * hint using `--rpc` and `--aud` (re-signing keeps already-granted scopes).
 *
 * @param {{ handle?: string, did: string }} session
 * @param {{ nsid: string, aud: string, what?: string, also?: string }} details
 * @returns {AtagentError}
 */
export function rpcScopeMissing(session, { nsid, aud, what, also }) {
  return new AtagentError(
    'ScopeMissing',
    `The current sign-in does not allow ${what ?? `calling ${nsid} on ${aud}`}.`,
    `The person has to approve this. Ask them, then sign in again: atagent login ${session.handle ?? session.did} --rpc ${nsid} --aud ${aud}${also ? `. ${also}` : ''}`,
  )
}

// Every include: grant, read once for both includedSets and includeAllows:
// the set's name, and each aud the grant gives (one, normally).
function includeGrants(granted) {
  const out = []
  for (const scope of String(granted ?? '').split(/\s+/)) {
    const match = /^include:([^?]+)(?:\?(.*))?$/.exec(scope)
    if (match) out.push({ set: match[1], auds: new URLSearchParams(match[2] ?? '').getAll('aud') })
  }
  return out
}

/**
 * Returns every valid `include:<nsid>` permission set in `granted`, each with
 * its optional audience, so a caller can inspect the published schema.
 *
 * @param {string | null | undefined} granted
 * @returns {Array<{ nsid: string, aud: string | undefined }>}
 */
export function includedSets(granted) {
  return includeGrants(granted)
    .filter(({ set }) => isNsid(set))
    .map(({ set, auds }) => ({ nsid: set, aud: auds[0] }))
}

/**
 * Checks whether a resolved `permission-set` Lexicon grants RPC method `nsid`
 * on service `aud`, honoring `inheritAud` when `includeAud` is supplied.
 * Sets allow no wildcard methods; invalid `inheritAud` entries are ignored.
 *
 * @param {object | null | undefined} set - Parsed Lexicon `permission-set` definition.
 * @param {string | undefined} includeAud - Audience carried on the `include:` grant.
 * @param {{ nsid: string, aud: string }} target
 * @returns {boolean}
 */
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

/**
 * Returns whether permission set `set` was granted by name in `granted`.
 * When `aud` is provided, the grant must carry exactly one matching audience
 * (or `*`); when omitted, any `include:<set>` grant matches.
 *
 * @param {string | null | undefined} granted
 * @param {{ set: string, aud?: string }} target
 * @returns {boolean}
 */
export function includeAllows(granted, { set, aud }) {
  return includeGrants(granted).some(
    (grant) => grant.set === set && (aud === undefined || (grant.auds.length === 1 && (grant.auds[0] === '*' || grant.auds[0] === aud))),
  )
}

/**
 * Builds `blob:<mime>` scope tokens after validating each media-type pattern.
 *
 * @param {string[]} [kinds]
 * @returns {string[]}
 */
export function blobScopes(kinds = []) {
  return kinds.map((kind) => {
    if (!MIME.test(kind)) throw new AtagentError('Usage', `Not a kind of file: ${kind}`, '--blob takes a media type such as image/*, image/png or video/mp4.')
    return `blob:${kind}`
  })
}

/**
 * Parses a single `blob` scope token into its accepted MIME patterns.
 *
 * @param {string} scope
 * @returns {string[] | null}
 */
export function parseBlobScope(scope) {
  const match = /^blob(?::([^?]*))?(?:\?(.*))?$/.exec(scope)
  if (!match) return null
  return match[1] !== undefined ? [match[1]] : new URLSearchParams(match[2] ?? '').getAll('accept')
}

/**
 * Returns whether `granted` allows uploading a blob of MIME type `mime`.
 *
 * @param {string | null | undefined} granted
 * @param {string} mime
 * @returns {boolean}
 */
export function blobAllows(granted, mime) {
  const [type] = String(mime).split('/')
  for (const scope of String(granted ?? '').split(/\s+/)) {
    if (scope === 'transition:generic') return true
    const accepts = parseBlobScope(scope)
    if (accepts?.some((accept) => accept === '*/*' || accept === mime || accept === `${type}/*`)) return true
  }
  return false
}
