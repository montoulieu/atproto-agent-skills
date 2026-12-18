// Shared duration parsing, run bounds, cursor persistence, and network filter
// helpers for `atagent watch`.

import { describeIdentity } from '../../identity.mjs'
import { isDid, isNsid } from '../../syntax.mjs'
import { HOSTS, KEPT_HOURS, TIME_CURSOR_FLOOR } from '../../jetstream.mjs'

const MAX_EVENTS = 10_000
const MAX_FOR_MS = 3_600_000
const MAX_DIDS = 10_000
const MAX_COLLECTIONS = 100
const KINDS = ['commit', 'identity', 'account']
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
const PREFIX = /^[A-Za-z][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)*\.\*$/

/** Parse a duration string such as `30s`, `10m`, `2h`, or `1d` into milliseconds, or null. */
export function span(text) {
  const match = /^(\d+)\s*(s|m|h|d)$/.exec(String(text ?? '').trim())
  if (!match) return null
  return Number(match[1]) * { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2]]
}

/** Validate `--max` and `--for` flags into concrete event and time bounds. */
export function bounds(flags, UsageError) {
  let max = 100
  if (flags.max !== undefined) {
    max = Number(flags.max)
    if (!Number.isInteger(max) || max < 1 || max > MAX_EVENTS) throw new UsageError(`--max takes a whole number of events from 1 to ${MAX_EVENTS}, not: ${flags.max}`)
  }
  const forMs = flags.for === undefined ? 30_000 : span(flags.for)
  if (!forMs || forMs > MAX_FOR_MS) throw new UsageError(`--for takes a span from 1s to 1h, such as 30s or 10m, not: ${flags.for}`)
  return { max, forMs, forText: flags.for ?? '30s' }
}

/** Open the `watch_cursors` table in the state store for reading and saving resume positions. */
function cursors(store) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS watch_cursors (
    name       TEXT PRIMARY KEY,
    source     TEXT NOT NULL,
    position   TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`)
  return {
    get(name) {
      const row = store.db.prepare('SELECT source, position, updated_at FROM watch_cursors WHERE name = ?').get(name)
      return row ? { source: row.source, position: JSON.parse(row.position), updatedAt: row.updated_at } : null
    },
    put(name, source, position) {
      store.db
        .prepare('INSERT INTO watch_cursors (name, source, position, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET source = excluded.source, position = excluded.position, updated_at = excluded.updated_at')
        .run(name, source, JSON.stringify(position), new Date().toISOString())
    },
  }
}

/** Load and validate a saved `--resume` cursor for `source`, ensuring it matches the watch type. */
export async function savedPosition(flags, ctx, source) {
  if (flags.resume === undefined) return { saved: null }
  if (!NAME.test(flags.resume)) throw new ctx.UsageError(`--resume takes a short name (letters, digits, . _ -), not: ${flags.resume}`)
  const table = cursors(await ctx.getStore())
  const saved = table.get(flags.resume)
  if (saved && saved.source !== source) {
    const what = (s) => (s === 'network' ? 'the network' : s)
    throw new ctx.AtagentError('ResumeMismatch', `The name "${flags.resume}" was saved by a watch of ${what(saved.source)}, not of ${what(source)}.`, 'Give this watch a name of its own.')
  }
  return { saved, table }
}

/** Format a single event object as a newline-delimited JSON line. */
export const line = (value) => JSON.stringify(value) + '\n'

/** Resolve the `--host` flag into a Jetstream WebSocket origin. */
export function hostOf(flag, UsageError) {
  if (flag === undefined) return HOSTS['us-east']
  if (HOSTS[flag]) return HOSTS[flag]
  let url
  try {
    url = new URL(flag)
  } catch {}
  if (!url || !['wss:', 'ws:'].includes(url.protocol)) throw new UsageError(`--host takes us-east, us-west or a wss:// address, not: ${flag}`)
  return url.origin
}

/** Parse `--since` into a starting Jetstream cursor (seq or microseconds) and optional `lastSeq`. */
export function startFrom(text, nowMs, { UsageError, stderr }) {
  if (/^\d+$/.test(text)) {
    const n = Number(text)
    return n >= TIME_CURSOR_FLOOR ? { cursor: n } : { cursor: n, lastSeq: n - 1 }
  }
  const ms = span(text)
  if (ms !== null) {
    if (ms > KEPT_HOURS * 3_600_000) stderr(`note: Jetstream keeps about ${KEPT_HOURS} hours, so this starts from the oldest event it still has.\n`)
    return { cursor: (nowMs - ms) * 1000 }
  }
  const date = Date.parse(text)
  if (!Number.isNaN(date) && /\d{4}-\d\d-\d\d/.test(text)) return { cursor: date * 1000 }
  throw new UsageError(`--since takes a span (10m, 2h), a date, or a seq from an earlier note, not: ${text}`)
}

/** Parse and resolve `--kinds`, `--collection`, and `--did` flags into Jetstream filters. */
export async function filtersFrom(flags, ctx) {
  const { UsageError } = ctx
  const split = (values) => (values ?? []).flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean)
  const kinds = flags.kinds === undefined ? ['commit'] : [...new Set(split([flags.kinds]))]
  const unknown = kinds.find((k) => !KINDS.includes(k))
  if (unknown || kinds.length === 0) throw new UsageError(`--kinds takes ${KINDS.join(', ')}, separated by commas, not: ${flags.kinds}`)
  const collections = [...new Set(split(flags.collection))]
  const bad = collections.find((c) => !isNsid(c) && !PREFIX.test(c))
  if (bad) throw new UsageError(`--collection takes a record type (app.bsky.feed.post) or a prefix ending in .* (app.bsky.feed.*), not: ${bad}`)
  if (collections.length > MAX_COLLECTIONS) throw new UsageError(`--collection is given ${collections.length} times; the most is ${MAX_COLLECTIONS}.`)
  if (collections.length && !kinds.includes('commit')) throw new UsageError('--collection filters record changes, so --kinds must include commit.')
  const accounts = [...new Set(split(flags.did))]
  if (accounts.length > MAX_DIDS) throw new UsageError(`--did is given ${accounts.length} times; the most is ${MAX_DIDS}.`)
  const dids = []
  for (const who of accounts) {
    if (isDid(who)) {
      dids.push(who)
      continue
    }
    const found = await describeIdentity(who, ctx.net)
    ctx.noteUnconfirmed(who, found)
    dids.push(found.did)
  }
  return { kinds, collections, dids }
}
