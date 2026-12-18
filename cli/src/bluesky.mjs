// Bluesky's app server and moderation, for "atagent bsky", "labels" and
// "report": the addresses people paste, which methods a sign-in allows, the
// labeling services named in DID documents, and what a label asks a reader
// to do.

import { parseAtUri } from './aturi.mjs'
import { isDid, isHandle, isRecordKey } from './syntax.mjs'
import { resolveDid, pdsEndpoint } from './identity.mjs'
import { signingKeyOf } from './verify.mjs'
import { resolveLexicon } from './lexicon.mjs'
import { rpcAllows, includedSets, permissionSetAllowsRpc } from './scope.mjs'
import { AtagentError, UsageError } from './errors.mjs'

/** Bluesky AppView service DID for authenticated proxy calls. */
export const APPVIEW = 'did:web:api.bsky.app#bsky_appview'
/** Public cached Bluesky AppView host for unauthenticated reads. */
export const PUBLIC_APPVIEW = 'https://public.api.bsky.app'
/** Bluesky AppView host supporting unauthenticated post search. */
export const SEARCH_APPVIEW = 'https://api.bsky.app'
/** DID of Bluesky's own moderation service (`moderation.bsky.app`). */
export const BSKY_MODERATION = 'did:plc:ar7c4by46qjdydhdevvrndac'

const ADDRESS_HELP = 'Give a handle, a DID, an at:// address, or a bsky.app address such as https://bsky.app/profile/<who>/post/<key>.'
const BSKY_URL = /^https:\/\/(?:www\.)?bsky\.app\/profile\/([^/?#]+)(?:\/(post|feed|lists)\/([^/?#]*))?\/?(?:[?#].*)?$/
const URL_COLLECTIONS = { post: 'app.bsky.feed.post', feed: 'app.bsky.feed.generator', lists: 'app.bsky.graph.list' }

/** Parse a handle, DID, `at://` URI, or `bsky.app` URL into `{ who }` or `{ who, collection, rkey }`. */
export function parseAddress(input) {
  const text = String(input ?? '').trim()
  let who
  let collection
  let rkey
  const url = BSKY_URL.exec(text)
  if (url) {
    who = safeDecode(url[1])
    if (url[2]) [collection, rkey] = [URL_COLLECTIONS[url[2]], safeDecode(url[3])]
  } else if (/^[a-z]+:\/\//i.test(text)) {
    if (!text.startsWith('at://')) throw new UsageError(`Not an address this command reads: ${text}\n${ADDRESS_HELP}`)
    ;({ repo: who, collection, rkey } = parseAtUri(text))
    if (collection && !rkey) throw new UsageError(`That names a whole collection, not one record: ${text}\n${ADDRESS_HELP}`)
  } else {
    who = text
  }
  who = who.replace(/^@/, '')
  if (!isDid(who) && !isHandle(who)) throw new UsageError(`Not a handle or a DID: ${who || '(nothing)'}\n${ADDRESS_HELP}`)
  if (collection === undefined) return { who }
  if (!isRecordKey(rkey)) throw new UsageError(`Not a record key: ${rkey || '(nothing)'}\n${ADDRESS_HELP}`)
  return { who, collection, rkey }
}

function safeDecode(text) {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/**
 * Check whether an OAuth grant (direct `rpc:` or included permission sets) permits calling `nsid` on `aud`.
 * Lists unreadable permission-set NSIDs in `unchecked`.
 */
export async function grantAllowsRpc(granted, { nsid, aud }, net) {
  if (rpcAllows(granted, { nsid, aud })) return { allowed: true }
  const unchecked = []
  for (const { nsid: set, aud: includeAud } of includedSets(granted)) {
    let schema
    try {
      ;({ schema } = await resolveLexicon(set, net))
    } catch {
      unchecked.push(set)
      continue
    }
    if (permissionSetAllowsRpc(schema?.defs?.main, includeAud, { nsid, aud })) return { allowed: true }
  }
  return unchecked.length ? { allowed: false, unchecked } : { allowed: false }
}

/** Resolve a labeling service's DID document to `{ did, endpoint, pds, signingKey? }`. */
export async function labelerInfo(did, net) {
  const doc = await resolveDid(did, net)
  const service = (doc?.service ?? []).find(
    (s) => (s?.id === '#atproto_labeler' || s?.id === `${did}#atproto_labeler`) && s.type === 'AtprotoLabeler' && typeof s.serviceEndpoint === 'string',
  )
  const signingKey = signingKeyOf(doc, '#atproto_label')
  return { did, endpoint: service ? service.serviceEndpoint.replace(/\/$/, '') : null, pds: pdsEndpoint(doc), ...(signingKey ? { signingKey } : {}) }
}

/** Resolve a labeler's info or throw `NotALabeler` if its DID document has no `#atproto_labeler` service. */
export async function requireLabeler(did, net) {
  const info = await labelerInfo(did, net)
  if (!info.endpoint) {
    throw new AtagentError('NotALabeler', `${did} runs no moderation service: its DID document has no #atproto_labeler entry.`, 'Nothing was sent. Check the DID of the service the person means; "atagent whois <did>" lists what an account runs.')
  }
  return info
}

/** Filter labels to those currently in force after applying latest-timestamp negations and expirations. */
export function activeLabels(labels, now = new Date()) {
  const latest = new Map()
  for (const label of Array.isArray(labels) ? labels : []) {
    if (typeof label?.val !== 'string' || typeof label?.src !== 'string') continue
    const key = `${label.src} ${label.uri} ${label.val}`
    const had = latest.get(key)
    if (!had || time(label.cts) >= time(had.cts)) latest.set(key, label)
  }
  return [...latest.values()].filter((label) => !label.neg && !(label.exp && time(label.exp) <= now.getTime()))
}

const time = (text) => {
  const ms = Date.parse(text)
  return Number.isNaN(ms) ? 0 : ms
}

/** Global label value (`!hide`) that hides content without click-through. */
export const HIDE = '!hide'
/** Global label values that surface a content warning to readers. */
export const WARN = ['!warn', 'porn', 'sexual', 'graphic-media', 'nudity']

/** Evaluate active labels across `[{ on, labels }]` groups and return `{ hide, warn }`. */
export function moderate(groups, now = new Date()) {
  const hide = []
  const warn = []
  for (const { on, labels } of groups) {
    for (const label of activeLabels(labels, now)) {
      if (label.val === HIDE) hide.push({ val: label.val, on, src: label.src })
      else if (WARN.includes(label.val) && !warn.includes(label.val)) warn.push(label.val)
    }
  }
  return { hide, warn }
}
