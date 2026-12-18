// Lexicon publisher resolution, schema listing, app profile reading, and
// app description assembly (`describeApp`).
//
// A schema is only included when the DNS `_lexicon.<authority>` TXT record for
// its NSID points at the publisher account it was read from. Descriptions and
// the optional app profile are the publisher's own words.

import { isDid, isNsid } from '../syntax.mjs'
import { describeIdentity } from '../identity.mjs'
import { nsidAuthorityDomain } from '../lexicon.mjs'
import { xrpcQuery, getRecord, isRecordNotFound } from '../xrpc.mjs'
import { AtagentError } from '../errors.mjs'

const SCHEMA_COLLECTION = 'com.atproto.lexicon.schema'
const PROFILE_COLLECTION = 'community.lexicon.app.profile'
const PAGE_SIZE = 100
const MAX_SCHEMA_PAGES = 30
const DESCRIPTION_MAX = 200
const NAME = /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/

/**
 * Collapse whitespace in a string to a single line and truncate with an
 * ellipsis when longer than `max` characters.
 *
 * @param {unknown} text
 * @param {number} [max=200]
 * @returns {string | undefined}
 */
export function oneLine(text, max = DESCRIPTION_MAX) {
  if (typeof text !== 'string') return undefined
  const flat = text.replace(/\s+/g, ' ').trim()
  if (!flat) return undefined
  return flat.length > max ? flat.slice(0, max - 1).trimEnd() + '…' : flat
}

async function lexiconPublisher(domain, net) {
  let records = []
  try {
    records = (await net.resolveTxt(`_lexicon.${domain}`)).map((chunks) => chunks.join(''))
  } catch {
    return null
  }
  const dids = [...new Set(records.filter((r) => r.startsWith('did=')).map((r) => r.slice(4).trim()))]
  return dids.length === 1 && isDid(dids[0]) ? dids[0] : null
}

// The name may be a record type (buzz.bookhive.book), a namespace
// (buzz.bookhive) or the app's domain (bookhive.buzz). DNS decides which.
async function findPublisher(input, net) {
  const parts = input.split('.')
  const reversed = (segments) => [...segments].reverse().join('.')
  const candidates = [
    { namespace: parts, domain: reversed(parts) },
    ...(parts.length >= 3 ? [{ namespace: parts.slice(0, -1), domain: reversed(parts.slice(0, -1)) }] : []),
    { namespace: [...parts].reverse(), domain: input },
  ]
  for (const { namespace, domain } of candidates) {
    const did = await lexiconPublisher(domain.toLowerCase(), net)
    if (did) return { did, root: namespace.slice(0, 2).join('.') }
  }
  return null
}

async function listSchemas({ pds, did }, net) {
  const found = []
  let cursor
  for (let page = 0; page < MAX_SCHEMA_PAGES; page++) {
    const res = await xrpcQuery(pds, 'com.atproto.repo.listRecords', { repo: did, collection: SCHEMA_COLLECTION, limit: PAGE_SIZE, cursor }, net)
    const records = res?.records ?? []
    found.push(...records)
    if (!res?.cursor || res.cursor === cursor || !records.length) break
    cursor = res.cursor
  }
  return found
}

async function readProfile({ pds, did }, net) {
  let record
  try {
    record = await getRecord({ pds, repo: did, collection: PROFILE_COLLECTION, rkey: 'self' }, net)
  } catch (err) {
    if (isRecordNotFound(err) || err?.status === 404) return null
    throw err
  }
  const value = record?.value
  if (!value || typeof value !== 'object') return null
  const links = (Array.isArray(value.links) ? value.links : [])
    .filter((l) => typeof l?.uri === 'string' && /^https:\/\//.test(l.uri))
    .slice(0, 12)
    .map((l) => ({ uri: l.uri, role: typeof l.role === 'string' ? l.role.split('#').pop() : undefined, label: oneLine(l.label, 80) }))
  const website = (links.find((l) => l.role === 'linkRoleWebsite') ?? links[0])?.uri
  return { name: oneLine(value.name, 80), description: oneLine(value.description, 400), website, links, selfDescribed: true }
}

/**
 * Resolve an app by record type NSID, namespace, or domain, then read its
 * DNS-verified Lexicon schemas and optional publisher profile.
 *
 * @param {string} input Record type NSID, namespace, or domain name.
 * @param {object} net Network adapter (`resolveTxt`, `fetch`, etc.).
 * @returns {Promise<object>} Structured summary of the publisher, profile,
 *   verified schemas grouped by type, definitions, and unverified NSIDs.
 */
export async function describeApp(input, net) {
  const name = String(input ?? '').trim().replace(/^at:\/\//, '')
  if (!NAME.test(name)) {
    throw new AtagentError('InvalidAppName', `Not a record type, namespace or domain: ${input}`, 'Give a record type such as buzz.bookhive.book, a namespace such as buzz.bookhive, or a domain such as bookhive.buzz.')
  }
  const found = await findPublisher(name, net)
  if (!found) {
    throw new AtagentError(
      'AppNotFound',
      `Nothing is published under ${name}: no DNS record names a schema publisher for it.`,
      'Give one of the app\'s record type names in full (for example from "atagent describe <handle>"), or search with: atagent find <words>',
    )
  }

  const who = await describeIdentity(found.did, net)
  if (!who.pds) throw new AtagentError('AppNotFound', `The publisher ${found.did} has no server in its DID document.`)

  const prefix = `${found.root}.`
  const authorityOk = new Map()
  const groups = { record: [], query: [], procedure: [], subscription: [], 'permission-set': [], space: [] }
  const other = []
  const unverified = []

  for (const record of await listSchemas(who, net)) {
    const schema = record?.value
    const id = schema?.id
    if (typeof id !== 'string' || !isNsid(id) || !id.startsWith(prefix)) continue
    // A schema counts only under the key that is its own name.
    if (record.uri !== `at://${who.did}/${SCHEMA_COLLECTION}/${id}`) continue

    const domain = nsidAuthorityDomain(id).toLowerCase()
    if (!authorityOk.has(domain)) authorityOk.set(domain, (await lexiconPublisher(domain, net)) === who.did)
    if (!authorityOk.get(domain)) {
      unverified.push(id)
      continue
    }

    const main = schema.defs?.main
    const entry = { nsid: id }
    if (main?.type === 'record' && typeof main.key === 'string') entry.key = main.key
    if (main?.type === 'permission-set') {
      Object.assign(entry, { title: oneLine(main.title, 80), detail: oneLine(main.detail), permissions: Array.isArray(main.permissions) ? main.permissions : [] })
    } else {
      if (main?.type === 'space') {
        if (typeof main.key === 'string') entry.key = main.key
        const title = oneLine(main.title, 80)
        if (title) entry.title = title
      }
      const description = oneLine(main?.description ?? schema.description)
      if (description) entry.description = description
      if (main?.type === 'space') entry.collections = (Array.isArray(main.collections) ? main.collections : []).filter(isNsid)
    }
    if (groups[main?.type]) groups[main.type].push(entry)
    else other.push(id)
  }

  const byName = (a, b) => (a.nsid < b.nsid ? -1 : a.nsid > b.nsid ? 1 : 0)
  for (const list of Object.values(groups)) list.sort(byName)

  // Record types an app keeps in private Spaces are named by its space types.
  // Say so on the record, because nothing public will ever show them in use.
  for (const space of groups.space) {
    for (const record of groups.record) {
      if (space.collections.includes(record.nsid) && !record.space) record.space = space.nsid
    }
  }

  return {
    namespace: found.root,
    publisher: { did: who.did, handle: who.handle ?? null, handleVerified: who.handleVerified },
    profile: await readProfile(who, net),
    records: groups.record,
    spaces: groups.space,
    queries: groups.query,
    procedures: groups.procedure,
    subscriptions: groups.subscription,
    permissionSets: groups['permission-set'],
    definitions: other.sort(),
    unverified: unverified.sort(),
  }
}
