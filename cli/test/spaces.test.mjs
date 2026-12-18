// Tests for opening Spaces and reading verified records across members
// (openSpace, listSpaceRecords, getSpaceRecord).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openSpace, listSpaceRecords, getSpaceRecord } from '../src/spaces.mjs'
import { ALICE, BOB, CAROL, TYPE, ITEM, SPACE, MEMBERS, item, readAll, readOwn, world } from './support/spaces-fixture.mjs'

test('openSpace gets a credential and lists who has written, across pages', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: readAll })
  const reader = await openSpace({ space: SPACE, session, net: w.net })
  assert.deepEqual((await reader.writers()).sort(), [ALICE, BOB])
  const authorize = w.requests.find((r) => r.url.includes('authorizeSpaceSync'))
  assert.equal(new URL(authorize.url).origin, 'https://one.test', "the credential comes from the owner's server")
})

test('openSpace leaves out a writer the Space has removed', async () => {
  const w = await world()
  w.spaces.get(SPACE).removed.add(BOB)
  const reader = await openSpace({ space: SPACE, session: w.session(ALICE, { scope: readAll }), net: w.net })
  assert.deepEqual(await reader.writers(), [ALICE])
})

test('openSpace mentions --mine only for a caller that has it', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: readOwn, handle: 'bob.test' })
  await assert.rejects(openSpace({ space: SPACE, session, net: w.net, suggestMine: false }), (err) => {
    assert.equal(err.code, 'ScopeMissing')
    assert.doesNotMatch(err.hint, /--mine/)
    assert.ok(err.hint.includes('action=read"'), err.hint)
    return true
  })
  await assert.rejects(getSpaceRecord({ uri: `${SPACE}/${ALICE}/${ITEM}/3kaaa`, session, net: w.net }), (err) => {
    assert.equal(err.code, 'ScopeMissing')
    assert.doesNotMatch(err.hint, /--mine/, 'get has no --mine')
    return true
  })
})

test('openSpace refuses before any network call when the sign-in cannot read the whole Space', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: readOwn, handle: 'bob.test' })
  await assert.rejects(openSpace({ space: SPACE, session, net: w.net }), (err) => {
    assert.equal(err.code, 'ScopeMissing')
    assert.match(err.hint, /--mine/)
    assert.ok(err.hint.includes(`atagent login bob.test --scope "${readOwn} space:${TYPE}?authority=${ALICE}&skey=groceries&action=read"`), err.hint)
    return true
  })
  assert.equal(session.calls.length, 0)
  assert.equal(w.requests.length, 0)
})

test('openSpace says the Space is missing or closed to this account, without guessing which', async () => {
  const w = await world()
  await assert.rejects(openSpace({ space: SPACE, session: w.session(CAROL, { scope: readAll }), net: w.net }), (err) => {
    assert.equal(err.code, 'SpaceUnreachable')
    assert.match(err.message, /does not exist, or .* may not read it/)
    assert.match(err.hint, new RegExp(`atagent space add ${SPACE.replaceAll('.', '\\.')} ${CAROL}`))
    return true
  })
})

test('openSpace says when the Space was deleted', async () => {
  const w = await world()
  w.spaces.get(SPACE).deleted = true
  await assert.rejects(openSpace({ space: SPACE, session: w.session(BOB, { scope: readAll }), net: w.net }), { code: 'SpaceDeleted' })
})

test("listSpaceRecords reads every member's records and checks each against its author's key", async () => {
  const w = await world()
  const result = await listSpaceRecords({ space: SPACE, session: w.session(BOB, { scope: readAll }), net: w.net })
  assert.equal(result.space, SPACE)
  assert.deepEqual(result.writers.sort(), [ALICE, BOB])
  assert.deepEqual(
    result.records.map((r) => [r.author, r.rkey, r.value.text]),
    [
      [ALICE, '3kaaa', 'oat milk'],
      [ALICE, '3kaab', 'bread'],
      [BOB, '3kbbb', 'coffee'],
    ],
  )
  assert.equal(result.records[0].uri, `${SPACE}/${ALICE}/${ITEM}/3kaaa`)
  assert.match(result.records[0].cid, /^bafyrei/)
  assert.equal(result.incomplete, undefined)
  const repoCalls = w.requests.filter((r) => r.url.includes('getRepo'))
  assert.deepEqual(repoCalls.map((r) => new URL(r.url).origin).sort(), ['https://one.test', 'https://two.test'], "each member's records come from that member's own server")
})

test('listSpaceRecords can be narrowed to a collection or an author', async () => {
  const w = await world()
  w.put(SPACE, ALICE, 'a.b.note', '3knnn', { $type: 'a.b.note', text: 'note' })
  const session = w.session(BOB, { scope: readAll })
  const notes = await listSpaceRecords({ space: SPACE, session, net: w.net, collection: 'a.b.note' })
  assert.deepEqual(notes.records.map((r) => r.rkey), ['3knnn'])
  const bobs = await listSpaceRecords({ space: SPACE, session, net: w.net, author: BOB })
  assert.deepEqual(bobs.records.map((r) => r.author), [BOB])
})

test('listSpaceRecords leaves out the Space’s own policy and member records unless asked for them', async () => {
  const w = await world()
  w.put(SPACE, ALICE, 'com.atproto.space.policy', 'self', { $type: 'com.atproto.space.policy', policy: MEMBERS })
  w.put(SPACE, ALICE, 'com.atproto.memberspace.member', BOB, { $type: 'com.atproto.memberspace.member', read: true, write: true })
  const session = w.session(ALICE, { scope: `atproto space:${TYPE}?action=read` })
  const all = await listSpaceRecords({ space: SPACE, session, net: w.net })
  assert.deepEqual([...new Set(all.records.map((r) => r.collection))], [ITEM])
  const mine = await listSpaceRecords({ space: SPACE, session, net: w.net, mine: true })
  assert.deepEqual([...new Set(mine.records.map((r) => r.collection))], [ITEM])
  const asked = await listSpaceRecords({ space: SPACE, session, net: w.net, collection: 'com.atproto.memberspace.member' })
  assert.deepEqual(asked.records.map((r) => r.rkey), [BOB])
})

test('listSpaceRecords says which authors it could not read instead of leaving them out silently', async () => {
  const w = await world()
  w.down.add('https://two.test')
  const result = await listSpaceRecords({ space: SPACE, session: w.session(ALICE, { scope: readAll }), net: w.net })
  assert.deepEqual(result.records.map((r) => r.author), [ALICE, ALICE])
  assert.equal(result.incomplete.length, 1)
  assert.equal(result.incomplete[0].author, BOB)
  assert.match(result.incomplete[0].problem, /fetch failed/)
})

test('listSpaceRecords drops records that do not match what their author vouched for', async () => {
  const w = await world()
  w.tamper.add(ALICE)
  const result = await listSpaceRecords({ space: SPACE, session: w.session(BOB, { scope: readAll }), net: w.net })
  assert.deepEqual(result.records.map((r) => r.author), [BOB])
  assert.equal(result.incomplete[0].author, ALICE)
  assert.match(result.incomplete[0].problem, /could not be verified/)
})

test('listSpaceRecords treats a member with no records as empty, not as a failure', async () => {
  const w = await world()
  w.repos.get(`${SPACE}|${BOB}`).clear()
  w.repos.delete(`${SPACE}|${BOB}`)
  w.spaces.get(SPACE).removed.clear()
  w.spaces.get(SPACE).stillListed = [BOB]
  const result = await listSpaceRecords({ space: SPACE, session: w.session(ALICE, { scope: readAll }), net: w.net })
  assert.equal(result.incomplete, undefined)
  assert.deepEqual(result.withoutRecords, [BOB], 'a listed writer whose server holds nothing is named, not dropped')
})

test('listSpaceRecords --mine reads only the account’s own records, with its own sign-in and no credential', async () => {
  const w = await world()
  w.put(SPACE, BOB, ITEM, '3kbbc', item('tea'))
  w.put(SPACE, BOB, ITEM, '3kbbd', item('jam'))
  const session = w.session(BOB, { scope: readOwn })
  const result = await listSpaceRecords({ space: SPACE, session, net: w.net, mine: true })
  assert.deepEqual(result.records.map((r) => r.value.text), ['coffee', 'tea', 'jam'])
  assert.equal(result.records[0].uri, `${SPACE}/${BOB}/${ITEM}/3kbbb`)
  assert.equal(result.only, 'own records')
  assert.equal(w.requests.length, 0)
  assert.equal(session.calls.filter((c) => c.nsid === 'com.atproto.space.listRecords').length, 2, 'it follows the cursor')
})

test('getSpaceRecord reads the account’s own record with its own sign-in', async () => {
  const w = await world()
  const record = await getSpaceRecord({ uri: `${SPACE}/${BOB}/${ITEM}/3kbbb`, session: w.session(BOB, { scope: readOwn }), net: w.net })
  assert.equal(record.value.text, 'coffee')
  assert.equal(w.requests.length, 0)
})

test("getSpaceRecord reads another member's record through a credential and verifies it", async () => {
  const w = await world()
  const uri = `${SPACE}/${ALICE}/${ITEM}/3kaaa`
  const record = await getSpaceRecord({ uri, session: w.session(BOB, { scope: readAll }), net: w.net })
  assert.equal(record.uri, uri)
  assert.equal(record.value.text, 'oat milk')
  assert.equal(record.verified, true)
})

test('getSpaceRecord refuses a record whose content does not match what its author vouched for', async () => {
  const w = await world()
  w.tamper.add(ALICE)
  await assert.rejects(getSpaceRecord({ uri: `${SPACE}/${ALICE}/${ITEM}/3kaaa`, session: w.session(BOB, { scope: readAll }), net: w.net }), { code: 'SpaceDataUnverified' })
})

test('getSpaceRecord says when the record is not there', async () => {
  const w = await world()
  await assert.rejects(getSpaceRecord({ uri: `${SPACE}/${ALICE}/${ITEM}/nope`, session: w.session(BOB, { scope: readAll }), net: w.net }), { code: 'RecordNotFound' })
})

test('a record by an account the Space does not list as a writer is not fetched', async () => {
  const w = await world()
  w.put(SPACE, CAROL, ITEM, '3kccc', item('planted'))
  w.spaces.get(SPACE).removed.add(CAROL)
  const before = w.requests.length
  const session = w.session(BOB, { scope: readAll })
  await assert.rejects(getSpaceRecord({ uri: `${SPACE}/${CAROL}/${ITEM}/3kccc`, session, net: w.net }), (err) => {
    assert.equal(err.code, 'NotAWriter')
    assert.match(err.message, new RegExp(CAROL))
    return true
  })
  await assert.rejects(listSpaceRecords({ space: SPACE, author: CAROL, session, net: w.net }), { code: 'NotAWriter' })
  const asked = w.requests.slice(before).filter((r) => r.url.includes(`repo=${encodeURIComponent(CAROL)}`))
  assert.deepEqual(asked, [], "the Space credential is never sent on a non-writer's behalf")
})
