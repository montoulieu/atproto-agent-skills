import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRecord, updateRecord, deleteRecord, undoEntry } from '../src/records.mjs'
import { XrpcError } from '../src/xrpc.mjs'

const ME = 'did:plc:me'
const COLLECTION = 'test.example.note'
const fakeCid = (value) => 'cid-' + createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12)

// A stand-in for a signed-in account on a PDS. It keeps records in memory and
// can be told to drop the connection before or after applying a write.
function fakeSession({ scope = `atproto repo:${COLLECTION}`, records = {} } = {}) {
  const db = new Map(Object.entries(records))
  const calls = []
  const session = {
    did: ME,
    handle: 'me.test',
    scope,
    db,
    calls,
    dropConnection: null, // 'before' | 'after'
    async call(kind, nsid, { params, body } = {}) {
      calls.push({ kind, nsid, params, body })
      const key = (c, r) => `${c}/${r}`
      if (nsid === 'com.atproto.repo.getRecord') {
        const value = db.get(key(params.collection, params.rkey))
        if (!value) throw new XrpcError({ status: 400, error: 'RecordNotFound', nsid })
        return { uri: `at://${ME}/${params.collection}/${params.rkey}`, cid: fakeCid(value), value }
      }
      const drop = session.dropConnection
      session.dropConnection = null
      if (drop === 'before') throw new TypeError('fetch failed')
      const k = key(body.collection, body.rkey)
      const current = db.get(k)
      if (body.swapRecord !== undefined && (current ? fakeCid(current) : null) !== body.swapRecord) {
        throw new XrpcError({ status: 400, error: 'InvalidSwap', message: 'Record was at a different version', nsid })
      }
      if (nsid === 'com.atproto.repo.createRecord') {
        if (current) throw new XrpcError({ status: 400, error: 'InvalidRequest', message: 'Record already exists', nsid })
        db.set(k, body.record)
      } else if (nsid === 'com.atproto.repo.putRecord') {
        db.set(k, body.record)
      } else if (nsid === 'com.atproto.repo.deleteRecord') {
        db.delete(k)
      } else {
        throw new Error(`unexpected call ${nsid}`)
      }
      if (drop === 'after') throw new TypeError('fetch failed')
      if (nsid === 'com.atproto.repo.deleteRecord') return {}
      return { uri: `at://${ME}/${body.collection}/${body.rkey}`, cid: fakeCid(body.record) }
    },
  }
  return session
}

// The clock the tests run at: one minute after the notes below were "made".
const NOW = '2026-12-16T10:01:00.000Z'

function deps(session, { validate, now = NOW } = {}) {
  const journal = []
  return {
    session,
    journal,
    now: () => new Date(now),
    validate: validate ?? (async () => ({ valid: true, resolved: [COLLECTION] })),
    log: async (entry) => {
      journal.push(entry)
      return { id: `j${journal.length}`, ...entry }
    },
  }
}

const note = (text = 'hello') => ({ $type: COLLECTION, text, createdAt: '2026-12-16T10:00:00.000Z' })
const writes = (session) => session.calls.filter((c) => c.kind === 'procedure')

test('createRecord refuses until the write is acknowledged as public', async () => {
  const session = fakeSession()
  await assert.rejects(
    createRecord({ collection: COLLECTION, record: note() }, deps(session)),
    (err) => err.code === 'PublicNotAcknowledged',
  )
  assert.equal(session.calls.length, 0)
})

test('createRecord refuses a write the grant does not cover and names the scope to ask for', async () => {
  const session = fakeSession({ scope: 'atproto' })
  await assert.rejects(
    createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session)),
    (err) => err.code === 'ScopeMissing' && err.hint.includes(`repo:${COLLECTION}?action=create`),
  )
  assert.equal(session.calls.length, 0)
})

test('createRecord refuses a record that fails its Lexicon', async () => {
  const session = fakeSession()
  const validate = async () => ({ valid: false, error: 'Record must have the property "text"' })
  await assert.rejects(
    createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session, { validate })),
    (err) => err.code === 'InvalidRecord' && /text/.test(err.message),
  )
  assert.equal(writes(session).length, 0)
})

test('createRecord lists all validation errors when a record has several problems', async () => {
  const session = fakeSession()
  const validate = async () => ({
    valid: false,
    error: 'Record/a is wrong',
    errors: ['Record/a is wrong', 'Record/b is missing'],
  })
  await assert.rejects(
    createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session, { validate })),
    (err) => err.code === 'InvalidRecord' && /Record\/a/.test(err.message) && /Record\/b/.test(err.message),
  )
})

test('createRecord refuses when the Lexicon cannot be found, unless told to skip the check', async () => {
  const validate = async () => ({ valid: false, unresolved: true, error: 'No Lexicon publisher found' })
  const session = fakeSession()
  await assert.rejects(
    createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session, { validate })),
    (err) => err.code === 'LexiconUnresolved',
  )
  const result = await createRecord(
    { collection: COLLECTION, record: note(), ackPublic: true, skipValidation: true },
    deps(session, { validate }),
  )
  assert.equal(result.validated, false)
})

test('createRecord writes, reads back and reports who acted', async () => {
  const session = fakeSession()
  const result = await createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session))
  assert.match(result.uri, new RegExp(`^at://${ME}/${COLLECTION}/[2-7a-z]{13}$`))
  assert.equal(result.cid, fakeCid(note()))
  assert.equal(result.verified, true)
  assert.equal(result.as, ME)
  assert.equal(session.db.size, 1)
})

test('createRecord fills in $type and rejects a different one', async () => {
  const session = fakeSession()
  const { text, createdAt } = note()
  await createRecord({ collection: COLLECTION, record: { text, createdAt }, ackPublic: true }, deps(session))
  assert.equal([...session.db.values()][0].$type, COLLECTION)
  await assert.rejects(
    createRecord({ collection: COLLECTION, record: { ...note(), $type: 'other.thing.here' }, ackPublic: true }, deps(session)),
    (err) => err.code === 'InvalidRecord',
  )
})

test('createRecord logs the write', async () => {
  const session = fakeSession()
  const d = deps(session)
  const result = await createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, d)
  assert.equal(d.journal.length, 1)
  assert.deepEqual(
    { op: d.journal[0].op, as: d.journal[0].as, uri: d.journal[0].uri, cid: d.journal[0].cid, prev: d.journal[0].prev },
    { op: 'create', as: ME, uri: result.uri, cid: result.cid, prev: null },
  )
  assert.equal(result.logId, 'j1')
})

test('createRecord with a key that already holds the same record reports it and writes nothing', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/book1`]: note() } })
  const d = deps(session)
  const result = await createRecord({ collection: COLLECTION, rkey: 'book1', record: note(), ackPublic: true }, d)
  assert.equal(result.alreadyPresent, true)
  assert.equal(writes(session).length, 0)
  assert.equal(d.journal.length, 0)
})

test('createRecord with a key that holds a different record refuses', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/book1`]: note('something else') } })
  await assert.rejects(
    createRecord({ collection: COLLECTION, rkey: 'book1', record: note(), ackPublic: true }, deps(session)),
    (err) => err.code === 'RecordExists',
  )
  assert.equal(writes(session).length, 0)
})

test('createRecord recovers when the connection drops after the server applied the write', async () => {
  const session = fakeSession()
  session.dropConnection = 'after'
  const d = deps(session)
  const result = await createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, d)
  assert.equal(result.reconciled, true)
  assert.equal(result.verified, true)
  assert.equal(session.db.size, 1)
  assert.equal(d.journal.length, 1)
})

test('createRecord says a retry is safe when the connection dropped and nothing was written', async () => {
  const session = fakeSession()
  session.dropConnection = 'before'
  const d = deps(session)
  await assert.rejects(
    createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, d),
    (err) => err.code === 'WriteNotApplied',
  )
  assert.equal(session.db.size, 0)
  assert.equal(d.journal.length, 0)
})

test('createRecord with dryRun shows the request and writes nothing', async () => {
  const session = fakeSession()
  const d = deps(session)
  const result = await createRecord({ collection: COLLECTION, record: note(), ackPublic: true, dryRun: true }, d)
  assert.equal(result.dryRun, true)
  assert.equal(result.request.collection, COLLECTION)
  assert.equal(writes(session).length, 0)
  assert.equal(d.journal.length, 0)
})

test('updateRecord keeps the previous version in the log and swaps against it', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/n1`]: note('old') } })
  const d = deps(session)
  const result = await updateRecord({ uri: `at://${ME}/${COLLECTION}/n1`, record: note('new'), ackPublic: true }, d)
  assert.equal(result.verified, true)
  assert.equal(session.db.get(`${COLLECTION}/n1`).text, 'new')
  assert.equal(writes(session)[0].body.swapRecord, fakeCid(note('old')))
  assert.deepEqual(d.journal[0].prev, { cid: fakeCid(note('old')), value: note('old') })
  assert.equal(d.journal[0].op, 'update')
})

test('updateRecord refuses a record that does not exist', async () => {
  const session = fakeSession()
  await assert.rejects(
    updateRecord({ uri: `at://${ME}/${COLLECTION}/missing`, record: note(), ackPublic: true }, deps(session)),
    (err) => err.code === 'RecordNotFound',
  )
})

test("updateRecord refuses another account's record", async () => {
  const session = fakeSession()
  await assert.rejects(
    updateRecord({ uri: `at://did:plc:someoneelse/${COLLECTION}/n1`, record: note(), ackPublic: true }, deps(session)),
    (err) => err.code === 'NotYourRepo',
  )
  assert.equal(session.calls.length, 0)
})

test('deleteRecord removes the record, confirms it is gone and keeps its value in the log', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/n1`]: note('bye') } })
  const d = deps(session)
  const result = await deleteRecord({ uri: `at://${ME}/${COLLECTION}/n1`, ackPublic: true }, d)
  assert.equal(result.verified, true)
  assert.equal(session.db.size, 0)
  assert.deepEqual(d.journal[0].prev, { cid: fakeCid(note('bye')), value: note('bye') })
  assert.equal(d.journal[0].cid, null)
})

test('undoEntry of a create deletes the record', async () => {
  const session = fakeSession({ scope: `atproto repo:${COLLECTION}` })
  const d = deps(session)
  const created = await createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, d)
  const result = await undoEntry({ entry: { id: 'j1', ...d.journal[0] }, ackPublic: true }, d)
  assert.equal(result.undid, 'j1')
  assert.equal(session.db.size, 0)
  assert.equal(d.journal[1].undoes, 'j1')
  assert.equal(created.verified, true)
})

test('undoEntry of an update restores the previous value', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/n1`]: note('old') } })
  const d = deps(session)
  await updateRecord({ uri: `at://${ME}/${COLLECTION}/n1`, record: note('new'), ackPublic: true }, d)
  const undone = await undoEntry({ entry: { id: 'j1', ...d.journal[0] }, ackPublic: true }, d)
  assert.equal(session.db.get(`${COLLECTION}/n1`).text, 'old')
  assert.equal(undone.validated, false)
  assert.match(undone.validationNote, /restor/i)
})

test('undoEntry of a delete puts the record back under the same key', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/n1`]: note('keep me') } })
  const d = deps(session)
  await deleteRecord({ uri: `at://${ME}/${COLLECTION}/n1`, ackPublic: true }, d)
  await undoEntry({ entry: { id: 'j1', ...d.journal[0] }, ackPublic: true }, d)
  assert.deepEqual(session.db.get(`${COLLECTION}/n1`), note('keep me'))
})

test('undoEntry of a delete whose old value was dropped sends nothing and says how to make the record again', async () => {
  const session = fakeSession()
  const d = deps(session)
  const gone = { id: 'j9', op: 'delete', as: ME, uri: `at://${ME}/${COLLECTION}/n1`, cid: null, prev: { cid: 'cid-old', value: null, dropped: 'expired' } }
  await assert.rejects(undoEntry({ entry: gone, ackPublic: true }, d), (err) => {
    assert.equal(err.code, 'UndoExpired')
    assert.match(err.message, /14 days/)
    assert.ok(err.hint.includes(`atagent create ${COLLECTION} <file> --public --rkey n1`), err.hint)
    return true
  })
  const SPACE = `at:space/${ME}/com.example.lists.list/groceries`
  const inSpace = { ...gone, uri: `${SPACE}/${ME}/${COLLECTION}/n2`, prev: { cid: 'cid-old', value: null, dropped: 'forgotten' } }
  await assert.rejects(undoEntry({ entry: inSpace }, d), (err) => {
    assert.equal(err.code, 'UndoExpired')
    assert.match(err.message, /log forget/)
    assert.ok(err.hint.includes(`atagent create ${COLLECTION} <file> --space ${SPACE} --rkey n2`), err.hint)
    return true
  })
  assert.equal(session.calls.length, 0)
})

test('undoEntry refuses when the record has changed since the logged write', async () => {
  const session = fakeSession()
  const d = deps(session)
  const created = await createRecord({ collection: COLLECTION, record: note('mine'), ackPublic: true }, d)
  const rkey = created.uri.split('/').pop()
  session.db.set(`${COLLECTION}/${rkey}`, note('edited elsewhere'))
  await assert.rejects(
    undoEntry({ entry: { id: 'j1', ...d.journal[0] }, ackPublic: true }, d),
    (err) => err.code === 'ChangedSince',
  )
  assert.equal(session.db.size, 1)
})

test("undoEntry refuses an entry written by another account", async () => {
  const session = fakeSession()
  const entry = { id: 'j9', op: 'create', as: 'did:plc:other', uri: `at://did:plc:other/${COLLECTION}/x`, cid: 'c', prev: null }
  await assert.rejects(undoEntry({ entry, ackPublic: true }, deps(session)), (err) => err.code === 'NotYourRepo')
})

test('the scope to ask for keeps what is already granted, so signing in again loses nothing', async () => {
  const session = fakeSession({ scope: 'atproto repo:other.example.thing?action=create' })
  await assert.rejects(
    createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session)),
    (err) =>
      err.code === 'ScopeMissing' &&
      err.hint.includes(`--scope "atproto repo:other.example.thing?action=create repo:${COLLECTION}?action=create"`) &&
      err.hint.includes('me.test'),
  )
})

// --- timestamps ---

test('createRecord refuses a createdAt that is far from the clock, and gives the time to use', async () => {
  const session = fakeSession()
  await assert.rejects(createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session, { now: '2026-12-17T12:00:00.000Z' })), (err) => {
    assert.equal(err.code, 'TimestampOff')
    assert.match(err.message, /2026-12-16T10:00:00\.000Z/)
    assert.match(err.message, /26 hours before/)
    assert.match(err.hint, /2026-12-17T12:00:00Z/)
    assert.match(err.hint, /--as-dated/)
    return true
  })
  assert.equal(writes(session).length, 0)
})

test('createRecord refuses a createdAt in the future too', async () => {
  const session = fakeSession()
  await assert.rejects(createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session, { now: '2026-12-16T09:00:00.000Z' })), (err) => {
    assert.equal(err.code, 'TimestampOff')
    assert.match(err.message, /60 minutes after/)
    return true
  })
  assert.equal(writes(session).length, 0)
})

test('createRecord accepts a createdAt within a few minutes of the clock', async () => {
  const session = fakeSession()
  const result = await createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, deps(session, { now: '2026-12-16T10:08:00.000Z' }))
  assert.equal(result.verified, true)
})

test('createRecord with asDated writes an old createdAt as it was given', async () => {
  const session = fakeSession()
  const result = await createRecord({ collection: COLLECTION, record: note(), ackPublic: true, asDated: true }, deps(session, { now: '2027-06-01T00:00:00.000Z' }))
  assert.equal(result.verified, true)
  assert.equal(writes(session)[0].body.record.createdAt, '2026-12-16T10:00:00.000Z')
})

test('createRecord checks the timestamp on a dry run, so a rehearsal fails where the real write would', async () => {
  const session = fakeSession()
  await assert.rejects(createRecord({ collection: COLLECTION, record: note(), ackPublic: true, dryRun: true }, deps(session, { now: '2026-12-17T12:00:00.000Z' })), { code: 'TimestampOff' })
})

test('a record with no createdAt, or one that is not a time, is left to the schema', async () => {
  const session = fakeSession()
  const d = deps(session, { now: '2030-01-01T00:00:00.000Z' })
  assert.equal((await createRecord({ collection: COLLECTION, record: { text: 'no time' }, ackPublic: true }, d)).verified, true)
  assert.equal((await createRecord({ collection: COLLECTION, record: { text: 'odd', createdAt: 'yesterday' }, ackPublic: true }, d)).verified, true)
})

test('undoing a delete puts the record back with the time it had, however long ago', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/k1`]: note('old') } })
  const d = deps(session, { now: '2028-01-01T00:00:00.000Z' })
  await deleteRecord({ uri: `at://${ME}/${COLLECTION}/k1`, ackPublic: true }, d)
  const entry = { id: 'j1', ...d.journal[0] }
  await undoEntry({ entry, ackPublic: true }, d)
  assert.equal(session.db.get(`${COLLECTION}/k1`).createdAt, '2026-12-16T10:00:00.000Z')
})

// --- the record key is part of the check ---

test('a record key that is not a valid key is refused before anything is sent', async () => {
  const session = fakeSession()
  for (const rkey of ['not/a valid key', 'a b', '..', 'x'.repeat(513), 'a#b']) {
    await assert.rejects(createRecord({ collection: COLLECTION, record: note(), rkey, ackPublic: true }, deps(session)), { code: 'InvalidRecordKey' }, rkey)
  }
  assert.equal(session.calls.filter((c) => c.kind === 'procedure').length, 0)
})

test('the schema decides the record key: one record per account, or a named kind of key', async () => {
  const session = fakeSession()
  const keyed = (key) => deps(session, { validate: async () => ({ valid: true, resolved: [COLLECTION], keyType: key }) })
  await assert.rejects(createRecord({ collection: COLLECTION, record: note(), rkey: 'mine', ackPublic: true }, keyed('literal:self')), (err) => {
    assert.equal(err.code, 'InvalidRecordKey')
    assert.match(err.hint, /--rkey self/)
    return true
  })
  const made = await createRecord({ collection: COLLECTION, record: note(), ackPublic: true }, keyed('literal:self'))
  assert.match(made.uri, /\/self$/, 'with no --rkey the one allowed key is used')
  await assert.rejects(createRecord({ collection: COLLECTION, record: note('other'), ackPublic: true }, keyed('literal:self')), { code: 'RecordExists' })
  await assert.rejects(createRecord({ collection: COLLECTION, record: note(), rkey: 'not-a-tid', ackPublic: true }, keyed('tid')), { code: 'InvalidRecordKey' })
  await assert.rejects(createRecord({ collection: COLLECTION, record: note(), rkey: 'nodots', ackPublic: true }, keyed('nsid')), { code: 'InvalidRecordKey' })
  assert.equal((await createRecord({ collection: COLLECTION, record: note(), rkey: 'anything-goes', ackPublic: true }, keyed('any'))).verified, true)
})

// --- the log has no holes ---

// The write lands, the answer is lost, and the look-up afterwards fails too.
function lostEverything(session) {
  const real = session.call
  let armed = false
  session.call = async (kind, nsid, opts) => {
    if (kind === 'procedure') {
      await real.call(session, kind, nsid, opts)
      armed = true
      throw new TypeError('fetch failed')
    }
    if (armed) throw new TypeError('fetch failed')
    return real.call(session, kind, nsid, opts)
  }
}

test('a write whose outcome is unknown is still logged, marked as unknown', async () => {
  const session = fakeSession()
  const d = deps(session)
  lostEverything(session)
  await assert.rejects(createRecord({ collection: COLLECTION, record: note(), rkey: 'k1', ackPublic: true }, d), (err) => {
    assert.equal(err.code, 'OutcomeUnknown')
    assert.match(err.hint, /atagent get/)
    return true
  })
  assert.equal(d.journal.length, 1)
  assert.equal(d.journal[0].op, 'create')
  assert.equal(d.journal[0].outcome, 'unknown')
  assert.equal(d.journal[0].uri, `at://${ME}/${COLLECTION}/k1`)
})

test('undo refuses an entry whose outcome was never known', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/k1`]: note() } })
  const entry = { id: 'j1', op: 'create', as: ME, uri: `at://${ME}/${COLLECTION}/k1`, cid: null, prev: null, outcome: 'unknown' }
  await assert.rejects(undoEntry({ entry, ackPublic: true }, deps(session)), (err) => {
    assert.equal(err.code, 'OutcomeUnknown')
    assert.match(err.hint, /atagent get/)
    return true
  })
  assert.equal(writes(session).length, 0)
})

test('undo refuses when the log does not say which version was written', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/k1`]: note('changed by someone else') } })
  const entry = { id: 'j1', op: 'create', as: ME, uri: `at://${ME}/${COLLECTION}/k1`, cid: null, prev: null }
  await assert.rejects(undoEntry({ entry, ackPublic: true }, deps(session)), { code: 'CannotUndo' })
  assert.equal(writes(session).length, 0)
})

test('a dry run of an undo says what it would do, not that it did it', async () => {
  const session = fakeSession()
  const d = deps(session)
  const made = await createRecord({ collection: COLLECTION, record: note(), rkey: 'k1', ackPublic: true }, d)
  const entry = { id: made.logId, ...d.journal[0] }
  const rehearsal = await undoEntry({ entry, ackPublic: true, dryRun: true }, d)
  assert.equal(rehearsal.undid, undefined)
  assert.equal(rehearsal.wouldUndo, made.logId)
  assert.equal(rehearsal.dryRun, true)
  assert.equal(session.db.has(`${COLLECTION}/k1`), true)
})

test('put and delete can be told the version they expect, and refuse if it moved', async () => {
  const session = fakeSession({ records: { [`${COLLECTION}/k1`]: note('now') } })
  const d = deps(session)
  const uri = `at://${ME}/${COLLECTION}/k1`
  await assert.rejects(updateRecord({ uri, record: note('mine'), ackPublic: true, expectCid: 'bafy-older' }, d), { code: 'ChangedSince' })
  await assert.rejects(deleteRecord({ uri, ackPublic: true, expectCid: 'bafy-older' }, d), { code: 'ChangedSince' })
  assert.equal(writes(session).length, 0)
})
