// Tests core Jetstream watch streaming: event formatting, collection/kind/DID
// filters, --max/--for/--since bounds, --host selection, --into app database
// mirroring, preflight option checks, microsecond cursors, and help text.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { micros } from '../src/jetstream.mjs'
import { fakeNet, didDoc } from './helpers.mjs'
import { EAST, ALICE, POST, streamNet, message, commit, home, atagent, params } from './support/watch-fixture.mjs'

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
