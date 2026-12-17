// The write log: one row per write this tool made, so a person can ask
// "what did you write on my account?" and any single record write can be undone.
//
// An entry: { id, at, op, as, uri, cid, prev, undoes?, ...detail }
//   op      create | update | delete | space | call
//   outcome 'unknown' when the connection failed and nobody knows whether
//           the change happened; absent when it did
//   as      the DID that acted
//   cid     the version written (null for a delete)
//   prev    { cid, value } of what was there before (null for a create).
//           The value is kept only for the undo window. After that, or
//           when the person asks ("atagent log forget"), it is dropped:
//           { cid, value: null, dropped: 'expired' | 'forgotten' }.
//   undoes  the id of the entry this write reversed
//   detail  anything else worth keeping, such as the method of a raw call

import { newTid } from './tid.mjs'

const CORE = ['id', 'at', 'op', 'as', 'uri', 'cid', 'prev', 'undoes']

// How long the value a write replaced is kept, so the write can be undone.
// A record in a private Space should not stay readable on disk for good.
export const UNDO_WINDOW_MS = 14 * 24 * 60 * 60 * 1000

// What "atagent log" shows in place of a value from a Space.
export const PRIVATE_VALUE = '(private: atagent log --values)'

// Only an update or a delete keeps a record's old value. A change to a Space
// keeps what it needs to name the reversing command, which is not a record.
const HOLDS_VALUE = "op IN ('update', 'delete') AND prev IS NOT NULL AND json_extract(prev, '$.value') IS NOT NULL"

function valueFilter({ id, before }) {
  const where = [HOLDS_VALUE]
  const args = []
  if (id !== undefined) where.push('id = ?'), args.push(id)
  if (before !== undefined) where.push('at < ?'), args.push(before.toISOString())
  return { where: where.join(' AND '), args }
}

// The entries that still hold an old value: one entry, or those before a moment.
export function heldValues(store, { id, before } = {}) {
  const { where, args } = valueFilter({ id, before })
  return store.db.prepare(`SELECT id FROM writes WHERE ${where} ORDER BY seq`).all(...args).map((row) => row.id)
}

// Drop the old values of one entry, or of every entry before a moment. The
// entries stay, with both versions' cids, so "what did you write?" still has
// an answer; only undo is no longer possible. Returns the ids changed.
export function dropValues(store, { id, before, reason }) {
  const { where, args } = valueFilter({ id, before })
  return store.db
    .prepare(`UPDATE writes SET prev = json_object('cid', json_extract(prev, '$.cid'), 'value', NULL, 'dropped', ?) WHERE ${where} RETURNING id`)
    .all(reason, ...args)
    .map((row) => row.id)
}

// Past the undo window an old value is of no use, so it goes.
export function dropExpiredValues(store, now = new Date()) {
  return dropValues(store, { before: new Date(now.getTime() - UNDO_WINDOW_MS), reason: 'expired' })
}

// The log as "atagent log" prints it: a value from a Space is replaced by a
// marker unless `values` is set. Its cid stays, so versions can be compared.
export function shownEntries(entries, { values = false } = {}) {
  if (values) return entries
  return entries.map((entry) => {
    const fromSpace = String(entry.uri ?? '').startsWith('at:space/')
    if (!fromSpace || entry.op === 'space' || entry.prev?.value === undefined || entry.prev.value === null) return entry
    return { ...entry, prev: { ...entry.prev, value: PRIVATE_VALUE } }
  })
}

export function appendEntry(store, entry, now = new Date()) {
  dropExpiredValues(store, now)
  const full = { id: newTid(), at: now.toISOString(), ...entry }
  const detail = Object.fromEntries(Object.entries(full).filter(([key]) => !CORE.includes(key)))
  store.db
    .prepare('INSERT INTO writes (id, at, op, actor, uri, cid, prev, undoes, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(
      full.id,
      full.at,
      full.op,
      full.as ?? '', // a raw call to a named server is made by no account
      full.uri ?? null,
      full.cid ?? null,
      full.prev ? JSON.stringify(full.prev) : null,
      full.undoes ?? null,
      Object.keys(detail).length ? JSON.stringify(detail) : null,
    )
  return full
}

function fromRow(row) {
  const entry = { id: row.id, at: row.at, op: row.op, as: row.actor || null }
  if (row.op !== 'call') {
    entry.uri = row.uri
    entry.cid = row.cid
    entry.prev = row.prev ? JSON.parse(row.prev) : null
  }
  if (row.undoes) entry.undoes = row.undoes
  return { ...entry, ...(row.detail ? JSON.parse(row.detail) : {}) }
}

// How many changes one account has made through this tool since a moment.
export function countSince(store, as, since) {
  return Number(store.db.prepare('SELECT count(*) AS n FROM writes WHERE actor = ? AND at >= ?').get(as, since.toISOString()).n)
}

export function readEntries(store, { as, since, id } = {}) {
  const where = []
  const args = []
  if (as) where.push('actor = ?'), args.push(as)
  if (since) where.push('at >= ?'), args.push(since.toISOString())
  if (id) where.push('id = ?'), args.push(id)
  const sql = `SELECT * FROM writes ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY seq`
  return store.db.prepare(sql).all(...args).map(fromRow)
}

// What it takes to reverse one logged write. `expectCid` is the version the
// record must still be at; if someone changed it since, the undo must not run.
export function undoPlan(entry) {
  if (entry.op === 'create') return { op: 'delete', uri: entry.uri, expectCid: entry.cid }
  if (entry.op === 'update') return { op: 'update', uri: entry.uri, record: entry.prev.value, expectCid: entry.cid }
  if (entry.op === 'delete') return { op: 'create', uri: entry.uri, record: entry.prev.value }
  throw new Error(`Cannot undo a log entry of kind "${entry.op}".`)
}
