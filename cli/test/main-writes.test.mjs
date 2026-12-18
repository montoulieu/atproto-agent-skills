// CLI tests for authenticated writes (status, create, put, delete, undo),
// optimistic locking (--if-cid), undeclared fields, and published schema guards.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALICE, NOTE, SPACE_URI, noteSchema, atagent, fakeSession, recordFile, logWith } from './support/main-fixture.mjs'

test('status with nobody signed in lists no accounts', async () => {
  const { code, json } = await atagent(['status'])
  assert.equal(code, 0)
  assert.deepEqual(json, { accounts: [] })
})

test('a write with nobody signed in says how to sign in', async () => {
  const { code, error } = await atagent(['create', NOTE, await recordFile({ text: 'x' }), '--public'])
  assert.equal(code, 1)
  assert.equal(error.error, 'NotSignedIn')
  assert.match(error.hint, /atagent login/)
})

test('create without --public is refused and says why', async () => {
  const session = fakeSession()
  const { code, error } = await atagent(['create', NOTE, await recordFile({ text: 'x' })], { session })
  assert.equal(code, 1)
  assert.equal(error.error, 'PublicNotAcknowledged')
  assert.equal(session.db.size, 0)
})

test('create --public writes, says who acted, and the write shows in the log', async () => {
  const session = fakeSession()
  const made = await atagent(['create', NOTE, await recordFile({ text: 'x' }), '--public'], { session })
  assert.equal(made.code, 0)
  assert.equal(made.json.verified, true)
  assert.match(made.stderr, /acting as alice\.test \(did:plc:alice111\)/)
  const log = await atagent(['log'], { home: made.home })
  assert.equal(log.json.length, 1)
  assert.equal(log.json[0].uri, made.json.uri)
})

test('undo reverses a logged write', async () => {
  const session = fakeSession()
  const made = await atagent(['create', NOTE, await recordFile({ text: 'x' }), '--public'], { session })
  const undone = await atagent(['undo', made.json.logId, '--public'], { session, home: made.home })
  assert.equal(undone.code, 0)
  assert.equal(session.db.size, 0)
  const log = await atagent(['log'], { home: made.home })
  assert.equal(log.json.length, 2)
})

test('undo of an unknown log id is an error', async () => {
  const { code, error } = await atagent(['undo', 'nope', '--public'], { session: fakeSession() })
  assert.equal(code, 1)
  assert.equal(error.error, 'NoSuchLogEntry')
})

test('with no verified handle, the notice of who is acting leads with the DID', async () => {
  const session = { ...fakeSession(), handle: null }
  const r = await atagent(['create', NOTE, await recordFile({ text: 'hi' }), '--public'], { session })
  assert.equal(r.code, 0)
  assert.match(r.stderr, /acting as did:plc:alice111 \(no verified handle\)/)
})

test('a dry run with nobody signed in points at the check that needs no sign-in', async () => {
  const { code, error } = await atagent(['create', NOTE, await recordFile({ text: 'x' }), '--public', '--dry-run'])
  assert.equal(code, 1)
  assert.equal(error.error, 'NotSignedIn')
  assert.match(error.hint, /atagent validate/)
})

test('put and delete take --if-cid', async () => {
  const session = fakeSession()
  session.db.set('one', { $type: NOTE, text: 'now' })
  const res = await atagent(['delete', `at://${ALICE}/${NOTE}/one`, '--public', '--if-cid', 'bafy-older'], { session })
  assert.equal(res.error.error, 'ChangedSince')
  assert.match(res.error.message, /is not at the version you gave \(bafy-older\)/)
  assert.equal(session.db.has('one'), true)
})

test('a write with a field its schema does not define goes through, and says which field', async () => {
  const session = fakeSession()
  const path = await recordFile({ text: 'hi', picture: 'x' })
  const res = await atagent(['create', NOTE, path, '--public'], { session })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.json.undeclaredFields, ['picture'])
  assert.match(res.json.fieldNote, /schema does not define/)
  const checked = await atagent(['validate', NOTE, path])
  assert.deepEqual(checked.json.undeclared, ['picture'])
  assert.match(checked.json.note, /schema does not define/)
  const plain = await atagent(['create', NOTE, await recordFile({ text: 'plain' }), '--public'], { session })
  assert.equal('undeclaredFields' in plain.json, false)
})

// --- a schema is published with "atagent schema publish", and taking one
// back needs the person's yes ---

const SCHEMA = 'com.atproto.lexicon.schema'
const schemaUri = `at://${ALICE}/${SCHEMA}/${NOTE}`

test('create and put refuse a schema record and point to schema publish, whatever the flags', async () => {
  const session = fakeSession({ scope: `atproto repo:${SCHEMA}` })
  const file = await recordFile(noteSchema)
  const around = ['--no-validate', '--bulk', '--confirm']
  for (const args of [
    ['create', SCHEMA, file, '--public', '--rkey', NOTE],
    ['create', SCHEMA, file, '--public', '--rkey', NOTE, ...around],
    ['create', SCHEMA, file, '--public', '--rkey', NOTE, '--dry-run'],
    ['create', 'COM.ATPROTO.lexicon.schema', file, '--public', '--rkey', NOTE],
    ['create', SCHEMA, file, '--space', SPACE_URI.split('/').slice(0, 4).join('/')],
    ['put', schemaUri, file, '--public'],
    ['put', schemaUri, file, '--public', ...around],
    ['put', `at://alice.test/${SCHEMA}/${NOTE}`, file, '--public'],
  ]) {
    const res = await atagent(args, { session })
    assert.equal(res.code, 1, `${args.join(' ')}: ${res.stderr}`)
    assert.equal(res.error.error, 'UseSchemaPublish', args.join(' '))
    assert.ok(res.error.hint.includes('atagent schema publish <file> --as <who> --confirm'), res.error.hint)
    assert.match(res.error.hint, /DNS/)
    assert.match(res.error.hint, /break/)
  }
  assert.equal(session.calls.length, 0)
})

test('undoing a write to a published schema needs --confirm as well as --public', async () => {
  const value = { $type: SCHEMA, ...noteSchema }
  const session = fakeSession({ scope: `atproto repo:${SCHEMA}` })
  session.db.set(NOTE, value)
  const cid = `cid-${JSON.stringify(value).length}`
  const { home, ids } = await logWith([
    [{ op: 'create', as: ALICE, uri: schemaUri, cid }, '2026-12-16T10:00:00Z'],
    [{ op: 'update', as: ALICE, uri: schemaUri, cid, prev: { cid: 'cid-old', value } }, '2026-12-16T10:00:00Z'],
  ])
  for (const id of ids) {
    const refused = await atagent(['undo', id, '--public'], { session, home })
    assert.equal(refused.code, 1)
    assert.equal(refused.error.error, 'ConfirmNeeded')
    assert.match(refused.error.message, /published schema/)
    assert.match(refused.error.hint, /Apps may rely on it/)
    assert.match(refused.error.hint, /--public --confirm/)
  }
  assert.equal(session.calls.length, 0)
  const looked = await atagent(['undo', ids[0], '--public', '--dry-run'], { session, home })
  assert.equal(looked.code, 0, looked.stderr)
  assert.equal(session.db.size, 1)
  const done = await atagent(['undo', ids[0], '--public', '--confirm'], { session, home })
  assert.equal(done.code, 0, done.stderr)
  assert.equal(session.db.size, 0)
})

test('deleting a published schema needs --confirm as well as --public', async () => {
  const session = fakeSession({ scope: `atproto repo:${SCHEMA}` })
  session.db.set(NOTE, { $type: SCHEMA, ...noteSchema })
  const refused = await atagent(['delete', schemaUri, '--public'], { session })
  assert.equal(refused.error.error, 'ConfirmNeeded')
  assert.match(refused.error.hint, /Apps may rely on it/)
  assert.equal(session.calls.length, 0)
  const done = await atagent(['delete', schemaUri, '--public', '--confirm'], { session })
  assert.equal(done.code, 0, done.stderr)
  assert.equal(session.db.size, 0)
})

test('an ordinary record is deleted and undone with --public alone, as before', async () => {
  const session = fakeSession()
  const made = await atagent(['create', NOTE, await recordFile({ text: 'x' }), '--public'], { session })
  assert.equal((await atagent(['undo', made.json.logId, '--public'], { session, home: made.home })).code, 0)
})
