// Tests for Space creation, deletion, and write reconciliation when a server
// response is lost (createSpace, deleteSpace).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSpace, deleteSpace } from '../src/spaces.mjs'
import { ALICE, BOB, TYPE, SPACE, readOwn, manage, world, logTo, dropAfter } from './support/spaces-fixture.mjs'

test('createSpace makes a personal Space by default and logs it', async () => {
  const w = await world()
  const journal = []
  const session = w.session(BOB, { scope: manage(['create']) })
  const result = await createSpace({ type: TYPE, key: 'gifts', session, log: logTo(journal) })
  const space = `at:space/${BOB}/${TYPE}/gifts`
  assert.equal(result.space, space)
  assert.equal(result.kind, 'personal')
  assert.equal(result.logId, 'j1')
  assert.deepEqual(w.spaces.get(space).policy, { $type: 'com.atproto.personalspace.policy' })
  assert.deepEqual(journal[0], { op: 'space', as: BOB, uri: space, action: 'create', kind: 'personal' })
})

test('createSpace makes a Space with a member list when asked, and picks a key itself', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: manage(['create']) })
  const result = await createSpace({ type: TYPE, kind: 'members', session, log: logTo([]) })
  assert.match(result.space, new RegExp(`^at:space/${BOB}/${TYPE}/[234567a-z]{13}$`))
  assert.equal(w.spaces.get(result.space).policy.$type, 'com.atproto.memberspace.policy')
})

test('createSpace needs the permission to create Spaces of that type', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: readOwn, handle: 'bob.test' })
  await assert.rejects(createSpace({ type: TYPE, key: 'gifts', session, log: logTo([]) }), (err) => {
    assert.equal(err.code, 'ScopeMissing')
    assert.ok(err.hint.includes(`space:${TYPE}?skey=gifts&action=read_self&manage=create"`), err.hint)
    return true
  })
  assert.equal(session.calls.length, 0)
})

test('createSpace with a sign-in for one key makes that Space and asks for the key when it is left out', async () => {
  const w = await world()
  const scope = `atproto space:${TYPE}?skey=todo&action=read_self&manage=create`
  const session = w.session(BOB, { scope })
  await assert.rejects(createSpace({ type: TYPE, session, log: logTo([]) }), (err) => {
    assert.equal(err.code, 'KeyNeeded')
    assert.match(err.message, /"todo"/)
    assert.match(err.hint, new RegExp(`atagent space create ${TYPE} --key todo`))
    return true
  })
  assert.equal(session.calls.length, 0)
  const result = await createSpace({ type: TYPE, key: 'todo', session, log: logTo([]) })
  assert.equal(result.space, `at:space/${BOB}/${TYPE}/todo`)
})

test('createSpace with a sign-in for one key says which key it covers when another is asked for', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: `atproto space:${TYPE}?skey=todo&action=read_self&manage=create` })
  await assert.rejects(createSpace({ type: TYPE, key: 'other', session, log: logTo([]) }), (err) => {
    assert.equal(err.code, 'ScopeMissing')
    assert.match(err.hint, /covers only the key "todo"/)
    return true
  })
  assert.equal(session.calls.length, 0)
})

test('createSpace with no key and no permission asks for the whole type', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: readOwn })
  await assert.rejects(createSpace({ type: TYPE, session, log: logTo([]) }), (err) => {
    assert.equal(err.code, 'ScopeMissing')
    assert.ok(err.hint.includes(`space:${TYPE}?action=read_self&manage=create"`), err.hint)
    return true
  })
})

test('createSpace says when the Space is already there', async () => {
  const w = await world()
  const session = w.session(ALICE, { scope: manage(['create']) })
  await assert.rejects(createSpace({ type: TYPE, key: 'groceries', session, log: logTo([]) }), (err) => {
    assert.equal(err.code, 'SpaceExists')
    assert.match(err.hint, /atagent space show/)
    return true
  })
})

test('createSpace can make a Space anyone may read, with the same acknowledgement', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: manage(['create']) })
  await assert.rejects(createSpace({ type: TYPE, key: 'open', kind: 'members', anyoneCanRead: true, session, log: logTo([]) }), { code: 'PublicNotAcknowledged' })
  const result = await createSpace({ type: TYPE, key: 'open', kind: 'members', anyoneCanRead: true, ackPublic: true, session, log: logTo([]) })
  assert.equal(w.spaces.get(result.space).policy.publicRead, true)
  assert.match(result.whoCanRead, /^Anyone/)
  await assert.rejects(createSpace({ type: TYPE, key: 'p', kind: 'personal', anyoneCanRead: true, ackPublic: true, session, log: logTo([]) }), { code: 'Usage' })
})

test('createSpace finds the Space it made when the answer was lost', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: manage(['create']) })
  dropAfter(session, 'com.atproto.space.createSpace', { apply: true })
  const journal = []
  const result = await createSpace({ type: TYPE, key: 'gifts', session, log: logTo(journal) })
  assert.equal(result.space, `at:space/${BOB}/${TYPE}/gifts`)
  assert.equal(result.reconciled, true)
  assert.equal(journal.length, 1)
})

test('createSpace says a retry is safe when nothing was made, and names the key it chose', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: manage(['create']) })
  dropAfter(session, 'com.atproto.space.createSpace', { apply: false })
  await assert.rejects(createSpace({ type: TYPE, session, log: logTo([]) }), (err) => {
    assert.equal(err.code, 'WriteNotApplied')
    assert.match(err.hint, new RegExp(`atagent space create ${TYPE.replaceAll('.', '\\.')} --key [234567a-z]{13}`))
    return true
  })
})

test('deleteSpace needs to be told the person agreed, then deletes and logs', async () => {
  const w = await world()
  const journal = []
  const session = w.session(ALICE, { scope: manage(['delete']) })
  await assert.rejects(deleteSpace({ space: SPACE, session, log: logTo(journal) }), (err) => {
    assert.equal(err.code, 'ConfirmNeeded')
    assert.match(err.message, /cannot be undone/)
    return true
  })
  assert.equal(w.spaces.has(SPACE), true)
  const result = await deleteSpace({ space: SPACE, confirm: true, session, log: logTo(journal) })
  assert.equal(result.deleted, true)
  assert.equal(w.spaces.has(SPACE), false)
  assert.equal(journal[0].action, 'delete')
  assert.match(result.note, /members keep their own records/i)
})

test('a change to a Space whose answer was lost is logged as unknown', async () => {
  const w = await world()
  const session = w.session(ALICE, { scope: manage(['delete']) })
  dropAfter(session, 'com.atproto.space.deleteSpace', { apply: true })
  const journal = []
  await assert.rejects(deleteSpace({ space: SPACE, confirm: true, session, log: logTo(journal) }), (err) => {
    assert.equal(err.code, 'OutcomeUnknown')
    assert.match(err.hint, /space show/)
    return true
  })
  assert.equal(journal.length, 1)
  assert.equal(journal[0].action, 'delete')
  assert.equal(journal[0].outcome, 'unknown')
})
