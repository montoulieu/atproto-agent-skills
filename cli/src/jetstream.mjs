// Following new records on the network, through Jetstream (version 2).
//
// Jetstream reads the network's firehose and serves it as JSON over a
// WebSocket, filtered by record type, account and kind of event. Every event
// carries a sequence number (seq) on that server, and a stream can start from
// one, or from a time: the server keeps about 36 hours. Delivery is "at least
// once", so an event can come twice; seq tells them apart.
//
// A run here is always bounded: it stops after a number of events or a span
// of time, whichever comes first.

import { xrpcUrl } from './xrpc.mjs'
import { AtagentError } from './errors.mjs'

/** Named Jetstream v2 WebSocket endpoints (`us-east`, `us-west`). */
export const HOSTS = {
  'us-east': 'wss://jetstream.us-east.bsky.network',
  'us-west': 'wss://jetstream.us-west.bsky.network',
}
/** XRPC subscription NSID for Jetstream events. */
export const NSID = 'network.bsky.jetstream.subscribeEvents'
/** WebSocket subprotocol required by Jetstream v2 JSON streams. */
export const SUBPROTOCOL = 'xrpc.v1.json'
/** Minimum numeric cursor treated as a Unix microsecond timestamp rather than a `seq`. */
export const TIME_CURSOR_FLOOR = 1e15
/** Approximate retention window (in hours) for Jetstream event replay. */
export const KEPT_HOURS = 36

/** Build a Jetstream subscription WebSocket URL with optional filters and cursor. */
export function streamUrl(host, { collections = [], dids = [], kinds = [], cursor } = {}) {
  return xrpcUrl(host, NSID, {
    kinds: kinds.length ? kinds : undefined,
    collections: collections.length ? collections : undefined,
    dids: dids.length ? dids : undefined,
    cursor,
  })
}

/** Normalize a Jetstream event payload (`commit`, `identity`, or `account`) into a compact object, or `null`. */
export function eventLine(p) {
  const kind = String(p?.$type ?? '').split('#')[1]
  if (!Number.isSafeInteger(p?.seq) || typeof p.did !== 'string') return null
  const base = { seq: p.seq, time: p.time, did: p.did, kind }
  switch (kind) {
    case 'commit': {
      const line = { ...base, operation: p.operation, collection: p.collection, rkey: p.rkey, uri: `at://${p.did}/${p.collection}/${p.rkey}` }
      if (p.operation !== 'delete') Object.assign(line, { cid: p.cid, record: p.record })
      return line
    }
    case 'identity':
      return { ...base, ...(p.identity?.handle ? { handle: p.identity.handle } : {}) }
    case 'account':
      return { ...base, active: p.account?.active === true, ...(p.account?.status ? { status: p.account.status } : {}) }
    default:
      return null
  }
}

/** Convert an ISO-8601 timestamp string into Unix microseconds for cross-server cursors, or `null`. */
export function micros(iso) {
  const match = /^(.*T\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/.exec(String(iso ?? ''))
  if (!match) return null
  const seconds = Date.parse(`${match[1]}${match[3]}`)
  if (Number.isNaN(seconds)) return null
  return seconds * 1000 + Number((match[2] ?? '').padEnd(6, '0').slice(0, 6))
}

// Read one connection until it closes, the time runs out, or onFrame says
// enough. Resolves with why it ended; never rejects.
function readSocket(socket, { remainingMs, onFrame }) {
  return new Promise((resolve) => {
    let opened = false
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        socket.close()
      } catch {}
      resolve({ opened, ...result })
    }
    const timer = setTimeout(() => finish({ reason: 'time' }), Math.max(0, remainingMs))
    socket.addEventListener('open', () => {
      opened = true
    })
    socket.addEventListener('message', (event) => {
      if (settled) return
      try {
        if (onFrame(event.data)) finish({ reason: 'max' })
      } catch (error) {
        finish({ reason: 'error', error })
      }
    })
    socket.addEventListener('close', (event) => finish({ reason: opened ? 'closed' : 'failed', code: event?.code }))
  })
}

// A stream that would not open says why only in answer to a plain request:
// the server checks the request before it upgrades it.
async function whyRefused(net, url, host, cursor) {
  const plain = url.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:')
  let res
  try {
    res = await net.fetch(plain)
  } catch (err) {
    if (err instanceof AtagentError) return err
    return new AtagentError('StreamFailed', `Could not open a stream from ${host}: ${err.message}`, 'This is a connection failure, not an answer. Try again; if it keeps failing, try --host us-west.')
  }
  let body
  try {
    body = await res.json()
  } catch {}
  if (body?.error === 'CursorTooOld') {
    return new AtagentError(
      'CursorTooOld',
      `${host} no longer keeps events from cursor ${cursor}: it keeps about ${KEPT_HOURS} hours. ${body.message ?? ''}`.trim(),
      `What happened in between cannot be read from this stream. Start from now (leave out --since), or from a time it still has (--since 24h); a saved --resume name is replaced by --since. To copy one account in full: atagent export <handle|did>.`,
    )
  }
  if (body?.error) {
    return new AtagentError('StreamRefused', `${host} refused the stream: ${body.error}${body.message ? `: ${body.message}` : ''}`, 'Check the flags against "atagent help watch". Nothing was read.')
  }
  return new AtagentError('StreamFailed', `Could not open a stream from ${host} (a plain request got HTTP ${res.status}).`, 'Try again; if it keeps failing, try --host us-west.')
}

/**
 * Stream bounded Jetstream events until `max` or `deadline`, skipping events at or below `lastSeq`
 * and reconnecting once if the connection drops.
 */
export async function follow({ net, host, filters, cursor, lastSeq = null, max, deadline, now = Date.now, onEvent, onNote = () => {} }) {
  const startedUs = now() * 1000
  let count = 0
  let lastTime = null
  let reconnects = 0
  let from = cursor
  const onFrame = (data) => {
    if (typeof data !== 'string') return false
    let frame
    try {
      frame = JSON.parse(data)
    } catch {
      return false
    }
    if (frame?.$type === 'error') {
      throw new AtagentError('StreamError', `${host} ended the stream: ${frame.error ?? 'error'}${frame.message ? `: ${frame.message}` : ''}`, 'What was printed before this is good. Start again from the cursor in the last note.')
    }
    const payload = frame?.$type === 'message' ? frame.payload : null
    if (!payload) return false
    if (String(payload.$type).endsWith('#info')) {
      const why = {
        OutdatedCursor: `the start asked for is older than ${host} keeps (about ${KEPT_HOURS} hours), so it started from the oldest event it has: anything before that is missed.`,
        FutureCursor: 'the cursor is ahead of this server (perhaps it came from another one), so it started from now.',
      }[payload.name]
      onNote(why ?? `${host} says: ${payload.name}${payload.message ? `: ${payload.message}` : ''}`)
      return false
    }
    const line = eventLine(payload)
    if (!line) return false
    if (lastSeq !== null && line.seq <= lastSeq) return false
    lastSeq = line.seq
    lastTime = payload.witnessedAt ?? payload.time ?? lastTime
    onEvent(line, payload)
    count++
    return count >= max
  }

  for (;;) {
    const remainingMs = deadline - now()
    if (remainingMs <= 0) return { count, reason: 'time', lastSeq, lastTime }
    const url = streamUrl(host, { ...filters, cursor: from })
    const socket = await net.openSocket(url, [SUBPROTOCOL])
    const result = await readSocket(socket, { remainingMs, onFrame })
    if (result.reason === 'error') return { count, reason: 'error', error: result.error, lastSeq, lastTime }
    if (result.reason === 'max' || result.reason === 'time') return { count, reason: result.reason, lastSeq, lastTime }
    if (result.reason === 'failed' && reconnects === 0) throw await whyRefused(net, url, host, from)
    if (reconnects >= 1) return { count, reason: result.reason === 'failed' ? 'reopen-failed' : 'dropped', lastSeq, lastTime }
    reconnects++
    // From the last event seen; with none yet, from the start of the run (or
    // the cursor it was given), so nothing in between is missed.
    from = lastSeq ?? cursor ?? startedUs
    onNote(`the connection dropped; opening it again once, from ${lastSeq !== null ? `seq ${lastSeq}` : 'where this run started'}.`)
  }
}
