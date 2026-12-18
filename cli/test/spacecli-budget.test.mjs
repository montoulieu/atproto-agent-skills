// CLI tests for Space write budget enforcement: stopping each Space mutation
// at the budget unless --bulk is given, counting writes, and boundary checks.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/store.mjs'
import { appendEntry, countSince } from '../src/journal.mjs'
import { ALICE, BOB, TYPE, ITEM, SPACE, owner, world, atagent } from './support/spacecli-fixture.mjs'

// A state folder where this account has already made 100 changes in the ten
// minutes before the clock these tests run at.
async function spentBudget(did, made = 100) {
  const home = join(await mkdtemp(join(tmpdir(), 'atagent-spacebudget-')), 'state')
  const store = await openStore(home)
  for (let i = 0; i < made; i++) appendEntry(store, { op: 'create', as: did, uri: `at://${did}/${ITEM}/k${i}`, cid: 'c', prev: null }, new Date('2026-12-17T10:00:00.000Z'))
  store.close()
  return home
}

const changesSent = (session) => session.calls.filter((c) => c.kind === 'procedure').length

async function stopsAtBudget(args, unchanged) {
  const w = await world()
  const session = w.session(ALICE, { scope: owner })
  const home = await spentBudget(ALICE)
  const stopped = await atagent(args, { w, session, home })
  assert.equal(stopped.code, 1, stopped.stderr)
  assert.equal(stopped.error.error, 'WriteBudget')
  assert.match(stopped.error.hint, /--bulk/)
  assert.equal(changesSent(session), 0)
  unchanged(w)
  const allowed = await atagent([...args, '--bulk'], { w, session, home })
  assert.equal(allowed.code, 0, allowed.stderr)
}

test('space create stops at the write budget and makes nothing', async () => {
  await stopsAtBudget(['space', 'create', TYPE, '--key', 'gifts'], (w) => assert.equal(w.spaces.has(`at:space/${ALICE}/${TYPE}/gifts`), false))
})

test('space add stops at the write budget and adds no one', async () => {
  await stopsAtBudget(['space', 'add', SPACE, BOB], (w) => assert.deepEqual(w.spaces.get(SPACE).members.get(BOB), { read: true, write: true }))
})

test('space remove stops at the write budget and removes no one', async () => {
  await stopsAtBudget(['space', 'remove', SPACE, BOB, '--confirm'], (w) => assert.equal(w.spaces.get(SPACE).members.has(BOB), true))
})

test('space policy stops at the write budget and leaves the policy as it was', async () => {
  await stopsAtBudget(['space', 'policy', SPACE, '--personal', '--confirm'], (w) => assert.equal(w.spaces.get(SPACE).policy.$type, 'com.atproto.memberspace.policy'))
})

test('space delete stops at the write budget and deletes nothing', async () => {
  await stopsAtBudget(['space', 'delete', SPACE, '--confirm'], (w) => assert.equal(w.spaces.has(SPACE), true))
})

test('each change to a Space counts toward the write budget', async () => {
  const w = await world()
  w.spaces.get(SPACE).members.clear()
  const session = w.session(ALICE, { scope: owner })
  const home = await spentBudget(ALICE, 0)
  const steps = [
    ['space', 'create', TYPE, '--key', 'gifts'],
    ['space', 'add', SPACE, BOB],
    ['space', 'remove', SPACE, BOB, '--confirm'],
    ['space', 'policy', SPACE, '--personal'],
    ['space', 'delete', SPACE, '--confirm'],
  ]
  for (const [i, args] of steps.entries()) {
    const res = await atagent(args, { w, session, home })
    assert.equal(res.code, 0, res.stderr)
    const store = await openStore(home)
    assert.equal(countSince(store, ALICE, new Date(0)), i + 1, args.join(' '))
    store.close()
  }
})

test('the change that reaches the budget goes through; the one after it is stopped', async () => {
  const w = await world()
  w.spaces.get(SPACE).members.clear()
  const session = w.session(ALICE, { scope: owner })
  const home = await spentBudget(ALICE, 99)
  const last = await atagent(['space', 'add', SPACE, BOB], { w, session, home })
  assert.equal(last.code, 0, last.stderr)
  const next = await atagent(['space', 'remove', SPACE, BOB, '--confirm'], { w, session, home })
  assert.equal(next.error.error, 'WriteBudget')
  assert.equal(w.spaces.get(SPACE).members.has(BOB), true)
})
