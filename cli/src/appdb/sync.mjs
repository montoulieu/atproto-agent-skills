// Collection mirroring (`syncCollection`, `syncAll`) and streaming record
// updates (`recordWriter`) for local app SQLite databases.

import { xrpcQuery, XrpcError } from '../xrpc.mjs'
import { describeIdentity } from '../identity.mjs'
import { isNsid } from '../syntax.mjs'
import { AtagentError } from '../errors.mjs'
import { openDb, withDb, plain } from './open.mjs'

const PAGE_SIZE = 100
const MAX_PAGES = 5000
const GONE = ['RepoTakendown', 'RepoSuspended', 'RepoDeactivated']

/**
 * Default upper bound on records fetched during a single collection mirror.
 * A mirror is for a collection that fits comfortably on this machine; an app's
 * whole catalogue is not one, and fetching it would run for a long time with
 * nothing to show.
 */
export const DEFAULT_MAX_RECORDS = 20000

async function fetchCollection({ did, pds, collection }, net, maxRecords = DEFAULT_MAX_RECORDS) {
  const records = []
  let cursor
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await xrpcQuery(pds, 'com.atproto.repo.listRecords', { repo: did, collection, limit: PAGE_SIZE, cursor }, net)
    // Keep only records that really belong to this account and collection.
    const prefix = `at://${did}/${collection}/`
    for (const record of res?.records ?? []) {
      if (typeof record?.uri === 'string' && record.uri.startsWith(prefix) && record.cid) records.push(record)
    }
    if (records.length > maxRecords) {
      throw new AtagentError(
        'CollectionTooLarge',
        `${collection} for ${did} has more than ${maxRecords} records. Nothing was mirrored.`,
        `To look something up in an app's catalogue, use the app's own search: atagent app ${collection} lists its queries. To mirror this anyway, raise the limit with --max <records>.`,
      )
    }
    if (!res?.cursor || res.cursor === cursor || !(res.records ?? []).length) return records
    cursor = res.cursor
  }
  throw new AtagentError('CollectionTooLarge', `${collection} for ${did} has more than ${MAX_PAGES * PAGE_SIZE} records.`, 'This mirror is for small collections; a large one needs a streaming index.')
}

/**
 * Mirrors one account's collection into the app's database, or refreshes it.
 * All pages are fetched before opening a single transaction so a partial fetch
 * failure leaves the existing mirror untouched. If the account has been taken
 * down, suspended, or deactivated, its previously mirrored records are removed.
 *
 * @param {string} app App database name.
 * @param {{ did: string, handle?: string | null, pds: string, collection: string }} source Account and collection to mirror.
 * @param {{ env?: Record<string, string>, net: object, maxRecords?: number }} ctx Runtime context.
 * @returns {Promise<object>} Sync summary with record counts and timestamp.
 */
export async function syncCollection(app, { did, handle = null, pds, collection }, ctx) {
  if (!isNsid(collection)) throw new AtagentError('InvalidCollection', `Not a collection NSID: ${collection}`)
  await openDb(app, ctx).then((db) => db.close())
  const now = new Date().toISOString()
  let fetched
  try {
    fetched = await fetchCollection({ did, pds, collection }, ctx.net, ctx.maxRecords)
  } catch (err) {
    // An account that was taken down, suspended or deactivated is not to be
    // kept in copies either: its mirrored records go.
    if (!(err instanceof XrpcError) || !GONE.includes(err.error)) throw err
    const removed = await withDb(app, ctx, {}, (db) => {
      const n = Number(db.prepare('SELECT count(*) AS n FROM records WHERE did = ? AND collection = ?').get(did, collection).n)
      if (n === 0 && !db.prepare('SELECT 1 FROM mirrors WHERE did = ? AND collection = ?').get(did, collection)) return null
      db.prepare('DELETE FROM records WHERE did = ? AND collection = ?').run(did, collection)
      db.prepare('UPDATE mirrors SET records = 0, synced_at = ? WHERE did = ? AND collection = ?').run(now, did, collection)
      return n
    })
    if (removed === null) throw err
    return { app, did, handle, collection, records: 0, added: 0, changed: 0, unchanged: 0, removed, status: err.error, note: 'The account is no longer available on its server, so its mirrored records were removed from this database.', syncedAt: now }
  }

  return withDb(app, ctx, {}, (db) => {
    const counts = { added: 0, changed: 0, unchanged: 0, removed: 0 }
    const existing = new Map(db.prepare('SELECT uri, cid FROM records WHERE did = ? AND collection = ?').all(did, collection).map((r) => [r.uri, r.cid]))
    const upsert = db.prepare(
      'INSERT INTO records (uri, did, collection, rkey, cid, value, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT (uri) DO UPDATE SET cid = excluded.cid, value = excluded.value, synced_at = excluded.synced_at',
    )
    const remove = db.prepare('DELETE FROM records WHERE uri = ?')

    db.exec('BEGIN IMMEDIATE')
    try {
      const seen = new Set()
      for (const record of fetched) {
        seen.add(record.uri)
        const before = existing.get(record.uri)
        if (before === record.cid) {
          counts.unchanged++
          continue
        }
        counts[before === undefined ? 'added' : 'changed']++
        const rkey = record.uri.slice(`at://${did}/${collection}/`.length)
        upsert.run(record.uri, did, collection, rkey, record.cid, JSON.stringify(record.value ?? null), now)
      }
      for (const uri of existing.keys()) {
        if (seen.has(uri)) continue
        remove.run(uri)
        counts.removed++
      }
      db.prepare(
        'INSERT INTO mirrors (did, collection, handle, pds, records, synced_at) VALUES (?, ?, ?, ?, ?, ?) ' +
          'ON CONFLICT (did, collection) DO UPDATE SET handle = excluded.handle, pds = excluded.pds, records = excluded.records, synced_at = excluded.synced_at',
      ).run(did, collection, handle, pds, seen.size, now)
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
    return { app, did, handle, collection, records: fetched.length, ...counts, syncedAt: now }
  })
}

/**
 * Opens a long-lived writer for applying incremental record changes from a live
 * stream (`atagent watch --into`). Keeps the database open until `close()`.
 *
 * @param {string} app App database name.
 * @param {{ env?: Record<string, string> }} ctx Environment context.
 * @returns {Promise<{ put: Function, remove: Function, removeAccount: Function, close: Function }>} Streaming record writer.
 */
export async function recordWriter(app, ctx) {
  const db = await openDb(app, ctx)
  const upsert = db.prepare(
    'INSERT INTO records (uri, did, collection, rkey, cid, value, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT (uri) DO UPDATE SET cid = excluded.cid, value = excluded.value, synced_at = excluded.synced_at',
  )
  const remove = db.prepare('DELETE FROM records WHERE uri = ?')
  const removeAccount = db.prepare('DELETE FROM records WHERE did = ?')
  return {
    put({ uri, did, collection, rkey, cid, value }) {
      if (!isNsid(collection)) throw new AtagentError('InvalidCollection', `Not a collection NSID: ${collection}`)
      upsert.run(uri, did, collection, rkey, cid, JSON.stringify(value ?? null), new Date().toISOString())
    },
    remove(uri) {
      return Number(remove.run(uri).changes)
    },
    // An account that was taken down, suspended, deactivated or deleted is not
    // kept in copies either.
    removeAccount(did) {
      return Number(removeAccount.run(did).changes)
    },
    close() {
      db.close()
    },
  }
}

/**
 * Refreshes every `(did, collection)` mirror currently recorded in an app database,
 * resolving each DID afresh rather than trusting the previously stored PDS URL.
 *
 * @param {string} app App database name.
 * @param {{ env?: Record<string, string>, net: object, maxRecords?: number }} ctx Runtime context.
 * @returns {Promise<object[]>} Sync summaries for each mirrored collection.
 */
export async function syncAll(app, ctx) {
  const mirrors = await withDb(app, ctx, { readOnly: true }, (db) => plain(db.prepare('SELECT did, handle, pds, collection FROM mirrors').all()))
  const results = []
  for (const mirror of mirrors) {
    // The account is looked up afresh: it may have moved, and an address kept
    // in a file is not something to fetch from on its own say-so.
    const who = await describeIdentity(mirror.did, ctx.net)
    if (!who.pds) throw new AtagentError('NoServer', `${who.did} has no server (PDS) in its DID document.`)
    results.push(await syncCollection(app, { did: who.did, handle: who.handleVerified ? who.handle : mirror.handle, pds: who.pds, collection: mirror.collection }, ctx))
  }
  return results
}
