import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, stat, chmod, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/store.mjs'
import { appendEntry, readEntries, undoPlan } from '../src/journal.mjs'

async function tempDir() {
  return join(await mkdtemp(join(tmpdir(), 'atagent-test-')), 'state')
}

const mode = async (path) => (await stat(path)).mode & 0o777

test('a stored value reads back', async () => {
  const store = await openStore(await tempDir())
  store.write('sessions', 'did:plc:abc', { token: 'secret' })
  assert.deepEqual(store.read('sessions', 'did:plc:abc'), { token: 'secret' })
})

test('a stored value is still there after the store is closed and reopened', async () => {
  const dir = await tempDir()
  const first = await openStore(dir)
  first.write('sessions', 'did:plc:abc', { token: 'secret' })
  first.close()
  const second = await openStore(dir)
  assert.deepEqual(second.read('sessions', 'did:plc:abc'), { token: 'secret' })
})

test('a missing value reads as undefined', async () => {
  const store = await openStore(await tempDir())
  assert.equal(store.read('sessions', 'did:plc:nobody'), undefined)
})

test('writing a key again replaces its value', async () => {
  const store = await openStore(await tempDir())
  store.write('sessions', 'did:plc:abc', { token: 'one' })
  store.write('sessions', 'did:plc:abc', { token: 'two' })
  assert.deepEqual(store.read('sessions', 'did:plc:abc'), { token: 'two' })
})

test('the database is one file, readable by its owner only, in an owner-only directory', async () => {
  const dir = await tempDir()
  const store = await openStore(dir)
  store.write('sessions', 'did:plc:abc', { token: 'secret' })
  assert.equal(await mode(store.path), 0o600)
  assert.equal(await mode(dir), 0o700)
  for (const name of await readdir(dir)) assert.equal(await mode(join(dir, name)), 0o600, name)
})

test('opening a database that was made readable locks it down again', async () => {
  const dir = await tempDir()
  const first = await openStore(dir)
  first.close()
  await chmod(first.path, 0o644)
  await chmod(dir, 0o755)
  const second = await openStore(dir)
  assert.equal(await mode(second.path), 0o600)
  assert.equal(await mode(dir), 0o700)
})

test('a removed value is gone and removing twice is fine', async () => {
  const store = await openStore(await tempDir())
  store.write('sessions', 'did:plc:abc', { token: 'secret' })
  store.remove('sessions', 'did:plc:abc')
  store.remove('sessions', 'did:plc:abc')
  assert.equal(store.read('sessions', 'did:plc:abc'), undefined)
})

test('keys lists what is stored in a group and nothing from other groups', async () => {
  const store = await openStore(await tempDir())
  store.write('sessions', 'did:plc:abc', {})
  store.write('sessions', 'did:web:example.com', {})
  store.write('state', 'xyz', {})
  assert.deepEqual(store.keys('sessions').sort(), ['did:plc:abc', 'did:web:example.com'])
})

test('log entries read back in order with an id and a time', async () => {
  const store = await openStore(await tempDir())
  const first = appendEntry(store, { op: 'create', as: 'did:plc:me', uri: 'at://did:plc:me/a.b.c/1', cid: 'c1', prev: null })
  appendEntry(store, { op: 'delete', as: 'did:plc:me', uri: 'at://did:plc:me/a.b.c/1', cid: null, prev: { cid: 'c1', value: { text: 'x' } } })
  const entries = readEntries(store)
  assert.equal(entries.length, 2)
  assert.equal(entries[0].id, first.id)
  assert.equal(entries[0].op, 'create')
  assert.ok(!Number.isNaN(Date.parse(entries[0].at)))
  assert.notEqual(entries[0].id, entries[1].id)
})

test('a log entry comes back with the same fields it went in with', async () => {
  const store = await openStore(await tempDir())
  const entry = {
    op: 'update',
    as: 'did:plc:me',
    uri: 'at://did:plc:me/a.b.c/1',
    cid: 'c2',
    prev: { cid: 'c1', value: { text: 'old', nested: { n: 1 } } },
    undoes: 'earlier-id',
  }
  appendEntry(store, entry)
  const [back] = readEntries(store)
  assert.deepEqual({ ...back, id: undefined, at: undefined }, { ...entry, id: undefined, at: undefined })
})

test('a log entry keeps extra detail such as the method of a raw call', async () => {
  const store = await openStore(await tempDir())
  appendEntry(store, { op: 'call', as: 'did:plc:me', nsid: 'app.example.ping' })
  const [back] = readEntries(store)
  assert.equal(back.nsid, 'app.example.ping')
  assert.equal(back.op, 'call')
})

test('readEntries filters by account and by time', async () => {
  const store = await openStore(await tempDir())
  appendEntry(store, { op: 'create', as: 'did:plc:me', uri: 'at://did:plc:me/a.b.c/1', cid: 'c1' }, new Date('2026-12-01T00:00:00Z'))
  appendEntry(store, { op: 'create', as: 'did:plc:other', uri: 'at://did:plc:other/a.b.c/1', cid: 'c2' }, new Date('2026-12-10T00:00:00Z'))
  appendEntry(store, { op: 'create', as: 'did:plc:me', uri: 'at://did:plc:me/a.b.c/2', cid: 'c3' }, new Date('2026-12-15T00:00:00Z'))
  assert.equal(readEntries(store, { as: 'did:plc:me' }).length, 2)
  assert.equal(readEntries(store, { since: new Date('2026-12-09T00:00:00Z') }).length, 2)
  assert.equal(readEntries(store, { as: 'did:plc:me', since: new Date('2026-12-09T00:00:00Z') }).length, 1)
})

test('readEntries can look one entry up by id', async () => {
  const store = await openStore(await tempDir())
  appendEntry(store, { op: 'create', as: 'did:plc:me', uri: 'at://did:plc:me/a.b.c/1', cid: 'c1' })
  const wanted = appendEntry(store, { op: 'create', as: 'did:plc:me', uri: 'at://did:plc:me/a.b.c/2', cid: 'c2' })
  assert.deepEqual(readEntries(store, { id: wanted.id }).map((e) => e.uri), ['at://did:plc:me/a.b.c/2'])
})

test('undoPlan for a create is a delete guarded by the written version', () => {
  const plan = undoPlan({ op: 'create', uri: 'at://did:plc:me/a.b.c/1', cid: 'c1', prev: null })
  assert.deepEqual(plan, { op: 'delete', uri: 'at://did:plc:me/a.b.c/1', expectCid: 'c1' })
})

test('undoPlan for an update restores the previous value', () => {
  const plan = undoPlan({ op: 'update', uri: 'at://did:plc:me/a.b.c/1', cid: 'c2', prev: { cid: 'c1', value: { text: 'old' } } })
  assert.deepEqual(plan, { op: 'update', uri: 'at://did:plc:me/a.b.c/1', record: { text: 'old' }, expectCid: 'c2' })
})

test('undoPlan for a delete puts the previous value back', () => {
  const plan = undoPlan({ op: 'delete', uri: 'at://did:plc:me/a.b.c/1', cid: null, prev: { cid: 'c1', value: { text: 'old' } } })
  assert.deepEqual(plan, { op: 'create', uri: 'at://did:plc:me/a.b.c/1', record: { text: 'old' } })
})

test('undoPlan refuses a raw call, which cannot be reversed', () => {
  assert.throws(() => undoPlan({ op: 'call', nsid: 'app.example.ping' }), /cannot undo/i)
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('withLock runs overlapping sections one at a time, even from two handles on the same file', async () => {
  const dir = await tempDir()
  const a = await openStore(dir)
  const b = await openStore(dir)
  const events = []
  const section = (store, name) =>
    store.withLock('refresh:did:plc:abc', async () => {
      events.push(`${name}:in`)
      await sleep(40)
      events.push(`${name}:out`)
      return name
    })
  const results = await Promise.all([section(a, 'a'), section(b, 'b')])
  assert.deepEqual(results, ['a', 'b'])
  assert.ok(
    events.join(' ') === 'a:in a:out b:in b:out' || events.join(' ') === 'b:in b:out a:in a:out',
    `sections overlapped: ${events.join(' ')}`,
  )
})

test('withLock releases the lock when the section throws', async () => {
  const store = await openStore(await tempDir())
  await assert.rejects(store.withLock('x', async () => { throw new Error('boom') }), /boom/)
  assert.equal(await store.withLock('x', async () => 'second'), 'second')
})

test('withLock takes over a lock whose holder died', async () => {
  const store = await openStore(await tempDir())
  store.db.prepare('INSERT INTO locks (name, owner, expires) VALUES (?, ?, ?)').run('x', 'dead-process', Date.now() - 1000)
  assert.equal(await store.withLock('x', async () => 'took over'), 'took over')
})

test('the state folder is ATAGENT_HOME when set, else an atagent folder under the state home', async () => {
  const { defaultStateDir } = await import('../src/store.mjs')
  const { homedir } = await import('node:os')
  assert.equal(defaultStateDir({ ATAGENT_HOME: '/x/custom' }), '/x/custom')
  assert.equal(defaultStateDir({ XDG_STATE_HOME: '/x/state' }), '/x/state/atagent')
  assert.equal(defaultStateDir({}), join(homedir(), '.local', 'state', 'atagent'))
})

test('the database file is named atagent.db', async () => {
  const dir = await tempDir()
  const store = await openStore(dir)
  assert.equal(store.path, join(dir, 'atagent.db'))
  assert.deepEqual((await readdir(dir)).filter((f) => f.endsWith('.db')), ['atagent.db'])
  store.close()
})
