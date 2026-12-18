// Tests for signed-in Bluesky reads (`bsky timeline`, `bsky notifications`,
// `--as` proxied reads), OAuth scope enforcement, and `authViewAll` permission sets.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { didDoc, getRecordUrl } from './helpers.mjs'
import { ALICE, BOB, APPVIEW, PROFILE, post, lab, author, postView, appview, fakeSession, atagent } from './support/bsky-fixture.mjs'

const TIMELINE = {
  feed: [
    {
      post: postView({ did: BOB, handle: 'bob.test', viewer: { muted: true } }),
      reason: { $type: 'app.bsky.feed.defs#reasonRepost', by: author(ALICE), indexedAt: 'x' },
    },
  ],
  cursor: 'tl2',
}
const TIMELINE_SCOPE = 'atproto rpc:app.bsky.feed.getTimeline?aud=did:web:api.bsky.app%23bsky_appview'

test('bsky timeline needs a sign-in, and says which one to ask for', async () => {
  const res = await atagent(['bsky', 'timeline'])
  assert.equal(res.error.error, 'NotSignedIn')
  assert.match(res.error.hint, /--rpc app\.bsky\.feed\.getTimeline --aud did:web:api\.bsky\.app#bsky_appview/)
})

test('bsky timeline is refused before any call when the sign-in does not allow it', async () => {
  const session = fakeSession({ scope: 'atproto repo:app.bsky.feed.post' })
  const res = await atagent(['bsky', 'timeline'], { session })
  assert.equal(res.error.error, 'ScopeMissing')
  assert.match(res.error.hint, /atagent login alice\.test --rpc app\.bsky\.feed\.getTimeline --aud did:web:api\.bsky\.app#bsky_appview/)
  assert.match(res.error.hint, /include:app\.bsky\.authViewAll\?aud=did:web:api\.bsky\.app%23bsky_appview/)
  assert.equal(session.calls.length, 0)
})

test('the read-everything permission in that hint is one atagent login accepts', async () => {
  const res = await atagent(['scope', '--scope', 'atproto include:app.bsky.authViewAll?aud=did:web:api.bsky.app%23bsky_appview'])
  assert.equal(res.code, 0, res.stderr)
  assert.equal(res.stdout.trim(), 'atproto include:app.bsky.authViewAll?aud=did:web:api.bsky.app%23bsky_appview')
})

test('bsky timeline reads through the person\'s server, proxied to Bluesky\'s app server', async () => {
  const session = fakeSession({ scope: TIMELINE_SCOPE, answers: { 'app.bsky.feed.getTimeline': TIMELINE } })
  const res = await atagent(['bsky', 'timeline', '--limit', '10', '--labelers', 'did:plc:one'], { session })
  assert.equal(res.code, 0, res.stderr)
  assert.match(res.stderr, /acting as alice\.test/)
  assert.deepEqual(session.calls[0], {
    kind: 'query',
    nsid: 'app.bsky.feed.getTimeline',
    params: { limit: 10 },
    body: undefined,
    headers: { 'atproto-proxy': APPVIEW, 'atproto-accept-labelers': 'did:plc:one' },
  })
  assert.deepEqual(res.json.posts[0].repostedBy, { did: ALICE, handle: 'alice.test' })
  assert.equal(res.json.posts[0].muted, true)
  assert.equal(res.json.cursor, 'tl2')
})

test('a grant through the read-everything permission set is understood', async () => {
  const LEX = 'did:plc:bskylex'
  const http = {
    [`https://plc.test/${LEX}`]: didDoc({ did: LEX, handle: 'lex.test', pds: 'https://lex.test' }),
    [getRecordUrl('https://lex.test', LEX, 'com.atproto.lexicon.schema', 'app.bsky.authViewAll')]: {
      uri: 'x',
      cid: 'y',
      value: { $type: 'com.atproto.lexicon.schema', lexicon: 1, id: 'app.bsky.authViewAll', defs: { main: { type: 'permission-set', permissions: [{ type: 'permission', resource: 'rpc', inheritAud: true, lxm: ['app.bsky.feed.getTimeline'] }] } } },
    },
  }
  const net = () => appview({}, { txt: { '_lexicon.bsky.app': [`did=${LEX}`] }, http })
  const ok = fakeSession({ scope: 'atproto include:app.bsky.authViewAll?aud=did:web:api.bsky.app%23bsky_appview', answers: { 'app.bsky.feed.getTimeline': TIMELINE } })
  assert.equal((await atagent(['bsky', 'timeline'], { session: ok, net: net() })).code, 0)
  const elsewhere = fakeSession({ scope: 'atproto include:app.bsky.authViewAll?aud=did:web:other.test%23bsky_appview' })
  const refused = await atagent(['bsky', 'timeline'], { session: elsewhere, net: net() })
  assert.equal(refused.error.error, 'ScopeMissing')
  assert.equal(elsewhere.calls.length, 0)
})

test('with --as, a public read goes through the sign-in too, and is checked the same way', async () => {
  const session = fakeSession({ scope: 'atproto rpc:app.bsky.actor.getProfile?aud=did:web:api.bsky.app%23bsky_appview', answers: { 'app.bsky.actor.getProfile': { ...PROFILE, viewer: { following: 'at://x', muted: false } } } })
  const net = appview()
  const res = await atagent(['bsky', 'profile', 'alice.test', '--as', 'alice.test'], { session, net })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(net.seen.length, 0)
  assert.equal(session.calls[0].headers['atproto-proxy'], APPVIEW)
  assert.deepEqual(res.json.viewer, { following: true })
  const refused = await atagent(['bsky', 'posts', 'alice.test', '--as', 'alice.test'], { session: fakeSession() })
  assert.equal(refused.error.error, 'ScopeMissing')
})

test('bsky notifications lists them compact; --unread gives only the count', async () => {
  const NOTIFS = {
    notifications: [
      { uri: post(BOB, '3kreply'), cid: 'c', author: author(BOB, 'bob.test'), reason: 'reply', reasonSubject: post(ALICE, '3kaaa'), record: { $type: 'app.bsky.feed.post', text: 'nice post', createdAt: 'x' }, isRead: false, indexedAt: '2026-12-16T11:00:00.000Z', labels: [] },
      { uri: `at://${BOB}/app.bsky.graph.follow/3kf`, cid: 'c', author: author(BOB, 'bob.test'), reason: 'follow', record: { $type: 'app.bsky.graph.follow' }, isRead: true, indexedAt: '2026-12-16T09:00:00.000Z', labels: [] },
      { uri: post(BOB, '3khid'), cid: 'c', author: author(BOB, 'bob.test', [lab(BOB, '!hide')]), reason: 'mention', record: { text: 'hidden mention' }, isRead: false, indexedAt: 'x', labels: [] },
    ],
    cursor: 'n2',
  }
  const scope = 'atproto rpc:app.bsky.notification.listNotifications?aud=did:web:api.bsky.app%23bsky_appview rpc:app.bsky.notification.getUnreadCount?aud=did:web:api.bsky.app%23bsky_appview'
  const session = fakeSession({ scope, answers: { 'app.bsky.notification.listNotifications': NOTIFS, 'app.bsky.notification.getUnreadCount': { count: 7 } } })
  const res = await atagent(['bsky', 'notifications', '--limit', '3'], { session })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.json.notifications[0], { uri: post(BOB, '3kreply'), reason: 'reply', author: { did: BOB, handle: 'bob.test', displayName: 'bob.test name' }, subject: post(ALICE, '3kaaa'), text: 'nice post', isRead: false, indexedAt: '2026-12-16T11:00:00.000Z' })
  assert.equal(res.json.notifications[1].text, undefined)
  assert.equal(res.json.notifications[2].hidden, true)
  assert.equal(res.json.notifications[2].text, undefined)
  assert.equal(res.json.cursor, 'n2')

  const unread = await atagent(['bsky', 'notifications', '--unread'], { session })
  assert.deepEqual(unread.json, { unread: 7 })
  assert.deepEqual((await atagent(['bsky', 'notifications', '--unread', '--raw'], { session })).json, { count: 7 })
  assert.equal((await atagent(['bsky', 'notifications', '--unread', '--limit', '5'], { session })).code, 2)
})
