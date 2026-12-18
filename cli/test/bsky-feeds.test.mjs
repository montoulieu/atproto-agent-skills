// Tests for public Bluesky feed generators, threads, and post/people search
// (`bsky feed`, `bsky thread`, `bsky search posts`, `bsky search people`).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALICE, BOB, PUBLIC, SEARCH, PROFILE, post, postView, appview, atagent } from './support/bsky-fixture.mjs'

// --- feeds ---

test('bsky feed turns a bsky.app feed address into its at:// address', async () => {
  const net = appview({ [`${PUBLIC} app.bsky.feed.getFeed`]: { feed: [{ post: postView() }], cursor: 'n' } })
  const res = await atagent(['bsky', 'feed', 'https://bsky.app/profile/alice.test/feed/cats', '--limit', '1'], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(net.seen[0].params.get('feed'), `at://${ALICE}/app.bsky.feed.generator/cats`)
  assert.equal(res.json.posts.length, 1)
  assert.equal((await atagent(['bsky', 'feed', post(ALICE, '3kaaa')], { net: appview() })).code, 2, 'a post is not a feed')
})

// --- threads ---

test('bsky thread is a flat list in reading order, depth 0 for the post asked for', async () => {
  const thread = {
    thread: {
      $type: 'app.bsky.feed.defs#threadViewPost',
      post: postView({ rkey: '3kmid', text: 'the post asked for' }),
      parent: {
        $type: 'app.bsky.feed.defs#threadViewPost',
        post: postView({ did: BOB, handle: 'bob.test', rkey: '3kparent', text: 'parent' }),
        parent: { $type: 'app.bsky.feed.defs#notFoundPost', uri: post(BOB, '3kroot'), notFound: true },
      },
      replies: [
        {
          $type: 'app.bsky.feed.defs#threadViewPost',
          post: postView({ did: BOB, handle: 'bob.test', rkey: '3kr1', text: 'first reply' }),
          replies: [{ $type: 'app.bsky.feed.defs#threadViewPost', post: postView({ rkey: '3kr1a', text: 'reply to the reply' }) }],
        },
        { $type: 'app.bsky.feed.defs#blockedPost', uri: post(BOB, '3kr2'), blocked: true, author: { did: BOB } },
      ],
    },
  }
  const net = appview({ [`${PUBLIC} app.bsky.feed.getPostThread`]: thread })
  const res = await atagent(['bsky', 'thread', 'https://bsky.app/profile/alice.test/post/3kmid'], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(net.seen[0].params.get('uri'), post(ALICE, '3kmid'), 'the handle in the address is resolved to a DID')
  assert.deepEqual(
    res.json.thread.map((p) => [p.depth, p.text ?? (p.notFound ? 'not found' : p.blocked ? 'blocked' : '?')]),
    [
      [-2, 'not found'],
      [-1, 'parent'],
      [0, 'the post asked for'],
      [1, 'first reply'],
      [2, 'reply to the reply'],
      [1, 'blocked'],
    ],
  )
  assert.equal(res.json.thread[0].uri, post(BOB, '3kroot'))
})

// --- search ---

test('bsky search posts goes to the host that searches without a sign-in', async () => {
  const net = appview({ [`${SEARCH} app.bsky.feed.searchPosts`]: { posts: [postView()], cursor: '25', hitsTotal: 100 } })
  const res = await atagent(['bsky', 'search', 'posts', 'cats', 'and', 'dogs', '--author', 'https://bsky.app/profile/alice.test', '--since', '2026-12-01', '--sort', 'latest', '--limit', '5'], { net })
  assert.equal(res.code, 0, res.stderr)
  const p = net.seen[0].params
  assert.deepEqual([p.get('q'), p.get('author'), p.get('since'), p.get('sort'), p.get('limit')], ['cats and dogs', 'alice.test', '2026-12-01T00:00:00.000Z', 'latest', '5'])
  assert.equal(res.json.posts[0].text, 'hello')
  assert.equal(res.json.cursor, '25')
  assert.equal((await atagent(['bsky', 'search', 'posts', 'x', '--sort', 'best'], { net: appview() })).code, 2)
})

test('bsky search people lists accounts, compact', async () => {
  const { followersCount, followsCount, postsCount, pinnedPost, ...profileView } = PROFILE
  const net = appview({ [`${PUBLIC} app.bsky.actor.searchActors`]: { actors: [profileView], cursor: '3' } })
  const res = await atagent(['bsky', 'search', 'people', 'alice'], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(net.seen[0].params.get('q'), 'alice')
  assert.deepEqual(res.json.people[0], { did: ALICE, handle: 'alice.test', displayName: 'Alice', description: PROFILE.description, createdAt: PROFILE.createdAt, labels: ['bot'] })
  assert.equal(res.json.cursor, '3')
})
