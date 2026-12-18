// Tests creating records in Spaces (createRecord): public-vs-Space targeting,
// scope grants, Lexicon validation, missing Spaces, idempotency, dry runs,
// dropped-connection recovery, and shared-Space reachability/writer checks.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRecord } from '../src/records.mjs'
import {
  ME,
  OWNER,
  TYPE,
  ITEM,
  MINE,
  THEIRS,
  grant,
  FULL,
  fakeSession,
  deps,
  item,
  writes,
  key,
} from './support/spacerecords-fixture.mjs'

test('createRecord in a Space needs no public acknowledgement and says where it went', async () => {
  const session = fakeSession()
  const d = deps(session)
  const result = await createRecord({ collection: ITEM, record: item(), space: MINE }, d)
  assert.match(result.uri, new RegExp(`^${MINE}/${ME}/${ITEM}/[234567a-z]{13}$`))
  assert.equal(result.space, MINE)
  assert.equal(result.as, ME)
  assert.equal(result.verified, true)
  assert.equal(result.validated, true)
  assert.equal(result.logId, 'j1')
  assert.equal(writes(session)[0].nsid, 'com.atproto.space.createRecord')
  assert.equal(writes(session)[0].body.space, MINE)
  assert.deepEqual(d.journal[0], { op: 'create', as: ME, uri: result.uri, cid: result.cid, prev: null })
})

test('createRecord with neither --public nor a Space says both ways to say where', async () => {
  const session = fakeSession({ scope: `atproto repo:${ITEM}` })
  await assert.rejects(createRecord({ collection: ITEM, record: item() }, deps(session)), (err) => {
    assert.equal(err.code, 'PublicNotAcknowledged')
    assert.match(err.hint, /--space/)
    return true
  })
  assert.equal(session.calls.length, 0)
})

test('createRecord refuses to be told both public and a Space', async () => {
  const session = fakeSession()
  await assert.rejects(createRecord({ collection: ITEM, record: item(), space: MINE, ackPublic: true }, deps(session)), { code: 'PublicOrSpace' })
  assert.equal(session.calls.length, 0)
})

test('createRecord in a Space refuses a write the grant does not cover and names the scope to ask for', async () => {
  const held = grant(MINE, 'action=read')
  const session = fakeSession({ scope: `atproto ${held}` })
  await assert.rejects(createRecord({ collection: ITEM, record: item(), space: MINE }, deps(session)), (err) => {
    assert.equal(err.code, 'ScopeMissing')
    assert.match(err.message, /"create" on com\.example\.lists\.item in at:space\//)
    assert.ok(err.hint.includes(`atagent login me.test --scope "atproto ${held} ${grant(MINE, `collection=${ITEM}&action=read_self&action=create`)}"`), err.hint)
    return true
  })
  assert.equal(session.calls.length, 0)
})

test('a public-repository grant does not cover a Space, and a Space grant does not cover the public repository', async () => {
  await assert.rejects(createRecord({ collection: ITEM, record: item(), space: MINE }, deps(fakeSession({ scope: `atproto repo:${ITEM}` }))), { code: 'ScopeMissing' })
  await assert.rejects(createRecord({ collection: ITEM, record: item(), ackPublic: true }, deps(fakeSession())), { code: 'ScopeMissing' })
})

test('a grant with no collection may write what the Space type declares', async () => {
  const session = fakeSession({ scope: `atproto space:${TYPE}` })
  const asked = []
  const d = deps(session, {
    declaredCollections: async (type) => {
      asked.push(type)
      return [ITEM]
    },
  })
  const result = await createRecord({ collection: ITEM, record: item(), space: MINE }, d)
  assert.equal(result.verified, true)
  assert.deepEqual(asked, [TYPE])
  await assert.rejects(createRecord({ collection: 'a.b.other', record: { $type: 'a.b.other' }, space: MINE }, d), { code: 'ScopeMissing' })
})

test('createRecord in a Space still checks the record against its Lexicon', async () => {
  const session = fakeSession()
  const d = deps(session, { validate: async () => ({ valid: false, error: 'Record must have the property "text"' }) })
  await assert.rejects(createRecord({ collection: ITEM, record: { createdAt: 'x' }, space: MINE }, d), { code: 'InvalidRecord' })
  assert.equal(writes(session).length, 0)
})

test('createRecord says how to make the Space when it does not exist', async () => {
  const session = fakeSession({ spaces: [] })
  await assert.rejects(createRecord({ collection: ITEM, record: item(), space: MINE }, deps(session)), (err) => {
    assert.equal(err.code, 'SpaceNotFound')
    assert.match(err.hint, /atagent space create com\.example\.lists\.list --key groceries/)
    return true
  })
})

test('createRecord with a key that already holds the same record reports it and writes nothing', async () => {
  const session = fakeSession({ records: { [key(MINE, 'k1')]: item() } })
  const result = await createRecord({ collection: ITEM, rkey: 'k1', record: item(), space: MINE }, deps(session))
  assert.equal(result.alreadyPresent, true)
  assert.equal(writes(session).length, 0)
})

test('createRecord with a key that holds a different record refuses', async () => {
  const session = fakeSession({ records: { [key(MINE, 'k1')]: item('coffee') } })
  await assert.rejects(createRecord({ collection: ITEM, rkey: 'k1', record: item(), space: MINE }, deps(session)), { code: 'RecordExists' })
})

test('createRecord in a Space recovers when the connection drops after the server applied the write', async () => {
  const session = fakeSession()
  session.dropConnection = 'after'
  const result = await createRecord({ collection: ITEM, record: item(), space: MINE }, deps(session))
  assert.equal(result.reconciled, true)
  assert.equal(result.verified, true)
})

test('createRecord in a Space with dryRun shows the request and writes nothing', async () => {
  const session = fakeSession()
  const result = await createRecord({ collection: ITEM, record: item(), space: MINE, dryRun: true }, deps(session))
  assert.equal(result.dryRun, true)
  assert.equal(result.request.space, MINE)
  assert.equal(result.request.repo, ME)
  assert.equal(writes(session).length, 0)
})

test("createRecord in someone else's Space refuses when the account cannot reach it", async () => {
  const session = fakeSession({ scope: FULL(THEIRS) })
  const d = deps(session, {
    openSpace: async () => {
      const err = new Error('That Space does not exist, or this account may not read it.')
      err.code = 'SpaceUnreachable'
      throw err
    },
  })
  await assert.rejects(createRecord({ collection: ITEM, record: item(), space: THEIRS }, d), { code: 'SpaceUnreachable' })
  assert.equal(writes(session).length, 0)
})

test("createRecord in someone else's Space reports whether the other members will see it", async () => {
  const session = fakeSession({ scope: FULL(THEIRS) })
  const seen = await createRecord({ collection: ITEM, record: item(), space: THEIRS }, deps(session, { openSpace: async () => ({ writers: async () => [OWNER, ME] }) }))
  assert.equal(seen.seenByOthers, true)
  assert.equal(seen.warning, undefined)

  const unseen = await createRecord({ collection: ITEM, record: item('tea'), space: THEIRS }, deps(session, { openSpace: async () => ({ writers: async () => [OWNER] }) }))
  assert.equal(unseen.seenByOthers, false)
  assert.match(unseen.warning, /does not list did:plc:me as a writer/)
  assert.match(unseen.warning, /atagent space add/)
})

test("createRecord in someone else's Space says it could not check when the grant cannot read the Space", async () => {
  const session = fakeSession({ scope: `atproto ${grant(THEIRS, `collection=${ITEM}&action=read_self&action=create`)}` })
  let opened = 0
  const result = await createRecord({ collection: ITEM, record: item(), space: THEIRS }, deps(session, { openSpace: async () => (opened++, null) }))
  assert.equal(opened, 0, 'no credential is asked for without the "read" permission')
  assert.equal(result.seenByOthers, 'unchecked')
  assert.match(result.warning, /could not check/i)
})

test('a write in the account’s own Space does not ask whether others see it', async () => {
  const session = fakeSession()
  let opened = 0
  const result = await createRecord({ collection: ITEM, record: item(), space: MINE }, deps(session, { openSpace: async () => (opened++, null) }))
  assert.equal(opened, 0)
  assert.equal('seenByOthers' in result, false)
})
