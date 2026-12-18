// App and record-type discovery: relay adoption counts (`collectionUse`),
// schema/app directory search, and publisher-verified search (`findApps`).
//
// Directory results are treated as leads: candidate NSIDs are re-read from
// their publishers over the network so returned metadata comes from the
// publisher's own Lexicon schema rather than directory prose.

import { isDid, isNsid } from '../syntax.mjs'
import { describeIdentity } from '../identity.mjs'
import { resolveLexicon } from '../lexicon.mjs'
import { xrpcQuery } from '../xrpc.mjs'
import { AtagentError } from '../errors.mjs'
import { oneLine } from './publisher.mjs'

const USE_LIMIT = 500
// The schema search ranks by wording, not by use, so the record type most
// people use can come back well down the list. Take as many names as it
// gives and put them in order of use here.
const FIND_CANDIDATES = 20
// Shared definitions and permission sets are not something to save to or
// call, so they are not leads. "atagent app" shows them.
const LEAD_ORDER = { record: 0, space: 1, query: 2, procedure: 2, subscription: 2 }

/**
 * Count how many accounts hold at least one record of a collection, as seen by
 * the relay (up to one page; `more` indicates the real count is higher).
 *
 * @param {string} collection Record type NSID.
 * @param {object} net Network adapter with `relayUrl` and `fetch`.
 * @returns {Promise<{ collection: string, accounts: number, more: boolean, sample: string[] }>}
 */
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

/**
 * Search both the schema directory and the app directory for leads matching a
 * plain-language query. Candidate record type names are re-read from their
 * network publishers and ranked by type and observed adoption.
 *
 * @param {string} query Search words (2 to 256 characters after normalization).
 * @param {object} net Network adapter with directory URLs, relay URL, and `fetch`.
 * @returns {Promise<{ query: string, recordTypes: object[], apps: object[], unconfirmed: string[], unavailable: object[] }>}
 */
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
