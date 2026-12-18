// Tests core repository record writes (createRecord, updateRecord, deleteRecord):
// persistence, write logging, idempotency, dry runs, compare-and-swap, ownership
// checks, and dropped-connection reconciliation.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRecord, updateRecord, deleteRecord } from '../src/records.mjs'
import { ME, COLLECTION, fakeCid, fakeSession, deps, note, writes, lostEverything } from './support/records-fixture.mjs'

test('createRecord writes, reads back and reports who acted', async () => {
  const session = fakeSession()
  const result = await createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session))
  assert.match(result.uri, new RegExp(`^at://${ME}/${COLLECTION}/[2-7a-z]{13}$`))
  assert.equal(result.cid, fakeCid(note()))
  assert.equal(result.verified, true)
  assert.equal(result.as, ME)
  assert.equal(session.db.size, 1)
})

test('createRecord logs the write', async () => {
  const session = fakeSession()
  const d = deps(session)
  const result = await createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, d)
  assert.equal(d.journal.length, 1)
  assert.deepEqual(
    { op: d.journal[0].op, as: d.journal[0].as, uri: d.journal[0].uri, cid: d.journal[0].cid, prev: d.journal[0].prev },
    { op: 'create', as: ME, uri: result.uri, cid: result.cid, prev: null },
  )
  assert.equal(result.logId, 'j1')
})

test('createRecord with a key that already holds the same record reports it and writes nothing', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/book1`]: note() } })
  const d = deps(session)
  const result = await createRecord({ collection: COLLECTION, rkey: 'book1', record: note(), ackPublic: true }, d)
  assert.equal(result.alreadyPresent, true)
  assert.equal(writes(session).length, 0)
  assert.equal(d.journal.length, 0)
})

test('createRecord with a key that holds a different record refuses', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/book1`]: note('something else') } })
  await assert.rejects(
    createRecord({ collection: COLLECTION, rkey: 'book1', record: note(), ackPublic: true }, deps(session)),
    (err) => err.code === 'RecordExists',
  )
  assert.equal(writes(session).length, 0)
})

test('createRecord recovers when the connection drops after the server applied the write', async () => {
  const session = fakeSession()
  session.dropConnection = 'after'
  const d = deps(session)
  const result = await createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, d)
  assert.equal(result.reconciled, true)
  assert.equal(result.verified, true)
  assert.equal(session.db.size, 1)
  assert.equal(d.journal.length, 1)
})

test('createRecord says a retry is safe when the connection dropped and nothing was written', async () => {
  const session = fakeSession()
  session.dropConnection = 'before'
  const d = deps(session)
  await assert.rejects(
    createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, d),
    (err) => err.code === 'WriteNotApplied',
  )
  assert.equal(session.db.size, 0)
  assert.equal(d.journal.length, 0)
})

test('createRecord with dryRun shows the request and writes nothing', async () => {
  const session = fakeSession()
  const d = deps(session)
  const result = await createRecord({ collection: COLLECTION, record: note(), ackPublic: true, dryRun: true }, d)
  assert.equal(result.dryRun, true)
  assert.equal(result.request.collection, COLLECTION)
  assert.equal(writes(session).length, 0)
  assert.equal(d.journal.length, 0)
})

test('a write whose outcome is unknown is still logged, marked as unknown', async () => {
  const session = fakeSession()
  const d = deps(session)
  lostEverything(session)
  await assert.rejects(createRecord({ collection: COLLECTION, record: note(), rkey: 'k1', ackPublic: true }, d), (err) => {
    assert.equal(err.code, 'OutcomeUnknown')
    assert.match(err.hint, /atagent get/)
    return true
  })
  assert.equal(d.journal.length, 1)
  assert.equal(d.journal[0].op, 'create')
  assert.equal(d.journal[0].outcome, 'unknown')
  assert.equal(d.journal[0].uri, `at://${ME}/${COLLECTION}/k1`)
})

test('updateRecord keeps the previous version in the log and swaps against it', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/n1`]: note('old') } })
  const d = deps(session)
  const result = await updateRecord({ uri: `at://${ME}/${COLLECTION}/n1`, record: note('new'), ackPublic: true }, d)
  assert.equal(result.verified, true)
  assert.equal(session.db.get(`${COLLECTION}/n1`).text, 'new')
  assert.equal(writes(session)[0].body.swapRecord, fakeCid(note('old')))
  assert.deepEqual(d.journal[0].prev, { cid: fakeCid(note('old')), value: note('old') })
  assert.equal(d.journal[0].op, 'update')
})

test('updateRecord refuses a record that does not exist', async () => {
  const session = fakeSession()
  await assert.rejects(
    updateRecord({ uri: `at://${ME}/${COLLECTION}/missing`, record: note(), ackPublic: true }, deps(session)),
    (err) => err.code === 'RecordNotFound',
  )
})

test("updateRecord refuses another account's record", async () => {
  const session = fakeSession()
  await assert.rejects(
    updateRecord({ uri: `at://did:plc:someoneelse/${COLLECTION}/n1`, record: note(), ackPublic: true }, deps(session)),
    (err) => err.code === 'NotYourRepo',
  )
  assert.equal(session.calls.length, 0)
})

test('deleteRecord removes the record, confirms it is gone and keeps its value in the log', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/n1`]: note('bye') } })
  const d = deps(session)
  const result = await deleteRecord({ uri: `at://${ME}/${COLLECTION}/n1`, ackPublic: true }, d)
  assert.equal(result.verified, true)
  assert.equal(session.db.size, 0)
  assert.deepEqual(d.journal[0].prev, { cid: fakeCid(note('bye')), value: note('bye') })
  assert.equal(d.journal[0].cid, null)
})

test('put and delete can be told the version they expect, and refuse if it moved', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/k1`]: note('now') } })
  const d = deps(session)
  const uri = `at://${ME}/${COLLECTION}/k1`
  await assert.rejects(updateRecord({ uri, record: note('mine'), ackPublic: true, expectCid: 'bafy-older' }, d), { code: 'ChangedSince' })
  await assert.rejects(deleteRecord({ uri, ackPublic: true, expectCid: 'bafy-older' }, d), { code: 'ChangedSince' })
  assert.equal(writes(session).length, 0)
})
