// The living Space world and runner shared by the watch-space tests.
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { COMMIT_MAC_PROFILE, RepoCommit, createCommitMacHeaders, decapsulate, parseMacRequest, serializeRecord, writeRepoStar } from '@atproto/space'
import { jsonToLex, lexToJson } from '@atproto/lex-json'
import { run } from '../../src/main.mjs'
import { spaceWorld } from '../spacehost.mjs'

export const ALICE = 'did:plc:alice'
export const BOB = 'did:plc:bob'
export const TYPE = 'com.example.lists.list'
export const ITEM = 'com.example.lists.item'
export const SPACE = `at:space/${ALICE}/${TYPE}/groceries`
export const read = `atproto space:${TYPE}?authority=${ALICE}&skey=groceries&collection=${ITEM}&action=read&action=create&action=update&action=delete`
export const item = (text) => ({ $type: ITEM, text, createdAt: '2026-12-17T10:00:00.000Z' })

export const TID = '234567abcdefghijklmnopqrstuvwxyz'
export const rev = (n) => '3kaaaaaaa' + [3, 2, 1, 0].map((i) => TID[Math.floor(n / 32 ** i) % 32]).join('')

// The Space world of the other tests, with what a watch needs on top: every
// change goes into its member's log with a new revision, and the servers
// answer listRepoOps from that log, with a MAC as a real server does.
export async function livingWorld() {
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

  // Credentials handed out so far, and those the owner's server now counts as
  // run out: a request with one is refused as JwtExpired, as a real one is.
  w.issued = []
  const expired = new Set()
  w.expireCredentials = () => w.issued.forEach((c) => expired.add(c))

  const inner = w.net.fetch
  w.net.fetch = async (input, init = {}) => {
    const url = new URL(String(input))
    const nsid = url.pathname.replace('/xrpc/', '')
    const q = Object.fromEntries(url.searchParams)
    const headers = Object.fromEntries([...new Headers(init.headers ?? {})].map(([k, v]) => [k.toLowerCase(), v]))
    if (nsid === 'com.atproto.space.authorizeSpaceSync') {
      const body = await (await inner(input, init)).json()
      if (body.credential) w.issued.push(body.credential)
      return Response.json(body)
    }
    const presented = headers.authorization?.replace(/^Atproto-Space-Credential /i, '')
    if (presented && expired.has(presented)) return Response.json({ error: 'JwtExpired', message: 'token expired' }, { status: 401 })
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

export async function home() {
  return join(await mkdtemp(join(tmpdir(), 'atagent-watchspace-')), 'state')
}

// Runs atagent with a clock that moves only when the watch waits; `between`
// runs at each wait, as if the world changed meanwhile.
export async function atagent(args, { w, session, dir, between = [] } = {}) {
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
