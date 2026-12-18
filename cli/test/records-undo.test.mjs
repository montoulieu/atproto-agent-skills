// Tests undoEntry: reversing logged creates, updates, and deletes, preserving
// original timestamps, dry-run rehearsals, and refusing expired, modified,
// unknown-outcome, incomplete, or foreign entries.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRecord, updateRecord, deleteRecord, undoEntry } from '../src/records.mjs'
import { ME, COLLECTION, fakeSession, deps, note, writes } from './support/records-fixture.mjs'

test('undoEntry of a create deletes the record', async () => {
  const session = fakeSession({ scope: `atproto repo:${COLLECTION}` })
  const d = deps(session)
  const created = await createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, d)
  const result = await undoEntry({ entry: { id: 'j1', ...d.journal[0] }, ackPublic: true }, d)
  assert.equal(result.undid, 'j1')
  assert.equal(session.db.size, 0)
  assert.equal(d.journal[1].undoes, 'j1')
  assert.equal(created.verified, true)
})

test('undoEntry of an update restores the previous value', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/n1`]: note('old') } })
  const d = deps(session)
  await updateRecord({ uri: `at://${ME}/${COLLECTION}/n1`, record: note('new'), ackPublic: true }, d)
  const undone = await undoEntry({ entry: { id: 'j1', ...d.journal[0] }, ackPublic: true }, d)
  assert.equal(session.db.get(`${COLLECTION}/n1`).text, 'old')
  assert.equal(undone.validated, false)
  assert.match(undone.validationNote, /restor/i)
})

test('undoEntry of a delete puts the record back under the same key', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/n1`]: note('keep me') } })
  const d = deps(session)
  await deleteRecord({ uri: `at://${ME}/${COLLECTION}/n1`, ackPublic: true }, d)
  await undoEntry({ entry: { id: 'j1', ...d.journal[0] }, ackPublic: true }, d)
  assert.deepEqual(session.db.get(`${COLLECTION}/n1`), note('keep me'))
})

test('undoing a delete puts the record back with the time it had, however long ago', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/k1`]: note('old') } })
  const d = deps(session, { now: '2028-01-01T00:00:00.000Z' })
  await deleteRecord({ uri: `at://${ME}/${COLLECTION}/k1`, ackPublic: true }, d)
  const entry = { id: 'j1', ...d.journal[0] }
  await undoEntry({ entry, ackPublic: true }, d)
  assert.equal(session.db.get(`${COLLECTION}/k1`).createdAt, '2026-12-16T10:00:00.000Z')
})

test('undoEntry of a delete whose old value was dropped sends nothing and says how to make the record again', async () => {
  const session = fakeSession()
  const d = deps(session)
  const gone = { id: 'j9', op: 'delete', as: ME, uri: `at://${ME}/${COLLECTION}/n1`, cid: null, prev: { cid: 'cid-old', value: null, dropped: 'expired' } }
  await assert.rejects(undoEntry({ entry: gone, ackPublic: true }, d), (err) => {
    assert.equal(err.code, 'UndoExpired')
    assert.match(err.message, /14 days/)
    assert.ok(err.hint.includes(`atagent create ${COLLECTION} <file> --public --rkey n1`), err.hint)
    return true
  })
  const SPACE = `at:space/${ME}/com.example.lists.list/groceries`
  const inSpace = { ...gone, uri: `${SPACE}/${ME}/${COLLECTION}/n2`, prev: { cid: 'cid-old', value: null, dropped: 'forgotten' } }
  await assert.rejects(undoEntry({ entry: inSpace }, d), (err) => {
    assert.equal(err.code, 'UndoExpired')
    assert.match(err.message, /log forget/)
    assert.ok(err.hint.includes(`atagent create ${COLLECTION} <file> --space ${SPACE} --rkey n2`), err.hint)
    return true
  })
  assert.equal(session.calls.length, 0)
})

test('undoEntry refuses when the record has changed since the logged write', async () => {
  const session = fakeSession()
  const d = deps(session)
  const created = await createRecord({ collection: COLLECTION, record: note('mine'), ackPublic: true }, d)
  const rkey = created.uri.split('/').pop()
  session.db.set(`${COLLECTION}/${rkey}`, note('edited elsewhere'))
  await assert.rejects(
    undoEntry({ entry: { id: 'j1', ...d.journal[0] }, ackPublic: true }, d),
    (err) => err.code === 'ChangedSince',
  )
  assert.equal(session.db.size, 1)
})

test("undoEntry refuses an entry written by another account", async () => {
  const session = fakeSession()
  const entry = { id: 'j9', op: 'create', as: 'did:plc:other', uri: `at://did:plc:other/${COLLECTION}/x`, cid: 'c', prev: null }
  await assert.rejects(undoEntry({ entry, ackPublic: true }, deps(session)), (err) => err.code === 'NotYourRepo')
})

test('undo refuses an entry whose outcome was never known', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/k1`]: note() } })
  const entry = { id: 'j1', op: 'create', as: ME, uri: `at://${ME}/${COLLECTION}/k1`, cid: null, prev: null, outcome: 'unknown' }
  await assert.rejects(undoEntry({ entry, ackPublic: true }, deps(session)), (err) => {
    assert.equal(err.code, 'OutcomeUnknown')
    assert.match(err.hint, /atagent get/)
    return true
  })
  assert.equal(writes(session).length, 0)
})

test('undo refuses when the log does not say which version was written', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/k1`]: note('changed by someone else') } })
  const entry = { id: 'j1', op: 'create', as: ME, uri: `at://${ME}/${COLLECTION}/k1`, cid: null, prev: null }
  await assert.rejects(undoEntry({ entry, ackPublic: true }, deps(session)), { code: 'CannotUndo' })
  assert.equal(writes(session).length, 0)
})

test('a dry run of an undo says what it would do, not that it did it', async () => {
  const session = fakeSession()
  const d = deps(session)
  const made = await createRecord({ collection: COLLECTION, record: note(), rkey: 'k1', ackPublic: true }, d)
  const entry = { id: made.logId, ...d.journal[0] }
  const rehearsal = await undoEntry({ entry, ackPublic: true, dryRun: true }, d)
  assert.equal(rehearsal.undid, undefined)
  assert.equal(rehearsal.wouldUndo, made.logId)
  assert.equal(rehearsal.dryRun, true)
  assert.equal(session.db.has(`${COLLECTION}/k1`), true)
})
