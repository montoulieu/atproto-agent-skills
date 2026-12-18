// App database naming, paths, schema initialization, attach-restriction
// security checks, connection helpers, and database lifecycle (create/list/drop).

import { mkdir, chmod, open, rm, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { defaultStateDir } from '../store.mjs'
import { AtagentError } from '../errors.mjs'

const APP_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/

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

async function exists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/**
 * Resolves the filesystem path for an app's SQLite database after validating its name.
 *
 * @param {string} app App database name.
 * @param {{ env?: Record<string, string> }} ctx Environment context.
 * @returns {string} Absolute path to `<stateDir>/apps/<app>.db`.
 */
export function appDbPath(app, { env }) {
  checkName(app)
  return join(appsDir(env), `${app}.db`)
}

/**
 * Verifies that a SQLite handle cannot ATTACH other database files.
 * Older Node versions ignore `limits: { attach: 0 }`, so this probes at runtime.
 *
 * @param {DatabaseSync} db Open SQLite database handle.
 */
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

/**
 * Opens an existing app database with `ATTACH` disabled and a 5s busy timeout.
 *
 * @param {string} app App database name.
 * @param {{ env?: Record<string, string> }} ctx Environment context.
 * @param {{ readOnly?: boolean }} [options] SQLite open options.
 * @returns {Promise<DatabaseSync>} Open SQLite database handle.
 */
export async function openDb(app, { env }, { readOnly = false } = {}) {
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

/**
 * Runs a callback with an open app database and guarantees the handle is closed.
 *
 * @template T
 * @param {string} app App database name.
 * @param {{ env?: Record<string, string> }} ctx Environment context.
 * @param {{ readOnly?: boolean }} options SQLite open options.
 * @param {(db: DatabaseSync) => T | Promise<T>} fn Callback receiving the open handle.
 * @returns {Promise<T>} Return value of `fn`.
 */
export async function withDb(app, ctx, options, fn) {
  const db = await openDb(app, ctx, options)
  try {
    return await fn(db)
  } finally {
    db.close()
  }
}

/**
 * Copies SQLite null-prototype row objects into plain JS objects.
 *
 * @param {object[]} rows Rows returned by `StatementSync.all()`.
 * @returns {object[]} Plain object copies.
 */
export const plain = (rows) => rows.map((row) => ({ ...row }))

/**
 * Creates an owner-only (`0600`) app SQLite database with the base schema if absent.
 *
 * @param {string} app App database name.
 * @param {{ env?: Record<string, string> }} ctx Environment context.
 * @returns {Promise<{ app: string, path: string, created: boolean }>} Database info and creation flag.
 */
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

/**
 * Lists all app databases in the state directory along with their configured mirrors.
 *
 * @param {{ env?: Record<string, string> }} ctx Environment context.
 * @returns {Promise<Array<{ app: string, path: string, mirrors: object[] }>>} Sorted database summaries.
 */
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

/**
 * Deletes an app database file and any SQLite journal/WAL/SHM sidecars.
 *
 * @param {string} app App database name.
 * @param {{ env?: Record<string, string> }} ctx Environment context.
 * @returns {Promise<{ app: string, dropped: boolean }>} Confirmation payload.
 */
export async function dropAppDb(app, ctx) {
  const path = appDbPath(app, ctx)
  if (!(await exists(path))) throw new AtagentError('NoSuchApp', `There is no database for "${app}".`)
  for (const suffix of ['', '-journal', '-wal', '-shm']) await rm(path + suffix, { force: true })
  return { app, dropped: true }
}
