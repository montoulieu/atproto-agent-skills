import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseAtUri, formatAtUri } from '../src/aturi.mjs'
import { newTid } from '../src/tid.mjs'

test('parseAtUri splits repo, collection and record key', () => {
  assert.deepEqual(parseAtUri('at://did:plc:abc123/app.bsky.feed.post/3kkreaz3amd27'), {
    repo: 'did:plc:abc123',
    collection: 'app.bsky.feed.post',
    rkey: '3kkreaz3amd27',
  })
})

test('parseAtUri accepts a handle and a bare repo', () => {
  assert.deepEqual(parseAtUri('at://alice.example.com'), { repo: 'alice.example.com' })
})

test('parseAtUri keeps colons in a record key that is a DID', () => {
  const uri = 'at://did:plc:bob/link.ident.endorsement/did:plc:agent'
  assert.equal(parseAtUri(uri).rkey, 'did:plc:agent')
})

test('parseAtUri rejects anything that is not an at:// URI', () => {
  assert.throws(() => parseAtUri('https://example.com/x'), /at:\/\//)
  assert.throws(() => parseAtUri('at://'), /repo/)
})

test('parseAtUri rejects a collection that is not an NSID', () => {
  assert.throws(() => parseAtUri('at://did:plc:abc/notansid/x'), /collection/)
})

test('formatAtUri is the inverse of parseAtUri', () => {
  const uri = 'at://did:plc:abc123/buzz.bookhive.book/3lxyz'
  assert.equal(formatAtUri(parseAtUri(uri)), uri)
})

test('newTid returns 13 sortable characters', () => {
  const tid = newTid()
  assert.match(tid, /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/)
})

test('newTid sorts in time order', () => {
  const earlier = newTid(1_700_000_000_000)
  const later = newTid(1_700_000_000_001)
  assert.ok(earlier < later, `${earlier} should sort before ${later}`)
})

test('newTid never repeats within the same millisecond', () => {
  const seen = new Set()
  for (let i = 0; i < 500; i++) seen.add(newTid(1_700_000_000_000))
  assert.equal(seen.size, 500)
})
