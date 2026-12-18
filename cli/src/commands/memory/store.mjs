// SQLite and FTS5 storage backend for `atagent memory` (`memory.db`).
//
// Keeps one owner-only database file in the tool's state folder with
// `secure_delete` enabled, optional FTS5 full-text indexing, CRUD operations,
// filtered listing, and ranked search.

import { mkdir, chmod, open } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { defaultStateDir } from '../../store.mjs'
import { newTid } from '../../tid.mjs'
import { DEFAULT_LIMIT } from './help.mjs'

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS memory (
    seq        INTEGER PRIMARY KEY,
    id         TEXT NOT NULL UNIQUE,
    kind       TEXT NOT NULL,
    about      TEXT,
    tags       TEXT NOT NULL DEFAULT '[]',
    text       TEXT NOT NULL,
    for_did    TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    source     TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS memory_by_about ON memory (about COLLATE NOCASE);
  CREATE INDEX IF NOT EXISTS memory_by_updated ON memory (updated_at);
`

// porter matches the forms of a word ("reply" finds "replies"); unicode61
// under it folds case and accents.
const TOKENIZER = 'porter unicode61 remove_diacritics 2'
const FTS = `CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(text, about, tags, tokenize = '${TOKENIZER}')`

/**
 * Resolve the path to the local memory SQLite database for an environment.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export const memoryPath = (env) => join(defaultStateDir(env), 'memory.db')

/**
 * Extract normalized lowercase alphanumeric tokens from search text so no
 * input character is interpreted as an FTS operator.
 *
 * @param {unknown} text
 * @returns {string[]}
 */
export const wordsOf = (text) =>
  String(text ?? '').toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}_]+/gu) ?? []

const fromRow = (row) => ({
  id: row.id,
  kind: row.kind,
  about: row.about ?? null,
  tags: JSON.parse(row.tags),
  text: row.text,
  for: row.for_did ?? null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  source: row.source,
})

function filters({ kind, about, forDid, since }) {
  const where = []
  const args = []
  if (kind) where.push('m.kind = ?'), args.push(kind)
  if (about) where.push('m.about = ? COLLATE NOCASE'), args.push(about)
  if (forDid) where.push('m.for_did = ?'), args.push(forDid)
  if (since) where.push('m.updated_at >= ?'), args.push(since.toISOString())
  return { where, args }
}

function runTx(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const out = fn()
    db.exec('COMMIT')
    return out
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

function indexRow(db, full, seq, item) {
  if (full) db.prepare('INSERT INTO memory_fts (rowid, text, about, tags) VALUES (?, ?, ?, ?)').run(seq, item.text, item.about ?? '', item.tags.join(' '))
}

function unindexRow(db, full, seq) {
  if (full) db.prepare('DELETE FROM memory_fts WHERE rowid = ?').run(seq)
}

async function ensureMemoryDb(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700)
  const path = join(dir, 'memory.db')
  await (await open(path, 'a', 0o600)).close()
  await chmod(path, 0o600)
  const db = new DatabaseSync(path)
  db.exec('PRAGMA busy_timeout = 5000')
  // A forgotten item is overwritten in the file, not only unlinked.
  db.exec('PRAGMA secure_delete = ON')
  db.exec(SCHEMA)
  return { path, db }
}

function initFtsIndex(db, fts) {
  if (!fts) return false
  try {
    // An index made with another tokenizer is made again; the items are
    // indexed below, as for a store kept while search was off.
    const made = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'memory_fts'").get()
    if (made && !made.sql.includes(TOKENIZER)) db.exec('DROP TABLE memory_fts')
    db.exec(FTS)
  } catch {
    return false
  }
  // Items kept while search was off are indexed now.
  const kept = Number(db.prepare('SELECT count(*) AS n FROM memory').get().n)
  const indexed = Number(db.prepare('SELECT count(*) AS n FROM memory_fts').get().n)
  if (kept !== indexed) {
    runTx(db, () => {
      db.exec('DELETE FROM memory_fts')
      for (const row of db.prepare('SELECT * FROM memory').all()) indexRow(db, true, row.seq, fromRow(row))
    })
  }
  return true
}

// Items with any of the words, best match first.
function searchMemory(db, full, { words, kind, about, forDid, limit = DEFAULT_LIMIT }) {
  const terms = [...new Set(wordsOf(words))]
  if (!terms.length) return []
  const { where, args } = filters({ kind, about, forDid })
  if (full) {
    const match = terms.map((t) => `"${t}"*`).join(' OR ')
    const clause = ['memory_fts MATCH ?', ...where].join(' AND ')
    return db
      .prepare(`SELECT m.* FROM memory_fts JOIN memory m ON m.seq = memory_fts.rowid WHERE ${clause} ORDER BY bm25(memory_fts), m.updated_at DESC LIMIT ?`)
      .all(match, ...args, limit)
      .map(fromRow)
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const scored = []
  for (const row of db.prepare(`SELECT m.* FROM memory m ${clause}`).all(...args)) {
    const item = fromRow(row)
    const have = wordsOf([item.text, item.about ?? '', ...item.tags].join(' '))
    const score = terms.filter((t) => have.some((w) => w.startsWith(t))).length
    if (score) scored.push({ item, score })
  }
  scored.sort((a, b) => b.score - a.score || (a.item.updatedAt < b.item.updatedAt ? 1 : -1))
  return scored.slice(0, limit).map((s) => s.item)
}

function buildMemoryStore(db, path, full) {
  const rowOf = (id) => db.prepare('SELECT * FROM memory WHERE id = ?').get(id)

  return {
    path,
    fts: full,
    add(item, now, { id } = {}) {
      const stamp = now.toISOString()
      const kept = { id: id ?? newTid(now.getTime()), kind: item.kind, about: item.about ?? null, tags: item.tags ?? [], text: item.text, for: item.for ?? null, createdAt: item.createdAt ?? stamp, updatedAt: item.updatedAt ?? item.createdAt ?? stamp, source: item.source }
      runTx(db, () => {
        const { lastInsertRowid } = db
          .prepare('INSERT INTO memory (id, kind, about, tags, text, for_did, created_at, updated_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(kept.id, kept.kind, kept.about, JSON.stringify(kept.tags), kept.text, kept.for, kept.createdAt, kept.updatedAt, kept.source)
        indexRow(db, full, Number(lastInsertRowid), kept)
      })
      return kept
    },
    get(id) {
      const row = rowOf(id)
      return row ? fromRow(row) : null
    },
    has(id) {
      return Boolean(rowOf(id))
    },
    // The same thing said again: same kind, topic, account and text.
    duplicate({ kind, about, for: forDid, text }) {
      return Boolean(
        db.prepare("SELECT 1 FROM memory WHERE kind = ? AND coalesce(about, '') = ? COLLATE NOCASE AND coalesce(for_did, '') = ? AND text = ?").get(kind, about ?? '', forDid ?? '', text),
      )
    },
    update(id, changes, now) {
      const row = rowOf(id)
      if (!row) return null
      const before = fromRow(row)
      const after = { ...before, ...changes, updatedAt: now.toISOString() }
      runTx(db, () => {
        db.prepare('UPDATE memory SET kind = ?, about = ?, tags = ?, text = ?, updated_at = ? WHERE seq = ?').run(after.kind, after.about, JSON.stringify(after.tags), after.text, after.updatedAt, row.seq)
        unindexRow(db, full, row.seq)
        indexRow(db, full, row.seq, after)
      })
      return { before, after }
    },
    forget(ids) {
      runTx(db, () => {
        for (const id of ids) {
          const row = rowOf(id)
          if (!row) continue
          db.prepare('DELETE FROM memory WHERE seq = ?').run(row.seq)
          unindexRow(db, full, row.seq)
        }
      })
      // Merge the index so the forgotten words leave it as well.
      if (full && ids.length) db.exec("INSERT INTO memory_fts (memory_fts) VALUES ('optimize')")
    },
    list({ kind, about, forDid, since, limit = DEFAULT_LIMIT } = {}) {
      const { where, args } = filters({ kind, about, forDid, since })
      const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
      const total = Number(db.prepare(`SELECT count(*) AS n FROM memory m ${clause}`).get(...args).n)
      const items = db.prepare(`SELECT m.* FROM memory m ${clause} ORDER BY m.updated_at DESC, m.seq DESC LIMIT ?`).all(...args, limit).map(fromRow)
      return { items, total }
    },
    all() {
      return db.prepare('SELECT * FROM memory ORDER BY seq').all().map(fromRow)
    },
    search(query) {
      return searchMemory(db, full, query)
    },
    close() {
      db.close()
    },
  }
}

/**
 * Open (and initialize if needed) the owner-only memory SQLite store in a
 * state directory. Pass `fts: false` to disable FTS5 full-text indexing.
 *
 * @param {{ dir: string, fts?: boolean }} options
 */
export async function openMemory({ dir, fts = true }) {
  const { path, db } = await ensureMemoryDb(dir)
  const full = initFtsIndex(db, fts)
  return buildMemoryStore(db, path, full)
}
