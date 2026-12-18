// Tests Jetstream watch resumability, reconnection, and stream errors:
// --resume cursor persistence and mismatch checks, single reconnect on
// dropped sockets, CursorTooOld, StreamFailed, StreamError, and info notes.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { POST, streamNet, message, commit, home, atagent, params } from './support/watch-fixture.mjs'

test('--resume saves where a run stopped, and the next run goes on from there without repeating it', async () => {
  const dir = await home()
  const net = streamNet([
    { open: true, frames: [commit(10), commit(11)] },
    // The server replays from the cursor, inclusive.
    { open: true, frames: [commit(11), commit(12), commit(13)] },
  ])
  const first = await atagent(['watch', '--collection', POST, '--max', '2', '--resume', 'posts'], { net, dir })
  assert.equal(first.code, 0, first.stderr)
  assert.match(first.stderr, /saved as "posts": --resume posts goes on from here/)
  const second = await atagent(['watch', '--collection', POST, '--max', '2', '--resume', 'posts'], { net, dir })
  assert.equal(params(net.sockets[1]).get('cursor'), '11')
  assert.deepEqual(second.lines.map((l) => l.seq), [12, 13])
})

test('a name saved by one watch is refused for another', async () => {
  const dir = await home()
  const net = streamNet([{ open: true, frames: [commit(1)] }])
  await atagent(['watch', '--max', '1', '--resume', 'mine'], { net, dir })
  const other = await atagent(['watch', 'space', 'at:space/did:plc:alice/com.example.lists.list/groceries', '--resume', 'mine'], { net, dir })
  assert.equal(other.code, 1)
  assert.equal(other.error.error, 'ResumeMismatch')
})

test('a dropped connection is opened again once, from the last event seen, and nothing is printed twice', async () => {
  const net = streamNet([
    { open: true, frames: [commit(20), commit(21)], end: 'drop' },
    { open: true, frames: [commit(21), commit(22)] },
  ])
  const res = await atagent(['watch', '--max', '3'], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.lines.map((l) => l.seq), [20, 21, 22])
  assert.equal(params(net.sockets[1]).get('cursor'), '21')
  assert.match(res.stderr, /connection dropped; opening it again once, from seq 21/)
})

test('a second drop ends the run, with the cursor to go on from', async () => {
  const net = streamNet([
    { open: true, frames: [commit(30)], end: 'drop' },
    { open: true, frames: [commit(31)], end: 'drop' },
  ])
  const res = await atagent(['watch', '--max', '10'], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.lines.map((l) => l.seq), [30, 31])
  assert.match(res.stderr, /stopped: the connection dropped a second time; to go on from here: --since 32/)
})

test('a cursor the server no longer keeps is a clear error', async () => {
  const net = streamNet([{ open: false }], {
    http: {
      'https://jetstream.us-east.bsky.network/xrpc/network.bsky.jetstream.subscribeEvents?kinds=commit&cursor=5': Response.json({ error: 'CursorTooOld', message: 'cursor 5 is below the retention floor 9000' }, { status: 400 }),
    },
  })
  const res = await atagent(['watch', '--since', '5'], { net })
  assert.equal(res.code, 1)
  assert.equal(res.error.error, 'CursorTooOld')
  assert.match(res.error.message, /36 hours/)
  assert.match(res.error.hint, /--since 24h/)
})

test('a stream that will not open, for no reason the server gives, is StreamFailed', async () => {
  const res = await atagent(['watch'], { net: streamNet([{ open: false }]) })
  assert.equal(res.error.error, 'StreamFailed')
})

test('an error frame ends the run as an error, after the note that says how far it got', async () => {
  const net = streamNet([{ open: true, frames: [commit(40), { $type: 'error', error: 'ConsumerTooSlow', message: 'too slow' }] }])
  const res = await atagent(['watch', '--max', '5'], { net })
  assert.equal(res.code, 1)
  assert.equal(res.lines.length, 1)
  assert.equal(res.error.error, 'StreamError')
  assert.match(res.stderr, /note: 1 event; stopped: the server ended the stream; to go on from here: --since 41/)
})

test('an old start that the server moved up is said in a note', async () => {
  const net = streamNet([{ open: true, frames: [message({ $type: 'network.bsky.jetstream.subscribeEvents#info', name: 'OutdatedCursor', message: 'resumed from 9000' }), commit(9000)] }])
  const res = await atagent(['watch', '--since', '3d', '--max', '1'], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.match(res.stderr, /keeps about 36 hours/)
  assert.match(res.stderr, /anything before that is missed/)
})
