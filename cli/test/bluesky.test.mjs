import { test } from 'node:test'
import assert from 'node:assert/strict'
import { includedSets, permissionSetAllowsRpc, rpcScopeMissing } from '../src/scope.mjs'
import { parseAddress, activeLabels, moderate, grantAllowsRpc, labelerInfo } from '../src/bluesky.mjs'
import { UsageError } from '../src/errors.mjs'
import { fakeNet, didDoc, getRecordUrl } from './helpers.mjs'

const APPVIEW = 'did:web:api.bsky.app#bsky_appview'
const VIEW_ALL = 'include:app.bsky.authViewAll?aud=did:web:api.bsky.app%23bsky_appview'
const SET = {
  type: 'permission-set',
  title: 'Read-only access to all content',
  permissions: [
    { type: 'permission', resource: 'rpc', inheritAud: true, lxm: ['app.bsky.feed.getTimeline', 'app.bsky.notification.listNotifications'] },
    { type: 'permission', resource: 'rpc', aud: '*', lxm: ['com.atproto.moderation.createReport'] },
    // Both inheritAud and aud: invalid, so ignored.
    { type: 'permission', resource: 'rpc', inheritAud: true, aud: '*', lxm: ['app.bsky.feed.getFeed'] },
    { type: 'permission', resource: 'repo', collection: ['app.bsky.feed.post'] },
  ],
}

// --- permission sets in a grant ---

test('includedSets reads the permission sets a grant names, with their audience', () => {
  assert.deepEqual(includedSets(`atproto repo:app.bsky.feed.post ${VIEW_ALL} include:com.example.authBasic`), [
    { nsid: 'app.bsky.authViewAll', aud: APPVIEW },
    { nsid: 'com.example.authBasic', aud: undefined },
  ])
  assert.deepEqual(includedSets('atproto transition:generic'), [])
})

test('a permission set allows a method it lists, on the audience of the include or its own', () => {
  assert.equal(permissionSetAllowsRpc(SET, APPVIEW, { nsid: 'app.bsky.feed.getTimeline', aud: APPVIEW }), true)
  assert.equal(permissionSetAllowsRpc(SET, APPVIEW, { nsid: 'app.bsky.feed.getTimeline', aud: 'did:web:other.test#x' }), false)
  assert.equal(permissionSetAllowsRpc(SET, undefined, { nsid: 'app.bsky.feed.getTimeline', aud: APPVIEW }), false, 'inheritAud with no aud on the include is ignored')
  assert.equal(permissionSetAllowsRpc(SET, APPVIEW, { nsid: 'com.atproto.moderation.createReport', aud: 'did:plc:mod#atproto_labeler' }), true)
  assert.equal(permissionSetAllowsRpc(SET, APPVIEW, { nsid: 'app.bsky.feed.getFeed', aud: APPVIEW }), false, 'inheritAud together with aud is invalid')
  assert.equal(permissionSetAllowsRpc(SET, APPVIEW, { nsid: 'app.bsky.actor.getProfile', aud: APPVIEW }), false)
  assert.equal(permissionSetAllowsRpc({ type: 'record' }, APPVIEW, { nsid: 'app.bsky.feed.getTimeline', aud: APPVIEW }), false)
})

test('rpcScopeMissing names the one method and service to add, with --rpc and --aud', () => {
  const err = rpcScopeMissing({ did: 'did:plc:alice', handle: 'alice.test', scope: 'atproto' }, { nsid: 'app.bsky.feed.getTimeline', aud: APPVIEW, what: 'reading the timeline', also: 'Or more.' })
  assert.equal(err.code, 'ScopeMissing')
  assert.match(err.message, /reading the timeline/)
  assert.match(err.hint, /atagent login alice\.test --rpc app\.bsky\.feed\.getTimeline --aud did:web:api\.bsky\.app#bsky_appview\. Or more\./)
})

// --- checking a grant, with sets resolved from the network ---

const LEX_DID = 'did:plc:bskylex'
const LEX_PDS = 'https://lex.test'
function setWorld(set = SET) {
  return fakeNet({
    txt: { '_lexicon.bsky.app': [`did=${LEX_DID}`] },
    http: {
      [`https://plc.test/${LEX_DID}`]: didDoc({ did: LEX_DID, handle: 'lex.test', pds: LEX_PDS }),
      [getRecordUrl(LEX_PDS, LEX_DID, 'com.atproto.lexicon.schema', 'app.bsky.authViewAll')]: {
        uri: `at://${LEX_DID}/com.atproto.lexicon.schema/app.bsky.authViewAll`,
        cid: 'c',
        value: { $type: 'com.atproto.lexicon.schema', lexicon: 1, id: 'app.bsky.authViewAll', defs: { main: set } },
      },
    },
  })
}

test('grantAllowsRpc: an rpc grant needs no lookup; a set is read from its published Lexicon', async () => {
  const net = setWorld()
  assert.deepEqual(await grantAllowsRpc('atproto rpc:app.bsky.feed.getTimeline?aud=did:web:api.bsky.app%23bsky_appview', { nsid: 'app.bsky.feed.getTimeline', aud: APPVIEW }, net), { allowed: true })
  assert.equal(net.requests.length, 0)
  assert.deepEqual(await grantAllowsRpc(`atproto ${VIEW_ALL}`, { nsid: 'app.bsky.notification.listNotifications', aud: APPVIEW }, net), { allowed: true })
  assert.deepEqual(await grantAllowsRpc(`atproto ${VIEW_ALL}`, { nsid: 'app.bsky.actor.getProfile', aud: APPVIEW }, net), { allowed: false })
  assert.deepEqual(await grantAllowsRpc('atproto repo:app.bsky.feed.post', { nsid: 'app.bsky.feed.getTimeline', aud: APPVIEW }, net), { allowed: false })
})

test('grantAllowsRpc says which set it could not read, instead of guessing', async () => {
  const net = fakeNet()
  const found = await grantAllowsRpc(`atproto ${VIEW_ALL}`, { nsid: 'app.bsky.feed.getTimeline', aud: APPVIEW }, net)
  assert.equal(found.allowed, false)
  assert.deepEqual(found.unchecked, ['app.bsky.authViewAll'])
})

// --- addresses ---

test('parseAddress takes handles, DIDs, at:// addresses and bsky.app addresses', () => {
  assert.deepEqual(parseAddress('alice.test'), { who: 'alice.test' })
  assert.deepEqual(parseAddress('@alice.test'), { who: 'alice.test' })
  assert.deepEqual(parseAddress('did:plc:alice'), { who: 'did:plc:alice' })
  assert.deepEqual(parseAddress('at://did:plc:alice'), { who: 'did:plc:alice' })
  assert.deepEqual(parseAddress('at://alice.test/app.bsky.feed.post/3kabc'), { who: 'alice.test', collection: 'app.bsky.feed.post', rkey: '3kabc' })
  assert.deepEqual(parseAddress('https://bsky.app/profile/alice.test'), { who: 'alice.test' })
  assert.deepEqual(parseAddress('https://bsky.app/profile/did:plc:alice/post/3kabc'), { who: 'did:plc:alice', collection: 'app.bsky.feed.post', rkey: '3kabc' })
  assert.deepEqual(parseAddress('https://bsky.app/profile/alice.test/feed/cats?x=1'), { who: 'alice.test', collection: 'app.bsky.feed.generator', rkey: 'cats' })
  assert.deepEqual(parseAddress('https://bsky.app/profile/alice.test/lists/3klist/'), { who: 'alice.test', collection: 'app.bsky.graph.list', rkey: '3klist' })
})

test('parseAddress refuses what is not an account or a record, as a usage error', () => {
  for (const bad of ['', 'not a handle', 'https://example.com/profile/alice.test', 'https://bsky.app/search?q=x', 'at://did:plc:alice/app.bsky.feed.post', 'https://bsky.app/profile/alice.test/post/']) {
    assert.throws(() => parseAddress(bad), (err) => err instanceof UsageError || err.code === 'InvalidUri', bad)
  }
})

// --- labels ---

const NOW = new Date('2026-12-17T12:00:00.000Z')
const label = (val, extra = {}) => ({ ver: 1, src: 'did:plc:mod', uri: 'at://did:plc:alice/app.bsky.feed.post/1', val, cts: '2026-12-01T00:00:00.000Z', ...extra })

test('activeLabels drops negated and expired labels, and a label negated later', () => {
  const labels = [
    label('porn'),
    label('porn', { neg: true, cts: '2026-12-02T00:00:00.000Z' }),
    label('spam', { exp: '2026-12-10T00:00:00.000Z' }),
    label('rude', { exp: '2027-01-01T00:00:00.000Z' }),
    label('!warn', { cts: '2026-12-05T00:00:00.000Z' }),
    label('!warn', { neg: true, cts: '2026-12-03T00:00:00.000Z' }),
  ]
  assert.deepEqual(activeLabels(labels, NOW).map((l) => l.val).sort(), ['!warn', 'rude'])
})

test('moderate: !hide hides, the warning labels warn, anything else passes', () => {
  const decision = moderate(
    [
      { on: 'post', labels: [label('!hide'), label('porn', { src: 'did:plc:alice' }), label('spam')] },
      { on: 'account', labels: [label('!warn', { uri: 'did:plc:alice' })] },
    ],
    NOW,
  )
  assert.deepEqual(decision.hide, [{ val: '!hide', on: 'post', src: 'did:plc:mod' }])
  assert.deepEqual(decision.warn, ['porn', '!warn'])
  assert.deepEqual(moderate([{ on: 'post', labels: [label('!hide', { exp: '2026-12-02T00:00:00.000Z' })] }], NOW), { hide: [], warn: [] })
})

// --- labelers ---

test('labelerInfo finds the labeling service in a DID document, or says there is none', async () => {
  const net = fakeNet({
    http: {
      'https://plc.test/did:plc:mod': {
        ...didDoc({ did: 'did:plc:mod', handle: 'mod.test', pds: 'https://pds.test' }),
        service: [
          { id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.test' },
          { id: '#atproto_labeler', type: 'AtprotoLabeler', serviceEndpoint: 'https://mod.test/' },
        ],
      },
      'https://plc.test/did:plc:alice': didDoc({ did: 'did:plc:alice', handle: 'alice.test', pds: 'https://pds.test' }),
    },
  })
  assert.deepEqual(await labelerInfo('did:plc:mod', net), { did: 'did:plc:mod', endpoint: 'https://mod.test', pds: 'https://pds.test' })
  assert.deepEqual(await labelerInfo('did:plc:alice', net), { did: 'did:plc:alice', endpoint: null, pds: 'https://pds.test' })
})
