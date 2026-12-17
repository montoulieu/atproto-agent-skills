import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import {
  createAppDb,
  listAppDbs,
  syncCollection,
  syncAll,
  queryAppDb,
  execAppDb,
  cacheGet,
  cacheSet,
  cacheDel,
  dropAppDb,
} from '../src/appdb.mjs'
import { run } from '../src/main.mjs'
import { xrpcUrl } from '../src/xrpc.mjs'
import { fakeNet, didDoc, xrpcError } from './helpers.mjs'

const ALICE = 'did:plc:alice111'
const PDS = 'https://pds.test'
const BOOK = 'test.example.book'
const source = { did: ALICE, handle: 'alice.test', pds: PDS, collection: BOOK }

const book = (rkey, title, extra = {}) => ({
  uri: `at://${ALICE}/${BOOK}/${rkey}`,
  cid: `cid-${rkey}-${title.length}`,
  value: { $type: BOOK, title, ...extra },
})

const page = (cursor) => xrpcUrl(PDS, 'com.atproto.repo.listRecords', { repo: ALICE, collection: BOOK, limit: 100, cursor })

// Three books across two pages.
function firstNet() {
  return fakeNet({
    txt: { '_atproto.alice.test': [`did=${ALICE}`] },
    http: {
      [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, handle: 'alice.test', pds: PDS }),
      [page()]: { records: [book('b1', 'Dune', { stars: 5 }), book('b2', 'Emma', { stars: 3 })], cursor: 'c1' },
      [page('c1')]: { records: [book('b3', 'Ulysses', { stars: 4 })] },
    },
  })
}

// Later: b1 unchanged, b2 retitled, b3 deleted, b4 new.
function laterNet() {
  return fakeNet({
    http: {
      [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, handle: 'alice.test', pds: PDS }),
      [page()]: { records: [book('b1', 'Dune', { stars: 5 }), book('b2', 'Emma (annotated)', { stars: 3 }), book('b4', 'Beloved', { stars: 5 })] },
    },
  })
}

async function ctx(net = firstNet()) {
  return { env: { ATAGENT_HOME: join(await mkdtemp(join(tmpdir(), 'atagent-appdb-')), 'state') }, net }
}

const mode = async (path) => (await stat(path)).mode & 0o777

test('createAppDb makes an owner-only database and says whether it was new', async () => {
  const c = await ctx()
  const first = await createAppDb('books', c)
  assert.equal(first.created, true)
  assert.equal(await mode(first.path), 0o600)
  assert.equal(await mode(dirname(first.path)), 0o700)
  assert.equal((await createAppDb('books', c)).created, false)
})

test('createAppDb refuses a name that could escape its directory', async () => {
  const c = await ctx()
  for (const name of ['../escape', 'a/b', '.hidden', 'UPPER', '']) {
    await assert.rejects(createAppDb(name, c), (err) => err.code === 'InvalidAppName', name)
  }
})

test('syncCollection mirrors every page of a collection', async () => {
  const c = await ctx()
  await createAppDb('books', c)
  const result = await syncCollection('books', source, c)
  assert.deepEqual(
    { records: result.records, added: result.added, changed: result.changed, removed: result.removed },
    { records: 3, added: 3, changed: 0, removed: 0 },
  )
  const rows = await queryAppDb('books', 'SELECT rkey FROM records ORDER BY rkey', [], c)
  assert.deepEqual(rows.map((r) => r.rkey), ['b1', 'b2', 'b3'])
})

test('syncing again picks up changes and removes what was deleted upstream', async () => {
  const c = await ctx()
  await createAppDb('books', c)
  await syncCollection('books', source, c)
  const result = await syncCollection('books', source, { ...c, net: laterNet() })
  assert.deepEqual(
    { records: result.records, added: result.added, changed: result.changed, removed: result.removed },
    { records: 3, added: 1, changed: 1, removed: 1 },
  )
  const rows = await queryAppDb('books', "SELECT rkey, value ->> '$.title' AS title FROM records ORDER BY rkey", [], c)
  assert.deepEqual(rows, [
    { rkey: 'b1', title: 'Dune' },
    { rkey: 'b2', title: 'Emma (annotated)' },
    { rkey: 'b4', title: 'Beloved' },
  ])
})

test('a failed sync leaves the previous mirror untouched', async () => {
  const c = await ctx()
  await createAppDb('books', c)
  await syncCollection('books', source, c)
  const broken = fakeNet({ http: { [page()]: { records: [book('b9', 'Half')], cursor: 'c1' } } })
  await assert.rejects(syncCollection('books', source, { ...c, net: broken }))
  const rows = await queryAppDb('books', 'SELECT count(*) AS n FROM records', [], c)
  assert.equal(rows[0].n, 3)
})

test('queryAppDb reads record fields and takes parameters', async () => {
  const c = await ctx()
  await createAppDb('books', c)
  await syncCollection('books', source, c)
  const rows = await queryAppDb('books', "SELECT value ->> '$.title' AS title FROM records WHERE value ->> '$.stars' >= ? ORDER BY title", [4], c)
  assert.deepEqual(rows.map((r) => r.title), ['Dune', 'Ulysses'])
})

test('queryAppDb refuses a statement that writes', async () => {
  const c = await ctx()
  await createAppDb('books', c)
  await assert.rejects(queryAppDb('books', 'DELETE FROM records', [], c), (err) => err.code === 'ReadOnlyQuery')
})

test('queryAppDb cannot reach other database files', async () => {
  const c = await ctx()
  const { path } = await createAppDb('books', c)
  await createAppDb('other', c)
  const otherPath = path.replace('books.db', 'other.db')
  await assert.rejects(queryAppDb('books', `ATTACH '${otherPath}' AS o`, [], c))
})

test('execAppDb lets an app keep tables of its own', async () => {
  const c = await ctx()
  await createAppDb('books', c)
  await execAppDb('books', 'CREATE TABLE shelf (rkey TEXT PRIMARY KEY, shelf TEXT)', c)
  const result = await execAppDb('books', "INSERT INTO shelf VALUES ('b1', 'favourites')", c)
  assert.equal(result.changes, 1)
  assert.deepEqual(await queryAppDb('books', 'SELECT shelf FROM shelf', [], c), [{ shelf: 'favourites' }])
})

test('the cache returns what was stored until it expires', async () => {
  const c = await ctx()
  await createAppDb('books', c)
  await cacheSet('books', 'cover:b1', { url: 'https://img.test/1' }, { ttlMs: 60_000 }, c)
  assert.deepEqual(await cacheGet('books', 'cover:b1', c), { url: 'https://img.test/1' })
  await cacheSet('books', 'stale', 'old', { ttlMs: -1 }, c)
  assert.equal(await cacheGet('books', 'stale', c), undefined)
  await cacheDel('books', 'cover:b1', c)
  assert.equal(await cacheGet('books', 'cover:b1', c), undefined)
})

test('a cache entry with no lifetime does not expire', async () => {
  const c = await ctx()
  await createAppDb('books', c)
  await cacheSet('books', 'k', 42, {}, c)
  assert.equal(await cacheGet('books', 'k', c), 42)
})

test('syncAll refreshes everything the database already mirrors', async () => {
  const c = await ctx()
  await createAppDb('books', c)
  await syncCollection('books', source, c)
  const results = await syncAll('books', { ...c, net: laterNet() })
  assert.equal(results.length, 1)
  assert.equal(results[0].added, 1)
})

test('listAppDbs shows each database and what it mirrors', async () => {
  const c = await ctx()
  await createAppDb('books', c)
  await createAppDb('empty', c)
  await syncCollection('books', source, c)
  const list = await listAppDbs(c)
  assert.deepEqual(list.map((d) => d.app), ['books', 'empty'])
  assert.deepEqual(
    list[0].mirrors.map((m) => ({ did: m.did, handle: m.handle, collection: m.collection, records: m.records })),
    [{ did: ALICE, handle: 'alice.test', collection: BOOK, records: 3 }],
  )
  assert.deepEqual(list[1].mirrors, [])
})

test('using a database that does not exist says how to make it', async () => {
  const c = await ctx()
  await assert.rejects(queryAppDb('nope', 'SELECT 1', [], c), (err) => err.code === 'NoSuchApp' && /atagent db create nope/.test(err.hint))
})

test('dropAppDb removes the database', async () => {
  const c = await ctx()
  await createAppDb('books', c)
  await dropAppDb('books', c)
  assert.deepEqual(await listAppDbs(c), [])
})

test('the db commands work end to end from the command line', async () => {
  const c = await ctx()
  const out = []
  const io = { env: c.env, net: c.net, stdout: (s) => out.push(s), stderr: () => {} }
  const last = () => JSON.parse(out.at(-1))
  assert.equal(await run(['db', 'create', 'books'], io), 0)
  assert.equal(await run(['db', 'sync', 'books', 'alice.test', BOOK], io), 0)
  assert.equal(last().records, 3)
  assert.equal(await run(['db', 'query', 'books', "SELECT count(*) AS n FROM records WHERE value ->> '$.stars' = ?", '5'], io), 0)
  assert.deepEqual(last(), [{ n: 1 }])
  assert.equal(await run(['db', 'cache', 'books', 'set', 'greeting', '"hello"', '--ttl', '1h'], io), 0)
  assert.equal(await run(['db', 'cache', 'books', 'get', 'greeting'], io), 0)
  assert.deepEqual(last(), { key: 'greeting', value: 'hello' })
  assert.equal(await run(['db', 'path', 'books'], io), 0)
  assert.match(out.at(-1), /apps\/books\.db\n$/)
  assert.equal(await run(['db', 'drop', 'books'], io), 1)
  assert.equal(await run(['db', 'drop', 'books', '--confirm'], io), 0)
})

test('a database handle that could attach other files is refused, whatever the Node version', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const { assertCannotAttach } = await import('../src/appdb.mjs')
  const restricted = new DatabaseSync(':memory:', { limits: { attach: 0 } })
  assert.doesNotThrow(() => assertCannotAttach(restricted))
  const open = new DatabaseSync(':memory:')
  assert.throws(() => assertCannotAttach(open), (err) => err.code === 'NodeTooOld')
  // The probe must not leave anything attached behind.
  assert.deepEqual(open.prepare('PRAGMA database_list').all().map((d) => d.name), ['main'])
})

test('a collection over the size limit is refused whole, with a pointer to the app’s own search', async () => {
  const c = { ...(await ctx()), maxRecords: 2 }
  await createAppDb('big', c)
  await assert.rejects(syncCollection('big', source, c), (err) => err.code === 'CollectionTooLarge' && /atagent app/.test(err.hint) && /--max/.test(err.hint))
  const [db] = await listAppDbs(c)
  assert.deepEqual(db.mirrors, [])
})

test('the size limit is generous by default', async () => {
  const c = await ctx()
  await createAppDb('fine', c)
  assert.equal((await syncCollection('fine', source, c)).records, 3)
})

test('db query refuses more than one statement instead of dropping the rest', async () => {
  const env = { ATAGENT_HOME: join(await mkdtemp(join(tmpdir(), 'atagent-db-multi-')), 'state') }
  await createAppDb('books', { env })
  await assert.rejects(queryAppDb('books', 'SELECT 1 AS a; DELETE FROM records', [], { env }), (err) => {
    assert.equal(err.code, 'OneStatement')
    return true
  })
  assert.deepEqual(await queryAppDb('books', 'SELECT 1 AS a;  ', [], { env }), [{ a: 1 }])
})

// --- a mirror follows the account, not an address it once had ---

test('db sync looks the account up again instead of trusting the stored server address', async () => {
  const c = await ctx()
  await createAppDb('books', c)
  await syncCollection('books', { ...source, pds: 'https://old-or-planted.example' }, { ...c, net: fakeNet({ http: { [xrpcUrl('https://old-or-planted.example', 'com.atproto.repo.listRecords', { repo: ALICE, collection: BOOK, limit: 100 })]: { records: [] } } }) })
  const net = firstNet()
  const [result] = await syncAll('books', { ...c, net })
  assert.equal(result.records, 3)
  assert.equal(net.requests.some((r) => r.url.includes('old-or-planted.example')), false)
})

test('db sync drops the copy of an account that was taken down or deactivated', async () => {
  const c = await ctx()
  await createAppDb('books', c)
  await syncCollection('books', source, c)
  const gone = fakeNet({
    http: {
      [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, handle: 'alice.test', pds: PDS }),
      [page()]: xrpcError('RepoTakendown', 'Repo has been takendown'),
    },
  })
  const [result] = await syncAll('books', { ...c, net: gone })
  assert.equal(result.status, 'RepoTakendown')
  assert.equal(result.removed, 3)
  assert.match(result.note, /no longer available/)
  assert.deepEqual(await queryAppDb('books', 'SELECT count(*) AS n FROM records', [], c), [{ n: 0 }])
})
