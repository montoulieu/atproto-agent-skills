import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../src/main.mjs'
import { openStore } from '../src/store.mjs'
import { appendEntry, countSince } from '../src/journal.mjs'
import { spaceWorld } from './spacehost.mjs'

const ALICE = 'did:plc:alice'
const BOB = 'did:plc:bob'
const TYPE = 'com.example.lists.list'
const ITEM = 'com.example.lists.item'
const SPACE = `at:space/${ALICE}/${TYPE}/groceries`
const item = (text) => ({ text, createdAt: '2026-12-17T10:00:00.000Z' })

const itemSchema = {
  lexicon: 1,
  id: ITEM,
  defs: { main: { type: 'record', key: 'tid', record: { type: 'object', required: ['text', 'createdAt'], properties: { text: { type: 'string' }, createdAt: { type: 'string', format: 'datetime' } } } } },
}
const listSchema = { lexicon: 1, id: TYPE, defs: { main: { type: 'space', key: 'any', title: 'Example List', collections: [ITEM] } } }

async function tmpFile(name, value) {
  const path = join(await mkdtemp(join(tmpdir(), 'atagent-space-')), name)
  await writeFile(path, JSON.stringify(value))
  return path
}

async function world() {
  const w = await spaceWorld({ [ALICE]: 'https://one.test', [BOB]: 'https://two.test' }, { 'alice.test': ALICE, 'bob.test': BOB })
  const policy = { $type: 'com.atproto.memberspace.policy', publishPolicy: true, publishMembers: true }
  w.addSpace(SPACE, { policy, members: { [BOB]: { read: true, write: true } } })
  // The owner publishes the policy, so members can see the Space is not open.
  w.put(SPACE, ALICE, 'com.atproto.space.policy', 'self', { policy })
  w.put(SPACE, ALICE, ITEM, '3kaaa', { $type: ITEM, ...item('oat milk') })
  w.put(SPACE, BOB, ITEM, '3kbbb', { $type: ITEM, ...item('coffee') })
  return w
}

async function atagent(args, { w, session, home } = {}) {
  const out = []
  const err = []
  const dir = home ?? join(await mkdtemp(join(tmpdir(), 'atagent-spacecli-')), 'state')
  const code = await run(args, {
    now: () => new Date('2026-12-17T10:01:00.000Z'),
    env: { ATAGENT_HOME: dir },
    net: w?.net,
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    openSession: session ? async () => session : undefined,
  })
  const parse = (text) => {
    try {
      return JSON.parse(text)
    } catch {
      return undefined
    }
  }
  const stderr = err.join('')
  return { code, stdout: out.join(''), stderr, json: parse(out.join('')), error: parse(stderr.split('\n').filter((l) => l.startsWith('{')).join('')), home: dir }
}

const full = `atproto space:${TYPE}?authority=${ALICE}&skey=groceries&collection=${ITEM}&action=read&action=create&action=update&action=delete`
const owner = `atproto space:${TYPE}?collection=${ITEM}&action=read&action=create&action=update&action=delete&manage=create&manage=update&manage=delete`

test('scope --space with a Space address names that one Space', async () => {
  const { code, stdout } = await atagent(['scope', '--space', SPACE, '--write', ITEM, '--read'])
  assert.equal(code, 0)
  assert.equal(stdout.trim(), full)
})

test('scope --space with a type covers the account’s own Spaces of that type', async () => {
  assert.equal((await atagent(['scope', '--space', TYPE, '--manage', 'create'])).stdout.trim(), `atproto space:${TYPE}?action=read_self&manage=create`)
  assert.equal((await atagent(['scope', '--space', TYPE, '--create', ITEM])).stdout.trim(), `atproto space:${TYPE}?collection=${ITEM}&action=read_self&action=create`)
})

test('scope --space takes --authority and --key with a type', async () => {
  const { stdout } = await atagent(['scope', '--space', TYPE, '--authority', '*', '--key', 'groceries', '--read-own'])
  assert.equal(stdout.trim(), `atproto space:${TYPE}?authority=*&skey=groceries&action=read_self`)
})

test('scope --space refuses a request that allows nothing, and a mix of address and --key', async () => {
  const nothing = await atagent(['scope', '--space', SPACE])
  assert.equal(nothing.code, 2)
  assert.match(nothing.stderr, /--read/)
  assert.equal((await atagent(['scope', '--space', SPACE, '--key', 'x', '--read'])).code, 2)
  assert.equal((await atagent(['scope', '--space', 'not a space', '--read'])).code, 2)
  assert.equal((await atagent(['scope', '--space', TYPE, '--authority', 'alice.test', '--read'])).code, 2)
  assert.equal((await atagent(['scope', '--space', TYPE, '--manage', 'everything'])).code, 2)
  assert.equal((await atagent(['scope', '--read'])).code, 2, '--read means nothing without --space')
})

test('create --space writes a private record, checks it and logs it', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: full, handle: 'bob.test' })
  const schema = await tmpFile('item.json', itemSchema)
  const made = await atagent(['create', ITEM, await tmpFile('r.json', item('tea')), '--space', SPACE, '--schema', schema], { w, session })
  assert.equal(made.code, 0, made.stderr)
  assert.equal(made.json.space, SPACE)
  assert.ok(made.json.uri.startsWith(`${SPACE}/${BOB}/${ITEM}/`))
  assert.equal(made.json.validated, true)
  assert.equal(made.json.seenByOthers, true)
  assert.match(made.stderr, /acting as bob\.test/)

  const log = await atagent(['log'], { home: made.home })
  assert.equal(log.json.length, 1)
  assert.equal(log.json[0].uri, made.json.uri)

  const bad = await atagent(['create', ITEM, await tmpFile('r.json', { text: 'no date' }), '--space', SPACE, '--schema', schema], { w, session })
  assert.equal(bad.code, 1)
  assert.equal(bad.error.error, 'InvalidRecord')
})

test('create refuses --public together with --space, and a handle in a Space address', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: full })
  const file = await tmpFile('r.json', item('tea'))
  const both = await atagent(['create', ITEM, file, '--space', SPACE, '--public', '--no-validate'], { w, session })
  assert.equal(both.error.error, 'PublicOrSpace')
  const handle = await atagent(['create', ITEM, file, '--space', `at:space/alice.test/${TYPE}/groceries`, '--no-validate'], { w, session })
  assert.equal(handle.error.error, 'InvalidUri')
  assert.match(handle.error.hint, /atagent whois alice\.test/)
})

test('create --space with a grant that names no collection uses what the Space type declares', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: `atproto space:${TYPE}?authority=${ALICE}&skey=groceries` })
  const file = await tmpFile('r.json', item('tea'))
  const schemas = ['--schema', await tmpFile('item.json', itemSchema), '--schema', await tmpFile('list.json', listSchema)]
  const made = await atagent(['create', ITEM, file, '--space', SPACE, ...schemas], { w, session })
  assert.equal(made.code, 0, made.stderr)
  const other = await atagent(['create', 'com.example.other.thing', file, '--space', SPACE, '--no-validate', ...schemas], { w, session })
  assert.equal(other.error.error, 'ScopeMissing')
})

test('put, delete and undo work on a record in a Space without --public', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: full })
  const uri = `${SPACE}/${BOB}/${ITEM}/3kbbb`
  const put = await atagent(['put', uri, await tmpFile('r.json', item('decaf')), '--no-validate'], { w, session })
  assert.equal(put.code, 0, put.stderr)
  assert.equal(w.repos.get(`${SPACE}|${BOB}`).get(`${ITEM}/3kbbb`).text, 'decaf')

  const undone = await atagent(['undo', put.json.logId], { w, session, home: put.home })
  assert.equal(undone.code, 0, undone.stderr)
  assert.equal(w.repos.get(`${SPACE}|${BOB}`).get(`${ITEM}/3kbbb`).text, 'coffee')

  const gone = await atagent(['delete', uri], { w, session, home: put.home })
  assert.equal(gone.json.deleted, true)
  assert.equal(w.repos.get(`${SPACE}|${BOB}`).has(`${ITEM}/3kbbb`), false)
})

test('the log does not show what a record in a Space said unless asked, and undo still works', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: full })
  const uri = `${SPACE}/${BOB}/${ITEM}/3kbbb`
  const put = await atagent(['put', uri, await tmpFile('r.json', item('decaf')), '--no-validate'], { w, session })
  assert.equal(put.code, 0, put.stderr)
  const log = await atagent(['log'], { home: put.home })
  assert.doesNotMatch(log.stdout, /coffee/)
  assert.equal(log.json[0].prev.value, '(private: atagent log --values)')
  assert.ok(log.json[0].prev.cid)
  assert.match((await atagent(['log', '--values'], { home: put.home })).stdout, /coffee/)
  const undone = await atagent(['undo', put.json.logId], { w, session, home: put.home })
  assert.equal(undone.code, 0, undone.stderr)
  assert.equal(w.repos.get(`${SPACE}|${BOB}`).get(`${ITEM}/3kbbb`).text, 'coffee')
})

test('ls on a Space lists everyone’s records, or only the account’s own with --mine', async () => {
  const w = await world()
  const session = w.session(BOB, { scope: full })
  const all = await atagent(['ls', SPACE], { w, session })
  assert.equal(all.code, 0, all.stderr)
  assert.deepEqual(all.json.records.map((r) => [r.author, r.value.text]), [[ALICE, 'oat milk'], [BOB, 'coffee']])

  const mine = await atagent(['ls', SPACE, ITEM, '--mine'], { w, session })
  assert.deepEqual(mine.json.records.map((r) => r.value.text), ['coffee'])
  assert.equal(mine.json.only, 'own records')

  const hers = await atagent(['ls', SPACE, '--author', 'alice.test'], { w, session })
  assert.deepEqual(hers.json.records.map((r) => r.author), [ALICE])

  assert.equal((await atagent(['ls', SPACE, 'not-a-collection'], { w, session })).code, 2)
})

test('get on a record in a Space reads and verifies it', async () => {
  const w = await world()
  const got = await atagent(['get', `${SPACE}/${ALICE}/${ITEM}/3kaaa`], { w, session: w.session(BOB, { scope: full }) })
  assert.equal(got.code, 0, got.stderr)
  assert.equal(got.json.value.text, 'oat milk')
  assert.equal(got.json.verified, true)
})

test('get and ls on a Space need a sign-in and say so', async () => {
  const w = await world()
  const got = await atagent(['get', `${SPACE}/${ALICE}/${ITEM}/3kaaa`], { w })
  assert.equal(got.code, 1)
  assert.equal(got.error.error, 'NotSignedIn')
})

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

test('a raw call that writes a record in a Space is sent to the guarded commands', async () => {
  const w = await world()
  const res = await atagent(['call', 'procedure', 'com.atproto.space.createRecord', '--confirm'], { w, session: w.session(BOB, { scope: full }) })
  assert.equal(res.error.error, 'UseGuardedWrite')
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

test('listing a Space refuses the paging flags it cannot honour', async () => {
  const w = await world()
  const res = await atagent(['ls', SPACE, '--limit', '1'], { w, session: w.session(BOB, { scope: full }) })
  assert.equal(res.code, 2)
  assert.match(res.stderr, /--limit/)
})

// --- a change to a Space counts against the write budget like any other ---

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

test('space add refuses a handle that the account it points at does not claim', async () => {
  const w = await spaceWorld({ [ALICE]: 'https://one.test', [BOB]: 'https://two.test' }, { 'alice.test': ALICE, 'bob.test': BOB, 'impostor.test': BOB })
  w.addSpace(SPACE, { policy: { $type: 'com.atproto.memberspace.policy' } })
  const res = await atagent(['space', 'add', SPACE, 'impostor.test'], { w, session: w.session(ALICE, { scope: owner }) })
  assert.equal(res.error.error, 'HandleUnverified')
  assert.match(res.error.hint, new RegExp(BOB))
  assert.equal(w.spaces.get(SPACE).members.has(BOB), false)
})
