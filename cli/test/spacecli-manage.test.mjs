// CLI tests for Space management subcommands (ls, show, create, add, remove,
// policy, delete), confirmation and --dry-run guards, undo refusals, and handle checks.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spaceWorld } from './spacehost.mjs'
import { ALICE, BOB, TYPE, SPACE, owner, world, atagent } from './support/spacecli-fixture.mjs'

test('space ls and space show describe what the account can reach', async () => {
  const w = await world()
  const session = w.session(ALICE, { scope: owner })
  const ls = await atagent(['space', 'ls'], { w, session })
  assert.equal(ls.code, 0, ls.stderr)
  assert.deepEqual(ls.json.spaces.map((s) => [s.key, s.own]), [['groceries', true]])
  const show = await atagent(['space', 'show', SPACE], { w, session })
  assert.equal(show.json.kind, 'members')
  assert.deepEqual(show.json.members, [{ did: BOB, read: true, write: true }])
})

test('space create makes a personal Space unless told to give it members', async () => {
  const w = await world()
  const session = w.session(ALICE, { scope: owner })
  const personal = await atagent(['space', 'create', TYPE, '--key', 'gifts'], { w, session })
  assert.equal(personal.code, 0, personal.stderr)
  assert.equal(personal.json.space, `at:space/${ALICE}/${TYPE}/gifts`)
  assert.equal(personal.json.kind, 'personal')
  assert.deepEqual(w.spaces.get(personal.json.space).policy, { $type: 'com.atproto.personalspace.policy' })

  const shared = await atagent(['space', 'create', TYPE, '--key', 'trip', '--members'], { w, session })
  assert.deepEqual(w.spaces.get(shared.json.space).policy, { $type: 'com.atproto.memberspace.policy', publishPolicy: true, publishMembers: true })
  const hidden = await atagent(['space', 'create', TYPE, '--key', 'surprise', '--members', '--hide-members'], { w, session })
  assert.deepEqual(w.spaces.get(hidden.json.space).policy, { $type: 'com.atproto.memberspace.policy', publishPolicy: true, publishMembers: false })

  assert.equal((await atagent(['space', 'create'], { w, session })).code, 2)
  assert.equal((await atagent(['space', 'create', TYPE, '--members', '--personal'], { w, session })).code, 2)
})

test('space add and space remove take a handle, and say who they changed', async () => {
  const w = await world()
  w.spaces.get(SPACE).members.clear()
  const session = w.session(ALICE, { scope: owner })
  const added = await atagent(['space', 'add', SPACE, 'bob.test', '--read-only'], { w, session })
  assert.equal(added.code, 0, added.stderr)
  assert.deepEqual(added.json.member, { did: BOB, handle: 'bob.test', read: true, write: false })
  assert.deepEqual(w.spaces.get(SPACE).members.get(BOB), { read: true, write: false })

  const removed = await atagent(['space', 'remove', SPACE, BOB, '--confirm'], { w, session, home: added.home })
  assert.equal(removed.json.removed, BOB)
  assert.equal(w.spaces.get(SPACE).members.has(BOB), false)

  assert.equal((await atagent(['space', 'add', SPACE], { w, session })).code, 2)
})

test('space policy and space delete need --confirm when they take access away', async () => {
  const w = await world()
  const session = w.session(ALICE, { scope: owner })
  const refused = await atagent(['space', 'policy', SPACE, '--personal'], { w, session })
  assert.equal(refused.error.error, 'ConfirmNeeded')
  const done = await atagent(['space', 'policy', SPACE, '--personal', '--confirm'], { w, session })
  assert.equal(done.json.kind, 'personal')
  assert.equal((await atagent(['space', 'policy', SPACE], { w, session })).code, 2)

  assert.equal((await atagent(['space', 'delete', SPACE], { w, session })).error.error, 'ConfirmNeeded')
  const deleted = await atagent(['space', 'delete', SPACE, '--confirm'], { w, session })
  assert.equal(deleted.json.deleted, true)
  assert.equal(w.spaces.has(SPACE), false)
})

test('space with no or an unknown subcommand is a usage error that lists them', async () => {
  const none = await atagent(['space'])
  assert.equal(none.code, 2)
  assert.match(none.stderr, /ls.*show.*create.*add.*remove.*policy.*delete/s)
  assert.equal((await atagent(['space', 'frobnicate'])).code, 2)
})

test('undo of a Space change is refused and names the command that reverses it', async () => {
  const w = await world()
  w.spaces.get(SPACE).members.clear()
  const session = w.session(ALICE, { scope: owner })
  const added = await atagent(['space', 'add', SPACE, BOB], { w, session })
  const undo = await atagent(['undo', added.json.logId], { w, session, home: added.home })
  assert.equal(undo.code, 1)
  assert.equal(undo.error.error, 'CannotUndo')
  assert.ok(undo.error.hint.includes(`atagent space remove ${SPACE} ${BOB}`), undo.error.hint)

  const removed = await atagent(['space', 'remove', SPACE, BOB, '--confirm'], { w, session, home: added.home })
  const back = await atagent(['undo', removed.json.logId], { w, session, home: added.home })
  assert.ok(back.error.hint.includes(`atagent space add ${SPACE} ${BOB}`), back.error.hint)

  const made = await atagent(['space', 'create', TYPE, '--key', 'gifts'], { w, session, home: added.home })
  const unmake = await atagent(['undo', made.json.logId], { w, session, home: added.home })
  assert.ok(unmake.error.hint.includes(`atagent space delete ${made.json.space} --confirm`), unmake.error.hint)
})

// --- taking access away always asks; nothing is silently ignored ---

test('space remove needs to be told the person agreed', async () => {
  const w = await world()
  const session = w.session(ALICE, { scope: owner })
  const refused = await atagent(['space', 'remove', SPACE, BOB], { w, session })
  assert.equal(refused.error.error, 'ConfirmNeeded')
  assert.match(refused.error.hint, /--confirm/)
  assert.equal(w.spaces.get(SPACE).members.has(BOB), true)
})

test('space commands refuse --dry-run instead of doing the real thing', async () => {
  const w = await world()
  const session = w.session(ALICE, { scope: owner })
  for (const args of [['space', 'remove', SPACE, BOB, '--confirm', '--dry-run'], ['space', 'delete', SPACE, '--confirm', '--dry-run'], ['space', 'add', SPACE, BOB, '--dry-run']]) {
    const res = await atagent(args, { w, session })
    assert.equal(res.code, 2, args.join(' '))
    assert.match(res.stderr, /no dry run/)
  }
  assert.equal(w.spaces.has(SPACE), true)
  assert.equal(w.spaces.get(SPACE).members.has(BOB), true)
})

test('space add refuses a handle that the account it points at does not claim', async () => {
  const w = await spaceWorld({ [ALICE]: 'https://one.test', [BOB]: 'https://two.test' }, { 'alice.test': ALICE, 'bob.test': BOB, 'impostor.test': BOB })
  w.addSpace(SPACE, { policy: { $type: 'com.atproto.memberspace.policy' } })
  const res = await atagent(['space', 'add', SPACE, 'impostor.test'], { w, session: w.session(ALICE, { scope: owner }) })
  assert.equal(res.error.error, 'HandleUnverified')
  assert.match(res.error.hint, new RegExp(BOB))
  assert.equal(w.spaces.get(SPACE).members.has(BOB), false)
})
