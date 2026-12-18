// Tests for discovering Spaces, inspecting Space details, and checking
// whether anyone may read a Space (listSpaces, showSpace, spaceAccess).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listSpaces, showSpace, spaceAccess } from '../src/spaces.mjs'
import { ALICE, BOB, TYPE, SPACE, MEMBERS, OPEN_POLICY, readAll, readOwn, world } from './support/spaces-fixture.mjs'

test('listSpaces asks the server only for grants that cover every key, and takes a named Space from the grant itself', async () => {
  const w = await world()
  const mine = `at:space/${BOB}/${TYPE}/gifts`
  w.addSpace(mine)
  const session = w.session(BOB, { scope: `atproto space:${TYPE}?action=read_self space:${TYPE}?authority=${ALICE}&skey=groceries&action=read` })
  const result = await listSpaces({ session })
  assert.deepEqual(result.spaces, [
    { space: SPACE, type: TYPE, owner: ALICE, key: 'groceries', own: false, from: 'sign-in' },
    { space: mine, type: TYPE, owner: BOB, key: 'gifts', own: true, from: 'server' },
  ])
  // A server refuses a listing the grant does not cover for every key, so the
  // grant that names one Space is not asked about.
  assert.deepEqual(session.calls.map((c) => c.params), [{ spaceType: TYPE, spaceDid: BOB, limit: 100 }])
})

test('listSpaces with a grant for one Space needs no server call', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: readAll })
  const result = await listSpaces({ session })
  assert.deepEqual(result.spaces.map((s) => [s.key, s.from]), [['groceries', 'sign-in']])
  assert.equal(session.calls.length, 0)
})

test('listSpaces leaves out a Space the sign-in does not cover, even when the server returns it', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: `atproto space:${TYPE}?authority=${ALICE}&action=read_self` })
  const call = session.call
  session.call = async (...args) => {
    const page = await call(...args)
    return { ...page, spaces: [...page.spaces, { space: `at:space/${ALICE}/com.other.type/x` }] }
  }
  const result = await listSpaces({ session })
  assert.deepEqual(result.spaces.map((s) => s.key), ['groceries'])
  assert.equal(result.spaces[0].from, 'server')
  assert.equal('note' in result, false)
})

test('listSpaces notes when the sign-in covers only owned Spaces', async () => {
  const w = await world()
  const mine = `at:space/${BOB}/${TYPE}/gifts`
  w.addSpace(mine)
  const session = w.session(BOB, { scope: `atproto space:*?authority=${BOB}&action=read` })
  const result = await listSpaces({ session })
  assert.deepEqual(result.spaces.map((s) => s.key), ['gifts'])
  assert.match(result.note, /own Spaces/i)
})

test('listSpaces with no Space permission says how to get one', async () => {
  const w = await world()
  await assert.rejects(listSpaces({ session: w.session(BOB, { scope: 'atproto repo:a.b.c' }) }), (err) => {
    assert.equal(err.code, 'ScopeMissing')
    assert.match(err.hint, /atagent login .* --space/)
    return true
  })
})

test('showSpace tells the owner the kind of Space, its members and who has written', async () => {
  const w = await world()
  const scope = `atproto space:${TYPE}?action=read`
  const shown = await showSpace({ space: SPACE, session: w.session(ALICE, { scope }), net: w.net })
  assert.equal(shown.kind, 'members')
  assert.equal(shown.youAre, 'owner')
  assert.deepEqual(shown.members, [{ did: BOB, read: true, write: true }])
  assert.deepEqual(shown.writers.sort(), [ALICE, BOB])
  assert.match(shown.whoCanRead, /owner and the members listed/)
})

test('showSpace describes a personal Space', async () => {
  const w = await world()
  const personal = `at:space/${ALICE}/${TYPE}/gifts`
  w.addSpace(personal)
  const shown = await showSpace({ space: personal, session: w.session(ALICE, { scope: `atproto space:${TYPE}?action=read_self` }), net: w.net })
  assert.equal(shown.kind, 'personal')
  assert.equal(shown.members, undefined)
  assert.match(shown.whoCanRead, /Only the owner/)
  assert.equal(shown.writers, undefined, 'writers are not asked for without the "read" permission')
})

test('showSpace tells a member what a member can know', async () => {
  const w = await world()
  const shown = await showSpace({ space: SPACE, session: w.session(BOB, { scope: readAll }), net: w.net })
  assert.equal(shown.youAre, 'member')
  assert.equal(shown.kind, 'unknown')
  assert.match(shown.note, /Only the owner can see/)
  assert.deepEqual(shown.writers.sort(), [ALICE, BOB])
})

test('showSpace reads the published member list when the owner publishes it', async () => {
  const w = await world()
  w.put(SPACE, ALICE, 'com.atproto.space.policy', 'self', { $type: 'com.atproto.space.policy', policy: MEMBERS })
  w.put(SPACE, ALICE, 'com.atproto.memberspace.member', BOB, { $type: 'com.atproto.memberspace.member', read: true, write: true })
  const shown = await showSpace({ space: SPACE, session: w.session(BOB, { scope: readAll }), net: w.net })
  assert.equal(shown.kind, 'members')
  assert.deepEqual(shown.members, [{ did: BOB, read: true, write: true }])
})

test('showSpace says when the owner\'s published policy could not be read, instead of "not published"', async () => {
  const w = await world()
  w.failRepo = ALICE
  const shown = await showSpace({ space: SPACE, session: w.session(BOB, { scope: readAll }), net: w.net })
  assert.equal(shown.kind, 'unknown')
  assert.match(shown.note, /could not be read/)
})

test('spaceAccess tells the owner whether anyone may read the Space', async () => {
  const w = await world()
  const session = w.session(ALICE, { scope: readOwn })
  assert.equal((await spaceAccess({ space: SPACE, session, net: w.net })).open, false)
  w.spaces.get(SPACE).policy = OPEN_POLICY
  const access = await spaceAccess({ space: SPACE, session, net: w.net })
  assert.equal(access.open, true)
  assert.match(access.whoCanRead, /^Anyone/)
})

test('spaceAccess tells a member only what the owner publishes, and says "unknown" otherwise', async () => {
  const w = await world()
  assert.deepEqual(await spaceAccess({ space: SPACE, session: w.session(BOB, { scope: readOwn }), net: w.net }), { open: 'unknown', why: 'no-read-permission' })
  assert.deepEqual(await spaceAccess({ space: SPACE, session: w.session(BOB, { scope: readAll }), net: w.net }), { open: 'unknown', why: 'not-published' })
  const failing = async () => ({
    repo: async () => {
      throw new TypeError('fetch failed')
    },
  })
  assert.deepEqual(await spaceAccess({ space: SPACE, session: w.session(BOB, { scope: readAll }), net: w.net, open: failing }), { open: 'unknown', why: 'unreachable', detail: 'fetch failed' })
  w.put(SPACE, ALICE, 'com.atproto.space.policy', 'self', { policy: OPEN_POLICY })
  assert.equal((await spaceAccess({ space: SPACE, session: w.session(BOB, { scope: readAll }), net: w.net })).open, true)
})
