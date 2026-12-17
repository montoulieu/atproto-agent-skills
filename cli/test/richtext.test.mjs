import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkRichText } from '../src/richtext.mjs'
import { validateRecord } from '../src/lexicon.mjs'
import { fakeNet } from './helpers.mjs'

const TEXT = 'Café ☕ notes: thanks @atproto.com — details at https://atproto.com/blog #atproto'
const DID = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz'
const bytes = (s) => Buffer.byteLength(s, 'utf8')

// Positions counted the right way: in UTF-8 bytes.
function facetFor(text, piece, feature) {
  const at = text.indexOf(piece)
  return { index: { byteStart: bytes(text.slice(0, at)), byteEnd: bytes(text.slice(0, at)) + bytes(piece) }, features: [feature] }
}
// Positions counted the common wrong way: in JavaScript string characters.
function wrongFacetFor(text, piece, feature) {
  const at = text.indexOf(piece)
  return { index: { byteStart: at, byteEnd: at + piece.length }, features: [feature] }
}

const mention = { $type: 'app.bsky.richtext.facet#mention', did: DID }
const link = { $type: 'app.bsky.richtext.facet#link', uri: 'https://atproto.com/blog' }
const tag = { $type: 'app.bsky.richtext.facet#tag', tag: 'atproto' }

const good = () => ({
  $type: 'app.bsky.feed.post',
  text: TEXT,
  facets: [facetFor(TEXT, '@atproto.com', mention), facetFor(TEXT, 'https://atproto.com/blog', link), facetFor(TEXT, '#atproto', tag)],
})

test('correctly placed mention, link and tag pass', () => {
  assert.deepEqual(checkRichText(good()), [])
})

test('a record with no rich text passes', () => {
  assert.deepEqual(checkRichText({ $type: 'x.y.z', title: 'Dune' }), [])
  assert.deepEqual(checkRichText({ text: 'plain' }), [])
})

test('positions counted in characters instead of bytes are caught, and the message shows what they cover', () => {
  const record = { ...good(), facets: [wrongFacetFor(TEXT, '@atproto.com', mention)] }
  const [problem] = checkRichText(record)
  assert.match(problem, /mention/)
  assert.match(problem, /UTF-8 bytes/)
  assert.ok(problem.includes(JSON.stringify(Buffer.from(TEXT).subarray(21, 33).toString())))
})

test('a shifted link is caught when the link itself is in the text', () => {
  const record = { ...good(), facets: [wrongFacetFor(TEXT, 'https://atproto.com/blog', link)] }
  assert.match(checkRichText(record)[0], /link/)
})

test('a shifted tag is caught', () => {
  const record = { ...good(), facets: [wrongFacetFor(TEXT, '#atproto', tag)] }
  assert.match(checkRichText(record)[0], /tag/)
})

test('a link over other words is fine', () => {
  const text = 'Read this article today'
  const record = { text, facets: [facetFor(text, 'this article', { $type: 'app.bsky.richtext.facet#link', uri: 'https://example.com/a' })] }
  assert.deepEqual(checkRichText(record), [])
})

test('a range outside the text or back to front is caught', () => {
  const past = { text: 'hi', facets: [{ index: { byteStart: 0, byteEnd: 9 }, features: [link] }] }
  assert.match(checkRichText(past)[0], /past the end/)
  const backwards = { text: 'hello', facets: [{ index: { byteStart: 4, byteEnd: 2 }, features: [link] }] }
  assert.match(checkRichText(backwards)[0], /byteStart/)
})

test('a range that cuts a character in half is caught', () => {
  const text = 'é link'
  const record = { text, facets: [{ index: { byteStart: 1, byteEnd: 7 }, features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://example.com' }] }] }
  assert.match(checkRichText(record)[0], /middle of a character/)
})

test('a tag value that still has its # is caught', () => {
  const record = { ...good(), facets: [facetFor(TEXT, '#atproto', { ...tag, tag: '#atproto' })] }
  assert.match(checkRichText(record)[0], /without the #/)
})

test('a mention that does not name an account is caught', () => {
  const record = { ...good(), facets: [facetFor(TEXT, '@atproto.com', { ...mention, did: 'atproto.com' })] }
  assert.match(checkRichText(record)[0], /DID/)
})

test('rich text nested deeper in a record is checked too', () => {
  const record = { $type: 'x.y.z', body: { text: TEXT, facets: [wrongFacetFor(TEXT, '#atproto', tag)] } }
  assert.equal(checkRichText(record).length, 1)
})

const postSchema = {
  lexicon: 1,
  id: 'test.example.post',
  defs: {
    main: {
      type: 'record',
      key: 'tid',
      record: { type: 'object', required: ['text'], properties: { text: { type: 'string' }, facets: { type: 'array', items: { type: 'unknown' } } } },
    },
  },
}

test('a record that fits its schema but has misplaced rich text is not valid', async () => {
  const record = { $type: 'test.example.post', text: TEXT, facets: [wrongFacetFor(TEXT, '@atproto.com', mention)] }
  const result = await validateRecord({ collection: 'test.example.post', record, schemas: [postSchema] }, fakeNet())
  assert.equal(result.valid, false)
  assert.match(result.error, /mention/)
  const fine = await validateRecord({ collection: 'test.example.post', record: { ...record, facets: good().facets }, schemas: [postSchema] }, fakeNet())
  assert.equal(fine.valid, true)
})

// Other apps reuse the same marks more loosely: a mention may sit on a
// person's name. Only Bluesky's own record types promise "@handle" and "#tag".
test('outside Bluesky record types, a mention over a name is fine', () => {
  const text = 'Thanks Alice for the notes'
  const record = { $type: 'com.example.note', text, facets: [facetFor(text, 'Alice', mention)] }
  assert.deepEqual(checkRichText(record), [])
})

test('in a Bluesky post, a mention over other words is caught', () => {
  const text = 'Thanks Alice for the notes'
  const record = { $type: 'app.bsky.feed.post', text, facets: [facetFor(text, 'Alice', mention)] }
  assert.match(checkRichText(record)[0], /@mention/)
})

test('a character-count slip is caught in any record type, and named as one', () => {
  const record = { $type: 'com.example.note', text: TEXT, facets: [wrongFacetFor(TEXT, '@atproto.com', mention)] }
  assert.match(checkRichText(record)[0], /counted in characters/)
})
