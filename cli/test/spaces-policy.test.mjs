// Tests for Space membership and sharing policy changes
// (setMember, removeMember, setSpacePolicy).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setMember, removeMember, setSpacePolicy } from '../src/spaces.mjs'
import { ALICE, BOB, CAROL, TYPE, SPACE, OPEN_POLICY, manage, world, logTo } from './support/spaces-fixture.mjs'

test('setMember gives a new member read access only, and says how to let them write', async () => {
  const w = await world()
  const session = w.session(ALICE, { scope: manage(['update']) })
  const added = await setMember({ space: SPACE, member: CAROL, session, log: logTo([]) })
  assert.deepEqual(added.member, { did: CAROL, read: true, write: false })
  assert.match(added.note, /cannot add to it/)
  assert.match(added.note, /--can-write/)
  assert.deepEqual(w.spaces.get(SPACE).members.get(CAROL), { read: true, write: false })
  const upgraded = await setMember({ space: SPACE, member: CAROL, canWrite: true, session, log: logTo([]) })
  assert.deepEqual(upgraded.member, { did: CAROL, read: true, write: true })
  assert.deepEqual(upgraded.was, { read: true, write: false })
})

test('setMember adds a member, read-only when asked, and logs what the member had before', async () => {
  const w = await world()
  const journal = []
  const session = w.session(ALICE, { scope: manage(['update']) })
  const added = await setMember({ space: SPACE, member: CAROL, session, log: logTo(journal) })
  assert.deepEqual(added.member, { did: CAROL, read: true, write: false })
  assert.deepEqual(w.spaces.get(SPACE).members.get(CAROL), { read: true, write: false })
  assert.deepEqual(journal[0], { op: 'space', as: ALICE, uri: SPACE, action: 'add', member: CAROL, read: true, write: false, prev: null })

  await setMember({ space: SPACE, member: CAROL, canWrite: true, session, log: logTo(journal) })
  assert.deepEqual(journal[1].prev, { read: true, write: false })
  assert.equal(w.spaces.get(SPACE).members.get(CAROL).write, true)
})

test('setMember and removeMember are for the owner only', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: `atproto space:${TYPE}?authority=*&action=read_self&manage=update` })
  await assert.rejects(setMember({ space: SPACE, member: CAROL, session, log: logTo([]) }), (err) => {
    assert.equal(err.code, 'NotSpaceOwner')
    assert.match(err.message, new RegExp(ALICE))
    return true
  })
  await assert.rejects(removeMember({ space: SPACE, member: CAROL, session, log: logTo([]) }), { code: 'NotSpaceOwner' })
  assert.equal(session.calls.length, 0)
})

test('setMember on a personal Space says how to share it first', async () => {
  const w = await world()
  const personal = `at:space/${ALICE}/${TYPE}/gifts`
  w.addSpace(personal)
  await assert.rejects(setMember({ space: personal, member: BOB, session: w.session(ALICE, { scope: manage(['update']) }), log: logTo([]) }), (err) => {
    assert.equal(err.code, 'NotShared')
    assert.match(err.hint, /atagent space policy .* --members/)
    return true
  })
})

test('removeMember takes a member off the list and logs what they had', async () => {
  const w = await world()
  const journal = []
  const result = await removeMember({ space: SPACE, member: BOB, confirm: true, session: w.session(ALICE, { scope: manage(['update']) }), log: logTo(journal) })
  assert.equal(result.removed, BOB)
  assert.equal(w.spaces.get(SPACE).members.has(BOB), false)
  assert.deepEqual(journal[0].prev, { read: true, write: true })
  assert.match(result.note, /keep .* already/i)
})

test('removeMember says when the account was not a member', async () => {
  const w = await world()
  await assert.rejects(removeMember({ space: SPACE, member: CAROL, session: w.session(ALICE, { scope: manage(['update']) }), log: logTo([]) }), { code: 'NotAMember' })
})

test('setSpacePolicy turns a personal Space into a shared one', async () => {
  const w = await world()
  const personal = `at:space/${ALICE}/${TYPE}/gifts`
  w.addSpace(personal)
  const journal = []
  const result = await setSpacePolicy({ space: personal, kind: 'members', session: w.session(ALICE, { scope: manage(['update']) }), log: logTo(journal) })
  assert.equal(result.kind, 'members')
  assert.equal(w.spaces.get(personal).policy.$type, 'com.atproto.memberspace.policy')
  assert.equal(journal[0].action, 'policy')
  assert.equal(journal[0].prev.$type, 'com.atproto.personalspace.policy')
})

test('setSpacePolicy refuses to drop a member list unless told the person agreed', async () => {
  const w = await world()
  const session = w.session(ALICE, { scope: manage(['update']) })
  await assert.rejects(setSpacePolicy({ space: SPACE, kind: 'personal', session, log: logTo([]) }), (err) => {
    assert.equal(err.code, 'ConfirmNeeded')
    assert.match(err.message, /1 member/)
    return true
  })
  assert.equal(w.spaces.get(SPACE).policy.$type, 'com.atproto.memberspace.policy')
  await setSpacePolicy({ space: SPACE, kind: 'personal', confirm: true, session, log: logTo([]) })
  assert.equal(w.spaces.get(SPACE).policy.$type, 'com.atproto.personalspace.policy')
})

test('setSpacePolicy run again on a shared Space keeps every setting it was not asked to change', async () => {
  const w = await world()
  w.spaces.get(SPACE).policy = OPEN_POLICY
  const result = await setSpacePolicy({ space: SPACE, kind: 'members', session: w.session(ALICE, { scope: manage(['update']) }), log: logTo([]) })
  assert.deepEqual(w.spaces.get(SPACE).policy, OPEN_POLICY)
  assert.match(result.whoCanRead, /^Anyone/)
})

test('setSpacePolicy opens a Space to anyone only when told the person knows', async () => {
  const w = await world()
  const session = w.session(ALICE, { scope: manage(['update']) })
  const journal = []
  await assert.rejects(setSpacePolicy({ space: SPACE, kind: 'members', anyoneCanRead: true, session, log: logTo(journal) }), (err) => {
    assert.equal(err.code, 'PublicNotAcknowledged')
    assert.match(err.hint, /--public/)
    return true
  })
  assert.notEqual(w.spaces.get(SPACE).policy.publicRead, true)
  const result = await setSpacePolicy({ space: SPACE, kind: 'members', anyoneCanRead: true, ackPublic: true, session, log: logTo(journal) })
  assert.equal(w.spaces.get(SPACE).policy.publicRead, true)
  assert.match(result.whoCanRead, /^Anyone/)
  assert.equal(journal.length, 1)
})

test('setSpacePolicy closes an open Space again, and can show or hide the member list', async () => {
  const w = await world()
  w.spaces.get(SPACE).policy = OPEN_POLICY
  const session = w.session(ALICE, { scope: manage(['update']) })
  await setSpacePolicy({ space: SPACE, kind: 'members', anyoneCanRead: false, showMembers: true, session, log: logTo([]) })
  const policy = w.spaces.get(SPACE).policy
  assert.equal(policy.publicRead, false)
  assert.equal(policy.publishMembers, true)
  assert.deepEqual(policy.allowedApps, OPEN_POLICY.allowedApps)
  await setSpacePolicy({ space: SPACE, kind: 'members', hideMembers: true, session, log: logTo([]) })
  assert.equal(w.spaces.get(SPACE).policy.publishMembers, false)
  // Members still need to see whether the Space is open to anyone.
  assert.equal(w.spaces.get(SPACE).policy.publishPolicy, true)
})

test('removeMember and a change of who decides both wait for the person', async () => {
  const w = await world()
  const session = w.session(ALICE, { scope: manage(['update']) })
  await assert.rejects(removeMember({ space: SPACE, member: BOB, session, log: logTo([]) }), (err) => {
    assert.equal(err.code, 'ConfirmNeeded')
    assert.match(err.message, /can no longer read/)
    return true
  })
  assert.equal(w.spaces.get(SPACE).members.has(BOB), true)

  const managed = `at:space/${ALICE}/${TYPE}/club`
  w.addSpace(managed, { policy: { $type: 'com.atproto.managedspace.policy', managingApp: 'did:web:club.example' } })
  for (const kind of ['personal', 'members']) {
    await assert.rejects(setSpacePolicy({ space: managed, kind, session, log: logTo([]) }), (err) => {
      assert.equal(err.code, 'ConfirmNeeded')
      assert.match(err.message, /app/)
      return true
    })
  }
  assert.equal(w.spaces.get(managed).policy.$type, 'com.atproto.managedspace.policy')
})
