// Network Jetstream watching (`atagent watch`) with optional app database
// mirroring and resumable cursor tracking.

import { TIME_CURSOR_FLOOR, follow, micros } from '../../jetstream.mjs'
import { recordWriter } from '../../appdb.mjs'
import { USAGE } from './help.mjs'
import { bounds, savedPosition, line, hostOf, startFrom, filtersFrom } from './cursors.mjs'

const GONE = ['takendown', 'suspended', 'deactivated', 'deleted']

/** Follow public network events over Jetstream for a bounded run. */
export async function watchNetwork(flags, ctx) {
  const { UsageError, stderr } = ctx
  for (const name of ['every', 'as']) {
    if (flags[name] !== undefined) throw new UsageError(`--${name} is for "atagent watch space".\n${USAGE}`)
  }
  const { max, forMs, forText } = bounds(flags, UsageError)
  const host = hostOf(flags.host, UsageError)
  const filters = await filtersFrom(flags, ctx)
  const { saved, table } = await savedPosition(flags, ctx, 'network')
  const startedMs = Date.now()

  let cursor
  let lastSeq = null
  if (flags.since !== undefined) {
    ;({ cursor, lastSeq = null } = startFrom(flags.since, startedMs, ctx))
    if (saved) stderr(`note: --since is given, so this starts there and not where "${flags.resume}" stopped.\n`)
  } else if (saved) {
    const at = saved.position
    if (at.host === host && Number.isSafeInteger(at.seq)) {
      cursor = at.seq
      lastSeq = at.seq
    } else {
      cursor = micros(at.time) ?? at.timeUs
      if (at.host !== host) stderr(`note: "${flags.resume}" was saved on ${at.host}; going on from the time it stopped, so an event or two may come again.\n`)
    }
  }
  if (!filters.dids.length && !filters.collections.length) stderr('note: no --collection or --did, so this sees every change on the network.\n')

  const into = flags.into !== undefined ? await recordWriter(flags.into, { env: ctx.env }) : null
  let applied = 0
  let result
  try {
    result = await follow({
      net: ctx.net,
      host,
      filters,
      cursor,
      lastSeq,
      max,
      deadline: startedMs + forMs,
      onNote: (text) => stderr(`note: ${text}\n`),
      onEvent: (event) => {
        ctx.stdout(line(event))
        if (!into) return
        if (event.kind === 'commit') {
          if (event.operation === 'delete') into.remove(event.uri)
          else into.put({ uri: event.uri, did: event.did, collection: event.collection, rkey: event.rkey, cid: event.cid, value: event.record })
          applied++
        } else if (event.kind === 'account' && !event.active && GONE.includes(event.status)) {
          applied += into.removeAccount(event.did)
        }
      },
    })
  } finally {
    into?.close()
  }

  // Where the next run starts: the last event seen; with none, where this
  // one started, so nothing in between is missed.
  let position
  if (result.lastSeq !== null) position = { host, seq: result.lastSeq, time: result.lastTime ?? saved?.position.time ?? null }
  else if (cursor !== undefined) position = cursor >= TIME_CURSOR_FLOOR ? { host, timeUs: cursor } : { host, seq: cursor - 1 }
  else position = { host, timeUs: startedMs * 1000 }
  if (table) table.put(flags.resume, 'network', position)

  const why = {
    max: `reached --max ${max}`,
    time: `reached --for ${forText}`,
    dropped: 'the connection dropped a second time',
    'reopen-failed': 'the connection dropped and could not be opened again',
    error: result.error?.code === 'StreamError' ? 'the server ended the stream' : `an error: ${result.error?.message}`,
  }[result.reason]
  const next = position.seq !== undefined && position.host === host ? `--since ${position.seq + 1}` : `--since ${position.timeUs ?? micros(position.time)}`
  const goOn = table ? `saved as "${flags.resume}": --resume ${flags.resume} goes on from here` : `to go on from here: ${next}`
  const into_ = into ? `; ${applied} applied to ${flags.into}` : ''
  stderr(`note: ${result.count} event${result.count === 1 ? '' : 's'}${into_}; stopped: ${why}; ${goOn}.\n`)
  if (result.reason === 'error') throw result.error
  return 0
}
