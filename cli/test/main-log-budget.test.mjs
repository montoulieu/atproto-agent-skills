// CLI tests for write-budget enforcement, audit log filtering (--since),
// private Space value masking, 14-day undo expiry, and "log forget".

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/store.mjs'
import { appendEntry } from '../src/journal.mjs'
import { ALICE, NOTE, SPACE_URI, world, atagent, fakeSession, recordFile, logWith } from './support/main-fixture.mjs'

test('log --since keeps only recent writes', async () => {
  const session = fakeSession()
  const made = await atagent(['create', NOTE, await recordFile({ text: 'x' }), '--public'], { session })
  assert.equal((await atagent(['log', '--since', '1h'], { home: made.home })).json.length, 1)
  assert.equal((await atagent(['log', '--since', '2999-01-01T00:00:00Z'], { home: made.home })).json.length, 0)
})

// --- loops that do not stop (write budget) ---

test('a run of writes far longer than one job stops until the person says to go on', async () => {
  const session = fakeSession()
  const home = join(await mkdtemp(join(tmpdir(), 'atagent-budget-')), 'state')
  const store = await openStore(home)
  for (let i = 0; i < 100; i++) appendEntry(store, { op: 'create', as: ALICE, uri: `at://${ALICE}/${NOTE}/k${i}`, cid: 'c', prev: null })
  store.close()
  const path = await recordFile({ text: 'one more' })
  const stopped = await atagent(['create', NOTE, path, '--public'], { session, home })
  assert.equal(stopped.error.error, 'WriteBudget')
  assert.match(stopped.error.message, /100 /)
  assert.match(stopped.error.hint, /--bulk/)
  assert.equal(session.calls.filter((c) => c.kind === 'procedure').length, 0)
  const rehearsal = await atagent(['create', NOTE, path, '--public', '--dry-run'], { session, home })
  assert.equal(rehearsal.code, 0, rehearsal.stderr)
  const allowed = await atagent(['create', NOTE, path, '--public', '--bulk'], { session, home })
  assert.equal(allowed.code, 0, allowed.stderr)
})

// A state folder where `as` has made `made` changes in the ten minutes before
// the clock these tests run at.
async function spentBudget(as, made = 100) {
  const home = join(await mkdtemp(join(tmpdir(), 'atagent-budget-')), 'state')
  const store = await openStore(home)
  for (let i = 0; i < made; i++) appendEntry(store, { op: 'create', as, uri: `at://${ALICE}/${NOTE}/k${i}`, cid: 'c', prev: null }, new Date('2026-12-16T10:00:00.000Z'))
  store.close()
  return home
}

test('undo stops at the write budget and reverses nothing', async () => {
  const session = fakeSession()
  const home = await spentBudget(ALICE, 99)
  const made = await atagent(['create', NOTE, await recordFile({ text: 'x' }), '--public'], { session, home })
  assert.equal(made.code, 0, made.stderr)
  const sent = session.calls.filter((c) => c.kind === 'procedure').length
  const stopped = await atagent(['undo', made.json.logId, '--public'], { session, home })
  assert.equal(stopped.code, 1, stopped.stderr)
  assert.equal(stopped.error.error, 'WriteBudget')
  assert.match(stopped.error.hint, /--bulk/)
  assert.equal(session.calls.filter((c) => c.kind === 'procedure').length, sent)
  assert.equal(session.db.size, 1)
  const rehearsal = await atagent(['undo', made.json.logId, '--public', '--dry-run'], { session, home })
  assert.equal(rehearsal.code, 0, rehearsal.stderr)
  const allowed = await atagent(['undo', made.json.logId, '--public', '--bulk'], { session, home })
  assert.equal(allowed.code, 0, allowed.stderr)
  assert.equal(session.db.size, 0)
})

test('an undo counts toward the write budget', async () => {
  const session = fakeSession()
  const home = await spentBudget(ALICE, 98)
  const made = await atagent(['create', NOTE, await recordFile({ text: 'x' }), '--public'], { session, home })
  const undone = await atagent(['undo', made.json.logId, '--public'], { session, home })
  assert.equal(undone.code, 0, undone.stderr)
  const next = await atagent(['create', NOTE, await recordFile({ text: 'y' }), '--public'], { session, home })
  assert.equal(next.error.error, 'WriteBudget')
})

test('a raw call to a named server stops at the write budget too', async () => {
  const net = world({ 'https://svc.test/xrpc/app.example.ping': { pong: true } })
  const home = await spentBudget(null)
  const args = ['call', 'procedure', 'app.example.ping', '--host', 'https://svc.test', '--confirm']
  const stopped = await atagent(args, { net, home })
  assert.equal(stopped.code, 1, stopped.stderr)
  assert.equal(stopped.error.error, 'WriteBudget')
  assert.match(stopped.error.message, /--host/)
  assert.equal(net.requests.filter((r) => r.url.startsWith('https://svc.test')).length, 0)
  const allowed = await atagent([...args, '--bulk'], { net, home })
  assert.equal(allowed.code, 0, allowed.stderr)
})

// --- what the log keeps, and for how long ---

// The tests run at 2026-12-16T10:01Z: a day before that is inside the 14-day
// undo window, a month before is outside it.
const update = (uri, text) => ({ op: 'update', as: ALICE, uri, cid: 'cid-new', prev: { cid: 'cid-old', value: { $type: NOTE, text } } })

test('log shows the old value of a record in a Space only when asked, and public ones as they are', async () => {
  const publicUri = `at://${ALICE}/${NOTE}/n1`
  const { home } = await logWith([
    [update(SPACE_URI, 'oat milk'), '2026-12-15T10:00:00Z'],
    [update(publicUri, 'hello'), '2026-12-15T10:00:00Z'],
  ])
  const shown = await atagent(['log'], { home })
  assert.equal(shown.code, 0, shown.stderr)
  assert.deepEqual(shown.json[0].prev, { cid: 'cid-old', value: '(private: atagent log --values)' })
  assert.equal(shown.json[0].cid, 'cid-new')
  assert.doesNotMatch(shown.stdout, /oat milk/)
  assert.deepEqual(shown.json[1].prev.value, { $type: NOTE, text: 'hello' })

  const full = await atagent(['log', '--values'], { home })
  assert.deepEqual(full.json[0].prev.value, { $type: NOTE, text: 'oat milk' })
})

test('undo of a write whose old value is past the 14 days fails with UndoExpired and sends nothing', async () => {
  const session = fakeSession()
  const uri = `at://${ALICE}/${NOTE}/n1`
  const { home, ids } = await logWith([[update(uri, 'from last month'), '2026-11-01T10:00:00Z']])
  const res = await atagent(['undo', ids[0], '--public'], { session, home })
  assert.equal(res.code, 1)
  assert.equal(res.error.error, 'UndoExpired')
  assert.match(res.error.message, /14 days/)
  assert.ok(res.error.hint.includes(`atagent get ${uri}`), res.error.hint)
  assert.equal(session.calls.length, 0)
  const log = await atagent(['log'], { home })
  assert.deepEqual(log.json[0].prev, { cid: 'cid-old', value: null, dropped: 'expired' })
})

test('log forget drops one entry’s old value after --confirm; the entry stays and can no longer be undone', async () => {
  const uri = `at://${ALICE}/${NOTE}/n1`
  const { home, ids } = await logWith([[update(uri, 'keep me out of here'), '2026-12-15T10:00:00Z']])
  const asked = await atagent(['log', 'forget', ids[0]], { home })
  assert.equal(asked.code, 1)
  assert.equal(asked.error.error, 'ConfirmNeeded')
  assert.match(asked.error.message, /undo/)
  assert.equal((await atagent(['log', '--values'], { home })).json[0].prev.value.text, 'keep me out of here')

  const done = await atagent(['log', 'forget', ids[0], '--confirm'], { home })
  assert.equal(done.code, 0, done.stderr)
  assert.equal(done.json.dropped, 1)
  assert.deepEqual(done.json.ids, ids)
  const log = await atagent(['log', '--values'], { home })
  assert.equal(log.json.length, 1)
  assert.equal(log.json[0].uri, uri)
  assert.deepEqual(log.json[0].prev, { cid: 'cid-old', value: null, dropped: 'forgotten' })

  const undo = await atagent(['undo', ids[0], '--public'], { session: fakeSession(), home })
  assert.equal(undo.error.error, 'UndoExpired')
  assert.match(undo.error.message, /log forget/)
})

test('log forget --older-than drops the old values of every write before then', async () => {
  const { home, ids } = await logWith([
    [update(`at://${ALICE}/${NOTE}/a`, 'eleven days ago'), '2026-12-05T10:00:00Z'],
    [update(SPACE_URI, 'ten days ago'), '2026-12-06T10:00:00Z'],
    [update(`at://${ALICE}/${NOTE}/c`, 'yesterday'), '2026-12-15T10:00:00Z'],
  ])
  const done = await atagent(['log', 'forget', '--older-than', '7d', '--confirm'], { home })
  assert.equal(done.code, 0, done.stderr)
  assert.deepEqual(done.json.ids, ids.slice(0, 2))
  const values = (await atagent(['log', '--values'], { home })).json.map((e) => e.prev.value?.text ?? null)
  assert.deepEqual(values, [null, null, 'yesterday'])
})

test('log forget with nothing to drop says so and changes nothing', async () => {
  const { home, ids } = await logWith([[{ op: 'create', as: ALICE, uri: `at://${ALICE}/${NOTE}/a`, cid: 'c1', prev: null }, '2026-12-15T10:00:00Z']])
  const res = await atagent(['log', 'forget', ids[0]], { home })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(res.json.dropped, 0)
})

test('log forget is called with a log id or --older-than, and refuses anything else', async () => {
  const { home, ids } = await logWith([[update(`at://${ALICE}/${NOTE}/a`, 'x'), '2026-12-15T10:00:00Z']])
  for (const args of [
    ['log', 'forget', '--confirm'],
    ['log', 'forget', ids[0], '--older-than', '7d', '--confirm'],
    ['log', 'forget', '--older-than', 'last week', '--confirm'],
    ['log', 'forget', ids[0], 'extra', '--confirm'],
    ['log', 'forget', ids[0], '--since', '1d', '--confirm'],
    ['log', 'forget', ids[0], '--values', '--confirm'],
    ['log', '--older-than', '7d'],
    ['log', 'something'],
  ]) {
    const res = await atagent(args, { home })
    assert.equal(res.code, 2, args.join(' '))
  }
  const missing = await atagent(['log', 'forget', 'no-such-id', '--confirm'], { home })
  assert.equal(missing.error.error, 'NoSuchLogEntry')
  assert.equal((await atagent(['log', '--values'], { home })).json[0].prev.value.text, 'x')
})
