// Private state: one SQLite database holding sign-in grants and the write log.
//
// The directory is owner-only (0700) and the database file is owner-only
// (0600); both are re-locked on every open. It lives outside any workspace or
// repository. SQLite is Node's built-in module, so there is nothing to install,
// and its locking lets several `atagent` processes share the file safely.

import { mkdir, chmod, open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { dropExpiredValues } from './journal.mjs'
import { ENCRYPTED_GROUPS, encryptValue, decryptValue, isEncryptedEnvelope, osKeychain, generateMasterKey } from './secrets.mjs'
import { AtagentError } from './errors.mjs'

/** Resolve the default state directory from `ATAGENT_HOME`, `XDG_STATE_HOME`, or `~/.local/state/atagent`. */
export function defaultStateDir(env = process.env) {
  if (env.ATAGENT_HOME) return env.ATAGENT_HOME
  const base = env.XDG_STATE_HOME || join(homedir(), '.local', 'state')
  return join(base, 'atagent')
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS kv (
    grp        TEXT NOT NULL,
    key        TEXT NOT NULL,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (grp, key)
  );
  CREATE TABLE IF NOT EXISTS writes (
    seq     INTEGER PRIMARY KEY AUTOINCREMENT,
    id      TEXT NOT NULL UNIQUE,
    at      TEXT NOT NULL,
    op      TEXT NOT NULL,
    actor   TEXT NOT NULL,
    uri     TEXT,
    cid     TEXT,
    prev    TEXT,
    undoes  TEXT,
    detail  TEXT
  );
  CREATE INDEX IF NOT EXISTS writes_actor_at ON writes (actor, at);
  CREATE TABLE IF NOT EXISTS locks (
    name    TEXT PRIMARY KEY,
    owner   TEXT NOT NULL,
    expires INTEGER NOT NULL
  );
`

// A lock left by a process that died is taken over after this long. It has
// to outlast the slowest thing done while holding one: a token refresh, which
// the OAuth library gives up on after 30 seconds. Any shorter and a second
// process could start its own refresh while the first is still waiting.
const LOCK_TTL_MS = 90_000
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function initDatabase(dir, now) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700)
  const path = join(dir, 'atagent.db')
  // Create the file owner-only before SQLite touches it, so it is never
  // readable by anyone else, even for a moment.
  await (await open(path, 'a', 0o600)).close()
  await chmod(path, 0o600)

  const db = new DatabaseSync(path)
  db.exec('PRAGMA busy_timeout = 5000')
  // A value dropped from the log is overwritten in the file, not left behind
  // in free space where anyone reading the file could find it.
  db.exec('PRAGMA secure_delete = ON')
  db.exec(SCHEMA)
  // Old values past the undo window go every time the log is opened.
  dropExpiredValues({ db }, now ?? new Date())
  return { path, db }
}

function createKeyLoader({ dir, path, keychain, env, onNote }) {
  const mode = String(env.ATAGENT_KEYCHAIN ?? '').toLowerCase()
  const required = mode === 'required'
  const adapter = mode === 'off' || keychain === false ? null : keychain === 'os' ? osKeychain(dir) : keychain
  let masterKey
  let keychainFailed = false
  let warnedFallback = false

  function warnFallback(err) {
    if (warnedFallback) return
    warnedFallback = true
    onNote?.(`note: OS keychain unavailable (${err?.message ?? 'no keychain'}); sign-in grants are stored unencrypted in ${path} (mode 0600).\n`)
  }

  return function loadKey({ create }) {
    if (!adapter) return null
    if (masterKey) return masterKey
    if (keychainFailed && !required) return null
    try {
      let key = adapter.get()
      if (!key && create) {
        key = generateMasterKey()
        adapter.set(key)
      }
      if (key) masterKey = key
      return key
    } catch (err) {
      keychainFailed = true
      if (required) {
        throw new AtagentError(
          'KeychainUnavailable',
          `OS keychain is required (ATAGENT_KEYCHAIN=required) but could not be accessed: ${err?.message ?? err}`,
          'Unlock the OS keychain, install secret-tool (Linux), or unset ATAGENT_KEYCHAIN=required.',
        )
      }
      warnFallback(err)
      return null
    }
  }
}

// Run `fn` while holding a named lock that other `atagent` processes respect.
// Refresh tokens are single-use: two processes refreshing the same sign-in
// at once would lose it, so the refresh happens under this lock. A lock
// whose holder died is taken over once it expires.
async function withDbLock(db, name, fn) {
  const owner = randomUUID()
  for (;;) {
    const taken = db
      .prepare(
        'INSERT INTO locks (name, owner, expires) VALUES (?, ?, ?) ' +
          'ON CONFLICT (name) DO UPDATE SET owner = excluded.owner, expires = excluded.expires ' +
          'WHERE locks.expires < ?',
      )
      .run(name, owner, Date.now() + LOCK_TTL_MS, Date.now())
    if (taken.changes > 0) break
    await sleep(25 + Math.random() * 25)
  }
  try {
    return await fn()
  } finally {
    db.prepare('DELETE FROM locks WHERE name = ? AND owner = ?').run(name, owner)
  }
}

/** Open or initialize the owner-only SQLite state store with optional keychain encryption and process locks. */
export async function openStore(dir = defaultStateDir(), { now, keychain = false, env = {}, onNote } = {}) {
  const { path, db } = await initDatabase(dir, now)
  const loadKey = createKeyLoader({ dir, path, keychain, env, onNote })

  const get = db.prepare('SELECT value FROM kv WHERE grp = ? AND key = ?')
  const put = db.prepare(
    'INSERT INTO kv (grp, key, value, updated_at) VALUES (?, ?, ?, ?) ' +
      'ON CONFLICT (grp, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
  )
  const del = db.prepare('DELETE FROM kv WHERE grp = ? AND key = ?')
  const list = db.prepare('SELECT key FROM kv WHERE grp = ? ORDER BY key')

  return {
    dir,
    path,
    db,
    read(group, key) {
      const row = get.get(group, key)
      if (!row) return undefined
      const parsed = JSON.parse(row.value)
      if (isEncryptedEnvelope(parsed)) {
        const k = loadKey({ create: false })
        return decryptValue(parsed, k, `${group}:${key}`)
      }
      return parsed
    },
    write(group, key, value) {
      let stored = value
      if (ENCRYPTED_GROUPS.has(group)) {
        const k = loadKey({ create: true })
        if (k) stored = encryptValue(value, k, `${group}:${key}`)
      }
      put.run(group, key, JSON.stringify(stored), new Date().toISOString())
    },
    sessionEncrypted(did) {
      const row = get.get('sessions', did)
      if (!row) return false
      return isEncryptedEnvelope(JSON.parse(row.value))
    },
    remove(group, key) {
      del.run(group, key)
    },
    keys(group) {
      return list.all(group).map((row) => row.key)
    },
    withLock(name, fn) {
      return withDbLock(db, name, fn)
    },
    close() {
      db.close()
    },
  }
}
