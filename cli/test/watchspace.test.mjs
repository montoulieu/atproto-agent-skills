import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { COMMIT_MAC_PROFILE, RepoCommit, createCommitMacHeaders, decapsulate, parseMacRequest, serializeRecord, writeRepoStar } from '@atproto/space'
import { jsonToLex, lexToJson } from '@atproto/lex-json'
import { run } from '../src/main.mjs'
import { spaceWorld } from './spacehost.mjs'

const ALICE = 'did:plc:alice'
const BOB = 'did:plc:bob'
const TYPE = 'com.example.lists.list'
const ITEM = 'com.example.lists.item'
const SPACE = `at:space/${ALICE}/${TYPE}/groceries`
const read = `atproto space:${TYPE}?authority=${ALICE}&skey=groceries&collection=${ITEM}&action=read&action=create&action=update&action=delete`
const item = (text) => ({ $type: ITEM, text, createdAt: '2026-12-17T10:00:00.000Z' })

const TID = '234567abcdefghijklmnopqrstuvwxyz'
const rev = (n) => '3kaaaaaaa' + [3, 2, 1, 0].map((i) => TID[Math.floor(n / 32 ** i) % 32]).join('')

// The Space world of the other tests, with what a watch needs on top: every
// change goes into its member's log with a new revision, and the servers
// answer listRepoOps from that log, with a MAC as a real server does.
async function livingWorld() {
  const w = await spaceWorld({ [ALICE]: 'https://one.test', [BOB]: 'https://two.test' }, { 'alice.test': ALICE, 'bob.test': BOB })
  const policy = { $type: 'com.atproto.memberspace.policy', publishPolicy: true, publishMembers: true }
  w.addSpace(SPACE, { policy, members: { [BOB]: { read: true, write: true } } })
  const logs = new Map()
  const revs = new Map()
  const lies = new Set()
  let n = 1
  const cidOf = async (collection, rkey, value) => String((await serializeRecord(collection, rkey, jsonToLex(value))).cid)

  w.change = async (did, collection, rkey, value) => {
    const key = `${SPACE}|${did}`
    const before = w.repos.get(key)?.get(`${collection}/${rkey}`)
    const prev = before ? await cidOf(collection, rkey, before) : null
    const cid = value ? await cidOf(collection, rkey, value) : null
    if (value) w.put(SPACE, did, collection, rkey, value)
    else w.repos.get(key)?.delete(`${collection}/${rkey}`)
    const r = rev(n++)
    revs.set(key, r)
    logs.set(key, [...(logs.get(key) ?? []), { rev: r, collection, rkey, cid, prev, value }])
  }
  // The server forgets its older changes, as a real one may.
  w.forget = (did) => logs.set(`${SPACE}|${did}`, (logs.get(`${SPACE}|${did}`) ?? []).slice(-1))
  // A server that serves a change whose value is not the record it names.
  w.lie = (did) => lies.add(did)

  const inner = w.net.fetch
  w.net.fetch = async (input, init = {}) => {
    const url = new URL(String(input))
    const nsid = url.pathname.replace('/xrpc/', '')
    const q = Object.fromEntries(url.searchParams)
    const headers = Object.fromEntries([...new Headers(init.headers ?? {})].map(([k, v]) => [k.toLowerCase(), v]))
    if (nsid === 'com.atproto.space.listWriters') {
      const body = await (await inner(input, init)).json()
      if (body.repos) body.repos = body.repos.map((r) => (r.repoRev ? { ...r, repoRev: revs.get(`${q.space}|${r.repo}`) ?? rev(0) } : r))
      return Response.json(body)
    }
    if (nsid !== 'com.atproto.space.getRepo' && nsid !== 'com.atproto.space.listRepoOps') return inner(input, init)
    w.requests.push({ url: url.href, method: 'GET', headers })
    if (!headers.authorization?.startsWith('Atproto-Space-Credential ')) return Response.json({ error: 'AuthMissing' }, { status: 401 })
    const key = `${q.space}|${q.repo}`
    const records = w.repos.get(key)
    if (!records) return Response.json({ error: 'RepoNotFound', message: 'no repo' }, { status: 400 })
    const serialized = []
    for (const path of [...records.keys()].sort()) {
      const [collection, rkey] = path.split('/')
      serialized.push(await serializeRecord(collection, rkey, jsonToLex(records.get(path))))
    }
    const commit = RepoCommit.fromRecords(serialized).toCommit({ space: q.space, repo: q.repo, rev: revs.get(key) ?? rev(0) })
    const request = parseMacRequest(headers['accept-signature'], COMMIT_MAC_PROFILE)
    const mac = createCommitMacHeaders(commit, { ...request, sharedSecret: decapsulate(w.accounts.get(q.repo).kem, request.keyShare) }).headers
    if (nsid === 'com.atproto.space.getRepo') {
      const chunks = []
      for await (const chunk of writeRepoStar(commit, serialized)) chunks.push(chunk)
      return new Response(Buffer.concat(chunks), { headers: { 'content-type': 'application/vnd.dasl.star', ...mac } })
    }
    const ops = (logs.get(key) ?? []).filter((op) => !q.since || op.rev > q.since)
    const last = new Map(ops.map((op, i) => [`${op.collection}/${op.rkey}`, i]))
    const out = ops.map((op, i) => {
      const value = op.value && last.get(`${op.collection}/${op.rkey}`) === i ? (lies.has(q.repo) ? { ...op.value, text: 'forged' } : op.value) : undefined
      return { rev: op.rev, collection: op.collection, rkey: op.rkey, cid: op.cid, prev: op.prev, ...(value ? { value } : {}) }
    })
    return Response.json({ ops: out, commit: lexToJson(commit) }, { headers: mac })
  }

  await w.change(ALICE, ITEM, '3kaaa', item('oat milk'))
  await w.change(BOB, ITEM, '3kbbb', item('coffee'))
  return w
}

async function home() {
  return join(await mkdtemp(join(tmpdir(), 'atagent-watchspace-')), 'state')
}

// Runs atagent with a clock that moves only when the watch waits; `between`
// runs at each wait, as if the world changed meanwhile.
async function atagent(args, { w, session, dir, between = [] } = {}) {
  const out = []
  const err = []
  let clock = Date.parse('2026-12-17T10:00:00.000Z')
  let waits = 0
  const code = await run(args, {
    now: () => new Date(clock),
    sleep: async (ms) => {
      clock += ms
      await between[waits++]?.()
    },
    env: { ATAGENT_HOME: dir ?? (await home()) },
    net: w?.net,
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    openSession: session ? async () => session : undefined,
  })
  const stdout = out.join('')
  const stderr = err.join('')
  return {
    code,
    stderr,
    waits,
    lines: stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    error: stderr.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))[0],
  }
}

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
