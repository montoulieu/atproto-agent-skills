// Tests for group membership mutations (group join, group leave): confirmation
// and dry-run guards, scopes, host refusals, validation, journaling, and budget.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { XrpcError } from '../src/xrpc.mjs'
import { openStore } from '../src/store.mjs'
import { appendEntry, readEntries } from '../src/journal.mjs'
import { ALICE, GROUP, SERVICE, JOIN_SCOPE, world, fakeSession, home, atagent } from './support/group-fixture.mjs'

test('group join without --confirm sends nothing and says what the group will see', async () => {
  const session = fakeSession({ scope: JOIN_SCOPE })
  const res = await atagent(['group', 'join', 'club.groups.test'], { session })
  assert.equal(res.error.error, 'ConfirmNeeded')
  assert.match(res.error.message, /club\.groups\.test/)
  assert.equal(session.calls.length, 0)
  const store = await openStore(res.dir)
  try {
    assert.deepEqual(readEntries(store), [])
  } finally {
    store.close()
  }
})

test('group join --dry-run shows what would be sent, and sends nothing', async () => {
  const session = fakeSession({ scope: JOIN_SCOPE })
  const res = await atagent(['group', 'join', GROUP, '--message', 'Hi, I take photos too', '--dry-run'], { session })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(res.json.dryRun, true)
  assert.equal(res.json.send.method, 'org.atgrp.requestJoin')
  assert.deepEqual(res.json.send.body, { group: GROUP, message: 'Hi, I take photos too' })
  assert.equal(res.json.send.to, SERVICE)
  assert.equal(session.calls.length, 0)
})

test('group join --confirm asks to join through the account\'s server, logs it as a call, and says what comes next', async () => {
  const membership = { uri: `at:space/${GROUP}/org.atgrp.members/self/${GROUP}/org.atgrp.membership/${ALICE}`, cid: 'bafy' }
  const session = fakeSession({ scope: JOIN_SCOPE, answers: { 'org.atgrp.requestJoin': { status: 'admitted', membership } } })
  const res = await atagent(['group', 'join', 'club.groups.test', '--message', 'Hello', '--confirm'], { session })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(session.calls[0].kind, 'procedure')
  assert.deepEqual(session.calls[0].body, { group: GROUP, message: 'Hello' })
  assert.equal(session.calls[0].headers['atproto-proxy'], SERVICE)
  assert.equal(res.json.status, 'admitted')
  assert.equal(res.json.as, ALICE)
  assert.match(res.json.next, /org\.atgrp\.confirmation/)
  assert.match(res.json.next, new RegExp(`at:space/${GROUP}/org\\.atgrp\\.members/self`))
  const store = await openStore(res.dir)
  try {
    const [entry] = readEntries(store)
    assert.equal(entry.op, 'call')
    assert.equal(entry.as, ALICE)
    assert.equal(entry.method, 'org.atgrp.requestJoin')
    assert.equal(entry.group, GROUP)
    assert.equal(entry.id, res.json.logId)
  } finally {
    store.close()
  }
  const undo = await atagent(['undo', res.json.logId], { session, dir: res.dir })
  assert.equal(undo.error.error, 'CannotUndo')
})

test('a group that approves its members leaves the request pending', async () => {
  const session = fakeSession({ scope: JOIN_SCOPE, answers: { 'org.atgrp.requestJoin': { status: 'pending', request: { member: ALICE, createdAt: '2026-12-17T10:00:00.000Z' } } } })
  const res = await atagent(['group', 'join', GROUP, '--confirm'], { session })
  assert.equal(res.json.status, 'pending')
  assert.match(res.json.next, /admins/)
  assert.deepEqual(session.calls[0].body, { group: GROUP })
})

test('the groups permission set covers joining and leaving', async () => {
  const session = fakeSession({ scope: 'atproto include:org.atgrp.authParticipate', answers: { 'org.atgrp.requestJoin': { status: 'pending' } } })
  assert.equal((await atagent(['group', 'join', GROUP, '--confirm'], { session })).code, 0)
  const none = fakeSession({ scope: 'atproto' })
  const res = await atagent(['group', 'join', GROUP, '--confirm'], { session: none })
  assert.equal(res.error.error, 'ScopeMissing')
  assert.match(res.error.hint, /rpc:org\.atgrp\.requestJoin\?aud=did:web:groups\.test%23atgrp/)
  assert.equal(none.calls.length, 0)
})

test('a refusal from the group host comes with a plain hint', async () => {
  const closed = fakeSession({ scope: JOIN_SCOPE, answers: { 'org.atgrp.requestJoin': new XrpcError({ status: 400, error: 'JoinClosed', message: 'this group joins by invite' }) } })
  const res = await atagent(['group', 'join', GROUP, '--confirm'], { session: closed })
  assert.equal(res.error.error, 'JoinClosed')
  assert.match(res.error.hint, /invite/)
  const last = fakeSession({ scope: JOIN_SCOPE, answers: { 'org.atgrp.leaveGroup': new XrpcError({ status: 400, error: 'LastConfigurer', message: 'only admin' }) } })
  const left = await atagent(['group', 'leave', GROUP, '--confirm'], { session: last })
  assert.equal(left.error.error, 'LastConfigurer')
  assert.match(left.error.hint, /admin/)
})

test('a join message over 2000 graphemes is refused before anything is sent', async () => {
  const session = fakeSession({ scope: JOIN_SCOPE })
  const res = await atagent(['group', 'join', GROUP, '--message', 'é'.repeat(2001), '--confirm'], { session })
  assert.equal(res.error.error, 'MessageTooLong')
  assert.equal(session.calls.length, 0)
})

test('group join refuses a group handle its account does not claim', async () => {
  const net = world()
  const res = await atagent(['group', 'join', 'fake.groups.test', '--confirm'], { net, session: fakeSession({ scope: JOIN_SCOPE }) })
  assert.equal(res.error.error, 'HandleUnverified')
})

test('a join whose answer never came back is logged as unknown', async () => {
  const session = fakeSession({ scope: JOIN_SCOPE, answers: { 'org.atgrp.requestJoin': new TypeError('fetch failed') } })
  const res = await atagent(['group', 'join', GROUP, '--confirm'], { session })
  assert.equal(res.error.error, 'OutcomeUnknown')
  const store = await openStore(res.dir)
  try {
    assert.equal(readEntries(store)[0].outcome, 'unknown')
  } finally {
    store.close()
  }
})

test('group join stops at the write budget', async () => {
  const dir = await home()
  const store = await openStore(dir)
  for (let i = 0; i < 100; i++) appendEntry(store, { op: 'call', as: ALICE, method: 'x' }, new Date())
  store.close()
  const session = fakeSession({ scope: JOIN_SCOPE })
  const res = await atagent(['group', 'join', GROUP, '--confirm'], { session, dir })
  assert.equal(res.error.error, 'WriteBudget')
  assert.equal(session.calls.length, 0)
})

test('group leave needs --confirm, then leaves and says the confirmation record is the person\'s to delete', async () => {
  const session = fakeSession({ scope: JOIN_SCOPE, answers: { 'org.atgrp.leaveGroup': {} } })
  assert.equal((await atagent(['group', 'leave', GROUP], { session })).error.error, 'ConfirmNeeded')
  assert.equal(session.calls.length, 0)
  const res = await atagent(['group', 'leave', GROUP, '--confirm'], { session })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(session.calls[0].body, { group: GROUP })
  assert.equal(res.json.left, true)
  assert.match(res.json.next, new RegExp(`atagent delete at:space/${GROUP}/org\\.atgrp\\.members/self/${ALICE}/org\\.atgrp\\.confirmation/self`))
})
