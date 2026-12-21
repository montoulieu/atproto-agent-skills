import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALICE, BOB, TYPE, ITEM, SPACE, read, item, livingWorld, home, atagent } from './support/watchspace-world.mjs'

const brief = (l) => [l.did === ALICE ? 'alice' : 'bob', l.operation, l.record?.text ?? l.rkey]

test('watch space notes what is there, then prints each change, checked, one line each', async () => {
  const w = await livingWorld()
  const session = w.session(BOB, { scope: read, handle: 'bob.test' })
  const res = await atagent(['watch', 'space', SPACE, '--every', '10s', '--for', '30s'], {
    w,
    session,
    between: [
      async () => {
        await w.change(ALICE, ITEM, '3kccc', item('tea'))
        await w.change(BOB, ITEM, '3kbbb', null)
      },
      async () => {
        await w.change(ALICE, ITEM, '3kccc', item('green tea'))
        await w.change(ALICE, ITEM, '3kddd', item('bread'))
        await w.change(ALICE, ITEM, '3kddd', null)
      },
    ],
  })
  assert.equal(res.code, 0, res.stderr)
  assert.match(res.stderr, /acting as bob\.test/)
  assert.equal(res.waits, 3)
  assert.deepEqual(res.lines.map(brief).sort(), [
    ['alice', 'create', 'tea'],
    ['alice', 'update', 'green tea'],
    ['bob', 'delete', '3kbbb'],
  ])
  const created = res.lines.find((l) => l.operation === 'create')
  assert.equal(created.space, SPACE)
  assert.equal(created.kind, 'commit')
  assert.equal(created.uri, `${SPACE}/${ALICE}/${ITEM}/3kccc`)
  assert.ok(created.rev && created.cid && created.time)
  const deleted = res.lines.find((l) => l.operation === 'delete')
  assert.equal('record' in deleted, false)
  assert.match(res.stderr, /note: 3 changes in at:space\/.*; stopped: reached --for 30s; to go on from here next time, watch with --resume NAME\./)
})

test('watch space --resume prints what changed between runs, on its first look', async () => {
  const w = await livingWorld()
  const session = w.session(BOB, { scope: read })
  const dir = await home()
  const first = await atagent(['watch', 'space', SPACE, '--for', '10s', '--resume', 'list'], { w, session, dir })
  assert.equal(first.code, 0, first.stderr)
  assert.deepEqual(first.lines, [])
  await w.change(ALICE, ITEM, '3kaaa', item('oat milk, 2 litres'))
  const second = await atagent(['watch', 'space', SPACE, '--for', '10s', '--max', '1', '--resume', 'list'], { w, session, dir })
  assert.equal(second.code, 0, second.stderr)
  assert.deepEqual(second.lines.map(brief), [['alice', 'update', 'oat milk, 2 litres']])
  assert.equal(second.waits, 0, 'it stopped at --max without waiting')
  assert.match(second.stderr, /reached --max 1; saved as "list"/)
})

test('when a server has forgotten older changes, the member is read in full and the difference printed', async () => {
  const w = await livingWorld()
  const session = w.session(BOB, { scope: read })
  const res = await atagent(['watch', 'space', SPACE, '--every', '10s', '--for', '10s'], {
    w,
    session,
    between: [
      async () => {
        await w.change(ALICE, ITEM, '3kaaa', null)
        await w.change(ALICE, ITEM, '3keee', item('eggs'))
        w.forget(ALICE)
      },
    ],
  })
  assert.equal(res.code, 0, res.stderr)
  assert.match(res.stderr, /could not be followed.*Reading their records in full instead/)
  assert.deepEqual(res.lines.map(brief).sort(), [
    ['alice', 'create', 'eggs'],
    ['alice', 'delete', '3kaaa'],
  ])
})

test('a change that does not match its CID is not printed, and the member is named in a note', async () => {
  const w = await livingWorld()
  const session = w.session(BOB, { scope: read })
  const res = await atagent(['watch', 'space', SPACE, '--every', '10s', '--for', '10s'], {
    w,
    session,
    between: [
      async () => {
        w.lie(ALICE)
        await w.change(ALICE, ITEM, '3kfff', item('flour'))
      },
    ],
  })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.lines, [])
  assert.match(res.stderr, /could not read what did:plc:alice changed: .*could not be verified/)
})

test('a member taken off the Space is reported once', async () => {
  const w = await livingWorld()
  const session = w.session(ALICE, { scope: read })
  const res = await atagent(['watch', 'space', SPACE, '--every', '10s', '--for', '20s'], {
    w,
    session,
    between: [
      async () => {
        w.spaces.get(SPACE).members.delete(BOB)
        w.spaces.get(SPACE).removed.add(BOB)
      },
    ],
  })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(
    res.lines.map(({ did, kind, operation }) => ({ did, kind, operation })),
    [{ did: BOB, kind: 'writer', operation: 'removed' }],
  )
})

test('a member who is no longer listed at all counts as removed too', async () => {
  const w = await livingWorld()
  const session = w.session(ALICE, { scope: read })
  const res = await atagent(['watch', 'space', SPACE, '--every', '10s', '--for', '10s'], {
    w,
    session,
    between: [async () => w.spaces.get(SPACE).members.delete(BOB)],
  })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.lines.map(({ did, kind, operation }) => ({ did, kind, operation })), [{ did: BOB, kind: 'writer', operation: 'removed' }])
})

test('watch space needs a sign-in, a Space address, and no network flags', async () => {
  const w = await livingWorld()
  const unsigned = await atagent(['watch', 'space', SPACE], { w })
  assert.equal(unsigned.code, 1)
  assert.equal(unsigned.error.error, 'NotSignedIn')
  const session = w.session(BOB, { scope: read })
  for (const args of [
    ['watch', 'space'],
    ['watch', 'space', 'alice.test'],
    ['watch', 'space', `${SPACE}/${ALICE}/${ITEM}/3kaaa`],
    ['watch', 'space', SPACE, '--collection', ITEM],
    ['watch', 'space', SPACE, '--every', '1s'],
    ['watch', 'space', SPACE, '--every', '2m', '--for', '1m'],
    ['watch', 'space', SPACE, 'extra'],
  ]) {
    const res = await atagent(args, { w, session })
    assert.equal(res.code, 2, args.join(' '))
  }
})

test('watch space without permission to read the whole Space says what to ask for', async () => {
  const w = await livingWorld()
  const session = w.session(BOB, { scope: `atproto space:${TYPE}?authority=${ALICE}&skey=groceries&action=read_self` })
  const res = await atagent(['watch', 'space', SPACE], { w, session })
  assert.equal(res.error.error, 'ScopeMissing')
  assert.match(res.error.hint, /action=read"/)
  assert.doesNotMatch(res.error.hint, /--mine/, 'watch has no --mine')
})
