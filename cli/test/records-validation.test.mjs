// Tests preflight safety checks before writing records: public acknowledgement,
// OAuth scope hints, Lexicon validation, $type checks, createdAt timestamp guards,
// and record key validation.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRecord } from '../src/records.mjs'
import { COLLECTION, fakeSession, deps, note, writes } from './support/records-fixture.mjs'

test('createRecord refuses until the write is acknowledged as public', async () => {
  const session = fakeSession()
  await assert.rejects(
    createRecord({ collection: COLLECTION, record: note() }, deps(session)),
    (err) => err.code === 'PublicNotAcknowledged',
  )
  assert.equal(session.calls.length, 0)
})

test('createRecord refuses a write the grant does not cover and names the scope to ask for', async () => {
  const session = fakeSession({ scope: 'atproto' })
  await assert.rejects(
    createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session)),
    (err) => err.code === 'ScopeMissing' && err.hint.includes(`repo:${COLLECTION}?action=create`),
  )
  assert.equal(session.calls.length, 0)
})

test('the scope to ask for keeps what is already granted, so signing in again loses nothing', async () => {
  const session = fakeSession({ scope: 'atproto repo:other.example.thing?action=create' })
  await assert.rejects(
    createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session)),
    (err) =>
      err.code === 'ScopeMissing' &&
      err.hint.includes(`--scope "atproto repo:other.example.thing?action=create repo:${COLLECTION}?action=create"`) &&
      err.hint.includes('me.test'),
  )
})

test('createRecord refuses a record that fails its Lexicon', async () => {
  const session = fakeSession()
  const validate = async () => ({ valid: false, error: 'Record must have the property "text"' })
  await assert.rejects(
    createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session, { validate })),
    (err) => err.code === 'InvalidRecord' && /text/.test(err.message),
  )
  assert.equal(writes(session).length, 0)
})

test('createRecord lists all validation errors when a record has several problems', async () => {
  const session = fakeSession()
  const validate = async () => ({
    valid: false,
    error: 'Record/a is wrong',
    errors: ['Record/a is wrong', 'Record/b is missing'],
  })
  await assert.rejects(
    createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session, { validate })),
    (err) => err.code === 'InvalidRecord' && /Record\/a/.test(err.message) && /Record\/b/.test(err.message),
  )
})

test('createRecord refuses when the Lexicon cannot be found, unless told to skip the check', async () => {
  const validate = async () => ({ valid: false, unresolved: true, error: 'No Lexicon publisher found' })
  const session = fakeSession()
  await assert.rejects(
    createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session, { validate })),
    (err) => err.code === 'LexiconUnresolved',
  )
  const result = await createRecord(
    { collection: COLLECTION, record: note(), ackPublic: true, skipValidation: true },
    deps(session, { validate }),
  )
  assert.equal(result.validated, false)
})

test('createRecord fills in $type and rejects a different one', async () => {
  const session = fakeSession()
  const { text, createdAt } = note()
  await createRecord({ collection: COLLECTION, record: { text, createdAt }, ackPublic: true }, deps(session))
  assert.equal([...session.db.values()][0].$type, COLLECTION)
  await assert.rejects(
    createRecord({ collection: COLLECTION, record: { ...note(), $type: 'other.thing.here' }, ackPublic: true }, deps(session)),
    (err) => err.code === 'InvalidRecord',
  )
})

// --- timestamps ---

test('createRecord refuses a createdAt that is far from the clock, and gives the time to use', async () => {
  const session = fakeSession()
  await assert.rejects(createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session, { now: '2026-12-17T12:00:00.000Z' })), (err) => {
    assert.equal(err.code, 'TimestampOff')
    assert.match(err.message, /2026-12-16T10:00:00\.000Z/)
    assert.match(err.message, /26 hours before/)
    assert.match(err.hint, /2026-12-17T12:00:00Z/)
    assert.match(err.hint, /--as-dated/)
    return true
  })
  assert.equal(writes(session).length, 0)
})

test('createRecord refuses a createdAt in the future too', async () => {
  const session = fakeSession()
  await assert.rejects(createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session, { now: '2026-12-16T09:00:00.000Z' })), (err) => {
    assert.equal(err.code, 'TimestampOff')
    assert.match(err.message, /60 minutes after/)
    return true
  })
  assert.equal(writes(session).length, 0)
})

test('createRecord accepts a createdAt within a few minutes of the clock', async () => {
  const session = fakeSession()
  const result = await createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session, { now: '2026-12-16T10:08:00.000Z' }))
  assert.equal(result.verified, true)
})

test('createRecord with asDated writes an old createdAt as it was given', async () => {
  const session = fakeSession()
  const result = await createRecord({ collection: COLLECTION, record: note(), ackPublic: true, asDated: true }, deps(session, { now: '2027-06-01T00:00:00.000Z' }))
  assert.equal(result.verified, true)
  assert.equal(writes(session)[0].body.record.createdAt, '2026-12-16T10:00:00.000Z')
})

test('createRecord checks the timestamp on a dry run, so a rehearsal fails where the real write would', async () => {
  const session = fakeSession()
  await assert.rejects(createRecord({ collection: COLLECTION, record: note(), ackPublic: true, dryRun: true }, deps(session, { now: '2026-12-17T12:00:00.000Z' })), { code: 'TimestampOff' })
})

test('a record with no createdAt, or one that is not a time, is left to the schema', async () => {
  const session = fakeSession()
  const d = deps(session, { now: '2030-01-01T00:00:00.000Z' })
  assert.equal((await createRecord({ collection: COLLECTION, record: { text: 'no time' }, ackPublic: true }, d)).verified, true)
  assert.equal((await createRecord({ collection: COLLECTION, record: { text: 'odd', createdAt: 'yesterday' }, ackPublic: true }, d)).verified, true)
})

// --- the record key is part of the check ---

test('a record key that is not a valid key is refused before anything is sent', async () => {
  const session = fakeSession()
  for (const rkey of ['not/a valid key', 'a b', '..', 'x'.repeat(513), 'a#b']) {
    await assert.rejects(createRecord({ collection: COLLECTION, record: note(), rkey, ackPublic: true }, deps(session)), { code: 'InvalidRecordKey' }, rkey)
  }
  assert.equal(session.calls.filter((c) => c.kind === 'procedure').length, 0)
})

test('the schema decides the record key: one record per account, or a named kind of key', async () => {
  const session = fakeSession()
  const keyed = (key) => deps(session, { validate: async () => ({ valid: true, resolved: [COLLECTION], keyType: key }) })
  await assert.rejects(createRecord({ collection: COLLECTION, record: note(), rkey: 'mine', ackPublic: true }, keyed('literal:self')), (err) => {
    assert.equal(err.code, 'InvalidRecordKey')
    assert.match(err.hint, /--rkey self/)
    return true
  })
  const made = await createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, keyed('literal:self'))
  assert.match(made.uri, /\/self$/, 'with no --rkey the one allowed key is used')
  await assert.rejects(createRecord({ collection: COLLECTION, record: note('other'), ackPublic: true }, keyed('literal:self')), { code: 'RecordExists' })
  await assert.rejects(createRecord({ collection: COLLECTION, record: note(), rkey: 'not-a-tid', ackPublic: true }, keyed('tid')), { code: 'InvalidRecordKey' })
  await assert.rejects(createRecord({ collection: COLLECTION, record: note(), rkey: 'nodots', ackPublic: true }, keyed('nsid')), { code: 'InvalidRecordKey' })
  assert.equal((await createRecord({ collection: COLLECTION, record: note(), rkey: 'anything-goes', ackPublic: true }, keyed('any'))).verified, true)
})
