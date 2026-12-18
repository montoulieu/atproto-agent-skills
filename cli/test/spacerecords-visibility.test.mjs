// Tests Space read-visibility guards for record writes: open Spaces requiring
// --public acknowledgement, closed Spaces rejecting --public, and Spaces whose
// readers cannot be seen refusing writes with reason-specific guidance.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRecord, updateRecord, deleteRecord } from '../src/records.mjs'
import {
  ME,
  ITEM,
  MINE,
  THEIRS,
  FULL,
  fakeSession,
  deps,
  item,
  writes,
  key,
} from './support/spacerecords-fixture.mjs'

// --- a Space that anyone may read is not private ---

const OPEN = { open: true, whoCanRead: 'Anyone: this Space is open for any account to read.' }

test('a write into a Space anyone may read is refused until the person knows it is not private', async () => {
  const session = fakeSession()
  const d = deps(session, { spaceAccess: async () => OPEN })
  await assert.rejects(createRecord({ collection: ITEM, record: item(), space: MINE }, d), (err) => {
    assert.equal(err.code, 'SpaceIsOpen')
    assert.match(err.message, /[Aa]nyone can read/)
    assert.match(err.hint, /--public/)
    return true
  })
  assert.equal(writes(session).length, 0)
})

test('with --public a record goes into an open Space, and the result says who can read it', async () => {
  const session = fakeSession()
  const d = deps(session, { spaceAccess: async () => OPEN })
  const result = await createRecord({ collection: ITEM, record: item(), space: MINE, ackPublic: true }, d)
  assert.equal(result.verified, true)
  assert.match(result.whoCanRead, /^Anyone/)
})

test('changing a record in an open Space needs --public too; deleting one does not', async () => {
  const session = fakeSession({ records: { [key(MINE, 'k1')]: item('old') } })
  const d = deps(session, { spaceAccess: async () => OPEN })
  const uri = `${MINE}/${ME}/${ITEM}/k1`
  await assert.rejects(updateRecord({ uri, record: item('new') }, d), { code: 'SpaceIsOpen' })
  assert.equal((await updateRecord({ uri, record: item('new'), ackPublic: true }, d)).verified, true)
  assert.equal((await deleteRecord({ uri }, d)).deleted, true)
})

test('--public with a Space that is known to be closed is still a mistake', async () => {
  const session = fakeSession()
  for (const access of [{ open: false }]) {
    const d = deps(session, { spaceAccess: async () => access })
    await assert.rejects(createRecord({ collection: ITEM, record: item(), space: MINE, ackPublic: true }, d), (err) => {
      assert.equal(err.code, 'PublicOrSpace')
      assert.match(err.hint, /only .* anyone may read/)
      return true
    })
  }
  assert.equal(writes(session).length, 0)
})

test('a closed Space is written as before, with nothing said about the public', async () => {
  const session = fakeSession()
  const result = await createRecord({ collection: ITEM, record: item(), space: MINE }, deps(session, { spaceAccess: async () => ({ open: false }) }))
  assert.equal(result.verified, true)
  assert.equal(result.whoCanRead, undefined)
})

// --- a Space whose readers cannot be seen is not known to be private ---

const UNSEEN = { open: 'unknown', why: 'no-read-permission' }
const theirs = () => fakeSession({ scope: FULL(THEIRS) })

test('a write into a Space whose readers cannot be seen is refused, and says how to find out', async () => {
  const session = theirs()
  const d = deps(session, { spaceAccess: async () => UNSEEN })
  await assert.rejects(createRecord({ collection: ITEM, record: item(), space: THEIRS }, d), (err) => {
    assert.equal(err.code, 'SpaceVisibilityUnknown')
    assert.match(err.message, /cannot see who may read/)
    assert.match(err.hint, /atagent login .* --space .* --read/)
    assert.match(err.hint, /--public/)
    return true
  })
  assert.equal(writes(session).length, 0)
})

test('with --public a record goes into such a Space, and the result says its readers are unknown', async () => {
  const session = theirs()
  const d = deps(session, { spaceAccess: async () => UNSEEN })
  const result = await createRecord({ collection: ITEM, record: item(), space: THEIRS, ackPublic: true }, d)
  assert.equal(result.verified, true)
  assert.match(result.whoCanRead, /^Unknown/)
})

test('changing a record there is refused the same way; deleting one is not', async () => {
  const session = fakeSession({ scope: FULL(THEIRS), records: { [key(THEIRS, 'k1')]: item('old') } })
  const d = deps(session, { spaceAccess: async () => UNSEEN })
  const uri = `${THEIRS}/${ME}/${ITEM}/k1`
  await assert.rejects(updateRecord({ uri, record: item('new') }, d), { code: 'SpaceVisibilityUnknown' })
  assert.equal((await updateRecord({ uri, record: item('new'), ackPublic: true }, d)).verified, true)
  assert.equal((await deleteRecord({ uri }, d)).deleted, true)
})

test('each reason a Space cannot be seen into gets its own advice', async () => {
  const session = theirs()
  const hintFor = async (access) => {
    let hint
    await assert.rejects(createRecord({ collection: ITEM, record: item(), space: THEIRS }, deps(session, { spaceAccess: async () => access })), (err) => {
      assert.equal(err.code, 'SpaceVisibilityUnknown')
      hint = err.hint
      return true
    })
    return hint
  }
  assert.match(await hintFor({ open: 'unknown', why: 'not-published' }), /owner/)
  assert.doesNotMatch(await hintFor({ open: 'unknown', why: 'not-published' }), /atagent login/)
  assert.match(await hintFor({ open: 'unknown', why: 'unreachable', detail: 'fetch failed' }), /[Tt]ry again/)
  assert.equal(writes(session).length, 0)
})

test('with no way to ask who can read a Space, a write is refused, not assumed private', async () => {
  const session = theirs()
  const d = deps(session, { spaceAccess: undefined })
  await assert.rejects(createRecord({ collection: ITEM, record: item(), space: THEIRS }, d), { code: 'SpaceVisibilityUnknown' })
  assert.equal(writes(session).length, 0)
})
