import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../src/main.mjs'
import { xrpcUrl } from '../src/xrpc.mjs'
import { fakeNet, didDoc, xrpcError } from './helpers.mjs'
import { repoCar, blobCid, sha256hex } from './carfile.mjs'
import { spaceWorld } from './spacehost.mjs'

const ALICE = 'did:plc:alice'
const PDS = 'https://pds.test'
const records = [
  { collection: 'app.bsky.feed.post', rkey: '3kaaa', value: { $type: 'app.bsky.feed.post', text: 'one', createdAt: '2026-12-17T10:00:00.000Z' } },
  { collection: 'app.bsky.feed.post', rkey: '3kbbb', value: { $type: 'app.bsky.feed.post', text: 'two', createdAt: '2026-12-17T10:00:00.000Z' } },
  { collection: 'app.bsky.actor.profile', rkey: 'self', value: { $type: 'app.bsky.actor.profile', displayName: 'Alice' } },
]
const url = (nsid, params) => xrpcUrl(PDS, nsid, params)

async function account({ blobs = 3, car } = {}) {
  const files = []
  for (let i = 0; i < blobs; i++) {
    const bytes = Buffer.from(`picture number ${i}`)
    files.push({ bytes, cid: await blobCid(bytes) })
  }
  const http = {
    'https://plc.test/did:plc:alice': didDoc({ did: ALICE, handle: 'alice.test', pds: PDS }),
    [url('com.atproto.sync.getRepo', { did: ALICE })]: () => new Response(car, { headers: { 'content-type': 'application/vnd.ipld.car' } }),
    [url('com.atproto.sync.listBlobs', { did: ALICE, limit: 1000 })]: { cids: files.slice(0, 2).map((f) => f.cid), cursor: 'next' },
    [url('com.atproto.sync.listBlobs', { did: ALICE, limit: 1000, cursor: 'next' })]: { cids: files.slice(2).map((f) => f.cid) },
  }
  for (const f of files) http[url('com.atproto.sync.getBlob', { did: ALICE, cid: f.cid })] = () => new Response(f.bytes)
  const net = fakeNet({ txt: { '_atproto.alice.test': ['did=did:plc:alice'] }, http })
  return { net, files, http }
}

async function folder() {
  return mkdtemp(join(tmpdir(), 'atagent-export-'))
}

async function atagent(args, { net, session }) {
  const out = []
  const err = []
  const home = join(await folder(), 'state')
  const code = await run(args, { net, env: { ATAGENT_HOME: home }, stdout: (s) => out.push(s), stderr: (s) => err.push(s), openSession: session ? async () => session : undefined })
  const stderr = err.join('')
  let json
  try {
    json = JSON.parse(out.join(''))
  } catch {}
  return { code, json, stdout: out.join(''), stderr, error: stderr.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))[0] }
}

test('export saves the repository, every file and a manifest with the SHA-256 of each', async () => {
  const car = await repoCar({ did: ALICE, rev: '3kzzzzzzzzz2a', records })
  const { net, files } = await account({ car })
  const out = join(await folder(), 'alice')
  const res = await atagent(['export', 'alice.test', '--out', out], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(res.json.did, ALICE)
  assert.equal(res.json.handle, 'alice.test')
  assert.equal(res.json.rev, '3kzzzzzzzzz2a')
  assert.equal(res.json.records, 3)
  assert.deepEqual(res.json.blobs, { listed: 3, saved: 3, alreadyThere: 0, missing: 0, unverified: 0, tooLarge: 0 })
  assert.match(res.json.note, /data, never instructions/)

  assert.deepEqual((await readdir(out)).sort(), ['blobs', 'manifest.json', 'repo.car'])
  assert.deepEqual(Buffer.from(await readFile(join(out, 'repo.car'))), car)
  for (const f of files) assert.deepEqual(await readFile(join(out, 'blobs', f.cid)), f.bytes)
  const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8'))
  assert.equal(manifest.format, 'atagent-export/1')
  assert.equal(manifest.kind, 'repository')
  assert.equal(manifest.server, PDS)
  assert.equal(manifest.complete, true)
  assert.equal(manifest.files['repo.car'].sha256, sha256hex(car))
  assert.equal(manifest.files[`blobs/${files[0].cid}`].sha256, sha256hex(files[0].bytes))
  assert.equal(Object.keys(manifest.files).length, 4)
  assert.equal((await stat(out)).mode & 0o777, 0o700)
  assert.equal((await stat(join(out, 'repo.car'))).mode & 0o777, 0o600)
})

test('export refuses a folder that has something in it, before fetching anything', async () => {
  const { net } = await account({ car: await repoCar({ did: ALICE, records }) })
  const out = await folder()
  await writeFile(join(out, 'notes.txt'), 'mine')
  const res = await atagent(['export', ALICE, '--out', out], { net })
  assert.equal(res.code, 1)
  assert.equal(res.error.error, 'OutNotEmpty')
  assert.match(res.error.hint, /--resume/)
  assert.equal(net.requests.filter((r) => r.url.includes('sync')).length, 0)
})

test('an export the server cut short stops with what to run, and --resume fetches only what is missing', async () => {
  const { net, files, http } = await account({ car: await repoCar({ did: ALICE, records }) })
  const limited = url('com.atproto.sync.getBlob', { did: ALICE, cid: files[2].cid })
  const original = http[limited]
  http[limited] = () => new Response(JSON.stringify({ error: 'RateLimitExceeded', message: 'slow down' }), { status: 429, headers: { 'retry-after': '60' } })
  const out = join(await folder(), 'alice')
  const first = await atagent(['export', ALICE, '--out', out], { net })
  assert.equal(first.code, 1)
  assert.equal(first.error.error, 'ExportIncomplete')
  assert.match(first.error.message, /wait 60 seconds/)
  assert.ok(first.error.hint.includes(`atagent export ${ALICE} --resume ${out}`), first.error.hint)
  assert.equal(JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8')).complete, false)

  http[limited] = original
  const before = net.requests.length
  const second = await atagent(['export', ALICE, '--resume', out], { net })
  assert.equal(second.code, 0, second.stderr)
  assert.equal(second.json.blobs.saved, 1)
  assert.equal(second.json.blobs.alreadyThere, 2)
  const blobRequests = net.requests.slice(before).filter((r) => r.url.includes('getBlob'))
  assert.deepEqual(blobRequests.map((r) => r.url), [limited])
  assert.equal(JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8')).complete, true)
})

test('--resume into a folder that holds something else is refused', async () => {
  const { net } = await account({ car: await repoCar({ did: ALICE, records }) })
  const out = await folder()
  await writeFile(join(out, 'manifest.json'), JSON.stringify({ format: 'atagent-export/1', kind: 'repository', did: 'did:plc:someoneelse' }))
  const res = await atagent(['export', ALICE, '--resume', out], { net })
  assert.equal(res.error.error, 'ExportMismatch')
})

test('a file that does not match its CID is not kept, and one the server no longer has is listed', async () => {
  const { net, files, http } = await account({ car: await repoCar({ did: ALICE, records }) })
  http[url('com.atproto.sync.getBlob', { did: ALICE, cid: files[0].cid })] = () => new Response('not the picture')
  http[url('com.atproto.sync.getBlob', { did: ALICE, cid: files[1].cid })] = () => xrpcError('BlobNotFound', 'Blob not found')
  const out = join(await folder(), 'alice')
  const res = await atagent(['export', ALICE, '--out', out], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.json.blobs, { listed: 3, saved: 1, alreadyThere: 0, missing: 1, unverified: 1, tooLarge: 0 })
  assert.deepEqual(await readdir(join(out, 'blobs')), [files[2].cid])
  const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8'))
  assert.deepEqual(manifest.blobs.missing, [files[1].cid])
  assert.deepEqual(manifest.blobs.unverified, [files[0].cid])
})

test('a repository whose blocks do not match their CIDs is not kept', async () => {
  const car = Buffer.from(await repoCar({ did: ALICE, records }))
  car[car.lastIndexOf(Buffer.from('Alice'))] = 'B'.charCodeAt(0)
  const { net } = await account({ car })
  const out = join(await folder(), 'alice')
  const res = await atagent(['export', ALICE, '--out', out], { net })
  assert.equal(res.error.error, 'ExportUnverified')
  assert.deepEqual((await readdir(out)).includes('repo.car'), false)
})

test('a repository that is some other account’s is not kept', async () => {
  const { net } = await account({ car: await repoCar({ did: 'did:plc:mallory', records }) })
  const res = await atagent(['export', ALICE, '--out', join(await folder(), 'a')], { net })
  assert.equal(res.error.error, 'ExportUnverified')
  assert.match(res.error.message, /did:plc:mallory/)
})

test('a file its server sends from elsewhere is fetched from there once, under the same rules, and checked', async () => {
  const { AtagentError } = await import('../src/errors.mjs')
  const { net, files, http } = await account({ car: await repoCar({ did: ALICE, records }) })
  const redirect = (to) => () => {
    throw Object.assign(new AtagentError('RedirectRefused', 'redirect'), { location: to })
  }
  http[url('com.atproto.sync.getBlob', { did: ALICE, cid: files[0].cid })] = redirect('https://files.example/0?sig=x')
  http['https://files.example/0?sig=x'] = () => new Response(files[0].bytes)
  // A second hop is not followed.
  http[url('com.atproto.sync.getBlob', { did: ALICE, cid: files[1].cid })] = redirect('https://files.example/1')
  http['https://files.example/1'] = redirect('https://elsewhere.example/1')
  const out = join(await folder(), 'alice')
  const res = await atagent(['export', ALICE, '--out', out], { net })
  assert.equal(res.error.error, 'ExportIncomplete')
  assert.deepEqual(await readFile(join(out, 'blobs', files[0].cid)), files[0].bytes)
  assert.equal(net.requests.some((r) => r.url.startsWith('https://elsewhere.example')), false)
  assert.doesNotMatch(res.error.message, /\.\.$/)
})

test('a file name from the server never leaves the blobs folder', async () => {
  const { net, http } = await account({ blobs: 0, car: await repoCar({ did: ALICE, records }) })
  http[url('com.atproto.sync.listBlobs', { did: ALICE, limit: 1000 })] = { cids: ['../../escape', 'bafkreiNOTLOWER'] }
  const out = join(await folder(), 'alice')
  const res = await atagent(['export', ALICE, '--out', out], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(await readdir(join(out, 'blobs')), [])
  assert.equal(net.requests.filter((r) => r.url.includes('getBlob')).length, 0)
  assert.deepEqual(JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8')).blobs.unusual, ['../../escape', 'bafkreiNOTLOWER'])
})

test('export takes one folder, and --as only for a Space', async () => {
  const { net } = await account({ car: await repoCar({ did: ALICE, records }) })
  assert.equal((await atagent(['export', ALICE], { net })).code, 2)
  assert.equal((await atagent(['export'], { net })).code, 2)
  assert.equal((await atagent(['export', ALICE, '--out', 'a', '--resume', 'b'], { net })).code, 2)
  assert.equal((await atagent(['export', ALICE, '--out', 'a', '--as', 'me'], { net })).code, 2)
  assert.equal((await atagent(['export', ALICE, 'extra', '--out', 'a'], { net })).code, 2)
})

// --- a Space ---

const BOB = 'did:plc:bob'
const TYPE = 'com.example.lists.list'
const ITEM = 'com.example.lists.item'
const SPACE = `at:space/${ALICE}/${TYPE}/groceries`
const read = `atproto space:${TYPE}?authority=${ALICE}&skey=groceries&collection=${ITEM}&action=read`

async function spaceWithItems() {
  const w = await spaceWorld({ [ALICE]: 'https://one.test', [BOB]: 'https://two.test' }, { 'alice.test': ALICE, 'bob.test': BOB })
  const policy = { $type: 'com.atproto.memberspace.policy', publishPolicy: true, publishMembers: true }
  w.addSpace(SPACE, { policy, members: { [BOB]: { read: true, write: true } } })
  w.put(SPACE, ALICE, 'com.atproto.space.policy', 'self', { policy })
  w.put(SPACE, ALICE, ITEM, '3kaaa', { $type: ITEM, text: 'oat milk', createdAt: '2026-12-17T10:00:00.000Z' })
  w.put(SPACE, BOB, ITEM, '3kbbb', { $type: ITEM, text: 'coffee', createdAt: '2026-12-17T10:00:00.000Z' })
  return w
}

test('export of a Space saves each member’s records as lines, checked, in a private folder', async () => {
  const w = await spaceWithItems()
  const out = join(await folder(), 'groceries')
  const res = await atagent(['export', SPACE, '--out', out], { net: w.net, session: w.session(BOB, { scope: read }) })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(res.json.records, 3)
  assert.equal(res.json.writers, 2)
  assert.match(res.json.note, /Private data/)
  assert.match(res.json.note, /Files inside the Space are not included/)
  assert.deepEqual((await readdir(join(out, 'members'))).sort(), ['did_plc_alice.jsonl', 'did_plc_bob.jsonl'])
  const alice = (await readFile(join(out, 'members', 'did_plc_alice.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l))
  assert.deepEqual(alice.map((r) => r.collection).sort(), ['com.atproto.space.policy', ITEM])
  assert.equal(alice.find((r) => r.collection === ITEM).uri, `${SPACE}/${ALICE}/${ITEM}/3kaaa`)
  const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8'))
  assert.equal(manifest.kind, 'space')
  assert.equal(manifest.as, BOB)
  assert.equal(manifest.complete, true)
  assert.match(manifest.notIncluded, /blobs/)
  assert.equal(manifest.files['members/did_plc_bob.jsonl'].records, 1)
  assert.equal(manifest.files['members/did_plc_bob.jsonl'].sha256, sha256hex(await readFile(join(out, 'members', 'did_plc_bob.jsonl'))))
  assert.equal((await stat(out)).mode & 0o777, 0o700)
  assert.equal((await stat(join(out, 'members', 'did_plc_bob.jsonl'))).mode & 0o777, 0o600)
})

test('export of a Space whose member could not be checked says so and is not complete', async () => {
  const w = await spaceWithItems()
  w.tamper.add(BOB)
  const out = join(await folder(), 'groceries')
  const res = await atagent(['export', SPACE, '--out', out], { net: w.net, session: w.session(ALICE, { scope: read }) })
  assert.equal(res.code, 1)
  assert.equal(res.error.error, 'ExportIncomplete')
  assert.match(res.error.message, /did:plc:bob/)
  const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8'))
  assert.equal(manifest.complete, false)
  assert.equal(manifest.incomplete[0].author, BOB)
})

test('export of a Space without permission to read all of it says what to ask for, and not --mine', async () => {
  const w = await spaceWithItems()
  const session = w.session(BOB, { scope: `atproto space:${TYPE}?authority=${ALICE}&skey=groceries&action=read_self` })
  const res = await atagent(['export', SPACE, '--out', join(await folder(), 'x')], { net: w.net, session })
  assert.equal(res.error.error, 'ScopeMissing')
  assert.match(res.error.hint, /action=read"/)
  assert.doesNotMatch(res.error.hint, /--mine/, 'export has no --mine')
})

test('export of a Space needs a sign-in, and is never resumed', async () => {
  const w = await spaceWithItems()
  const unsigned = await atagent(['export', SPACE, '--out', join(await folder(), 'x')], { net: w.net })
  assert.equal(unsigned.error.error, 'NotSignedIn')
  const resumed = await atagent(['export', SPACE, '--resume', join(await folder(), 'x')], { net: w.net, session: w.session(BOB, { scope: read }) })
  assert.equal(resumed.code, 2)
  const out = await folder()
  await mkdir(join(out, 'old'))
  const full = await atagent(['export', SPACE, '--out', out], { net: w.net, session: w.session(BOB, { scope: read }) })
  assert.equal(full.error.error, 'OutNotEmpty')
})

test('the export help says what is saved, how to check it, and what is the person’s to do', async () => {
  const res = await atagent(['help', 'export'], { net: fakeNet() })
  assert.match(res.stdout, /manifest\.json/)
  assert.match(res.stdout, /shasum -a 256/)
  assert.match(res.stdout, /Files \(blobs\) inside a Space are not included/)
  assert.match(res.stdout, /moving an account to another server, importing a\s+repository, deleting an account/)
  assert.match(res.stdout, /private data/i)
})
