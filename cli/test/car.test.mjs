import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeCbor, readCar, summarizeRepo, parseCid, matchesCid } from '../src/car.mjs'
import { encode } from '@atproto/lex-cbor'
import { jsonToLex } from '@atproto/lex-json'
import { repoCar, blobCid } from './carfile.mjs'

const DID = 'did:plc:alice'
const records = [
  { collection: 'app.bsky.feed.post', rkey: '3kaaa', value: { $type: 'app.bsky.feed.post', text: 'one', createdAt: '2026-12-17T10:00:00.000Z' } },
  { collection: 'app.bsky.feed.post', rkey: '3kbbb', value: { $type: 'app.bsky.feed.post', text: 'two', createdAt: '2026-12-17T10:00:00.000Z' } },
  { collection: 'app.bsky.feed.like', rkey: '3kccc', value: { $type: 'app.bsky.feed.like', createdAt: '2026-12-17T10:00:00.000Z' } },
]

test('DAG-CBOR decodes the values records and repositories use, links included', () => {
  const value = { a: 1, b: -2, c: 'text', d: [true, false, null], e: { $link: 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm' }, f: { $bytes: 'AAEC' }, big: 2 ** 40 }
  const decoded = decodeCbor(encode(jsonToLex(value)))
  assert.deepEqual({ ...decoded, f: [...decoded.f] }, { ...value, f: [0, 1, 2] })
})

test('a repository archive is read whole: whose it is, its revision and how many records', async () => {
  const bytes = await repoCar({ did: DID, rev: '3kzzzzzzzzz2a', records })
  const summary = summarizeRepo(bytes)
  assert.equal(summary.did, DID)
  assert.equal(summary.rev, '3kzzzzzzzzz2a')
  assert.equal(summary.records, 3)
  assert.equal(summary.blocks, 6)
  assert.deepEqual(summary.badBlocks, [])
})

test('a block whose bytes do not match its CID is named', async () => {
  const bytes = Buffer.from(await repoCar({ did: DID, records }))
  // Change one letter of the last record's text.
  const at = bytes.lastIndexOf(Buffer.from('2026-12-17T10:00:00.000Z'))
  bytes[at] = '3'.charCodeAt(0)
  const { bad } = readCar(bytes)
  assert.equal(bad.length, 1)
  assert.equal(summarizeRepo(bytes).badBlocks.length, 1)
})

test('a cut-off archive is an error, not a short count', async () => {
  const bytes = await repoCar({ did: DID, records })
  assert.throws(() => summarizeRepo(bytes.subarray(0, bytes.length - 5)), /cut off/)
  assert.throws(() => summarizeRepo(Buffer.from('not a car at all')), /./)
})

test('a file is checked against the CID that names it', async () => {
  const bytes = Buffer.from('a picture, honestly')
  const cid = await blobCid(bytes)
  assert.equal(parseCid(cid).codec, 0x55)
  assert.equal(matchesCid(cid, bytes), true)
  assert.equal(matchesCid(cid, Buffer.from('something else')), false)
  assert.throws(() => parseCid('../../etc/passwd'), /not a CID/)
  assert.throws(() => parseCid('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG'), /not a CID/)
})
