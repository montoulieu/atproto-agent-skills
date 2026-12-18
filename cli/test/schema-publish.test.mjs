// CLI tests for `atagent schema publish` guards, refusals, create/update flows, and dry-run.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { starterSchema } from '../src/lexcheck.mjs'
import {
  ALICE,
  OTHER,
  SCHEMA,
  PUBLISH_SCOPE,
  book,
  aliceWorld,
  failingDns,
  atagent,
  file,
  fakeSession,
  writes,
  finish,
} from './support/schema-fixture.mjs'

test('schema publish needs --confirm; --public is not enough, and nothing is sent', async () => {
  const session = fakeSession()
  const res = await atagent(['schema', 'publish', await file(book()), '--public'], { net: aliceWorld(), session })
  assert.equal(res.error.error, 'ConfirmNeeded')
  assert.match(res.error.hint, /--public is not enough/)
  assert.equal(session.calls.length, 0)
})

test('schema publish refuses an unfinished or invalid schema before signing anything', async () => {
  const session = fakeSession()
  const doc = finish(starterSchema({ nsid: 'com.example.book', kind: 'record', key: 'tid' }))
  doc.defs.main.description = 'TODO: say what it is'
  const res = await atagent(['schema', 'publish', await file(doc), '--confirm'], { net: aliceWorld(), session })
  assert.equal(res.error.error, 'SchemaInvalid')
  assert.match(res.error.hint, /atagent schema check/)
  assert.equal(session.calls.length, 0)
})

test('schema publish checks the permission before any request', async () => {
  const net = aliceWorld()
  const session = fakeSession({ scope: 'atproto repo:com.example.book' })
  const res = await atagent(['schema', 'publish', await file(book()), '--confirm'], { net, session })
  assert.equal(res.error.error, 'ScopeMissing')
  assert.ok(res.error.hint.includes(PUBLISH_SCOPE), res.error.hint)
  assert.deepEqual(net.requests, [])
  assert.equal(session.calls.length, 0)
})

test('schema publish refuses when DNS does not name the account, with the exact record to add', async () => {
  const session = fakeSession()
  const none = await atagent(['schema', 'publish', await file(book()), '--confirm'], { net: aliceWorld({ txt: {} }), session })
  assert.equal(none.error.error, 'DnsNotSet')
  assert.ok(none.error.hint.includes('_lexicon.example.com'), none.error.hint)
  assert.ok(none.error.hint.includes(`did=${ALICE}`), none.error.hint)
  const other = await atagent(['schema', 'publish', await file(book()), '--confirm'], { net: aliceWorld({ txt: { '_lexicon.example.com': [`did=${OTHER}`] } }), session })
  assert.equal(other.error.error, 'DnsNotSet')
  assert.match(other.error.message, new RegExp(OTHER))
  const failed = await atagent(['schema', 'publish', await file(book()), '--confirm'], { net: failingDns(aliceWorld()), session })
  assert.equal(failed.error.error, 'LexiconLookupFailed')
  assert.deepEqual(writes(session), [])
})

test('schema publish refuses a breaking change to what is published', async () => {
  const session = fakeSession()
  const changed = book()
  changed.defs.main.record.properties.status = { type: 'integer' }
  const res = await atagent(['schema', 'publish', await file(changed), '--confirm'], { net: aliceWorld({ book: book() }), session })
  assert.equal(res.error.error, 'BreakingChange')
  assert.match(res.error.hint, /com\.example\.bookV2/)
  assert.deepEqual(writes(session), [])
})

test('schema publish writes the schema record keyed by its NSID, through the guarded write', async () => {
  const session = fakeSession()
  const res = await atagent(['schema', 'publish', await file(book()), '--confirm'], { net: aliceWorld(), session })
  assert.equal(res.code, 0, res.stderr)
  const [write] = writes(session)
  assert.equal(write.nsid, 'com.atproto.repo.createRecord')
  assert.equal(write.body.collection, SCHEMA)
  assert.equal(write.body.rkey, 'com.example.book')
  assert.equal(write.body.record.$type, SCHEMA)
  assert.equal(write.body.record.lexicon, 1)
  assert.equal(write.body.record.id, 'com.example.book')
  assert.equal(res.json.uri, `at://${ALICE}/${SCHEMA}/com.example.book`)
  assert.equal(res.json.verified, true)
  assert.ok(res.json.logId)
  assert.match(res.json.note, /Anyone can now read/)
  assert.match(res.json.note, /rely/)
  assert.equal(res.json.undeclaredFields, undefined)
  assert.match(res.stderr, /acting as alice\.test/)
  const log = await atagent(['log'], { home: res.home })
  assert.equal(log.json[0].uri, res.json.uri)
})

test('schema publish of a compatible new version updates the record it was compared with', async () => {
  const current = book()
  const repo = new Map([['com.example.book', { value: { $type: SCHEMA, ...current }, cid: 'bafypublished' }]])
  const session = fakeSession({ repo })
  const added = book()
  added.defs.main.record.properties.pages = { type: 'integer', minimum: 1 }
  const res = await atagent(['schema', 'publish', await file(added), '--confirm'], { net: aliceWorld({ book: current }), session })
  assert.equal(res.code, 0, res.stderr)
  const [write] = writes(session)
  assert.equal(write.nsid, 'com.atproto.repo.putRecord')
  assert.equal(write.body.swapRecord, 'bafypublished')
  assert.deepEqual(res.json.changes.map((c) => c.change), ['new optional field'])
})

test('schema publish of what is already published sends nothing', async () => {
  const session = fakeSession()
  const res = await atagent(['schema', 'publish', await file(book()), '--confirm'], { net: aliceWorld({ book: book() }), session })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(res.json.unchanged, true)
  assert.deepEqual(writes(session), [])
})

test('schema publish --dry-run runs every check and shows the record without --confirm or a write', async () => {
  const session = fakeSession()
  const res = await atagent(['schema', 'publish', await file(book()), '--dry-run'], { net: aliceWorld(), session })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(res.json.dryRun, true)
  assert.equal(res.json.request.rkey, 'com.example.book')
  assert.deepEqual(writes(session), [])
})
