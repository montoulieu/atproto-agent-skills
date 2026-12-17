import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSpaceUri, formatSpaceUri, isSpaceUri } from '../src/aturi.mjs'
import { spaceScopes, spaceScopeAllows, hasBareSpaceGrant } from '../src/scope.mjs'

const ALICE = 'did:plc:alice'
const BOB = 'did:plc:bob'
const SPACE = `at:space/${ALICE}/com.example.lists.list/groceries`
const target = { authority: ALICE, type: 'com.example.lists.list', skey: 'groceries' }

test('parseSpaceUri reads a Space address', () => {
  assert.deepEqual(parseSpaceUri(SPACE), { space: SPACE, ...target })
})

test('parseSpaceUri reads the address of a record in a Space', () => {
  const uri = `${SPACE}/${BOB}/com.example.lists.item/3kabc`
  assert.deepEqual(parseSpaceUri(uri), {
    space: SPACE,
    ...target,
    author: BOB,
    collection: 'com.example.lists.item',
    rkey: '3kabc',
  })
})

test('parseSpaceUri keeps colons in a Space key and a record key', () => {
  const uri = `at:space/${ALICE}/a.b.c/team:one/${BOB}/a.b.note/${BOB}`
  const parsed = parseSpaceUri(uri)
  assert.equal(parsed.skey, 'team:one')
  assert.equal(parsed.rkey, BOB)
})

test('parseSpaceUri refuses a handle where a DID is required', () => {
  assert.throws(() => parseSpaceUri('at:space/alice.example.com/a.b.c/x'), (err) => {
    assert.equal(err.code, 'InvalidUri')
    assert.match(err.hint, /atagent whois alice\.example\.com/)
    return true
  })
})

test('parseSpaceUri refuses an address that stops part-way', () => {
  assert.throws(() => parseSpaceUri(`at:space/${ALICE}/a.b.c`), /Space address/)
  assert.throws(() => parseSpaceUri(`${SPACE}/${BOB}/a.b.note`), /Space address/)
  assert.throws(() => parseSpaceUri(`${SPACE}/${BOB}/a.b.note/x/y`), /Space address/)
})

test('parseSpaceUri refuses a public address and a bad type', () => {
  assert.throws(() => parseSpaceUri(`at://${ALICE}/a.b.c/x`), /at:space\//)
  assert.throws(() => parseSpaceUri(`at:space/${ALICE}/nottype/x`), /Space type/)
})

test('isSpaceUri tells a Space address from a public one', () => {
  assert.equal(isSpaceUri(SPACE), true)
  assert.equal(isSpaceUri(`at://${ALICE}/a.b.c/x`), false)
  assert.equal(isSpaceUri(undefined), false)
})

test('formatSpaceUri is the inverse of parseSpaceUri', () => {
  const uri = `${SPACE}/${BOB}/com.example.lists.item/3kabc`
  assert.equal(formatSpaceUri(parseSpaceUri(uri)), uri)
  assert.equal(formatSpaceUri(parseSpaceUri(SPACE)), SPACE)
})

test('spaceScopes asks to read one Space and nothing else', () => {
  assert.deepEqual(spaceScopes({ ...target, read: 'all' }), [
    `space:com.example.lists.list?authority=${ALICE}&skey=groceries&action=read`,
  ])
})

test('spaceScopes asks only for the account’s own records when that is enough', () => {
  assert.deepEqual(spaceScopes({ ...target, read: 'own' }), [
    `space:com.example.lists.list?authority=${ALICE}&skey=groceries&action=read_self`,
  ])
})

test('spaceScopes names the collection and action for a write, and lets the tool read it back', () => {
  assert.deepEqual(spaceScopes({ ...target, write: [{ collection: 'com.example.lists.item', actions: ['create'] }] }), [
    `space:com.example.lists.list?authority=${ALICE}&skey=groceries&collection=com.example.lists.item&action=read_self&action=create`,
  ])
})

test('spaceScopes keeps whole-Space reading and writing in one permission', () => {
  assert.deepEqual(
    spaceScopes({ ...target, read: 'all', write: [{ collection: 'com.example.lists.item', actions: ['delete', 'create', 'update'] }] }),
    [`space:com.example.lists.list?authority=${ALICE}&skey=groceries&collection=com.example.lists.item&action=read&action=create&action=update&action=delete`],
  )
})

test('spaceScopes groups collections that share the same actions and splits the rest', () => {
  const scopes = spaceScopes({
    ...target,
    write: [
      { collection: 'a.b.note', actions: ['create'] },
      { collection: 'a.b.task', actions: ['create'] },
      { collection: 'a.b.label', actions: ['create', 'delete'] },
    ],
  })
  assert.deepEqual(scopes, [
    `space:com.example.lists.list?authority=${ALICE}&skey=groceries&collection=a.b.note&collection=a.b.task&action=read_self&action=create`,
    `space:com.example.lists.list?authority=${ALICE}&skey=groceries&collection=a.b.label&action=read_self&action=create&action=delete`,
  ])
})

test('spaceScopes leaves out the owner and key for "my own Spaces of this type"', () => {
  assert.deepEqual(spaceScopes({ type: 'com.example.lists.list', read: 'own' }), ['space:com.example.lists.list?action=read_self'])
})

test('spaceScopes asks to manage without asking to write records', () => {
  assert.deepEqual(spaceScopes({ type: 'com.example.lists.list', manage: ['create'] }), [
    'space:com.example.lists.list?action=read_self&manage=create',
  ])
})

test('spaceScopes can name any owner', () => {
  assert.deepEqual(spaceScopes({ type: 'com.example.lists.list', authority: '*', read: 'all' }), [
    'space:com.example.lists.list?authority=*&action=read',
  ])
})

test('spaceScopes with nothing asked for is empty', () => {
  assert.deepEqual(spaceScopes({ ...target }), [])
})

const allows = (granted, op, did = ALICE, declared) => spaceScopeAllows(granted, did, { ...target, ...op }, declared)

test('spaceScopeAllows reading with a read grant on that Space', () => {
  const granted = `atproto space:com.example.lists.list?authority=${ALICE}&skey=groceries&action=read`
  assert.equal(allows(granted, { action: 'read' }), true)
  assert.equal(allows(granted, { action: 'read_self' }), true)
  assert.equal(allows(granted, { action: 'create', collection: 'com.example.lists.item' }), false)
})

test('spaceScopeAllows only own records with read_self', () => {
  const granted = `atproto space:com.example.lists.list?authority=${ALICE}&skey=groceries&action=read_self`
  assert.equal(allows(granted, { action: 'read_self' }), true)
  assert.equal(allows(granted, { action: 'read' }), false)
})

test('spaceScopeAllows refuses another Space, type or owner', () => {
  const granted = `atproto space:com.example.lists.list?authority=${ALICE}&skey=groceries&action=read`
  assert.equal(spaceScopeAllows(granted, ALICE, { ...target, skey: 'gifts', action: 'read' }), false)
  assert.equal(spaceScopeAllows(granted, ALICE, { ...target, type: 'a.b.other', action: 'read' }), false)
  assert.equal(spaceScopeAllows(granted, ALICE, { ...target, authority: BOB, action: 'read' }), false)
})

test('spaceScopeAllows a grant with no owner only for the account’s own Spaces', () => {
  const granted = 'atproto space:com.example.lists.list?action=read'
  assert.equal(allows(granted, { action: 'read' }, ALICE), true)
  assert.equal(allows(granted, { action: 'read' }, BOB), false)
  assert.equal(spaceScopeAllows(granted, ALICE, { ...target, skey: 'anything', action: 'read' }), true)
})

test('spaceScopeAllows wildcards for owner and type', () => {
  assert.equal(allows('atproto space:com.example.lists.list?authority=*&action=read', { action: 'read' }, BOB), true)
  assert.equal(allows(`atproto space:*?authority=${ALICE}&action=read`, { action: 'read' }, BOB), true)
})

test('spaceScopeAllows a write only on a named collection and action', () => {
  const granted = `atproto space:com.example.lists.list?authority=${ALICE}&skey=groceries&collection=com.example.lists.item&action=read_self&action=create`
  assert.equal(allows(granted, { action: 'create', collection: 'com.example.lists.item' }), true)
  assert.equal(allows(granted, { action: 'delete', collection: 'com.example.lists.item' }), false)
  assert.equal(allows(granted, { action: 'create', collection: 'a.b.other' }), false)
})

test('spaceScopeAllows every action and reading when the grant lists no action', () => {
  const granted = `atproto space:com.example.lists.list?authority=${ALICE}&collection=*`
  assert.equal(allows(granted, { action: 'read' }), true)
  assert.equal(allows(granted, { action: 'delete', collection: 'a.b.anything' }), true)
})

test('spaceScopeAllows a grant with no collection to write only what the Space type declares', () => {
  const granted = 'atproto space:com.example.lists.list'
  assert.equal(allows(granted, { action: 'create', collection: 'com.example.lists.item' }), false)
  assert.equal(allows(granted, { action: 'create', collection: 'com.example.lists.item' }, ALICE, ['com.example.lists.item']), true)
  assert.equal(allows(granted, { action: 'create', collection: 'a.b.other' }, ALICE, ['com.example.lists.item']), false)
})

test('hasBareSpaceGrant says when the declared collections are needed to decide', () => {
  assert.equal(hasBareSpaceGrant('atproto space:com.example.lists.list', ALICE, target), true)
  assert.equal(hasBareSpaceGrant('atproto space:com.example.lists.list?collection=a.b.c', ALICE, target), false)
  assert.equal(hasBareSpaceGrant('atproto space:a.b.other', ALICE, target), false)
})

test('spaceScopeAllows managing only when the grant says so', () => {
  const granted = 'atproto space:com.example.lists.list?action=read_self&manage=create&manage=update'
  assert.equal(allows(granted, { manage: 'create' }), true)
  assert.equal(allows(granted, { manage: 'delete' }), false)
  assert.equal(allows('atproto space:com.example.lists.list', { manage: 'create' }), false)
})

test('spaceScopeAllows nothing from a public-repository grant or identity alone', () => {
  assert.equal(allows('atproto repo:com.example.lists.item', { action: 'create', collection: 'com.example.lists.item' }), false)
  assert.equal(allows('atproto transition:generic', { action: 'read' }), false)
  assert.equal(allows('atproto', { action: 'read_self' }), false)
})

// --- an address is data from someone else: nothing rides along in it ---

test('parseSpaceUri refuses a key or record key with characters that could carry more', () => {
  for (const bad of [
    `at:space/${ALICE}/com.example.lists.list/k&collection=*&action=create`,
    `at:space/${ALICE}/com.example.lists.list/two words`,
    `at:space/${ALICE}/com.example.lists.list/k?x=1`,
    `at:space/${ALICE}/com.example.lists.list/..`,
    `at:space/${ALICE}/com.example.lists.list/groceries/${BOB}/com.example.lists.item/a b`,
    `at:space/${ALICE}/com.example.lists.list/groceries/${BOB}/com.example.lists.item/a#b`,
  ]) {
    assert.throws(() => parseSpaceUri(bad), { code: 'InvalidUri' }, bad)
  }
})

test('spaceScopes refuses a key that would change the meaning of the permission', () => {
  for (const skey of ['groceries list', 'k&action=delete', 'k=v', 'k#x', '']) {
    assert.throws(() => spaceScopes({ type: 'com.example.lists.list', skey, manage: ['create'] }), { code: 'Usage' }, skey)
  }
  assert.deepEqual(spaceScopes({ type: 'com.example.lists.list', skey: 'team:one', manage: ['create'] }), ['space:com.example.lists.list?skey=team:one&action=read_self&manage=create'])
})
