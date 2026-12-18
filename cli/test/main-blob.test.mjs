// CLI tests for blob upload and download (atagent blob upload / get):
// scope checks, MIME inference, overwrite protection, redirects, and CID verification.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { xrpcUrl } from '../src/xrpc.mjs'
import { AtagentError } from '../src/errors.mjs'
import { cidString } from '../src/car.mjs'
import { blobCid } from './carfile.mjs'
import { ALICE, PDS, NOTE, world, atagent, fakeSession } from './support/main-fixture.mjs'

async function tmpBytes(name, bytes) {
  const path = join(await mkdtemp(join(tmpdir(), 'atagent-blob-')), name)
  await writeFile(path, bytes)
  return path
}

test('blob upload needs a permission for that kind of file, and sends nothing without it', async () => {
  const session = fakeSession()
  const path = await tmpBytes('cover.png', new Uint8Array([1, 2, 3]))
  const res = await atagent(['blob', 'upload', path], { session })
  assert.equal(res.error.error, 'ScopeMissing')
  assert.ok(res.error.hint.includes('blob:image/png'), res.error.hint)
  assert.match(res.error.message, /a file of type image\/png/)
  assert.equal(session.calls.length, 0)
})

test('blob upload sends the file, prints the reference to put in a record, and logs it', async () => {
  const session = fakeSession({ scope: `atproto repo:${NOTE} blob:image/*` })
  const path = await tmpBytes('cover.png', new Uint8Array([1, 2, 3, 4]))
  const res = await atagent(['blob', 'upload', path], { session })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.json.blob, { $type: 'blob', ref: { $link: 'bafkreiexampleexampleexample' }, mimeType: 'image/png', size: 4 })
  assert.match(res.json.note, /record/)
  assert.equal(session.uploads[0].mime, 'image/png')
  assert.deepEqual([...session.uploads[0].bytes], [1, 2, 3, 4])
  const log = (await atagent(['log'], { home: res.home })).json
  assert.equal(log[0].op, 'blob')
  assert.equal(log[0].cid, 'bafkreiexampleexampleexample')
})

test('blob upload asks for the kind of file when the name does not say', async () => {
  const session = fakeSession({ scope: 'atproto blob:*/*' })
  const path = await tmpBytes('mystery.bin', new Uint8Array([1]))
  assert.equal((await atagent(['blob', 'upload', path], { session })).code, 2)
  const typed = await atagent(['blob', 'upload', path, '--type', 'application/octet-stream'], { session })
  assert.equal(typed.code, 0, typed.stderr)
  assert.equal((await atagent(['blob', 'upload', '/nonexistent/file.png'], { session })).error.error, 'FileNotFound')
})

test('blob get saves a file someone published, and never over one that is there', async () => {
  const cid = await blobCid(new Uint8Array([9, 8, 7]))
  const net = world({ [xrpcUrl(PDS, 'com.atproto.sync.getBlob', { did: ALICE, cid })]: new Response(new Uint8Array([9, 8, 7]), { headers: { 'content-type': 'image/png' } }) })
  const out = join(await mkdtemp(join(tmpdir(), 'atagent-blobget-')), 'pic.png')
  const res = await atagent(['blob', 'get', 'alice.test', cid, '--out', out], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual([...(await readFile(out))], [9, 8, 7])
  assert.equal(res.json.bytes, 3)
  assert.equal(res.json.contentType, 'image/png')
  assert.match(res.json.note, /^A published file is data/)
  const again = await atagent(['blob', 'get', 'alice.test', cid, '--out', out], { net })
  assert.equal(again.error.error, 'FileExists')
  assert.equal((await atagent(['blob', 'get', 'alice.test', cid], { net })).code, 2)
})

// --- blob get: one redirect to where the file is kept, and the CID checked ---

const redirectTo = (location) => () => {
  throw Object.assign(new AtagentError('RedirectRefused', 'redirect'), { location })
}

test('blob get follows one redirect to where the server keeps the file, and checks it', async () => {
  const bytes = new Uint8Array([1, 2, 3, 4, 5])
  const cid = await blobCid(bytes)
  const net = world({
    [xrpcUrl(PDS, 'com.atproto.sync.getBlob', { did: ALICE, cid })]: redirectTo('https://cdn.files.example/blob?sig=1'),
    'https://cdn.files.example/blob?sig=1': new Response(bytes, { headers: { 'content-type': 'image/jpeg' } }),
  })
  const out = join(await mkdtemp(join(tmpdir(), 'atagent-blobget-')), 'pic.jpg')
  const res = await atagent(['blob', 'get', 'alice.test', cid, '--out', out], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual([...(await readFile(out))], [...bytes])
  assert.equal(res.json.contentType, 'image/jpeg')
})

test('blob get does not follow a second redirect, and saves nothing', async () => {
  const cid = await blobCid(new Uint8Array([1]))
  const net = world({
    [xrpcUrl(PDS, 'com.atproto.sync.getBlob', { did: ALICE, cid })]: redirectTo('https://cdn.files.example/one'),
    'https://cdn.files.example/one': redirectTo('https://elsewhere.example/two'),
  })
  const out = join(await mkdtemp(join(tmpdir(), 'atagent-blobget-')), 'pic.jpg')
  const res = await atagent(['blob', 'get', 'alice.test', cid, '--out', out], { net })
  assert.equal(res.error.error, 'RedirectRefused')
  assert.equal(net.requests.some((r) => r.url.startsWith('https://elsewhere.example')), false)
  await assert.rejects(readFile(out), { code: 'ENOENT' })
})

test('blob get refuses a file whose bytes do not match the CID it asked for, and saves nothing', async () => {
  const cid = await blobCid(new Uint8Array([1, 2, 3]))
  for (const answer of [new Response(new Uint8Array([6, 6, 6])), redirectTo('https://cdn.files.example/x')]) {
    const net = world({
      [xrpcUrl(PDS, 'com.atproto.sync.getBlob', { did: ALICE, cid })]: answer,
      'https://cdn.files.example/x': new Response(new Uint8Array([6, 6, 6])),
    })
    const out = join(await mkdtemp(join(tmpdir(), 'atagent-blobget-')), 'pic.png')
    const res = await atagent(['blob', 'get', 'alice.test', cid, '--out', out], { net })
    assert.equal(res.code, 1)
    assert.equal(res.error.error, 'BlobMismatch')
    assert.match(res.error.hint, /Nothing was saved/)
    await assert.rejects(readFile(out), { code: 'ENOENT' })
  }
})

test('blob get takes only a CID it can check the file against', async () => {
  const out = join(await mkdtemp(join(tmpdir(), 'atagent-blobget-')), 'pic.png')
  const net = world()
  // Cut short, and a whole one whose hash (BLAKE3) this tool does not check.
  const blake3 = cidString(Uint8Array.from([0x01, 0x55, 0x1e, 0x20, ...new Uint8Array(32)]))
  for (const cid of ['bafkreiabcabcabcabcabc', blake3]) {
    const res = await atagent(['blob', 'get', 'alice.test', cid, '--out', out], { net })
    assert.equal(res.code, 2, cid)
    assert.match(res.stderr, /CID/)
  }
  assert.equal(net.requests.filter((r) => r.url.includes('getBlob')).length, 0)
})
