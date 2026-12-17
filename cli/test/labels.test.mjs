import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../src/main.mjs'
import { fakeNet, didDoc } from './helpers.mjs'

const ALICE = 'did:plc:alice111'
const MOD = 'did:plc:ar7c4by46qjdydhdevvrndac'
const OTHER = 'did:plc:otherlabeler'
const PLAIN = 'did:plc:notalabeler'
const POST = `at://${ALICE}/app.bsky.feed.post/3kaaa`
const PROFILE = `at://${ALICE}/app.bsky.actor.profile/self`

const labelerDoc = (did, endpoint) => ({
  ...didDoc({ did, handle: `${did.slice(8)}.test`, pds: 'https://pds.test' }),
  service: [
    { id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.test' },
    { id: '#atproto_labeler', type: 'AtprotoLabeler', serviceEndpoint: endpoint },
  ],
})
const lab = (uri, val, extra = {}) => ({ ver: 1, src: MOD, uri, val, cts: '2026-12-01T00:00:00.000Z', sig: { $bytes: 'x' }, ...extra })

// Labeling services answer queryLabels by host; each request is kept.
function world(answers) {
  const net = fakeNet({
    txt: { '_atproto.alice.test': [`did=${ALICE}`] },
    http: {
      [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, handle: 'alice.test', pds: 'https://pds.test' }),
      [`https://plc.test/${MOD}`]: labelerDoc(MOD, 'https://mod.test'),
      [`https://plc.test/${OTHER}`]: labelerDoc(OTHER, 'https://other.test/'),
      [`https://plc.test/${PLAIN}`]: didDoc({ did: PLAIN, handle: 'plain.test', pds: 'https://pds.test' }),
    },
  })
  const plain = net.fetch
  net.queries = []
  net.fetch = async (url, init) => {
    const u = new URL(String(url))
    if (u.pathname !== '/xrpc/com.atproto.label.queryLabels') return plain(url, init)
    net.queries.push({ host: u.origin, uriPatterns: u.searchParams.getAll('uriPatterns'), sources: u.searchParams.getAll('sources'), limit: u.searchParams.get('limit'), cursor: u.searchParams.get('cursor') })
    const answer = answers[u.origin]
    if (answer === undefined) return new Response('Not Found', { status: 404 })
    return Response.json(typeof answer === 'function' ? answer(u.searchParams) : answer)
  }
  return net
}

async function atagent(args, { net }) {
  const out = []
  const err = []
  const code = await run(args, {
    now: () => new Date('2026-12-17T10:00:00.000Z'),
    env: { ATAGENT_HOME: join(await mkdtemp(join(tmpdir(), 'atagent-labels-')), 'state') },
    net,
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
  })
  const parse = (text) => {
    try {
      return JSON.parse(text)
    } catch {
      return undefined
    }
  }
  const stderr = err.join('')
  return { code, stderr, json: parse(out.join('')), error: parse(stderr.split('\n').filter((l) => l.startsWith('{')).join('')) }
}

test('labels on a record come from Bluesky\'s moderation service by default, found through its DID document', async () => {
  const net = world({
    'https://mod.test': {
      cursor: '9',
      labels: [
        lab(POST, 'sexual', { cid: 'c1' }),
        lab(POST, 'spam'),
        lab(POST, 'spam', { neg: true, cts: '2026-12-02T00:00:00.000Z' }),
        lab(POST, 'rude', { exp: '2026-12-10T00:00:00.000Z' }),
        lab(POST, 'misleading', { exp: '2027-01-01T00:00:00.000Z' }),
        lab(POST, 'porn', { src: OTHER }),
        lab(`at://${ALICE}/app.bsky.feed.post/3kother`, 'threat'),
      ],
    },
  })
  const res = await atagent(['labels', POST], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(net.queries, [{ host: 'https://mod.test', uriPatterns: [POST], sources: [MOD], limit: '250', cursor: null }])
  assert.deepEqual(res.json, {
    subject: POST,
    labels: [
      { val: 'sexual', src: MOD, cts: '2026-12-01T00:00:00.000Z' },
      { val: 'misleading', src: MOD, cts: '2026-12-01T00:00:00.000Z', exp: '2027-01-01T00:00:00.000Z' },
    ],
    labelers: [MOD],
  })
})

test('labels on an account cover the account and its profile record, and say which', async () => {
  const net = world({ 'https://mod.test': { labels: [lab(ALICE, '!hide'), lab(PROFILE, 'porn')] } })
  for (const subject of ['alice.test', 'https://bsky.app/profile/alice.test', `at://${ALICE}`]) {
    const res = await atagent(['labels', subject], { net })
    assert.equal(res.code, 0, res.stderr)
    assert.equal(res.json.subject, ALICE)
    assert.deepEqual(res.json.labels, [
      { val: '!hide', src: MOD, cts: '2026-12-01T00:00:00.000Z', on: 'account' },
      { val: 'porn', src: MOD, cts: '2026-12-01T00:00:00.000Z', on: 'profile' },
    ])
  }
  assert.deepEqual(net.queries[0].uriPatterns, [ALICE, PROFILE])
})

test('--labeler asks the services named instead, one by one', async () => {
  const net = world({ 'https://other.test': { labels: [lab(POST, 'satire', { src: OTHER })] }, 'https://mod.test': { labels: [lab(POST, 'spam')] } })
  const res = await atagent(['labels', POST, '--labeler', OTHER, '--labeler', MOD], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(net.queries.map((q) => [q.host, q.sources[0]]), [['https://other.test', OTHER], ['https://mod.test', MOD]])
  assert.deepEqual(res.json.labels.map((l) => [l.val, l.src]), [['satire', OTHER], ['spam', MOD]])
  assert.deepEqual(res.json.labelers, [OTHER, MOD])
})

test('a service that cannot be asked is named, and alone it is an error', async () => {
  const net = world({ 'https://mod.test': { labels: [] } })
  const partial = await atagent(['labels', POST, '--labeler', MOD, '--labeler', PLAIN], { net })
  assert.equal(partial.code, 0, partial.stderr)
  assert.deepEqual(partial.json.labelers, [MOD])
  assert.equal(partial.json.notChecked[0].labeler, PLAIN)
  assert.match(partial.stderr, /note: .*not checked/)

  const alone = await atagent(['labels', POST, '--labeler', PLAIN], { net })
  assert.equal(alone.error.error, 'NotALabeler')
  assert.equal((await atagent(['labels', POST, '--labeler', 'mod.test'], { net })).code, 2)
  assert.equal((await atagent(['labels'], { net })).code, 2)
  assert.equal((await atagent(['labels', 'https://example.com/x'], { net })).code, 2)
})

test('a long answer is read page by page, up to a bound, and says when it stopped short', async () => {
  const page = () => ({ cursor: 'more', labels: Array.from({ length: 250 }, (_, i) => lab(POST, `v${i}`)) })
  const net = world({ 'https://mod.test': page })
  const res = await atagent(['labels', POST], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(net.queries.length, 4)
  assert.equal(res.json.incomplete, true)
  assert.match(res.stderr, /note: .*more/)
})

test('the help says what the global label values mean, and that labels are not checked against signatures', async () => {
  const out = []
  await run(['help', 'labels'], { stdout: (s) => out.push(s), stderr: () => {}, net: fakeNet(), env: {} })
  const page = out.join('')
  for (const needle of [/!hide/, /!warn/, /!no-unauthenticated/, /porn/, /graphic-media/, /signature/, /labelValueDefinitions/]) assert.match(page, needle)
})
