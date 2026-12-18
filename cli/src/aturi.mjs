// at:// URIs: at://<repo>/<collection>/<rkey>, where repo is a DID or a handle.

import { isDid, isHandle, isNsid, isRecordKey } from './syntax.mjs'
import { AtagentError } from './errors.mjs'

const KEY_RULE = 'A key is letters, digits and . _ : ~ - only, with no spaces or slashes.'

/** Parse an `at://` URI into `{ repo, collection?, rkey? }`, validating collection and record key syntax. */
export function parseAtUri(uri) {
  if (typeof uri !== 'string' || !uri.startsWith('at://')) {
    throw new AtagentError('InvalidUri', `Not an at:// URI: ${uri}`)
  }
  const [repo, collection, ...rest] = uri.slice('at://'.length).split('/')
  if (!repo) throw new AtagentError('InvalidUri', `at:// URI has no repo: ${uri}`)
  const out = { repo }
  if (collection !== undefined && collection !== '') {
    if (!isNsid(collection)) throw new AtagentError('InvalidUri', `at:// URI has an invalid collection: ${collection}`)
    out.collection = collection
    const rkey = rest.join('/')
    if (rkey && !isRecordKey(rkey)) throw new AtagentError('InvalidUri', `at:// URI has an invalid record key: ${rkey}`, KEY_RULE)
    if (rkey) out.rkey = rkey
  }
  return out
}

/** Format `{ repo, collection?, rkey? }` into an `at://` URI string. */
export function formatAtUri({ repo, collection, rkey }) {
  let uri = `at://${repo}`
  if (collection) uri += `/${collection}`
  if (collection && rkey) uri += `/${rkey}`
  return uri
}

// Space addresses. Private records live in Spaces, which have their own form:
//   at:space/<owner DID>/<space type>/<space key>                      a Space
//   at:space/<owner DID>/<space type>/<space key>/<author DID>/<collection>/<rkey>   a record in it
// The owner and the author must be DIDs; a handle is not allowed here.

const SPACE_PREFIX = 'at:space/'

/** Return whether `uri` is a Space address starting with `at:space/`. */
export function isSpaceUri(uri) {
  return typeof uri === 'string' && uri.startsWith(SPACE_PREFIX)
}

function requireDid(value, what, uri) {
  if (isDid(value)) return
  throw new AtagentError(
    'InvalidUri',
    `The ${what} in a Space address must be a DID, not "${value}": ${uri}`,
    isHandle(value) ? `Look up the DID: atagent whois ${value}` : undefined,
  )
}

/** Parse an `at:space/` address into Space or record parts, requiring DIDs for owner and author. */
export function parseSpaceUri(uri) {
  if (!isSpaceUri(uri)) throw new AtagentError('InvalidUri', `Not a Space address (it must start with at:space/): ${uri}`)
  const parts = uri.slice(SPACE_PREFIX.length).split('/')
  if ((parts.length !== 3 && parts.length !== 6) || parts.some((p) => p === '')) {
    throw new AtagentError(
      'InvalidUri',
      `Not a Space address: ${uri}`,
      'A Space is at:space/<owner DID>/<type>/<key>. A record in it adds /<author DID>/<collection>/<record key>.',
    )
  }
  const [authority, type, skey, author, collection, rkey] = parts
  requireDid(authority, 'owner', uri)
  if (!isNsid(type)) throw new AtagentError('InvalidUri', `Not a Space type: ${type}`)
  if (!isRecordKey(skey)) throw new AtagentError('InvalidUri', `Not a Space key: ${skey}`, KEY_RULE)
  const out = { space: `${SPACE_PREFIX}${authority}/${type}/${skey}`, authority, type, skey }
  if (author === undefined) return out
  requireDid(author, 'author', uri)
  if (!isNsid(collection)) throw new AtagentError('InvalidUri', `Space address has an invalid collection: ${collection}`)
  if (!isRecordKey(rkey)) throw new AtagentError('InvalidUri', `Space address has an invalid record key: ${rkey}`, KEY_RULE)
  return { ...out, author, collection, rkey }
}

/** Format Space or Space-record fields into an `at:space/` address string. */
export function formatSpaceUri({ authority, type, skey, author, collection, rkey }) {
  const space = `${SPACE_PREFIX}${authority}/${type}/${skey}`
  return author ? `${space}/${author}/${collection}/${rkey}` : space
}
