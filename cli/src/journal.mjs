// The write log: one row per write this tool made, so a person can ask
// "what did you write on my account?" and any single record write can be undone.
//
// An entry: { id, at, op, as, uri, cid, prev, undoes?, ...detail }
//   op      create | update | delete | space | call
//   outcome 'unknown' when the connection failed and nobody knows whether
//           the change happened; absent when it did
//   as      the DID that acted
//   cid     the version written (null for a delete)
//   prev    { cid, value } of what was there before (null for a create)
//   undoes  the id of the entry this write reversed
//   detail  anything else worth keeping, such as the method of a raw call

import { newTid } from './tid.mjs'

const CORE = ['id', 'at', 'op', 'as', 'uri', 'cid', 'prev', 'undoes']

export function appendEntry(store, entry, now = new Date()) {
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
