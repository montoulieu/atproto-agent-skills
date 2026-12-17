import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRecord, updateRecord, deleteRecord, undoEntry } from '../src/records.mjs'
import { XrpcError } from '../src/xrpc.mjs'

const ME = 'did:plc:me'
const OWNER = 'did:plc:owner'
const TYPE = 'com.example.lists.list'
const ITEM = 'com.example.lists.item'
const MINE = `at:space/${ME}/${TYPE}/groceries`
const THEIRS = `at:space/${OWNER}/${TYPE}/groceries`
const fakeCid = (value) => 'cid-' + createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12)
const grant = (space, rest) => `space:${TYPE}?authority=${space.split('/')[1]}&skey=groceries&${rest}`
const FULL = (space) => `atproto ${grant(space, `collection=${ITEM}&action=read&action=create&action=update&action=delete`)}`

// A stand-in for a signed-in account on a server that supports Spaces. Records
// are kept per Space. Spaces owned by this account must exist before a write;
// a Space owned by someone else accepts any write, as real servers do.
function fakeSession({ scope = FULL(MINE), spaces = [MINE], records = {} } = {}) {
  const db = new Map(Object.entries(records))
  const calls = []
  const session = {
    did: ME,
    handle: 'me.test',
    scope,
    db,
    calls,
    dropConnection: null,
    async call(kind, nsid, { params, body } = {}) {
      calls.push({ kind, nsid, params, body })
      const input = params ?? body
      const key = `${input.space}|${input.collection}/${input.rkey}`
      const uri = `${input.space}/${input.repo}/${input.collection}/${input.rkey}`
      assert.equal(input.repo, ME, 'a Space write or own read names the signed-in account as repo')
      if (nsid === 'com.atproto.space.getRecord') {
        const value = db.get(key)
        if (!value) throw new XrpcError({ status: 400, error: 'RecordNotFound', nsid })
        return { uri, cid: fakeCid(value), value }
      }
      const drop = session.dropConnection
      session.dropConnection = null
      if (drop === 'before') throw new TypeError('fetch failed')
      if (input.space.startsWith(`at:space/${ME}/`) && !spaces.includes(input.space)) {
        throw new XrpcError({ status: 400, error: 'SpaceNotFound', message: 'Space not found', nsid })
      }
      assert.equal('swapRecord' in input, false, 'Space writes have no swapRecord')
      if (nsid === 'com.atproto.space.createRecord') {
        if (db.has(key)) throw new XrpcError({ status: 400, error: 'RecordAlreadyExists', nsid })
        db.set(key, input.record)
      } else if (nsid === 'com.atproto.space.putRecord') {
        db.set(key, input.record)
      } else if (nsid === 'com.atproto.space.deleteRecord') {
        db.delete(key)
      } else {
        throw new Error(`unexpected call ${nsid}`)
      }
      if (drop === 'after') throw new TypeError('fetch failed')
      if (nsid === 'com.atproto.space.deleteRecord') return {}
      return { uri, cid: fakeCid(input.record), validationStatus: 'unknown' }
    },
  }
  return session
}

function deps(session, extra = {}) {
  const journal = []
  return {
    session,
    journal,
    now: () => new Date('2026-12-17T10:01:00.000Z'),
    validate: async () => ({ valid: true, resolved: [ITEM] }),
    // Tests that are not about who can read write into a Space known to be closed.
    spaceAccess: async () => ({ open: false }),
    log: async (entry) => {
      journal.push(entry)
      return { id: `j${journal.length}`, ...entry }
    },
    ...extra,
  }
}

const item = (text = 'oat milk') => ({ $type: ITEM, text, createdAt: '2026-12-17T10:00:00.000Z' })
const writes = (session) => session.calls.filter((c) => c.kind === 'procedure')
const key = (space, rkey) => `${space}|${ITEM}/${rkey}`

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

test('updateRecord in a Space keeps the previous version in the log', async () => {
  const session = fakeSession({ records: { [key(MINE, 'k1')]: item('coffee') } })
  const d = deps(session)
  const uri = `${MINE}/${ME}/${ITEM}/k1`
  const result = await updateRecord({ uri, record: item('coffee beans') }, d)
  assert.equal(result.verified, true)
  assert.equal(result.space, MINE)
  assert.equal(writes(session)[0].nsid, 'com.atproto.space.putRecord')
  assert.deepEqual(d.journal[0].prev, { cid: fakeCid(item('coffee')), value: item('coffee') })
  assert.equal(session.db.get(key(MINE, 'k1')).text, 'coffee beans')
})

test('updateRecord in a Space refuses a record that does not exist', async () => {
  await assert.rejects(updateRecord({ uri: `${MINE}/${ME}/${ITEM}/nope`, record: item() }, deps(fakeSession())), { code: 'RecordNotFound' })
})

test("updateRecord refuses another member's record in a Space", async () => {
  const session = fakeSession()
  await assert.rejects(updateRecord({ uri: `${MINE}/${OWNER}/${ITEM}/k1`, record: item() }, deps(session)), (err) => {
    assert.equal(err.code, 'NotYourRepo')
    assert.match(err.message, /Each member can change only their own records/)
    return true
  })
  assert.equal(session.calls.length, 0)
})

test('deleteRecord in a Space removes the record, confirms it is gone and keeps its value in the log', async () => {
  const session = fakeSession({ records: { [key(MINE, 'k1')]: item() } })
  const d = deps(session)
  const result = await deleteRecord({ uri: `${MINE}/${ME}/${ITEM}/k1` }, d)
  assert.equal(result.deleted, true)
  assert.equal(result.verified, true)
  assert.equal(session.db.has(key(MINE, 'k1')), false)
  assert.deepEqual(d.journal[0].prev.value, item())
})

test('deleteRecord in a Space needs the delete permission', async () => {
  const session = fakeSession({ scope: `atproto ${grant(MINE, `collection=${ITEM}&action=read_self&action=create`)}`, records: { [key(MINE, 'k1')]: item() } })
  await assert.rejects(deleteRecord({ uri: `${MINE}/${ME}/${ITEM}/k1` }, deps(session)), { code: 'ScopeMissing' })
})

test('undoEntry reverses a create, an update and a delete in a Space', async () => {
  const session = fakeSession()
  const d = deps(session)
  const made = await createRecord({ collection: ITEM, rkey: 'k1', record: item('coffee'), space: MINE }, d)
  await updateRecord({ uri: made.uri, record: item('coffee beans') }, d)
  const undone = await undoEntry({ entry: { id: 'j2', ...d.journal[1] } }, d)
  assert.equal(undone.undid, 'j2')
  assert.equal(session.db.get(key(MINE, 'k1')).text, 'coffee')

  await deleteRecord({ uri: made.uri }, d)
  await undoEntry({ entry: { id: 'j4', ...d.journal[3] } }, d)
  assert.equal(session.db.get(key(MINE, 'k1')).text, 'coffee')

  await updateRecord({ uri: made.uri, record: item('tea') }, d)
  await undoEntry({ entry: { id: 'j1', ...d.journal[0] } }, d).then(
    () => assert.fail('the record changed after the create, so its undo must refuse'),
    (err) => assert.equal(err.code, 'ChangedSince'),
  )
})

test('undoEntry of a public write still needs the public acknowledgement', async () => {
  const session = fakeSession({ scope: `atproto repo:${ITEM}` })
  const entry = { id: 'j9', op: 'create', as: ME, uri: `at://${ME}/${ITEM}/k1`, cid: 'cid-x', prev: null }
  await assert.rejects(undoEntry({ entry }, deps(session)), { code: 'PublicNotAcknowledged' })
})

// --- a Space that anyone may read is not private ---

const OPEN = { open: true, whoCanRead: 'Anyone: this Space is open for any account to read.' }

test('a write into a Space anyone may read is refused until the person knows it is not private', async () => {
  const session = fakeSession()
  const d = deps(session, { spaceAccess: async () => OPEN })
  await assert.rejects(createRecord({ collection: ITEM, record: item(), space: MINE }, d), (err) => {
    assert.equal(err.code, 'SpaceIsOpen')
    assert.match(err.message, /[Aa]nyone can read/)
    assert.match(err.hint, /--public/)
    return true
  })
  assert.equal(writes(session).length, 0)
})

test('with --public a record goes into an open Space, and the result says who can read it', async () => {
  const session = fakeSession()
  const d = deps(session, { spaceAccess: async () => OPEN })
  const result = await createRecord({ collection: ITEM, record: item(), space: MINE, ackPublic: true }, d)
  assert.equal(result.verified, true)
  assert.match(result.whoCanRead, /^Anyone/)
})

test('changing a record in an open Space needs --public too; deleting one does not', async () => {
  const session = fakeSession({ records: { [key(MINE, 'k1')]: item('old') } })
  const d = deps(session, { spaceAccess: async () => OPEN })
  const uri = `${MINE}/${ME}/${ITEM}/k1`
  await assert.rejects(updateRecord({ uri, record: item('new') }, d), { code: 'SpaceIsOpen' })
  assert.equal((await updateRecord({ uri, record: item('new'), ackPublic: true }, d)).verified, true)
  assert.equal((await deleteRecord({ uri }, d)).deleted, true)
})

test('--public with a Space that is known to be closed is still a mistake', async () => {
  const session = fakeSession()
  for (const access of [{ open: false }]) {
    const d = deps(session, { spaceAccess: async () => access })
    await assert.rejects(createRecord({ collection: ITEM, record: item(), space: MINE, ackPublic: true }, d), (err) => {
      assert.equal(err.code, 'PublicOrSpace')
      assert.match(err.hint, /only .* anyone may read/)
      return true
    })
  }
  assert.equal(writes(session).length, 0)
})

test('a closed Space is written as before, with nothing said about the public', async () => {
  const session = fakeSession()
  const result = await createRecord({ collection: ITEM, record: item(), space: MINE }, deps(session, { spaceAccess: async () => ({ open: false }) }))
  assert.equal(result.verified, true)
  assert.equal(result.whoCanRead, undefined)
})

// --- a Space whose readers cannot be seen is not known to be private ---

const UNSEEN = { open: 'unknown', why: 'no-read-permission' }
const theirs = () => fakeSession({ scope: FULL(THEIRS) })

test('a write into a Space whose readers cannot be seen is refused, and says how to find out', async () => {
  const session = theirs()
  const d = deps(session, { spaceAccess: async () => UNSEEN })
  await assert.rejects(createRecord({ collection: ITEM, record: item(), space: THEIRS }, d), (err) => {
    assert.equal(err.code, 'SpaceVisibilityUnknown')
    assert.match(err.message, /cannot see who may read/)
    assert.match(err.hint, /atagent login .* --space .* --read/)
    assert.match(err.hint, /--public/)
    return true
  })
  assert.equal(writes(session).length, 0)
})

test('with --public a record goes into such a Space, and the result says its readers are unknown', async () => {
  const session = theirs()
  const d = deps(session, { spaceAccess: async () => UNSEEN })
  const result = await createRecord({ collection: ITEM, record: item(), space: THEIRS, ackPublic: true }, d)
  assert.equal(result.verified, true)
  assert.match(result.whoCanRead, /^Unknown/)
})

test('changing a record there is refused the same way; deleting one is not', async () => {
  const session = fakeSession({ scope: FULL(THEIRS), records: { [key(THEIRS, 'k1')]: item('old') } })
  const d = deps(session, { spaceAccess: async () => UNSEEN })
  const uri = `${THEIRS}/${ME}/${ITEM}/k1`
  await assert.rejects(updateRecord({ uri, record: item('new') }, d), { code: 'SpaceVisibilityUnknown' })
  assert.equal((await updateRecord({ uri, record: item('new'), ackPublic: true }, d)).verified, true)
  assert.equal((await deleteRecord({ uri }, d)).deleted, true)
})

test('each reason a Space cannot be seen into gets its own advice', async () => {
  const session = theirs()
  const hintFor = async (access) => {
    let hint
    await assert.rejects(createRecord({ collection: ITEM, record: item(), space: THEIRS }, deps(session, { spaceAccess: async () => access })), (err) => {
      assert.equal(err.code, 'SpaceVisibilityUnknown')
      hint = err.hint
      return true
    })
    return hint
  }
  assert.match(await hintFor({ open: 'unknown', why: 'not-published' }), /owner/)
  assert.doesNotMatch(await hintFor({ open: 'unknown', why: 'not-published' }), /atagent login/)
  assert.match(await hintFor({ open: 'unknown', why: 'unreachable', detail: 'fetch failed' }), /[Tt]ry again/)
  assert.equal(writes(session).length, 0)
})

test('with no way to ask who can read a Space, a write is refused, not assumed private', async () => {
  const session = theirs()
  const d = deps(session, { spaceAccess: undefined })
  await assert.rejects(createRecord({ collection: ITEM, record: item(), space: THEIRS }, d), { code: 'SpaceVisibilityUnknown' })
  assert.equal(writes(session).length, 0)
})
