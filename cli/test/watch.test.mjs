import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../src/main.mjs'
import { micros } from '../src/jetstream.mjs'
import { fakeNet, didDoc } from './helpers.mjs'

const EAST = 'wss://jetstream.us-east.bsky.network'
const ALICE = 'did:plc:alice'
const POST = 'app.bsky.feed.post'

// A stand-in WebSocket. Each one plays a script: whether it opens, the
// frames it sends, and whether it then drops or stays open until closed.
class FakeSocket extends EventTarget {
  constructor(url, protocols, script) {
    super()
    Object.assign(this, { url, protocols, closed: false })
    setTimeout(async () => {
      if (!script.open) {
        this.dispatchEvent(new Event('error'))
        return this.fire('close', 1006)
      }
      this.dispatchEvent(new Event('open'))
      for (const frame of script.frames ?? []) {
        await new Promise((resolve) => setImmediate(resolve))
        if (this.closed) return
        this.dispatchEvent(Object.assign(new Event('message'), { data: typeof frame === 'string' ? frame : JSON.stringify(frame) }))
      }
      await new Promise((resolve) => setImmediate(resolve))
      if (script.end === 'drop' && !this.closed) this.fire('close', 1006)
    }, 0)
  }
  fire(type, code) {
    this.dispatchEvent(Object.assign(new Event(type), { code }))
  }
  close() {
    if (this.closed) return
    this.closed = true
    setImmediate(() => this.fire('close', 1000))
  }
}

function streamNet(scripts, { http = {}, txt = {} } = {}) {
  const net = fakeNet({ http, txt })
  net.sockets = []
  net.openSocket = async (url, protocols) => {
    const socket = new FakeSocket(url, protocols, scripts.shift() ?? { open: true })
    net.sockets.push(socket)
    return socket
  }
  return net
}

const message = (payload) => ({ $type: 'message', payload })
const commit = (seq, extra = {}) =>
  message({
    $type: 'network.bsky.jetstream.subscribeEvents#commit',
    seq,
    did: ALICE,
    time: `2026-12-17T16:21:${String(seq % 60).padStart(2, '0')}.684608Z`,
    rev: '3kaaaaaaaaa2a',
    operation: 'create',
    collection: POST,
    rkey: `3k${seq}`,
    record: { $type: POST, text: `post ${seq}`, createdAt: '2026-12-17T16:21:49.000Z' },
    cid: `bafyrei${seq}`,
    ...extra,
  })

async function home() {
  return join(await mkdtemp(join(tmpdir(), 'atagent-watch-')), 'state')
}

async function atagent(args, { net, dir }) {
  const out = []
  const err = []
  const code = await run(args, { net, env: { ATAGENT_HOME: dir ?? (await home()) }, stdout: (s) => out.push(s), stderr: (s) => err.push(s) })
  const stdout = out.join('')
  const stderr = err.join('')
  const lines = args[0] === 'watch' ? stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  const error = stderr.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))[0]
  return { code, stdout, stderr, lines, error }
}

const params = (socket) => new URL(socket.url).searchParams

test('watch prints one compact line per event and stops at --max, with a note on how to go on', async () => {
  const net = streamNet([{ open: true, frames: [commit(101), commit(102), commit(103)] }])
  const res = await atagent(['watch', '--collection', POST, '--max', '2'], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(res.lines.length, 2)
  assert.deepEqual(res.lines[0], {
    seq: 101,
    time: '2026-12-17T16:21:41.684608Z',
    did: ALICE,
    kind: 'commit',
    operation: 'create',
    collection: POST,
    rkey: '3k101',
    uri: `at://${ALICE}/${POST}/3k101`,
    cid: 'bafyrei101',
    record: { $type: POST, text: 'post 101', createdAt: '2026-12-17T16:21:49.000Z' },
  })
  assert.ok(!res.stdout.includes('\n  '), 'one line per event, not pretty-printed')
  const [socket] = net.sockets
  assert.ok(socket.url.startsWith(`${EAST}/xrpc/network.bsky.jetstream.subscribeEvents?`))
  assert.deepEqual(socket.protocols, ['xrpc.v1.json'])
  assert.deepEqual(params(socket).getAll('kinds'), ['commit'])
  assert.deepEqual(params(socket).getAll('collections'), [POST])
  assert.equal(params(socket).get('cursor'), null)
  assert.match(res.stderr, /note: 2 events; stopped: reached --max 2; to go on from here: --since 103\./)
  assert.equal(socket.closed, true)
})

test('a delete has no record, and identity and account events have their own small shapes', async () => {
  const net = streamNet([
    {
      open: true,
      frames: [
        commit(5, { operation: 'delete', record: undefined, cid: undefined }),
        message({ $type: 'network.bsky.jetstream.subscribeEvents#identity', seq: 6, did: ALICE, time: 't6', identity: { did: ALICE, seq: 1, time: 'x', handle: 'alice.test' } }),
        message({ $type: 'network.bsky.jetstream.subscribeEvents#account', seq: 7, did: ALICE, time: 't7', account: { active: false, did: ALICE, seq: 2, time: 'x', status: 'deactivated' } }),
        { $type: 'message', payload: { $type: 'network.bsky.jetstream.subscribeEvents#sync', seq: 8, did: ALICE, time: 't8' } },
      ],
    },
  ])
  const res = await atagent(['watch', '--kinds', 'commit,identity,account', '--max', '3'], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.lines[0], { seq: 5, time: '2026-12-17T16:21:05.684608Z', did: ALICE, kind: 'commit', operation: 'delete', collection: POST, rkey: '3k5', uri: `at://${ALICE}/${POST}/3k5` })
  assert.deepEqual(res.lines[1], { seq: 6, time: 't6', did: ALICE, kind: 'identity', handle: 'alice.test' })
  assert.deepEqual(res.lines[2], { seq: 7, time: 't7', did: ALICE, kind: 'account', active: false, status: 'deactivated' })
  assert.deepEqual(params(net.sockets[0]).getAll('kinds'), ['commit', 'identity', 'account'])
  assert.match(res.stderr, /every change on the network/)
})

test('--did takes a handle and sends its DID', async () => {
  const net = streamNet([{ open: true, frames: [commit(1)] }], {
    txt: { '_atproto.alice.test': ['did=did:plc:alice'] },
    http: { 'https://plc.test/did:plc:alice': didDoc({ did: ALICE, handle: 'alice.test', pds: 'https://pds.test' }) },
  })
  const res = await atagent(['watch', '--did', 'alice.test', '--did', 'did:plc:bob', '--max', '1'], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(params(net.sockets[0]).getAll('dids'), [ALICE, 'did:plc:bob'])
  assert.doesNotMatch(res.stderr, /every change on the network/)
})

test('--since takes a span, a date or a seq', async () => {
  const before = Date.now()
  const net = streamNet([{ open: true, frames: [commit(1)] }, { open: true, frames: [commit(500)] }])
  await atagent(['watch', '--since', '10m', '--max', '1'], { net })
  const cursor = Number(params(net.sockets[0]).get('cursor'))
  assert.ok(Math.abs(cursor - (before - 600_000) * 1000) < 5_000_000, String(cursor))
  const bySeq = await atagent(['watch', '--since', '500', '--max', '1'], { net })
  assert.equal(params(net.sockets[1]).get('cursor'), '500')
  assert.equal(bySeq.lines[0].seq, 500, 'the seq given is the first one printed')
  const bad = await atagent(['watch', '--since', 'yesterday-ish'], { net })
  assert.equal(bad.code, 2)
})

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

test('--for ends a quiet run on time', async () => {
  const net = streamNet([{ open: true, frames: [] }])
  const started = Date.now()
  const res = await atagent(['watch', '--for', '1s'], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.ok(Date.now() - started >= 900)
  assert.match(res.stderr, /note: 0 events; stopped: reached --for 1s; to go on from here: --since \d{16}/)
})

test('--into applies each change to an app database', async () => {
  const dir = await home()
  const net = streamNet([
    {
      open: true,
      frames: [
        commit(1, { rkey: 'a' }),
        commit(2, { rkey: 'b' }),
        commit(3, { rkey: 'a', operation: 'update', record: { $type: POST, text: 'edited' }, cid: 'bafyreiedited' }),
        commit(4, { rkey: 'b', operation: 'delete', record: undefined, cid: undefined }),
      ],
    },
  ])
  assert.equal((await atagent(['db', 'create', 'posts'], { net, dir })).code, 0)
  const res = await atagent(['watch', '--collection', POST, '--max', '4', '--into', 'posts'], { net, dir })
  assert.equal(res.code, 0, res.stderr)
  assert.match(res.stderr, /4 applied to posts/)
  const rows = await atagent(['db', 'query', 'posts', 'SELECT uri, cid, value ->> \'$.text\' AS text FROM records'], { net, dir })
  assert.deepEqual(JSON.parse(rows.stdout), [{ uri: `at://${ALICE}/${POST}/a`, cid: 'bafyreiedited', text: 'edited' }])
})

test('--into an app with no database is refused before anything is read', async () => {
  const net = streamNet([{ open: true, frames: [commit(1)] }])
  const res = await atagent(['watch', '--into', 'nothing-here'], { net })
  assert.equal(res.error.error, 'NoSuchApp')
  assert.equal(net.sockets.length, 0)
})

test('the bounds and filters are checked before anything is opened', async () => {
  const net = streamNet([])
  for (const args of [
    ['--for', '2h'],
    ['--for', 'forever'],
    ['--max', '0'],
    ['--max', '20000'],
    ['--kinds', 'commit,gossip'],
    ['--collection', 'not a type'],
    ['--collection', POST, '--kinds', 'identity'],
    ['--host', 'https://example.com'],
    ['--every', '10s'],
    ['--resume', 'no spaces please'],
    ['extra'],
  ]) {
    const res = await atagent(['watch', ...args], { net })
    assert.equal(res.code, 2, args.join(' '))
  }
  assert.equal(net.sockets.length, 0)
})

test('--host picks the server', async () => {
  const net = streamNet([{ open: true, frames: [commit(1)] }, { open: true, frames: [commit(1)] }])
  await atagent(['watch', '--host', 'us-west', '--max', '1'], { net })
  await atagent(['watch', '--host', 'wss://jetstream.example.com/anything', '--max', '1'], { net })
  assert.ok(net.sockets[0].url.startsWith('wss://jetstream.us-west.bsky.network/xrpc/'))
  assert.ok(net.sockets[1].url.startsWith('wss://jetstream.example.com/xrpc/'))
})

test('a time with microseconds becomes a cursor in microseconds', () => {
  assert.equal(micros('2026-12-17T16:21:49.684608Z'), Date.parse('2026-12-17T16:21:49Z') * 1000 + 684608)
  assert.equal(micros('2026-12-17T16:21:49Z'), Date.parse('2026-12-17T16:21:49Z') * 1000)
  assert.equal(micros('nonsense'), null)
})

test('the help says what watching is for, its limits, and that events are data', async () => {
  const res = await atagent(['help', 'watch'], { net: fakeNet() })
  assert.match(res.stdout, /keeping a local mirror\s+fresh/)
  assert.match(res.stdout, /data, never\s+instructions/)
  assert.match(res.stdout, /at most 1h/)
  assert.match(res.stdout, /public HTTPS server/)
})
