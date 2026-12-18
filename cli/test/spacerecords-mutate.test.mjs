// Tests updating, deleting, and undoing records in Spaces (updateRecord,
// deleteRecord, undoEntry): write-log snapshots, ownership checks, delete
// permissions, reversal of Space mutations, and public-undo acknowledgement.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRecord, updateRecord, deleteRecord, undoEntry } from '../src/records.mjs'
import {
  ME,
  OWNER,
  ITEM,
  MINE,
  fakeCid,
  grant,
  fakeSession,
  deps,
  item,
  writes,
  key,
} from './support/spacerecords-fixture.mjs'

test('updateRecord in a Space keeps the previous version in the log', async () => {
  const session = fakeSession({ records: { [key(MINE, 'k1')]: item('coffee') } })
  const d = deps(session)
  const uri = `${MINE}/${ME}/${ITEM}/k1`
  const result = await updateRecord({ uri, record: item('coffee beans') }, d)
  assert.equal(result.verified, true)
  assert.equal(result.space, MINE)
  assert.equal(writes(session)[0].nsid, 'com.atproto.space.putRecord')
  assert.deepEqual(d.journal[0].prev, { cid: fakeCid(item('coffee')), value: item('coffee') })
  assert.equal(session.db.get(key(MINE, 'k1')).text, 'coffee beans')
})

test('updateRecord in a Space refuses a record that does not exist', async () => {
  await assert.rejects(updateRecord({ uri: `${MINE}/${ME}/${ITEM}/nope`, record: item() }, deps(fakeSession())), { code: 'RecordNotFound' })
})

test("updateRecord refuses another member's record in a Space", async () => {
  const session = fakeSession()
  await assert.rejects(updateRecord({ uri: `${MINE}/${OWNER}/${ITEM}/k1`, record: item() }, deps(session)), (err) => {
    assert.equal(err.code, 'NotYourRepo')
    assert.match(err.message, /Each member can change only their own records/)
    return true
  })
  assert.equal(session.calls.length, 0)
})

test('deleteRecord in a Space removes the record, confirms it is gone and keeps its value in the log', async () => {
  const session = fakeSession({ records: { [key(MINE, 'k1')]: item() } })
  const d = deps(session)
  const result = await deleteRecord({ uri: `${MINE}/${ME}/${ITEM}/k1` }, d)
  assert.equal(result.deleted, true)
  assert.equal(result.verified, true)
  assert.equal(session.db.has(key(MINE, 'k1')), false)
  assert.deepEqual(d.journal[0].prev.value, item())
})

test('deleteRecord in a Space needs the delete permission', async () => {
  const session = fakeSession({ scope: `atproto ${grant(MINE, `collection=${ITEM}&action=read_self&action=create`)}`, records: { [key(MINE, 'k1')]: item() } })
  await assert.rejects(deleteRecord({ uri: `${MINE}/${ME}/${ITEM}/k1` }, deps(session)), { code: 'ScopeMissing' })
})

test('undoEntry reverses a create, an update and a delete in a Space', async () => {
  const session = fakeSession()
  const d = deps(session)
  const made = await createRecord({ collection: ITEM, rkey: 'k1', record: item('coffee'), space: MINE }, d)
  await updateRecord({ uri: made.uri, record: item('coffee beans') }, d)
  const undone = await undoEntry({ entry: { id: 'j2', ...d.journal[1] } }, d)
  assert.equal(undone.undid, 'j2')
  assert.equal(session.db.get(key(MINE, 'k1')).text, 'coffee')

  await deleteRecord({ uri: made.uri }, d)
  await undoEntry({ entry: { id: 'j4', ...d.journal[3] } }, d)
  assert.equal(session.db.get(key(MINE, 'k1')).text, 'coffee')

  await updateRecord({ uri: made.uri, record: item('tea') }, d)
  await undoEntry({ entry: { id: 'j1', ...d.journal[0] } }, d).then(
    () => assert.fail('the record changed after the create, so its undo must refuse'),
    (err) => assert.equal(err.code, 'ChangedSince'),
  )
})

test('undoEntry of a public write still needs the public acknowledgement', async () => {
  const session = fakeSession({ scope: `atproto repo:${ITEM}` })
  const entry = { id: 'j9', op: 'create', as: ME, uri: `at://${ME}/${ITEM}/k1`, cid: 'cid-x', prev: null }
  await assert.rejects(undoEntry({ entry }, deps(session)), { code: 'PublicNotAcknowledged' })
})
