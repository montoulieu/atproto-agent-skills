// Read-only SQL queries, write-capable SQL execution for app-owned tables,
// and TTL-aware JSON cache operations for local app SQLite databases.

import { AtagentError } from '../errors.mjs'
import { withDb, plain } from './open.mjs'

/**
 * Runs a single read-only SQL query against an app database. Record fields can
 * be queried with SQLite JSON operators (e.g. `SELECT value ->> '$.title' FROM records`).
 *
 * @param {string} app App database name.
 * @param {string} sql Single read-only SQL statement.
 * @param {any[] | undefined} params Positional bind parameters.
 * @param {{ env?: Record<string, string> }} ctx Environment context.
 * @returns {Promise<object[]>} Resulting rows as plain objects.
 */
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

/**
 * Executes write-capable SQL against an app database (intended for the app's own tables).
 *
 * @param {string} app App database name.
 * @param {string} sql One or more SQL statements to execute.
 * @param {{ env?: Record<string, string> }} ctx Environment context.
 * @returns {Promise<{ app: string, changes: number }>} Database name and row change count.
 */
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

/**
 * Stores a JSON-serializable value in the app database's cache table with an optional TTL.
 *
 * @param {string} app App database name.
 * @param {string} key Cache key.
 * @param {any} value JSON-serializable value to store.
 * @param {{ ttlMs?: number | null }} [options] Optional time-to-live in milliseconds.
 * @param {{ env?: Record<string, string> }} ctx Environment context.
 * @returns {Promise<{ key: string, expiresAt: string | null }>} Key and ISO expiry timestamp (or null).
 */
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

/**
 * Reads a value from the app database's cache table, deleting and returning `undefined` if expired.
 *
 * @param {string} app App database name.
 * @param {string} key Cache key.
 * @param {{ env?: Record<string, string> }} ctx Environment context.
 * @returns {Promise<any>} Cached JSON value, or `undefined` if missing or expired.
 */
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

/**
 * Removes a key from the app database's cache table.
 *
 * @param {string} app App database name.
 * @param {string} key Cache key.
 * @param {{ env?: Record<string, string> }} ctx Environment context.
 * @returns {Promise<{ key: string, deleted: boolean }>} Deletion confirmation.
 */
export async function cacheDel(app, key, ctx) {
  return withDb(app, ctx, {}, (db) => {
    db.prepare('DELETE FROM cache WHERE key = ?').run(key)
    return { key, deleted: true }
  })
}
