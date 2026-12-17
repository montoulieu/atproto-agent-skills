// A small SQLite database per app.
//
// On atproto an app's data lives in people's repositories, spread across many
// servers. To show or search it, an app needs its own copy to query. A hosted
// app runs an indexing service for that. An agent can do the same job locally:
// each app gets one database file that mirrors the record collections it cares
// about, plus room for tables of its own and a cache.
//
// Every database has three tables the tool maintains:
//   records  one row per mirrored record: uri, did, collection, rkey, cid, value (JSON), synced_at
//   mirrors  which account/collection pairs are mirrored, and when they were last refreshed
//   cache    key, value (JSON), expires_at
// Anything else in the file belongs to the app.
//
// A mirror is a copy, not the authority. Before acting on something where
// permission or freshness matters, read the record again from its server.

import { mkdir, chmod, open, rm, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { defaultStateDir } from './store.mjs'
import { xrpcQuery, XrpcError } from './xrpc.mjs'
import { describeIdentity } from './identity.mjs'
import { isNsid } from './syntax.mjs'
import { AtagentError } from './errors.mjs'

const APP_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
const PAGE_SIZE = 100
const MAX_PAGES = 5000
// A mirror is for a collection that fits comfortably on this machine. An
// app's whole catalogue is not one, and fetching it would run for a long time
// with nothing to show.
export const DEFAULT_MAX_RECORDS = 20000

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS records (
    uri        TEXT PRIMARY KEY,
    did        TEXT NOT NULL,
    collection TEXT NOT NULL,
    rkey       TEXT NOT NULL,
    cid        TEXT NOT NULL,
    value      TEXT NOT NULL,
    synced_at  TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS records_by_collection ON records (collection, did);
  CREATE TABLE IF NOT EXISTS mirrors (
    did        TEXT NOT NULL,
    collection TEXT NOT NULL,
    handle     TEXT,
    pds        TEXT NOT NULL,
    records    INTEGER NOT NULL DEFAULT 0,
    synced_at  TEXT,
    PRIMARY KEY (did, collection)
  );
  CREATE TABLE IF NOT EXISTS cache (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    expires_at INTEGER
  );
`

const appsDir = (env) => join(defaultStateDir(env), 'apps')

function checkName(app) {
  if (typeof app !== 'string' || !APP_NAME.test(app)) {
    throw new AtagentError('InvalidAppName', `Not a usable app name: ${JSON.stringify(app)}`, 'Use lowercase letters, digits, "-" and "_", starting with a letter or digit.')
  }
}

export function appDbPath(app, { env }) {
  checkName(app)
  return join(appsDir(env), `${app}.db`)
}

async function exists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

// Opens an app's database. It can never attach another database file, so a
// query here cannot reach the sign-in grants or another app's data.
async function openDb(app, { env }, { readOnly = false } = {}) {
  const path = appDbPath(app, { env })
  if (!(await exists(path))) {
    throw new AtagentError('NoSuchApp', `There is no database for "${app}".`, `Make one: atagent db create ${app}`)
  }
  const db = new DatabaseSync(path, { readOnly, limits: { attach: 0 } })
  try {
    assertCannotAttach(db)
  } catch (err) {
    db.close()
    throw err
  }
  db.exec('PRAGMA busy_timeout = 5000')
  return db
}

// Older Node versions ignore the option that forbids attaching other database
// files. Check that it took effect instead of trusting the version number.
export function assertCannotAttach(db) {
  try {
    db.exec("ATTACH ':memory:' AS atagent_probe")
  } catch {
    return
  }
  db.exec('DETACH atagent_probe')
  throw new AtagentError(
    'NodeTooOld',
    'This version of Node cannot stop a query from opening other database files, so app databases are turned off.',
    'Use a newer Node. Every other atagent command still works.',
  )
}

async function withDb(app, ctx, options, fn) {
  const db = await openDb(app, ctx, options)
  try {
    return await fn(db)
  } finally {
    db.close()
  }
}

const plain = (rows) => rows.map((row) => ({ ...row }))

export async function createAppDb(app, { env }) {
  const path = appDbPath(app, { env })
  const stateDir = defaultStateDir(env)
  await mkdir(stateDir, { recursive: true, mode: 0o700 })
  await chmod(stateDir, 0o700)
  await mkdir(appsDir(env), { recursive: true, mode: 0o700 })
  await chmod(appsDir(env), 0o700)
  const created = !(await exists(path))
  await (await open(path, 'a', 0o600)).close()
  await chmod(path, 0o600)
  const db = new DatabaseSync(path)
  try {
    db.exec(SCHEMA)
  } finally {
    db.close()
  }
  return { app, path, created }
}

export async function listAppDbs(ctx) {
  let names
  try {
    names = (await readdir(appsDir(ctx.env))).filter((n) => n.endsWith('.db')).map((n) => n.slice(0, -3)).sort()
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
  const out = []
  for (const app of names) {
    const mirrors = await withDb(app, ctx, { readOnly: true }, (db) =>
      plain(db.prepare('SELECT did, handle, collection, records, synced_at AS syncedAt FROM mirrors ORDER BY collection, did').all()),
    )
    out.push({ app, path: appDbPath(app, ctx), mirrors })
  }
  return out
}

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

const GONE = ['RepoTakendown', 'RepoSuspended', 'RepoDeactivated']

// Mirror one account's collection into the app's database, or refresh it.
// Everything is fetched first and applied in one transaction, so a failure
// part-way leaves the previous copy as it was.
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

// Keeps an app's records table up to date one change at a time, for a
// stream of changes (atagent watch --into). The database stays open until
// close(). A create or update replaces the row; a delete removes it.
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

// Read-only SQL. Record fields are reached with SQLite's JSON operators,
// for example: SELECT value ->> '$.title' FROM records
export async function queryAppDb(app, sql, params, ctx) {
  return withDb(app, ctx, { readOnly: true }, (db) => {
    try {
      const statement = db.prepare(sql)
      // SQLite compiles the first statement and ignores the rest. Say so.
      const whole = (text) => text.trim().replace(/;\s*$/, '').trim()
      if (whole(statement.sourceSQL) !== whole(sql)) {
        throw new AtagentError('OneStatement', 'A query is one statement. Only the first would have run, and the rest would have been dropped without a word.', 'Run each statement on its own.')
      }
      return plain(statement.all(...(params ?? [])))
    } catch (err) {
      if (err instanceof AtagentError) throw err
      if (/readonly|read-only/i.test(err.message)) {
        throw new AtagentError('ReadOnlyQuery', 'Queries cannot change the database.', `To change the app's own tables use: atagent db exec ${app} "<sql>"`)
      }
      throw new AtagentError('SqlError', err.message)
    }
  })
}

// SQL that may write: for the app's own tables.
export async function execAppDb(app, sql, ctx) {
  return withDb(app, ctx, {}, (db) => {
    const total = () => Number(db.prepare('SELECT total_changes() AS n').get().n)
    const before = total()
    try {
      db.exec(sql)
    } catch (err) {
      throw new AtagentError('SqlError', err.message)
    }
    return { app, changes: total() - before }
  })
}

export async function cacheSet(app, key, value, { ttlMs } = {}, ctx) {
  const expiresAt = ttlMs === undefined || ttlMs === null ? null : Date.now() + ttlMs
  return withDb(app, ctx, {}, (db) => {
    db.prepare(
      'INSERT INTO cache (key, value, expires_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at',
    ).run(key, JSON.stringify(value), expiresAt)
    return { key, expiresAt: expiresAt === null ? null : new Date(expiresAt).toISOString() }
  })
}

export async function cacheGet(app, key, ctx) {
  return withDb(app, ctx, {}, (db) => {
    const row = db.prepare('SELECT value, expires_at FROM cache WHERE key = ?').get(key)
    if (!row) return undefined
    if (row.expires_at !== null && Number(row.expires_at) <= Date.now()) {
      db.prepare('DELETE FROM cache WHERE key = ?').run(key)
      return undefined
    }
    return JSON.parse(row.value)
  })
}

export async function cacheDel(app, key, ctx) {
  return withDb(app, ctx, {}, (db) => {
    db.prepare('DELETE FROM cache WHERE key = ?').run(key)
    return { key, deleted: true }
  })
}

export async function dropAppDb(app, ctx) {
  const path = appDbPath(app, ctx)
  if (!(await exists(path))) throw new AtagentError('NoSuchApp', `There is no database for "${app}".`)
  for (const suffix of ['', '-journal', '-wal', '-shm']) await rm(path + suffix, { force: true })
  return { app, dropped: true }
}

const jsonOrText = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

// The `atagent db ...` commands.
export async function command(args, flags, { env, net, actor, parseDuration, UsageError }) {
  const ctx = { env, net }
  if (flags.max !== undefined) {
    const max = Number(flags.max)
    if (!Number.isInteger(max) || max < 1) throw new UsageError('--max takes a whole number of records.')
    ctx.maxRecords = max
  }
  const [sub, app, ...rest] = args
  const usage = (text) => new UsageError(`Usage: atagent db ${text}`)

  switch (sub) {
    case 'create':
      if (!app) throw usage('create <app>')
      return createAppDb(app, ctx)
    case 'list':
      return listAppDbs(ctx)
    case 'path': {
      if (!app) throw usage('path <app>')
      await openDb(app, ctx, { readOnly: true }).then((db) => db.close())
      return appDbPath(app, ctx)
    }
    case 'sync': {
      if (!app) throw usage('sync <app> [<handle|did> <collection>]')
      if (rest.length === 0) return syncAll(app, ctx)
      if (rest.length !== 2) throw usage('sync <app> <handle|did> <collection>')
      const who = await actor(rest[0])
      return syncCollection(app, { did: who.did, handle: who.handleVerified ? who.handle : null, pds: who.pds, collection: rest[1] }, ctx)
    }
    case 'query': {
      if (!app || !rest[0]) throw usage('query <app> "<select ...>" [parameter ...]')
      return queryAppDb(app, rest[0], rest.slice(1).map(jsonOrText), ctx)
    }
    case 'exec': {
      if (!app || !rest[0]) throw usage('exec <app> "<sql>"')
      return execAppDb(app, rest[0], ctx)
    }
    case 'cache': {
      const [action, key, value] = rest
      if (!app || !key) throw usage('cache <app> get|set|del <key> [value] [--ttl 1h]')
      if (action === 'get') return { key, value: (await cacheGet(app, key, ctx)) ?? null }
      if (action === 'del') return cacheDel(app, key, ctx)
      if (action === 'set') {
        if (value === undefined) throw usage('cache <app> set <key> <value> [--ttl 1h]')
        let ttlMs
        if (flags.ttl) {
          ttlMs = parseDuration(flags.ttl)
          if (ttlMs === null) throw new UsageError(`--ttl takes a span like 30m, 12h or 7d: ${flags.ttl}`)
        }
        return cacheSet(app, key, jsonOrText(value), { ttlMs }, ctx)
      }
      throw usage('cache <app> get|set|del <key> [value] [--ttl 1h]')
    }
    case 'drop': {
      if (!app) throw usage('drop <app> --confirm')
      if (!flags.confirm) {
        throw new AtagentError('ConfirmNeeded', `Dropping "${app}" deletes its database file, including any tables the app made.`, 'Mirrored records can be synced again; the app\'s own tables cannot. Pass --confirm to go ahead.')
      }
      return dropAppDb(app, ctx)
    }
    default:
      throw usage('create|list|path|sync|query|exec|cache|drop ...')
  }
}
