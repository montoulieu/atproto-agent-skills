import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spaceWorld } from './spacehost.mjs'
import {
  openSpace,
  listSpaceRecords,
  getSpaceRecord,
  listSpaces,
  showSpace,
  createSpace,
  setMember,
  removeMember,
  setSpacePolicy,
  deleteSpace,
  spaceAccess,
} from '../src/spaces.mjs'

const ALICE = 'did:plc:alice'
const BOB = 'did:plc:bob'
const CAROL = 'did:plc:carol'
const TYPE = 'com.example.lists.list'
const ITEM = 'com.example.lists.item'
const SPACE = `at:space/${ALICE}/${TYPE}/groceries`
const MEMBERS = { $type: 'com.atproto.memberspace.policy' }
const item = (text) => ({ $type: ITEM, text, createdAt: '2026-12-17T10:00:00.000Z' })
const readAll = `atproto space:${TYPE}?authority=${ALICE}&skey=groceries&action=read`
const readOwn = `atproto space:${TYPE}?authority=${ALICE}&skey=groceries&action=read_self`

// alice owns a shared list on one server; bob is a member on another.
async function world() {
  const w = await spaceWorld({ [ALICE]: 'https://one.test', [BOB]: 'https://two.test', [CAROL]: 'https://one.test' })
  w.addSpace(SPACE, { policy: MEMBERS, members: { [BOB]: { read: true, write: true } } })
  w.put(SPACE, ALICE, ITEM, '3kaaa', item('oat milk'))
  w.put(SPACE, ALICE, ITEM, '3kaab', item('bread'))
  w.put(SPACE, BOB, ITEM, '3kbbb', item('coffee'))
  return w
}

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

const manage = (ops) => `atproto space:${TYPE}?action=read_self&${ops.map((o) => `manage=${o}`).join('&')}`
function logTo(journal) {
  return async (entry) => {
    journal.push(entry)
    return { id: `j${journal.length}`, ...entry }
  }
}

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

// --- Spaces that anyone may read ---

const OPEN_POLICY = { $type: 'com.atproto.memberspace.policy', publicRead: true, publicWrite: true, allowedApps: ['https://app.example/client.json'], publishPolicy: true, publishMembers: false }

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

test('createSpace can make a Space anyone may read, with the same acknowledgement', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: manage(['create']) })
  await assert.rejects(createSpace({ type: TYPE, key: 'open', kind: 'members', anyoneCanRead: true, session, log: logTo([]) }), { code: 'PublicNotAcknowledged' })
  const result = await createSpace({ type: TYPE, key: 'open', kind: 'members', anyoneCanRead: true, ackPublic: true, session, log: logTo([]) })
  assert.equal(w.spaces.get(result.space).policy.publicRead, true)
  assert.match(result.whoCanRead, /^Anyone/)
  await assert.rejects(createSpace({ type: TYPE, key: 'p', kind: 'personal', anyoneCanRead: true, ackPublic: true, session, log: logTo([]) }), { code: 'Usage' })
})

// --- a create whose answer never arrived ---

function dropAfter(session, nsid, { apply }) {
  const real = session.call
  session.call = async (kind, name, opts) => {
    if (name !== nsid) return real.call(session, kind, name, opts)
    if (apply) await real.call(session, kind, name, opts)
    session.call = real
    throw new TypeError('fetch failed')
  }
}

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

// --- only the Space's writers are read ---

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

test('showSpace says when the owner\'s published policy could not be read, instead of "not published"', async () => {
  const w = await world()
  w.failRepo = ALICE
  const shown = await showSpace({ space: SPACE, session: w.session(BOB, { scope: readAll }), net: w.net })
  assert.equal(shown.kind, 'unknown')
  assert.match(shown.note, /could not be read/)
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
