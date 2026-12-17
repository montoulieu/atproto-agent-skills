import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../src/main.mjs'
import { XrpcError } from '../src/xrpc.mjs'
import { fakeNet, didDoc, getRecordUrl, xrpcError } from './helpers.mjs'

const ALICE = 'did:plc:alice111'
const BOB = 'did:plc:bob222'
const MOD = 'did:plc:ar7c4by46qjdydhdevvrndac'
const OTHER = 'did:plc:otherlabeler'
const PLAIN = 'did:plc:notalabeler'
const POST = `at://${BOB}/app.bsky.feed.post/3kbad`
const CREATE_REPORT = 'com.atproto.moderation.createReport'
const MOD_SCOPE = `atproto rpc:${CREATE_REPORT}?aud=${MOD}%23atproto_labeler`

const labelerDoc = (did, endpoint, pds) => ({
  ...didDoc({ did, handle: 'mod.test', pds }),
  service: [
    { id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: pds },
    { id: '#atproto_labeler', type: 'AtprotoLabeler', serviceEndpoint: endpoint },
  ],
})

function world({ declaration = { $type: 'app.bsky.labeler.service', policies: { labelValues: [] }, createdAt: 'x' }, otherDeclaration } = {}) {
  return fakeNet({
    txt: { '_atproto.bob.test': [`did=${BOB}`], '_atproto.liar.test': [`did=${BOB}`] },
    http: {
      [`https://plc.test/${BOB}`]: didDoc({ did: BOB, handle: 'bob.test', pds: 'https://bob-pds.test' }),
      [`https://plc.test/${MOD}`]: labelerDoc(MOD, 'https://mod.test', 'https://mod-pds.test'),
      [`https://plc.test/${OTHER}`]: labelerDoc(OTHER, 'https://other.test', 'https://other-pds.test'),
      [`https://plc.test/${PLAIN}`]: didDoc({ did: PLAIN, handle: 'plain.test', pds: 'https://pds.test' }),
      [getRecordUrl('https://bob-pds.test', BOB, 'app.bsky.feed.post', '3kbad')]: { uri: POST, cid: 'bafycurrent', value: { $type: 'app.bsky.feed.post', text: 'spam spam', createdAt: 'x' } },
      [getRecordUrl('https://bob-pds.test', BOB, 'app.bsky.feed.post', 'gone')]: xrpcError('RecordNotFound', 'Could not locate record'),
      [getRecordUrl('https://mod-pds.test', MOD, 'app.bsky.labeler.service', 'self')]: { uri: 'x', cid: 'y', value: declaration },
      ...(otherDeclaration ? { [getRecordUrl('https://other-pds.test', OTHER, 'app.bsky.labeler.service', 'self')]: { uri: 'x', cid: 'y', value: otherDeclaration } } : {}),
    },
  })
}

function fakeSession({ scope = MOD_SCOPE, fail } = {}) {
  const calls = []
  return {
    did: ALICE,
    handle: 'alice.test',
    scope,
    calls,
    async call(kind, nsid, { params, body, headers } = {}) {
      calls.push({ kind, nsid, params, body, headers })
      if (fail) throw fail
      return { id: 42, reasonType: body.reasonType, subject: body.subject, reportedBy: ALICE, createdAt: '2026-12-17T10:00:01.000Z' }
    },
  }
}

async function atagent(args, { net = world(), session, home } = {}) {
  const out = []
  const err = []
  const dir = home ?? join(await mkdtemp(join(tmpdir(), 'atagent-report-')), 'state')
  const code = await run(args, {
    now: () => new Date('2026-12-17T10:00:00.000Z'),
    env: { ATAGENT_HOME: dir },
    net,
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
  return { code, stderr, json: parse(out.join('')), error: parse(stderr.split('\n').filter((l) => l.startsWith('{')).join('')), home: dir }
}

test('a report needs --confirm, and the refusal repeats exactly what would be sent', async () => {
  const session = fakeSession()
  const res = await atagent(['report', POST, '--reason', 'spam', '--text', 'Posts the same link everywhere'], { session })
  assert.equal(res.error.error, 'ConfirmNeeded')
  assert.match(res.error.message, /spam/)
  assert.match(res.error.message, /Posts the same link everywhere/)
  assert.match(res.error.message, new RegExp(MOD))
  assert.match(res.error.hint, /cannot be withdrawn/)
  assert.equal(session.calls.length, 0)
})

test('a record is reported by a strong reference with its current version, through the person\'s server', async () => {
  const session = fakeSession()
  const res = await atagent(['report', 'https://bsky.app/profile/bob.test/post/3kbad', '--reason', 'spam', '--text', 'Same link everywhere', '--confirm'], { session })
  assert.equal(res.code, 0, res.stderr)
  assert.match(res.stderr, /acting as alice\.test/)
  assert.deepEqual(session.calls, [
    {
      kind: 'procedure',
      nsid: CREATE_REPORT,
      params: undefined,
      body: { reasonType: 'com.atproto.moderation.defs#reasonSpam', subject: { $type: 'com.atproto.repo.strongRef', uri: POST, cid: 'bafycurrent' }, reason: 'Same link everywhere' },
      headers: { 'atproto-proxy': `${MOD}#atproto_labeler` },
    },
  ])
  assert.equal(res.json.sent, true)
  assert.equal(res.json.id, 42)
  assert.equal(res.json.to, MOD)
  assert.equal(res.json.as, ALICE)

  const log = await atagent(['log'], { home: res.home })
  assert.equal(log.json.length, 1)
  assert.equal(log.json[0].op, 'call')
  assert.equal(log.json[0].method, CREATE_REPORT)
  assert.equal(log.json[0].subject, POST)
  const undo = await atagent(['undo', log.json[0].id], { home: res.home, session })
  assert.equal(undo.error.error, 'CannotUndo')
})

test('an account is reported by its DID', async () => {
  const session = fakeSession()
  const res = await atagent(['report', 'bob.test', '--reason', 'misleading', '--confirm'], { session })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(session.calls[0].body, { reasonType: 'com.atproto.moderation.defs#reasonMisleading', subject: { $type: 'com.atproto.admin.defs#repoRef', did: BOB } })
})

test('--dry-run shows the request and sends nothing, without --confirm', async () => {
  const session = fakeSession()
  const res = await atagent(['report', POST, '--reason', 'rude', '--dry-run'], { session })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(session.calls.length, 0)
  assert.equal(res.json.dryRun, true)
  assert.equal(res.json.proxy, `${MOD}#atproto_labeler`)
  assert.deepEqual(res.json.body.subject, { $type: 'com.atproto.repo.strongRef', uri: POST, cid: 'bafycurrent' })
  assert.deepEqual((await atagent(['log'], { home: res.home })).json, [])
})

test('the sign-in must allow reporting to that service, and the hint says how to ask for it', async () => {
  const session = fakeSession({ scope: 'atproto repo:app.bsky.feed.post' })
  const res = await atagent(['report', POST, '--reason', 'spam', '--confirm'], { session })
  assert.equal(res.error.error, 'ScopeMissing')
  assert.match(res.error.hint, new RegExp(`atagent login alice\\.test --rpc ${CREATE_REPORT.replaceAll('.', '\\.')} --aud ${MOD}#atproto_labeler`))
  assert.equal(session.calls.length, 0)
  const anyService = fakeSession({ scope: `atproto rpc:${CREATE_REPORT}?aud=*` })
  assert.equal((await atagent(['report', POST, '--reason', 'spam', '--confirm'], { session: anyService })).code, 0)
})

test('a service that declares the newer reason names gets the matching one; one it does not take is refused', async () => {
  const declaration = { $type: 'app.bsky.labeler.service', policies: { labelValues: [] }, createdAt: 'x', reasonTypes: ['tools.ozone.report.defs#reasonMisleadingSpam', 'tools.ozone.report.defs#reasonOther'], subjectTypes: ['account'] }
  const net = () => world({ declaration })
  const spam = fakeSession()
  const res = await atagent(['report', 'bob.test', '--reason', 'spam', '--confirm'], { session: spam, net: net() })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(spam.calls[0].body.reasonType, 'tools.ozone.report.defs#reasonMisleadingSpam')

  const rude = fakeSession()
  const refused = await atagent(['report', 'bob.test', '--reason', 'rude', '--confirm'], { session: rude, net: net() })
  assert.equal(refused.error.error, 'ReportNotAccepted')
  assert.equal(rude.calls.length, 0)

  const record = fakeSession()
  const noRecords = await atagent(['report', POST, '--reason', 'spam', '--confirm'], { session: record, net: net() })
  assert.equal(noRecords.error.error, 'ReportNotAccepted', 'the service takes reports about accounts only')
  assert.equal(record.calls.length, 0)
})

test('--to sends the report to another moderation service, which must run one', async () => {
  const session = fakeSession({ scope: `atproto rpc:${CREATE_REPORT}?aud=${OTHER}%23atproto_labeler` })
  const res = await atagent(['report', POST, '--reason', 'other', '--to', OTHER, '--confirm'], { session, net: world({ otherDeclaration: { $type: 'app.bsky.labeler.service', policies: {}, createdAt: 'x', subjectCollections: ['app.bsky.feed.post'] } }) })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(session.calls[0].headers['atproto-proxy'], `${OTHER}#atproto_labeler`)
  const none = await atagent(['report', POST, '--reason', 'other', '--to', PLAIN, '--confirm'], { session: fakeSession() })
  assert.equal(none.error.error, 'NotALabeler')
})

test('the command line is checked before anything is fetched', async () => {
  for (const args of [
    ['report', POST, '--confirm'],
    ['report', POST, '--reason', 'annoying', '--confirm'],
    ['report', POST, '--reason', 'spam', '--to', 'mod.test', '--confirm'],
    ['report', POST, '--reason', 'spam', '--text', 'x'.repeat(2001), '--confirm'],
    ['report', '--reason', 'spam', '--confirm'],
  ]) {
    const net = world()
    const res = await atagent(args, { net, session: fakeSession() })
    assert.equal(res.code, 2, args.join(' ').slice(0, 80))
    assert.equal(net.requests.length, 0)
  }
})

test('a handle that its account does not claim is refused; a missing record is said to be missing', async () => {
  const liar = await atagent(['report', 'liar.test', '--reason', 'spam', '--confirm'], { session: fakeSession() })
  assert.equal(liar.error.error, 'HandleUnverified')
  const gone = await atagent(['report', `at://${BOB}/app.bsky.feed.post/gone`, '--reason', 'spam', '--confirm'], { session: fakeSession() })
  assert.equal(gone.error.error, 'RecordNotFound')
})

test('a report whose answer never came is logged as unknown, and a refusal is not logged', async () => {
  const dropped = fakeSession({ fail: Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }) })
  const res = await atagent(['report', POST, '--reason', 'spam', '--confirm'], { session: dropped })
  assert.equal(res.error.error, 'OutcomeUnknown')
  const log = await atagent(['log'], { home: res.home })
  assert.equal(log.json[0].outcome, 'unknown')

  const refusedBy = fakeSession({ fail: new XrpcError({ status: 400, error: 'InvalidRequest', message: 'no', nsid: CREATE_REPORT }) })
  const refused = await atagent(['report', POST, '--reason', 'spam', '--confirm'], { session: refusedBy })
  assert.equal(refused.error.error, 'InvalidRequest')
  assert.deepEqual((await atagent(['log'], { home: refused.home })).json, [])
})
