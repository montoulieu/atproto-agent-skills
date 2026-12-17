// Existing apps: find one, see what it publishes, and see whether anyone uses
// it. An app on atproto describes itself on the network: the domain behind its
// record type names says (in DNS) which account publishes its schemas, and
// that account's repository holds them, along with an optional profile.
//
// What is checked and what is not:
//   - schemas are only listed when the DNS authority for their name points at
//     the account they were read from;
//   - descriptions and the profile are the publisher's own words;
//   - app listings from a directory are passed on unchecked, as leads.

import { isDid, isNsid } from './syntax.mjs'
import { describeIdentity } from './identity.mjs'
import { resolveLexicon, nsidAuthorityDomain } from './lexicon.mjs'
import { xrpcQuery, getRecord, isRecordNotFound } from './xrpc.mjs'
import { AtagentError } from './errors.mjs'

const SCHEMA_COLLECTION = 'com.atproto.lexicon.schema'
const PROFILE_COLLECTION = 'community.lexicon.app.profile'
const PAGE_SIZE = 100
const MAX_SCHEMA_PAGES = 30
const USE_LIMIT = 500
const DESCRIPTION_MAX = 200
// The schema search ranks by wording, not by use, so the record type most
// people use can come back well down the list. Take as many names as it
// gives and put them in order of use here.
const FIND_CANDIDATES = 20
// Shared definitions and permission sets are not something to save to or
// call, so they are not leads. "atagent app" shows them.
const LEAD_ORDER = { record: 0, space: 1, query: 2, procedure: 2, subscription: 2 }

const NAME = /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/

function oneLine(text, max = DESCRIPTION_MAX) {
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

// How many accounts hold at least one record of this type, as the relay sees
// it. Counts up to one page; "more" says the real number is higher.
export async function collectionUse(collection, net) {
  if (!isNsid(collection)) throw new AtagentError('InvalidNsid', `Not a record type name (NSID): ${collection}`)
  const res = await xrpcQuery(net.relayUrl, 'com.atproto.sync.listReposByCollection', { collection, limit: USE_LIMIT }, net)
  const dids = (res?.repos ?? []).map((r) => r?.did).filter(isDid)
  return { collection, accounts: dids.length, more: Boolean(res?.cursor) && dids.length >= USE_LIMIT, sample: dids.slice(0, 5) }
}

async function searchSchemaNames(query, net) {
  const res = await net.fetch(`${net.schemaSearchUrl}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'search_lexicons', arguments: { query, mode: 'semantic', limit: FIND_CANDIDATES } },
    }),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const raw = await res.text()
  // The answer may come as plain JSON or as one server-sent event.
  const json = JSON.parse(raw.trimStart().startsWith('{') ? raw : (raw.match(/^data: (.*)$/m)?.[1] ?? '{}'))
  if (json.error) throw new Error(json.error.message ?? 'search failed')
  const text = (json.result?.content ?? []).map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n')
  // Only names are taken from the answer. Everything else in it is prose
  // written by someone else and is dropped here.
  const names = [...text.matchAll(/`([A-Za-z0-9.-]+)`/g)].map((m) => m[1]).filter(isNsid)
  return [...new Set(names)]
}

async function searchAppListings(query, net) {
  const url = new URL('/api/apps', net.appsDirectoryUrl)
  url.searchParams.set('q', query)
  const res = await net.fetch(url.toString())
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const json = await res.json()
  const https = (value) => (typeof value === 'string' && /^https:\/\//.test(value) ? value : undefined)
  return (Array.isArray(json?.apps) ? json.apps : []).slice(0, 10).map((app) => ({
    name: oneLine(app?.name, 80),
    description: oneLine(app?.description),
    website: https(app?.setupUrl),
    mcp: https(app?.mcpUrl),
    listing: typeof app?.uri === 'string' && app.uri.startsWith('at://') ? app.uri : undefined,
  }))
}

// Leads for "is there already an app or record type for this?". Two
// directories are asked. Record type names are then re-read from the network,
// so what comes back about them is the publisher's schema, not the directory's
// description of it.
export async function findApps(query, net) {
  const words = String(query ?? '').replace(/\s+/g, ' ').trim()
  if (words.length < 2 || words.length > 256) {
    throw new AtagentError('InvalidQuery', 'Give 2 to 256 characters to search for.', 'Describe the job in a few words, for example: atagent find "board games I own"')
  }

  const unavailable = []
  const attempt = async (source, fn) => {
    try {
      return await fn()
    } catch (err) {
      unavailable.push({ source, error: oneLine(err?.message, 120) ?? 'failed' })
      return []
    }
  }
  const [names, apps] = await Promise.all([
    attempt(net.schemaSearchUrl, () => searchSchemaNames(words, net)),
    attempt(net.appsDirectoryUrl, () => searchAppListings(words, net)),
  ])

  const handles = new Map()
  const handleOf = (did) => {
    if (!handles.has(did)) {
      handles.set(
        did,
        describeIdentity(did, net).then((who) => (who.handleVerified ? who.handle : null)).catch(() => null),
      )
    }
    return handles.get(did)
  }

  const candidates = names.slice(0, FIND_CANDIDATES)
  const resolved = await Promise.all(
    candidates.map(async (nsid) => {
      try {
        const { publisher, schema } = await resolveLexicon(nsid, net)
        const main = schema.defs?.main
        const entry = { nsid, type: main?.type ?? 'definitions' }
        const description = oneLine(main?.description ?? schema.description)
        if (description) entry.description = description
        entry.publisher = { did: publisher, handle: await handleOf(publisher) }
        if (main?.type === 'space') entry.collections = (Array.isArray(main.collections) ? main.collections : []).filter(isNsid)
        if (main?.type === 'record') {
          try {
            const use = await collectionUse(nsid, net)
            entry.accounts = use.accounts
            entry.more = use.more
          } catch {
            // The count is a nicety; the record type is still real without it.
          }
        }
        return entry
      } catch {
        return { nsid, missing: true }
      }
    }),
  )

  // A record type kept in a Space is private, so nobody holds one in public.
  // Say where it lives, and drop a zero that would read as "unused".
  for (const space of resolved) {
    if (space.type !== 'space') continue
    for (const record of resolved) {
      if (record.type !== 'record' || !space.collections.includes(record.nsid)) continue
      record.space = space.nsid
      if (!record.accounts) {
        delete record.accounts
        delete record.more
      }
    }
  }

  const leads = resolved
    .filter((r) => !r.missing && r.type in LEAD_ORDER)
    .sort((a, b) => LEAD_ORDER[a.type] - LEAD_ORDER[b.type] || (b.accounts ?? -1) - (a.accounts ?? -1))

  return {
    query: words,
    recordTypes: leads,
    apps,
    unconfirmed: resolved.filter((r) => r.missing).map((r) => r.nsid),
    unavailable,
  }
}
