// Polling watch for a Space (`atagent watch space <space>`), verifying each
// member's changes and falling back to full snapshot diffs on repo gaps.

import { isSpaceUri, parseSpaceUri, formatSpaceUri } from '../../aturi.mjs'
import { openSpace } from '../../spaces.mjs'
import { isXrpc } from '../../spaces/policy.mjs'
import { USAGE } from './help.mjs'
import { span, bounds, savedPosition, line } from './cursors.mjs'

const MIN_EVERY_MS = 2_000
// A Space credential says when it runs out (ten minutes by default, an hour at
// most). A fresh one is fetched a little before that; one that does not say is
// replaced every few minutes.
const REFRESH_MARGIN_MS = 60_000
const FALLBACK_REFRESH_MS = 5 * 60_000

/** When to fetch a fresh credential for a reader opened at `openedAt`. */
export function refreshAt(reader, openedAt) {
  const exp = reader.credentialExpiresAt
  if (!Number.isFinite(exp) || exp <= openedAt) return openedAt + FALLBACK_REFRESH_MS
  return exp - Math.min(REFRESH_MARGIN_MS, (exp - openedAt) / 5)
}

async function reopen(state) {
  const { where, session, ctx, nowMs } = state
  state.reader = await openSpace({ space: where.space, session, net: ctx.net, suggestMine: false })
  state.openedAt = nowMs()
  state.refreshAt = refreshAt(state.reader, state.openedAt)
}

// A credential that ran out anyway (a clock out of step, a server with its own
// idea of the lifetime) is replaced once, and the look made again.
async function withFreshCredential(state, read) {
  try {
    return await read()
  } catch (err) {
    if (!isXrpc(err, 'JwtExpired')) throw err
    await reopen(state)
    return read()
  }
}

/** Format a verified Space record change into a stdout event object. */
function spaceLine(where, did, change, time) {
  const operation = change.cid ? (change.prev ? 'update' : 'create') : 'delete'
  const out = { space: where.space, time, did, kind: 'commit', operation, collection: change.collection, rkey: change.rkey, uri: formatSpaceUri({ ...where, author: did, collection: change.collection, rkey: change.rkey }) }
  if (change.cid) Object.assign(out, { cid: change.cid, record: change.value })
  if (change.rev) out.rev = change.rev
  return out
}

/** Compute the record changes between a previously seen writer head and a full verified snapshot. */
function difference(head, snap) {
  const out = []
  const now = new Map(snap.records.map((r) => [`${r.collection}/${r.rkey}`, r]))
  for (const [path, r] of now) {
    const before = head.cids[path] ?? null
    if (before !== r.cid) out.push({ collection: r.collection, rkey: r.rkey, cid: r.cid, prev: before, value: r.value, rev: snap.head.rev })
  }
  for (const [path, cid] of Object.entries(head.cids)) {
    if (now.has(path)) continue
    const at = path.lastIndexOf('/')
    out.push({ collection: path.slice(0, at), rkey: path.slice(at + 1), cid: null, prev: cid, rev: snap.head.rev })
  }
  return out
}

function parseSpaceOptions(address, flags, UsageError) {
  if (!address || !isSpaceUri(address)) throw new UsageError(`${USAGE}\nA Space address looks like at:space/<owner DID>/<type>/<key>.`)
  const where = parseSpaceUri(address)
  if (where.author) throw new UsageError(`${USAGE}\nGive the Space, not a record in it: ${where.space}`)
  for (const name of ['collection', 'did', 'kinds', 'since', 'into', 'host']) {
    if (flags[name] !== undefined) throw new UsageError(`--${name} is for watching the network, not a Space.\n${USAGE}`)
  }
  const { max, forMs, forText } = bounds(flags, UsageError)
  const every = flags.every === undefined ? 10_000 : span(flags.every)
  if (!every || every < MIN_EVERY_MS || every > forMs) throw new UsageError(`--every takes a span from 2s up to --for (${forText}), not: ${flags.every}`)
  return { where, max, forMs, forText, every }
}

async function readWriterChanges(reader, did, head, quiet, note) {
  if (!head) {
    const snap = await reader.snapshot(did)
    return { next: snap.head, changes: quiet ? [] : snap.records.map((r) => ({ collection: r.collection, rkey: r.rkey, cid: r.cid, prev: null, value: r.value, rev: snap.head.rev })) }
  }
  try {
    const { head: next, changes } = await reader.changesSince(did, head)
    return { next, changes }
  } catch (err) {
    if (err?.code !== 'SpaceRepoGap') throw err
    note(`${err.message} Reading their records in full instead.`)
    const snap = await reader.snapshot(did)
    return { next: snap.head, changes: difference(head, snap) }
  }
}

// One look: which members changed something, and what. `quiet` only notes
// where everyone is (the first look of a fresh watch).
async function pollSpace(state, quiet) {
  const { where, heads, max, nowMs, note, ctx } = state
  if (nowMs() >= state.refreshAt) await reopen(state)
  let states
  try {
    states = await withFreshCredential(state, () => state.reader.writerStates())
  } catch (err) {
    note(`could not ask ${where.space} who changed something: ${err.message}`)
    return
  }
  const time = ctx.now().toISOString()
  // A member removed long ago may no longer be listed at all; they count
  // as removed too.
  const listed = new Set(states.map((s) => s.did))
  for (const did of heads.keys()) if (!listed.has(did)) states.push({ did, removed: true })
  for (const writer of states) {
    if (state.count >= max) return
    const head = heads.get(writer.did)
    if (writer.removed) {
      if (!head) continue
      heads.delete(writer.did)
      if (!quiet) {
        ctx.stdout(line({ space: where.space, time, did: writer.did, kind: 'writer', operation: 'removed' }))
        state.count++
      }
      continue
    }
    if (head && writer.rev && head.rev === writer.rev) continue
    let next
    let changes
    try {
      ;({ next, changes } = await withFreshCredential(state, () => readWriterChanges(state.reader, writer.did, head, quiet, note)))
    } catch (err) {
      note(`could not read what ${writer.did} changed: ${err.message}`)
      continue
    }
    // Changes that do not all fit leave this member's place where it was,
    // so a resumed run prints them (some for a second time).
    const fits = changes.slice(0, max - state.count)
    for (const change of fits) ctx.stdout(line(spaceLine(where, writer.did, change, time)))
    state.count += fits.length
    if (fits.length === changes.length) heads.set(writer.did, next)
  }
}

/** Poll a Space for verified member record changes and removals for a bounded run. */
export async function watchSpace(address, flags, ctx) {
  const { UsageError, stderr } = ctx
  const { where, max, forMs, forText, every } = parseSpaceOptions(address, flags, UsageError)
  const { saved, table } = await savedPosition(flags, ctx, where.space)

  const session = await ctx.spaceSession(where.space)
  const nowMs = () => ctx.now().getTime()
  const sleep = ctx.io?.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const state = {
    where,
    session,
    reader: await openSpace({ space: where.space, session, net: ctx.net, suggestMine: false }),
    openedAt: nowMs(),
    refreshAt: 0,
    heads: new Map(Object.entries(saved?.position.writers ?? {})),
    count: 0,
    max,
    nowMs,
    note: (text) => stderr(`note: ${text}\n`),
    ctx,
  }

  state.refreshAt = refreshAt(state.reader, state.openedAt)
  const deadline = nowMs() + forMs
  await pollSpace(state, !saved)
  let reason = 'time'
  for (;;) {
    if (state.count >= max) {
      reason = 'max'
      break
    }
    const remaining = deadline - nowMs()
    if (remaining <= 0) break
    await sleep(Math.min(every, remaining))
    await pollSpace(state, false)
  }

  if (table) table.put(flags.resume, where.space, { writers: Object.fromEntries(state.heads) })
  const why = reason === 'max' ? `reached --max ${max}` : `reached --for ${forText}`
  const goOn = table ? `saved as "${flags.resume}": --resume ${flags.resume} goes on from here` : 'to go on from here next time, watch with --resume NAME'
  stderr(`note: ${state.count} change${state.count === 1 ? '' : 's'} in ${where.space}; stopped: ${why}; ${goOn}.\n`)
  return 0
}
