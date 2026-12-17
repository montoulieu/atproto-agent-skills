import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nsidAuthorityDomain, resolveLexicon, validateRecord } from '../src/lexicon.mjs'
import { fakeNet, didDoc, getRecordUrl } from './helpers.mjs'

const PUBLISHER = 'did:plc:publisher1'
const PDS = 'https://pds.test'

const noteSchema = {
  lexicon: 1,
  id: 'test.example.note',
  defs: {
    main: {
      type: 'record',
      key: 'tid',
      record: {
        type: 'object',
        required: ['text', 'createdAt'],
        properties: {
          text: { type: 'string', maxLength: 100 },
          createdAt: { type: 'string', format: 'datetime' },
          about: { type: 'ref', ref: 'test.other.defs#subject' },
        },
      },
    },
  },
}

const defsSchema = {
  lexicon: 1,
  id: 'test.other.defs',
  defs: {
    subject: { type: 'object', required: ['uri'], properties: { uri: { type: 'string', format: 'uri' } } },
  },
}

function published(schema, publisher = PUBLISHER) {
  return {
    uri: `at://${publisher}/com.atproto.lexicon.schema/${schema.id}`,
    cid: 'bafyschema',
    value: { $type: 'com.atproto.lexicon.schema', ...schema },
  }
}

function lexiconNet() {
  return fakeNet({
    txt: {
      '_lexicon.example.test': [`did=${PUBLISHER}`],
      '_lexicon.other.test': [`did=${PUBLISHER}`],
    },
    http: {
      [`https://plc.test/${PUBLISHER}`]: didDoc({ did: PUBLISHER, pds: PDS }),
      [getRecordUrl(PDS, PUBLISHER, 'com.atproto.lexicon.schema', 'test.example.note')]: published(noteSchema),
      [getRecordUrl(PDS, PUBLISHER, 'com.atproto.lexicon.schema', 'test.other.defs')]: published(defsSchema),
    },
  })
}

test('nsidAuthorityDomain reverses everything but the name', () => {
  assert.equal(nsidAuthorityDomain('app.bsky.feed.post'), 'feed.bsky.app')
  assert.equal(nsidAuthorityDomain('buzz.bookhive.book'), 'bookhive.buzz')
})

test('resolveLexicon follows DNS to the publisher and reads the schema record', async () => {
  const found = await resolveLexicon('test.example.note', lexiconNet())
  assert.equal(found.publisher, PUBLISHER)
  assert.equal(found.uri, `at://${PUBLISHER}/com.atproto.lexicon.schema/test.example.note`)
  assert.equal(found.schema.id, 'test.example.note')
  assert.equal(found.schema.$type, undefined)
})

test('resolveLexicon says where it looked when the namespace has no DNS record', async () => {
  await assert.rejects(resolveLexicon('test.unpublished.thing', lexiconNet()), /_lexicon\.unpublished\.test/)
})

test('resolveLexicon rejects a schema record published under the wrong id', async () => {
  const net = lexiconNet()
  const wrong = published({ ...noteSchema, id: 'test.example.somethingelse' })
  const url = getRecordUrl(PDS, PUBLISHER, 'com.atproto.lexicon.schema', 'test.example.note')
  const patched = fakeNet({
    txt: { '_lexicon.example.test': [`did=${PUBLISHER}`] },
    http: { [`https://plc.test/${PUBLISHER}`]: didDoc({ did: PUBLISHER, pds: PDS }), [url]: wrong },
  })
  assert.ok(net)
  await assert.rejects(resolveLexicon('test.example.note', patched), /does not match/i)
})

test('validateRecord accepts a record that fits its Lexicon', async () => {
  const record = { $type: 'test.example.note', text: 'hello', createdAt: '2026-12-16T10:00:00.000Z' }
  const result = await validateRecord({ collection: 'test.example.note', record }, lexiconNet())
  assert.equal(result.valid, true)
})

test('validateRecord names the missing field', async () => {
  const record = { $type: 'test.example.note', text: 'hello' }
  const result = await validateRecord({ collection: 'test.example.note', record }, lexiconNet())
  assert.equal(result.valid, false)
  assert.match(result.error, /createdAt/)
})

test('validateRecord follows a reference into another namespace', async () => {
  const record = {
    $type: 'test.example.note',
    text: 'hello',
    createdAt: '2026-12-16T10:00:00.000Z',
    about: { uri: 'not a uri' },
  }
  const result = await validateRecord({ collection: 'test.example.note', record }, lexiconNet())
  assert.equal(result.valid, false)
  assert.match(result.error, /about/)
  assert.deepEqual(result.resolved.sort(), ['test.example.note', 'test.other.defs'])
})

test('validateRecord rejects a record whose $type is not the collection', async () => {
  const record = { $type: 'test.example.other', text: 'hello', createdAt: '2026-12-16T10:00:00.000Z' }
  const result = await validateRecord({ collection: 'test.example.note', record }, lexiconNet())
  assert.equal(result.valid, false)
  assert.match(result.error, /\$type/)
})

test('validateRecord uses schemas it is given without touching the network', async () => {
  const net = fakeNet()
  const record = { $type: 'test.example.note', text: 'hello', createdAt: '2026-12-16T10:00:00.000Z' }
  const result = await validateRecord(
    { collection: 'test.example.note', record, schemas: [noteSchema, defsSchema] },
    net,
  )
  assert.equal(result.valid, true)
  assert.equal(net.requests.length, 0)
})

test('validateRecord reports an unresolvable Lexicon instead of passing', async () => {
  const record = { $type: 'test.unpublished.thing', text: 'x' }
  const result = await validateRecord({ collection: 'test.unpublished.thing', record }, lexiconNet())
  assert.equal(result.valid, false)
  assert.equal(result.unresolved, true)
})

test('resolveLexicon reads every schema from one account when the network names a schema publisher', async () => {
  const net = { ...lexiconNet(), lexiconAuthority: PUBLISHER }
  net.resolveTxt = async () => {
    throw new Error('DNS must not be asked')
  }
  const found = await resolveLexicon('test.example.note', net)
  assert.equal(found.publisher, PUBLISHER)
  assert.equal(found.schema.id, 'test.example.note')
})

test('validateRecord names the fields a record has that its schema does not define', async () => {
  const record = { $type: 'test.example.note', text: 'hi', createdAt: '2026-12-16T10:00:00.000Z', picture: { some: 'thing' }, textt: 'typo' }
  const result = await validateRecord({ collection: 'test.example.note', record }, lexiconNet())
  assert.equal(result.valid, true)
  assert.deepEqual(result.undeclared, ['picture', 'textt'])
  const plain = await validateRecord({ collection: 'test.example.note', record: { $type: 'test.example.note', text: 'hi', createdAt: '2026-12-16T10:00:00.000Z' } }, lexiconNet())
  assert.equal(plain.valid, true)
  assert.equal('undeclared' in plain, false)
})
