import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scopeFor, scopeAllows, mergeScopes, checkScopes, scopeDiffNote, rpcScopes, rpcAllows, blobScopes, blobAllows } from '../src/scope.mjs'

test('scopeFor asks for identity only when nothing will be written', () => {
  assert.equal(scopeFor({}), 'atproto')
})

test('scopeFor names each collection and only the actions needed', () => {
  assert.equal(
    scopeFor({ write: [{ collection: 'buzz.bookhive.book', actions: ['create'] }] }),
    'atproto repo:buzz.bookhive.book?action=create',
  )
})

test('scopeFor leaves the action list off when all three are wanted', () => {
  assert.equal(
    scopeFor({ write: [{ collection: 'a.b.c', actions: ['create', 'update', 'delete'] }] }),
    'atproto repo:a.b.c',
  )
})

test('scopeAllows a named collection and action', () => {
  const granted = 'atproto repo:buzz.bookhive.book?action=create'
  assert.equal(scopeAllows(granted, { collection: 'buzz.bookhive.book', action: 'create' }), true)
})

test('scopeAllows refuses an action that was not granted', () => {
  const granted = 'atproto repo:buzz.bookhive.book?action=create'
  assert.equal(scopeAllows(granted, { collection: 'buzz.bookhive.book', action: 'delete' }), false)
})

test('scopeAllows refuses another collection', () => {
  const granted = 'atproto repo:buzz.bookhive.book'
  assert.equal(scopeAllows(granted, { collection: 'app.bsky.feed.post', action: 'create' }), false)
})

test('scopeAllows every action when the grant lists none', () => {
  assert.equal(scopeAllows('atproto repo:a.b.c', { collection: 'a.b.c', action: 'delete' }), true)
})

test('scopeAllows the wildcard collection', () => {
  assert.equal(scopeAllows('atproto repo:*?action=delete', { collection: 'a.b.c', action: 'delete' }), true)
  assert.equal(scopeAllows('atproto repo:*?action=delete', { collection: 'a.b.c', action: 'create' }), false)
})

test('scopeAllows collections given as parameters', () => {
  const granted = 'atproto repo?collection=a.b.c&collection=d.e.f&action=create'
  assert.equal(scopeAllows(granted, { collection: 'd.e.f', action: 'create' }), true)
  assert.equal(scopeAllows(granted, { collection: 'x.y.z', action: 'create' }), false)
})

test('scopeAllows the broad transitional scope', () => {
  assert.equal(scopeAllows('atproto transition:generic', { collection: 'a.b.c', action: 'create' }), true)
})

test('scopeAllows nothing with identity alone', () => {
  assert.equal(scopeAllows('atproto', { collection: 'a.b.c', action: 'create' }), false)
})

test('mergeScopes keeps what was granted and adds what is new', () => {
  assert.equal(
    mergeScopes('atproto repo:a.b.card', 'atproto repo:c.d.book?action=create'),
    'atproto repo:a.b.card repo:c.d.book?action=create',
  )
})

test('mergeScopes does not repeat a permission already held', () => {
  assert.equal(mergeScopes('atproto repo:a.b.card', 'atproto repo:a.b.card'), 'atproto repo:a.b.card')
})

test('mergeScopes with nothing granted before is just the request', () => {
  assert.equal(mergeScopes(undefined, 'atproto repo:a.b.card'), 'atproto repo:a.b.card')
})

// --- permission strings typed by hand are checked before anyone is asked ---

const APPVIEW = 'did:web:api.bsky.app#bsky_appview'
const SPACE_OK = 'space:com.example.lists.list?authority=did:plc:alice&skey=groceries&action=read'

test('checkScopes passes every kind of permission the tool can use', () => {
  const text = `atproto repo:buzz.bookhive.book?action=create ${SPACE_OK} rpc:app.bsky.feed.getTimeline?aud=did:web:api.bsky.app%23bsky_appview blob:image/* include:com.example.authBasic`
  assert.equal(checkScopes(text), text)
  assert.equal(checkScopes('  atproto   repo:a.b.c  '), 'atproto repo:a.b.c')
})

test('checkScopes puts atproto first when omitted or placed later', () => {
  assert.equal(checkScopes('repo:a.b.c'), 'atproto repo:a.b.c')
  assert.equal(checkScopes('space:*?action=read', { broad: true }), 'atproto space:*?action=read')
  assert.equal(checkScopes('repo:a.b.c atproto repo:d.e.f'), 'atproto repo:a.b.c repo:d.e.f')
})

test('scopeDiffNote flags when granted scope differs from requestedScope', () => {
  assert.equal(scopeDiffNote('atproto repo:a.b.c', 'atproto repo:a.b.c'), null)
  assert.equal(scopeDiffNote('atproto  repo:a.b.c', 'atproto repo:a.b.c'), null)
  assert.equal(scopeDiffNote('atproto repo:a.b.c', undefined), null)
  assert.match(scopeDiffNote('atproto space:*?authority=did:plc:me&action=read', 'atproto space:*?action=read'), /normalized or narrowed/)
})

test('checkScopes refuses a permission it does not know, and says which kinds exist', () => {
  assert.throws(() => checkScopes('atproto banana:everything'), (err) => {
    assert.equal(err.code, 'InvalidScope')
    assert.match(err.message, /banana:everything/)
    assert.match(err.hint, /repo, space, rpc, blob/)
    return true
  })
})

test('checkScopes refuses a malformed permission of a known kind', () => {
  for (const bad of ['repo:notansid', 'repo:a.b.c?action=destroy', 'rpc:app.bsky.feed.getTimeline', 'rpc:*?aud=*', 'rpc:a.b.c?aud=nowhere', 'blob:image', `${SPACE_OK}&action=fly`, 'transition:everything']) {
    assert.throws(() => checkScopes(`atproto ${bad}`), { code: 'InvalidScope' }, bad)
  }
})

test('checkScopes never asks for a permission over the account itself', () => {
  for (const bad of ['account:email', 'account:repo?action=manage', 'identity:handle', 'identity:*']) {
    assert.throws(() => checkScopes(`atproto ${bad}`), (err) => {
      assert.equal(err.code, 'AccountLevel')
      assert.match(err.hint, /themselves/)
      return true
    })
  }
})

test('checkScopes holds back a wide permission until told the person wants it', () => {
  for (const wide of ['transition:generic', 'transition:chat.bsky', 'repo:*', 'repo?collection=*&action=create', 'rpc:*?aud=did:web:api.bsky.app%23bsky_appview', 'rpc:app.bsky.feed.getTimeline?aud=*']) {
    assert.throws(() => checkScopes(`atproto ${wide}`), (err) => {
      assert.equal(err.code, 'BroadScope', wide)
      assert.match(err.hint, /--broad/)
      return true
    })
    assert.equal(checkScopes(`atproto ${wide}`, { broad: true }), `atproto ${wide}`)
  }
})

test('rpcScopes names each method and the one service it may be sent to', () => {
  assert.deepEqual(rpcScopes({ methods: ['app.bsky.feed.getTimeline', 'app.bsky.actor.getProfile'], aud: APPVIEW }), [
    'rpc:app.bsky.feed.getTimeline?aud=did:web:api.bsky.app%23bsky_appview',
    'rpc:app.bsky.actor.getProfile?aud=did:web:api.bsky.app%23bsky_appview',
  ])
  assert.throws(() => rpcScopes({ methods: ['app.bsky.feed.getTimeline'] }), { code: 'Usage' })
  assert.throws(() => rpcScopes({ methods: ['app.bsky.feed.getTimeline'], aud: 'did:web:api.bsky.app' }), { code: 'Usage' })
  assert.throws(() => rpcScopes({ methods: ['nope'], aud: APPVIEW }), { code: 'Usage' })
})

test('rpcAllows matches the method and the service, and nothing else', () => {
  const granted = 'atproto rpc:app.bsky.feed.getTimeline?aud=did:web:api.bsky.app%23bsky_appview rpc?lxm=a.b.c&lxm=d.e.f&aud=did:web:x.test%23svc'
  assert.equal(rpcAllows(granted, { nsid: 'app.bsky.feed.getTimeline', aud: APPVIEW }), true)
  assert.equal(rpcAllows(granted, { nsid: 'app.bsky.feed.getTimeline', aud: 'did:web:evil.test#bsky_appview' }), false)
  assert.equal(rpcAllows(granted, { nsid: 'app.bsky.feed.getAuthorFeed', aud: APPVIEW }), false)
  assert.equal(rpcAllows(granted, { nsid: 'd.e.f', aud: 'did:web:x.test#svc' }), true)
  assert.equal(rpcAllows('atproto rpc:*?aud=did:web:x.test%23svc', { nsid: 'q.r.s', aud: 'did:web:x.test#svc' }), true)
  assert.equal(rpcAllows('atproto rpc:q.r.s?aud=*', { nsid: 'q.r.s', aud: 'did:web:anything.test#svc' }), true)
  assert.equal(rpcAllows('atproto transition:generic', { nsid: 'app.bsky.feed.getTimeline', aud: APPVIEW }), true)
  assert.equal(rpcAllows('atproto transition:generic', { nsid: 'chat.bsky.convo.listConvos', aud: 'did:web:api.bsky.chat#bsky_chat' }), false)
  assert.equal(rpcAllows('atproto', { nsid: 'q.r.s', aud: APPVIEW }), false)
})

test('blobScopes and blobAllows cover kinds of file', () => {
  assert.deepEqual(blobScopes(['image/*', 'video/mp4']), ['blob:image/*', 'blob:video/mp4'])
  assert.throws(() => blobScopes(['image']), { code: 'Usage' })
  assert.equal(blobAllows('atproto blob:image/*', 'image/png'), true)
  assert.equal(blobAllows('atproto blob:image/*', 'video/mp4'), false)
  assert.equal(blobAllows('atproto blob?accept=video/mp4&accept=image/png', 'image/png'), true)
  assert.equal(blobAllows('atproto blob:*/*', 'application/pdf'), true)
  assert.equal(blobAllows('atproto transition:generic', 'image/png'), true)
  assert.equal(blobAllows('atproto repo:a.b.c', 'image/png'), false)
})
