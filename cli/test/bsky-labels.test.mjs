// Tests for Bluesky moderation label handling (!hide, --show-hidden, warning
// labels, expired labels, plain-word notes, and --labelers header forwarding).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALICE, BOB, MOD, PUBLIC, PROFILE, post, lab, postView, appview, atagent } from './support/bsky-fixture.mjs'

test('an account labelled !hide comes back hidden, with why, and --show-hidden shows it still marked', async () => {
  const hidden = { ...PROFILE, labels: [lab(ALICE, '!hide')] }
  const net = () => appview({ [`${PUBLIC} app.bsky.actor.getProfile`]: hidden })
  const res = await atagent(['bsky', 'profile', 'alice.test'], { net: net() })
  assert.equal(res.code, 0)
  assert.deepEqual(res.json, { did: ALICE, handle: 'alice.test', hidden: true, why: [{ val: '!hide', on: 'account', src: MOD }] })
  assert.match(res.stderr, /note: .*hidden/)
  const shown = await atagent(['bsky', 'profile', 'alice.test', '--show-hidden'], { net: net() })
  assert.equal(shown.json.hidden, true)
  assert.equal(shown.json.description, PROFILE.description)
})

test('the notes count in plain words', async () => {
  const feed = { feed: [{ post: postView({ labels: [lab(post(ALICE, '3kaaa'), 'nudity')] }) }] }
  const res = await atagent(['bsky', 'posts', 'alice.test'], { net: appview({ [`${PUBLIC} app.bsky.feed.getAuthorFeed`]: feed }) })
  assert.match(res.stderr, /note: 1 of 1 posts carries a content warning/)
})

test('a post labelled !hide, or by an account labelled !hide, loses its text unless --show-hidden', async () => {
  const feed = {
    feed: [
      { post: postView({ rkey: '3kaaa', text: 'hidden by a label on the post', labels: [lab(post(ALICE, '3kaaa'), '!hide')], embed: { $type: 'app.bsky.embed.external#view', external: { uri: 'https://x.test', title: 't' } } }) },
      { post: postView({ did: BOB, handle: 'bob.test', rkey: '3kbbb', text: 'hidden by a label on the account', authorLabels: [lab(BOB, '!hide')] }) },
      { post: postView({ rkey: '3kccc', text: 'only a label on the profile record', authorLabels: [lab(`at://${ALICE}/app.bsky.actor.profile/self`, 'porn')] }) },
    ],
  }
  const net = () => appview({ [`${PUBLIC} app.bsky.feed.getAuthorFeed`]: feed })
  const res = await atagent(['bsky', 'posts', 'alice.test'], { net: net() })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.json.posts[0], { uri: post(ALICE, '3kaaa'), author: { did: ALICE, handle: 'alice.test' }, hidden: true, why: [{ val: '!hide', on: 'post', src: MOD }] })
  assert.deepEqual(res.json.posts[1].why, [{ val: '!hide', on: 'account', src: MOD }])
  assert.equal(res.json.posts[1].text, undefined)
  assert.equal(res.json.posts[2].text, 'only a label on the profile record')
  assert.equal(res.json.posts[2].warning, undefined, 'a label on the profile record is about the profile, not the post')
  assert.deepEqual(res.json.posts[2].author.labels, ['porn'])
  assert.match(res.stderr, /note: 2 of 3 .*hidden/)

  const shown = await atagent(['bsky', 'posts', 'alice.test', '--show-hidden'], { net: net() })
  assert.equal(shown.json.posts[0].text, 'hidden by a label on the post')
  assert.equal(shown.json.posts[0].hidden, true)
  assert.deepEqual(shown.json.posts[0].embed, { link: 'https://x.test', title: 't' })
})

test('the warning labels keep the content and say so', async () => {
  const feed = {
    feed: [
      { post: postView({ rkey: '3kaaa', text: 'self-labelled', labels: [lab(post(ALICE, '3kaaa'), 'porn', ALICE), lab(post(ALICE, '3kaaa'), 'graphic-media')] }) },
      { post: postView({ rkey: '3kbbb', text: 'account warned', authorLabels: [lab(ALICE, '!warn')] }) },
      { post: postView({ rkey: '3kccc', text: 'plain', labels: [{ ...lab(post(ALICE, '3kccc'), 'nudity'), exp: '2026-12-02T00:00:00.000Z' }] }) },
    ],
  }
  const res = await atagent(['bsky', 'posts', 'alice.test'], { net: appview({ [`${PUBLIC} app.bsky.feed.getAuthorFeed`]: feed }) })
  assert.deepEqual(res.json.posts[0].warning, ['porn', 'graphic-media'])
  assert.equal(res.json.posts[0].text, 'self-labelled')
  assert.deepEqual(res.json.posts[1].warning, ['!warn'])
  assert.equal(res.json.posts[2].warning, undefined, 'an expired label warns about nothing')
  assert.match(res.stderr, /note: 2 of 3 .*warning/)
})

test('--labelers asks for those moderation services in the request header', async () => {
  const net = appview({ [`${PUBLIC} app.bsky.feed.getAuthorFeed`]: { feed: [] } })
  const res = await atagent(['bsky', 'posts', 'alice.test', '--labelers', `did:plc:one,${MOD}`], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(net.seen[0].headers['atproto-accept-labelers'], `did:plc:one, ${MOD}`)
})
