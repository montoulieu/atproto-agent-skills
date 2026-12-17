import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../src/main.mjs'
import { XrpcError, xrpcUrl } from '../src/xrpc.mjs'
import { fakeNet, didDoc, getRecordUrl, xrpcError } from './helpers.mjs'
import { openStore } from '../src/store.mjs'
import { appendEntry } from '../src/journal.mjs'
import { AtagentError } from '../src/errors.mjs'
import { blobCid } from './carfile.mjs'
import { cidString } from '../src/car.mjs'

const ALICE = 'did:plc:alice111'
const PDS = 'https://pds.test'
const NOTE = 'test.example.note'

const noteSchema = {
  lexicon: 1,
  id: NOTE,
  defs: {
    main: {
      type: 'record',
      key: 'tid',
      record: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
    },
  },
}

function world(extraHttp = {}) {
  return fakeNet({
    txt: { '_atproto.alice.test': [`did=${ALICE}`], '_lexicon.example.test': [`did=${ALICE}`] },
    http: {
      [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, handle: 'alice.test', pds: PDS }),
      [getRecordUrl(PDS, ALICE, NOTE, 'n1')]: { uri: `at://${ALICE}/${NOTE}/n1`, cid: 'cid1', value: { $type: NOTE, text: 'hi' } },
      [getRecordUrl(PDS, ALICE, 'com.atproto.lexicon.schema', NOTE)]: {
        uri: 'x',
        cid: 'y',
        value: { $type: 'com.atproto.lexicon.schema', ...noteSchema },
      },
      [xrpcUrl(PDS, 'com.atproto.repo.describeRepo', { repo: ALICE })]: { did: ALICE, handle: 'alice.test', collections: [NOTE] },
      [xrpcUrl(PDS, 'com.atproto.repo.listRecords', { repo: ALICE, collection: NOTE, limit: 2 })]: {
        records: [{ uri: `at://${ALICE}/${NOTE}/n1`, cid: 'cid1', value: { $type: NOTE, text: 'hi' } }],
        cursor: 'next',
      },
      ...extraHttp,
    },
  })
}

// Runs the tool the way the binary does, with a stand-in network and a
// throwaway state directory. Returns what it printed and its exit code.
async function atagent(args, { net = world(), session, home, now = '2026-12-16T10:01:00.000Z' } = {}) {
  const out = []
  const err = []
  const dir = home ?? join(await mkdtemp(join(tmpdir(), 'atagent-main-')), 'state')
  const code = await run(args, {
    now: () => new Date(now),
    env: { ATAGENT_HOME: dir },
    net,
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    openSession: session ? async () => session : undefined,
  })
  const stdout = out.join('')
  const stderr = err.join('')
  const parse = (text) => {
    try {
      return JSON.parse(text)
    } catch {
      return undefined
    }
  }
  return { code, stdout, stderr, json: parse(stdout), error: parse(stderr.split('\n').filter((l) => l.startsWith('{')).join('')), home: dir }
}

function fakeSession({ scope = `atproto repo:${NOTE}` } = {}) {
  const db = new Map()
  const calls = []
  return {
    did: ALICE,
    handle: 'alice.test',
    scope,
    db,
    calls,
    uploads: [],
    async upload(nsid, bytes, mime) {
      calls.push({ kind: 'procedure', nsid, mime, size: bytes.length })
      this.uploads.push({ bytes, mime })
      return { blob: { $type: 'blob', ref: { $link: 'bafkreiexampleexampleexample' }, mimeType: mime, size: bytes.length } }
    },
    async call(kind, nsid, { params, body, headers } = {}) {
      calls.push({ kind, nsid, params, body, headers })
      if (nsid.startsWith('app.bsky.')) return { feed: [] }
      if (nsid === 'com.atproto.repo.getRecord') {
        const value = db.get(params.rkey)
        if (!value) throw new XrpcError({ status: 400, error: 'RecordNotFound', nsid })
        return { uri: `at://${ALICE}/${NOTE}/${params.rkey}`, cid: `cid-${JSON.stringify(value).length}`, value }
      }
      if (nsid === 'com.atproto.repo.createRecord') {
        db.set(body.rkey, body.record)
        return { uri: `at://${ALICE}/${NOTE}/${body.rkey}`, cid: `cid-${JSON.stringify(body.record).length}` }
      }
      if (nsid === 'com.atproto.repo.deleteRecord') {
        db.delete(body.rkey)
        return {}
      }
      if (nsid === 'app.example.ping') return { pong: true, kind, body }
      throw new Error(`unexpected ${nsid}`)
    },
  }
}

async function recordFile(record) {
  const path = join(await mkdtemp(join(tmpdir(), 'atagent-rec-')), 'record.json')
  await writeFile(path, JSON.stringify(record))
  return path
}

test('whois prints the identity as JSON', async () => {
  const { code, json } = await atagent(['whois', 'alice.test'])
  assert.equal(code, 0)
  assert.deepEqual(json, {
    did: ALICE,
    handle: 'alice.test',
    handleVerified: true,
    pds: PDS,
    agentOf: [],
    active: 'unknown',
    services: [{ service: `${ALICE}#atproto_pds`, type: 'AtprotoPersonalDataServer', endpoint: PDS }],
  })
})

test('agent reports whether the account is a confirmed agent', async () => {
  const { json } = await atagent(['agent', ALICE])
  assert.equal(json.isAgent, false)
})

test('get reads a record, resolving a handle in the URI', async () => {
  const { json, stderr } = await atagent(['get', `at://alice.test/${NOTE}/n1`])
  assert.equal(json.value.text, 'hi')
  // The fake account publishes no signing key, so nothing was checked.
  assert.equal(json.verified, false)
  assert.match(stderr, /^note: .*not checked/m)
})

test('describe lists the collections in a repository', async () => {
  const { json } = await atagent(['describe', 'alice.test'])
  assert.deepEqual(json.collections, [NOTE])
})

test('ls lists records and passes the limit through', async () => {
  const { json } = await atagent(['ls', 'alice.test', NOTE, '--limit', '2'])
  assert.equal(json.records.length, 1)
  assert.equal(json.cursor, 'next')
})

test('lex prints the schema found on the network', async () => {
  const { json } = await atagent(['lex', NOTE])
  assert.equal(json.schema.id, NOTE)
  assert.equal(json.publisher, ALICE)
})

test('validate accepts a good record and exits 0', async () => {
  const { code, json } = await atagent(['validate', NOTE, await recordFile({ text: 'ok' })])
  assert.equal(code, 0)
  assert.equal(json.valid, true)
})

test('validate rejects a bad record and exits 1', async () => {
  const { code, json } = await atagent(['validate', NOTE, await recordFile({ nope: 1 })])
  assert.equal(code, 1)
  assert.equal(json.valid, false)
})

test('validate checks createdAt against the clock and honours --as-dated', async () => {
  const datedSchema = {
    lexicon: 1,
    id: NOTE,
    defs: {
      main: {
        type: 'record',
        key: 'tid',
        record: {
          type: 'object',
          required: ['text', 'createdAt'],
          properties: { text: { type: 'string' }, createdAt: { type: 'string', format: 'datetime' } },
        },
      },
    },
  }
  const net = world({
    [getRecordUrl(PDS, ALICE, 'com.atproto.lexicon.schema', NOTE)]: {
      uri: 'x',
      cid: 'y',
      value: { $type: 'com.atproto.lexicon.schema', ...datedSchema },
    },
  })
  const stale = await recordFile({ text: 'old', createdAt: '2020-01-01T00:00:00Z' })
  const bad = await atagent(['validate', NOTE, stale], { net })
  assert.equal(bad.code, 1)
  assert.equal(bad.json.valid, false)
  assert.match(bad.json.error, /createdAt/)
  assert.match(bad.json.hint, /--as-dated/)

  const ok = await atagent(['validate', NOTE, stale, '--as-dated'], { net })
  assert.equal(ok.code, 0, ok.stderr)
  assert.equal(ok.json.valid, true)
})

test('scope builds the smallest scope string for the collections named', async () => {
  const { stdout } = await atagent(['scope', '--create', 'buzz.bookhive.book', '--write', NOTE])
  assert.equal(stdout.trim(), `atproto repo:buzz.bookhive.book?action=create repo:${NOTE}`)
})

test('scope --scope adds atproto when omitted', async () => {
  const { code, stdout } = await atagent(['scope', '--scope', 'space:*?action=read', '--broad'])
  assert.equal(code, 0)
  assert.equal(stdout.trim(), 'atproto space:*?action=read')
})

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

test('log --since keeps only recent writes', async () => {
  const session = fakeSession()
  const made = await atagent(['create', NOTE, await recordFile({ text: 'x' }), '--public'], { session })
  assert.equal((await atagent(['log', '--since', '1h'], { home: made.home })).json.length, 1)
  assert.equal((await atagent(['log', '--since', '2999-01-01T00:00:00Z'], { home: made.home })).json.length, 0)
})

test('call query goes to the named host without signing in', async () => {
  const net = world({ [xrpcUrl('https://api.test', 'app.example.getThing', { id: '7' })]: { thing: 7 } })
  const { json } = await atagent(['call', 'query', 'app.example.getThing', 'id=7', '--host', 'https://api.test'], { net })
  assert.deepEqual(json, { thing: 7 })
})

test('call refuses to write records behind the guarded commands', async () => {
  const { code, error } = await atagent(
    ['call', 'procedure', 'com.atproto.repo.createRecord', 'repo=x', '--confirm'],
    { session: fakeSession() },
  )
  assert.equal(code, 1)
  assert.equal(error.error, 'UseGuardedWrite')
})

test('call procedure needs --confirm, sends typed fields, and is logged', async () => {
  const session = fakeSession()
  const refused = await atagent(['call', 'procedure', 'app.example.ping', 'n:=3'], { session })
  assert.equal(refused.error.error, 'ConfirmNeeded')
  const done = await atagent(['call', 'procedure', 'app.example.ping', 'n:=3', 'name=x', '--confirm'], { session })
  assert.deepEqual(done.json.body, { n: 3, name: 'x' })
  const log = await atagent(['log'], { home: done.home })
  assert.equal(log.json[0].op, 'call')
  assert.equal(log.json[0].nsid, 'app.example.ping')
})

test('an unknown command is a usage error', async () => {
  const { code, stderr } = await atagent(['frobnicate'])
  assert.equal(code, 2)
  assert.match(stderr, /Unknown command/)
})

test('no arguments prints help', async () => {
  const { code, stdout } = await atagent([])
  assert.equal(code, 0)
  assert.match(stdout, /atagent whois/)
})

test('a DID with no document fails with the code DidNotFound', async () => {
  const r = await atagent(['whois', 'did:plc:nobody999'])
  assert.equal(r.code, 1)
  assert.equal(r.error.error, 'DidNotFound')
})

test('a handle that does not resolve fails with the code HandleNotFound', async () => {
  const r = await atagent(['whois', 'nobody.test'])
  assert.equal(r.code, 1)
  assert.equal(r.error.error, 'HandleNotFound')
})

test('a record type with no published Lexicon fails with the code LexiconNotFound and says how to go on', async () => {
  const r = await atagent(['lex', 'org.unpublished.thing'])
  assert.equal(r.code, 1)
  assert.equal(r.error.error, 'LexiconNotFound')
  assert.match(r.error.hint, /--schema/)
})

test('something that is neither a handle nor a DID fails with the code InvalidIdentifier', async () => {
  const r = await atagent(['whois', 'not a handle'])
  assert.equal(r.code, 1)
  assert.equal(r.error.error, 'InvalidIdentifier')
})

test('a malformed record address fails with the code InvalidUri', async () => {
  const r = await atagent(['get', 'https://example.com/x'])
  assert.equal(r.code, 1)
  assert.equal(r.error.error, 'InvalidUri')
})

test('with no verified handle, the notice of who is acting leads with the DID', async () => {
  const session = { ...fakeSession(), handle: null }
  const r = await atagent(['create', NOTE, await recordFile({ text: 'hi' }), '--public'], { session })
  assert.equal(r.code, 0)
  assert.match(r.stderr, /acting as did:plc:alice111 \(no verified handle\)/)
})

test('help for one command explains that command and not the others', async () => {
  const r = await atagent(['help', 'create'])
  assert.equal(r.code, 0)
  assert.match(r.stdout, /atagent create <collection> <file\|->/)
  assert.match(r.stdout, /--dry-run/)
  assert.match(r.stdout, /alreadyPresent/)
  assert.doesNotMatch(r.stdout, /atagent whois/)
})

test('--help after a command gives the same help as "help <command>"', async () => {
  const a = await atagent(['help', 'login'])
  const b = await atagent(['login', '--help'])
  assert.equal(b.code, 0)
  assert.equal(a.stdout, b.stdout)
  assert.match(a.stdout, /two weeks/)
})

test('help for db lists the tables and their columns', async () => {
  const r = await atagent(['help', 'db'])
  assert.match(r.stdout, /records\s+uri, did, collection, rkey, cid, value/)
  assert.match(r.stdout, /->>/)
})

test('every command in the general help has help of its own', async () => {
  const general = (await atagent(['help'])).stdout
  const names = [...new Set([...general.matchAll(/^  atagent ([a-z]+)/gm)].map((m) => m[1]))]
  assert.ok(names.length >= 17, `found only ${names.length} commands`)
  for (const name of names) {
    const r = await atagent(['help', name])
    assert.equal(r.code, 0, name)
    assert.notEqual(r.stdout, general, `${name} has no help of its own`)
  }
})

test('help for an unknown command says so and exits 2', async () => {
  const r = await atagent(['help', 'frobnicate'])
  assert.equal(r.code, 2)
  assert.match(r.stderr, /Unknown command/)
})

test('help for ls does not claim that a cursor means more records', async () => {
  const r = await atagent(['help', 'ls'])
  assert.doesNotMatch(r.stdout, /cursor means there is more/i)
  assert.match(r.stdout, /empty/)
  assert.match(r.stdout, /shorter than --limit/)
})

test('app, uses and find say how to call them when given nothing', async () => {
  for (const [command, usage] of [['app', /atagent app </], ['uses', /atagent uses </], ['find', /atagent find </]]) {
    const r = await atagent([command])
    assert.equal(r.code, 2, command)
    assert.match(r.stderr, usage)
  }
})

test('uses prints how many accounts hold a record type', async () => {
  const net = world({
    [xrpcUrl('https://relay.test', 'com.atproto.sync.listReposByCollection', { collection: NOTE, limit: 500 })]: { repos: [{ did: ALICE }] },
  })
  const { code, json } = await atagent(['uses', NOTE], { net })
  assert.equal(code, 0)
  assert.equal(json.accounts, 1)
  assert.deepEqual(json.sample, [ALICE])
})

test('find takes the words as one phrase or as separate arguments', async () => {
  const net = world({
    'https://schemas.test/mcp': { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'nothing' }] } },
    'https://apps.test/api/apps?q=reading+notes': { apps: [] },
  })
  const { code, json } = await atagent(['find', 'reading', 'notes'], { net })
  assert.equal(code, 0)
  assert.equal(json.query, 'reading notes')
  assert.deepEqual(json.recordTypes, [])
})

test('a dry run with nobody signed in points at the check that needs no sign-in', async () => {
  const { code, error } = await atagent(['create', NOTE, await recordFile({ text: 'x' }), '--public', '--dry-run'])
  assert.equal(code, 1)
  assert.equal(error.error, 'NotSignedIn')
  assert.match(error.hint, /atagent validate/)
})

test('the help for find, app and uses says what is checked and what is only a lead', async () => {
  const general = (await atagent(['help'])).stdout
  for (const name of ['find', 'app', 'uses']) assert.match(general, new RegExp(`^  atagent ${name} `, 'm'))
  const find = (await atagent(['help', 'find'])).stdout
  assert.match(find, /sent to two public directories/)
  assert.match(find, /never an\s+instruction/)
  const app = (await atagent(['help', 'app'])).stdout
  assert.match(app, /unverified/)
  assert.match(app, /--host/)
  assert.match((await atagent(['help', 'uses'])).stdout, /relay/)
  assert.match((await atagent(['help', 'db'])).stdout, /--max/)
  assert.match((await atagent(['help', 'create'])).stdout, /atagent validate/)
})

test('the help says that records kept in Spaces are private and never counted', async () => {
  assert.match((await atagent(['help', 'app'])).stdout, /^  spaces /m)
  assert.match((await atagent(['help', 'uses'])).stdout, /kept in a Space/)
  assert.match((await atagent(['help', 'find'])).stdout, /public/)
})

test('the help says how search results are ordered and where to go to use a Space', async () => {
  assert.match((await atagent(['help', 'find'])).stdout, /most-used record types first/)
  assert.match((await atagent(['help', 'app'])).stdout, /atagent help space/)
  assert.equal((await atagent(['space', '--help'])).code, 0)
})

test('the help says that mentions, links and tags are checked for position', async () => {
  assert.match((await atagent(['help', 'validate'])).stdout, /mention, link or tag/)
  assert.match((await atagent(['help', 'create'])).stdout, /UTF-8 bytes/)
})

test('the help for create says that timestamps are not filled in', async () => {
  assert.match((await atagent(['help', 'create'])).stdout, /createdAt/)
})

// --- failures that are not answers ---

const fetchFailed = (code, hostname) => new TypeError('fetch failed', { cause: Object.assign(new Error(`getaddrinfo ${code} ${hostname}`), { code, hostname }) })

test('a server that cannot be reached is "could not find out", and the error names the host', async () => {
  const net = world()
  net.fetch = async () => {
    throw fetchFailed('ENOTFOUND', 'plc.test')
  }
  const res = await atagent(['whois', ALICE], { net })
  assert.equal(res.code, 1)
  const error = JSON.parse(res.stderr)
  assert.equal(error.error, 'ServerUnreachable')
  assert.match(error.message, /plc\.test/)
  assert.match(error.message, /ENOTFOUND/)
  assert.match(error.hint, /not an answer/)
})

test('a server that does not answer in time is reported the same way', async () => {
  const net = world()
  net.fetch = async () => {
    throw Object.assign(new DOMException('The operation was aborted due to timeout', 'TimeoutError'), { host: 'plc.test' })
  }
  const error = JSON.parse((await atagent(['whois', ALICE], { net })).stderr)
  assert.equal(error.error, 'ServerUnreachable')
  assert.match(error.message, /plc\.test/)
  assert.match(error.message, /in time/)
})

test('a fault inside the tool is not passed off as a connection failure', async () => {
  const net = world()
  net.fetch = async () => {
    throw new TypeError("Cannot read properties of undefined (reading 'x')")
  }
  const error = JSON.parse((await atagent(['whois', ALICE], { net })).stderr)
  assert.equal(error.error, 'TypeError')
})

test('a record file that is not there says so, and says what to give instead', async () => {
  const res = await atagent(['validate', NOTE, '/no/such/file.json'])
  assert.equal(res.code, 1)
  const error = JSON.parse(res.stderr)
  assert.equal(error.error, 'FileNotFound')
  assert.match(error.message, /\/no\/such\/file\.json/)
  assert.match(error.hint, /"-"/)
})

test('atagent help errors prints the list of error codes', async () => {
  const res = await atagent(['help', 'errors'])
  assert.equal(res.code, 0)
  assert.match(res.stdout, /ScopeMissing/)
  assert.match(res.stdout, /ServerUnreachable/)
})

// --- raw calls that would go around the tool's own rules ---

test('call refuses every method that writes records, whichever way it is asked', async () => {
  for (const nsid of ['com.atproto.repo.applyWrites', 'com.atproto.repo.importRepo', 'com.atproto.space.putRecord', 'com.atproto.space.clearRecords']) {
    const { error } = await atagent(['call', 'procedure', nsid, '--confirm'], { session: fakeSession() })
    assert.equal(error.error, 'UseGuardedWrite', nsid)
  }
  const clear = await atagent(['call', 'procedure', 'com.atproto.space.clearRecords', '--confirm'], { session: fakeSession() })
  assert.match(clear.error.hint, /--mine/)
})

test('call refuses to manage a Space, and points at the commands that confirm and log', async () => {
  for (const nsid of ['com.atproto.space.createSpace', 'com.atproto.space.updateSpace', 'com.atproto.space.deleteSpace', 'com.atproto.memberspace.putMembers', 'com.atproto.memberspace.removeMembers']) {
    const { error } = await atagent(['call', 'procedure', nsid, '--confirm'], { session: fakeSession() })
    assert.equal(error.error, 'UseSpaceCommand', nsid)
    assert.match(error.hint, /atagent space/)
  }
})

test('call refuses a method that would print a credential, as a query or a procedure', async () => {
  const session = fakeSession()
  for (const [kind, nsid] of [
    ['query', 'com.atproto.server.getServiceAuth'],
    ['procedure', 'com.atproto.server.createSession'],
    ['procedure', 'com.atproto.server.createAppPassword'],
    ['query', 'com.atproto.space.getDelegationToken'],
    ['procedure', 'com.atproto.identity.signPlcOperation'],
  ]) {
    const { error } = await atagent(['call', kind, nsid, '--confirm'], { session })
    assert.equal(error.error, 'SecretRefused', nsid)
  }
  const direct = await atagent(['call', 'procedure', 'com.atproto.server.createSession', 'identifier=a', 'password=b', '--host', 'https://pds.test', '--confirm'])
  assert.equal(direct.error.error, 'SecretRefused')
  assert.equal(session.calls?.length ?? 0, 0)
})

test("call refuses to change the account itself: its name, keys, sign-in or existence", async () => {
  for (const nsid of [
    'com.atproto.server.deactivateAccount',
    'com.atproto.server.deleteAccount',
    'com.atproto.server.requestAccountDelete',
    'com.atproto.server.updateEmail',
    'com.atproto.identity.updateHandle',
    'com.atproto.identity.submitPlcOperation',
    'com.atproto.admin.updateAccountHandle',
  ]) {
    const { error } = await atagent(['call', 'procedure', nsid, '--confirm'], { session: fakeSession() })
    assert.equal(error.error, 'AccountLevel', nsid)
    assert.match(error.hint, /themselves/)
  }
})

test('call still makes an ordinary raw call', async () => {
  const session = fakeSession()
  const res = await atagent(['call', 'procedure', 'app.example.ping', 'n:=3', '--confirm'], { session })
  assert.equal(res.code, 0, res.stderr)
})

// --- permissions for calling an app's own API ---

const APPVIEW = 'did:web:api.bsky.app#bsky_appview'
const TIMELINE_SCOPE = 'atproto rpc:app.bsky.feed.getTimeline?aud=did:web:api.bsky.app%23bsky_appview'

test('scope builds the permission for calling one method on one service', async () => {
  const one = await atagent(['scope', '--rpc', 'app.bsky.feed.getTimeline', '--aud', APPVIEW])
  assert.equal(one.stdout.trim(), TIMELINE_SCOPE)
  const mixed = await atagent(['scope', '--create', 'app.bsky.feed.post', '--rpc', 'app.bsky.feed.getTimeline', '--aud', APPVIEW, '--blob', 'image/*'])
  assert.equal(mixed.stdout.trim(), `atproto repo:app.bsky.feed.post?action=create rpc:app.bsky.feed.getTimeline?aud=did:web:api.bsky.app%23bsky_appview blob:image/*`)
  assert.equal((await atagent(['scope', '--rpc', 'app.bsky.feed.getTimeline'])).code, 2)
})

test('scope and login check a permission string typed by hand', async () => {
  const unknown = await atagent(['scope', '--scope', 'atproto banana:everything'])
  assert.equal(unknown.error.error, 'InvalidScope')
  const wide = await atagent(['scope', '--scope', 'atproto transition:generic'])
  assert.equal(wide.error.error, 'BroadScope')
  const agreed = await atagent(['scope', '--scope', 'atproto transition:generic', '--broad'])
  assert.equal(agreed.stdout.trim(), 'atproto transition:generic')
  const login = await atagent(['login', 'alice.test', '--scope', 'atproto identity:*', '--no-open'])
  assert.equal(login.error.error, 'AccountLevel')
})

test('a proxied call is checked against the sign-in before anything is sent', async () => {
  const session = fakeSession({ scope: 'atproto repo:buzz.bookhive.book' })
  const refused = await atagent(['call', 'query', 'app.bsky.feed.getTimeline', '--proxy', APPVIEW], { session })
  assert.equal(refused.error.error, 'ScopeMissing')
  assert.ok(refused.error.hint.includes('rpc:app.bsky.feed.getTimeline?aud=did:web:api.bsky.app%23bsky_appview'), refused.error.hint)
  assert.equal(session.calls.length, 0)

  const allowed = fakeSession({ scope: TIMELINE_SCOPE })
  const ok = await atagent(['call', 'query', 'app.bsky.feed.getTimeline', 'limit:=5', '--proxy', APPVIEW], { session: allowed })
  assert.equal(ok.code, 0, ok.stderr)
  assert.equal(allowed.calls[0].headers['atproto-proxy'], APPVIEW)
})

test('--proxy has to name a service, not just an account', async () => {
  const res = await atagent(['call', 'query', 'app.bsky.feed.getTimeline', '--proxy', 'did:web:api.bsky.app'], { session: fakeSession() })
  assert.equal(res.code, 2)
  assert.match(res.stderr, /did:web:example\.com#service_id|DID#ID/)
})

// --- nothing is silently ignored ---

test('the raw-call refusals do not depend on how the method name is capitalised', async () => {
  for (const [nsid, code] of [
    ['com.atproto.repo.createrecord', 'UseGuardedWrite'],
    ['COM.atproto.repo.applyWrites', 'UseGuardedWrite'],
    ['com.atproto.space.ClearRecords', 'UseGuardedWrite'],
    ['com.atproto.server.createsession', 'SecretRefused'],
    ['com.atproto.Space.deleteSpace', 'UseSpaceCommand'],
    ['com.atproto.identity.UpdateHandle', 'AccountLevel'],
  ]) {
    const session = fakeSession()
    const { error } = await atagent(['call', 'procedure', nsid, '--confirm'], { session })
    assert.equal(error?.error, code, nsid)
    assert.equal(session.calls.length, 0)
  }
})

test('--dry-run is refused where there is no dry run, and nothing is done', async () => {
  const session = fakeSession()
  for (const args of [
    ['call', 'procedure', 'app.example.ping', '--confirm', '--dry-run'],
    ['logout', '--dry-run'],
    ['login', 'alice.test', '--dry-run'],
    ['db', 'drop', 'books', '--confirm', '--dry-run'],
  ]) {
    const res = await atagent(args, { session })
    assert.equal(res.code, 2, args.join(' '))
    assert.match(res.stderr, /no dry run/)
  }
  assert.equal(session.calls.length, 0)
})

test('a word too many is an error, not something dropped', async () => {
  const session = fakeSession()
  const res = await atagent(['delete', `at://${ALICE}/${NOTE}/one`, `at://${ALICE}/${NOTE}/two`, '--public'], { session })
  assert.equal(res.code, 2)
  assert.match(res.stderr, /one .* at a time|takes at most/)
  assert.equal(session.calls.length, 0)
  assert.equal((await atagent(['status', 'extra'])).code, 2)
})

test('a command that takes no words says so, not "at most 0 words"', async () => {
  for (const [args, name] of [[['status', 'extra'], 'status'], [['log', 'extra'], 'log'], [['space', 'ls', 'extra'], 'space ls']]) {
    const res = await atagent(args)
    assert.equal(res.code, 2, args.join(' '))
    assert.doesNotMatch(res.stderr, /at most 0/, args.join(' '))
    assert.ok(res.stderr.includes(`"atagent ${name}" takes no words after its name`), res.stderr)
  }
  assert.match((await atagent(['whois', 'a', 'b'])).stderr, /"atagent whois" takes at most 1 word after its name/)
  assert.match((await atagent(['space', 'show', 'a', 'b'])).stderr, /"atagent space show" takes at most 1 word after its name/)
})

test('--version is not obeyed in the middle of another command', async () => {
  const session = fakeSession()
  const res = await atagent(['delete', `at://${ALICE}/${NOTE}/one`, '--public', '--version'], { session })
  assert.equal(res.code, 2)
  assert.equal(session.calls.length, 0)
  assert.equal((await atagent(['--version'])).code, 0)
})

test('put and delete refuse --space, because the address already says where', async () => {
  const session = fakeSession()
  const path = await recordFile({ text: 'x' })
  const space = `at:space/${ALICE}/com.example.lists.list/groceries`
  for (const args of [['put', `at://${ALICE}/${NOTE}/one`, path, '--public', '--space', space], ['delete', `at://${ALICE}/${NOTE}/one`, '--public', '--space', space]]) {
    const res = await atagent(args, { session })
    assert.equal(res.code, 2, args[0])
    assert.match(res.stderr, /--space/)
  }
  assert.equal(session.calls.length, 0)
})

test('login refuses a timeout that is not a positive number', async () => {
  for (const value of ['0', 'soon', '-5']) {
    const res = await atagent(['login', 'alice.test', '--timeout', value, '--no-open'])
    assert.equal(res.code, 2, value)
  }
})

// --- a handle nobody confirmed, and settings that leave the real network ---

test('reading by a handle its account does not claim says so', async () => {
  const net = fakeNet({
    txt: { '_atproto.oneway.test': [`did=${ALICE}`] },
    http: {
      [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, handle: 'alice.test', pds: 'https://pds.test' }),
      [`https://pds.test/xrpc/com.atproto.repo.describeRepo?repo=${encodeURIComponent(ALICE)}`]: { did: ALICE, handle: 'alice.test', collections: [NOTE] },
    },
  })
  const res = await atagent(['describe', 'oneway.test'], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.match(res.stderr, /oneway\.test.*not confirmed/)
})

test('a run that is not on the real network says so', async () => {
  const out = []
  const err = []
  await run(['whois', 'did:plc:nobody'], { env: { ATAGENT_HOME: join(await mkdtemp(join(tmpdir(), 'atagent-ts-')), 's'), ATAGENT_PLC_URL: 'http://localhost:1' }, net: { ...fakeNet(), testSettings: ['ATAGENT_PLC_URL'] }, stdout: (s) => out.push(s), stderr: (s) => err.push(s) })
  assert.match(err.join(''), /test settings.*ATAGENT_PLC_URL/)
})

// --- raw calls leave a full trace ---

test('a raw call is logged with what was sent, also when it went to a named server', async () => {
  const session = fakeSession()
  const first = await atagent(['call', 'procedure', 'app.example.ping', 'n:=3', 'note=hi', '--confirm'], { session })
  assert.equal(first.code, 0, first.stderr)
  const net = fakeNet({ http: { 'https://svc.test/xrpc/app.example.poke': { ok: true } } })
  const second = await atagent(['call', 'procedure', 'app.example.poke', 'x=1', '--host', 'https://svc.test', '--confirm'], { net, home: first.home })
  assert.equal(second.code, 0, second.stderr)
  const log = (await atagent(['log'], { home: first.home })).json
  assert.equal(log.length, 2)
  assert.deepEqual(log[0].fields, { n: 3, note: 'hi' })
  assert.equal(log[1].nsid, 'app.example.poke')
  assert.equal(log[1].host, 'https://svc.test')
  assert.equal(log[1].as, null)
})

test('a raw call whose answer was lost is logged as unknown, not forgotten', async () => {
  const session = fakeSession()
  session.call = async () => {
    throw new TypeError('fetch failed')
  }
  const res = await atagent(['call', 'procedure', 'app.example.ping', '--confirm'], { session })
  assert.equal(res.error.error, 'OutcomeUnknown')
  const log = (await atagent(['log'], { home: res.home })).json
  assert.equal(log.length, 1)
  assert.equal(log[0].outcome, 'unknown')
})

test('put and delete take --if-cid', async () => {
  const session = fakeSession()
  session.db.set('one', { $type: NOTE, text: 'now' })
  const res = await atagent(['delete', `at://${ALICE}/${NOTE}/one`, '--public', '--if-cid', 'bafy-older'], { session })
  assert.equal(res.error.error, 'ChangedSince')
  assert.match(res.error.message, /is not at the version you gave \(bafy-older\)/)
  assert.equal(session.db.has('one'), true)
})

// --- servers that say no, and loops that do not stop ---

test('a rate limit says how long to wait and not to loop', async () => {
  const limited = new Response(JSON.stringify({ error: 'RateLimitExceeded', message: 'Rate Limit Exceeded' }), { status: 429, headers: { 'retry-after': '120' } })
  const net = world({ [xrpcUrl(PDS, 'com.atproto.repo.describeRepo', { repo: ALICE })]: limited })
  const res = await atagent(['describe', 'alice.test'], { net })
  assert.equal(res.error.error, 'RateLimitExceeded')
  assert.match(res.error.hint, /120 seconds|2 minutes/)
  assert.match(res.error.hint, /loop/)
})

test('an account that is not active is reported as that, not as a missing record', async () => {
  for (const [code, word] of [['RepoTakendown', /taken down/], ['RepoDeactivated', /deactivated/], ['RepoSuspended', /suspended/]]) {
    const net = world({ [xrpcUrl(PDS, 'com.atproto.repo.describeRepo', { repo: ALICE })]: xrpcError(code, 'Repo is not available') })
    const res = await atagent(['describe', 'alice.test'], { net })
    assert.equal(res.error.error, code)
    assert.match(res.error.hint, word)
  }
})

test('whois lists the services an account names and whether the account is active', async () => {
  const doc = didDoc({ did: ALICE, handle: 'alice.test', pds: PDS })
  doc.service.push({ id: '#bsky_appview', type: 'BskyAppView', serviceEndpoint: 'https://api.test' })
  const net = world({
    [`https://plc.test/${ALICE}`]: doc,
    [xrpcUrl(PDS, 'com.atproto.sync.getRepoStatus', { did: ALICE })]: { did: ALICE, active: false, status: 'deactivated' },
  })
  const res = await atagent(['whois', 'alice.test'], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.json.services, [
    { service: `${ALICE}#atproto_pds`, type: 'AtprotoPersonalDataServer', endpoint: PDS },
    { service: `${ALICE}#bsky_appview`, type: 'BskyAppView', endpoint: 'https://api.test' },
  ])
  assert.equal(res.json.active, false)
  assert.equal(res.json.status, 'deactivated')
})

test('whois says "unknown" when the server will not say whether the account is active', async () => {
  const res = await atagent(['whois', 'alice.test'])
  assert.equal(res.json.active, 'unknown')
})

test('a run of writes far longer than one job stops until the person says to go on', async () => {
  const session = fakeSession()
  const home = join(await mkdtemp(join(tmpdir(), 'atagent-budget-')), 'state')
  const store = await openStore(home)
  for (let i = 0; i < 100; i++) appendEntry(store, { op: 'create', as: ALICE, uri: `at://${ALICE}/${NOTE}/k${i}`, cid: 'c', prev: null })
  store.close()
  const path = await recordFile({ text: 'one more' })
  const stopped = await atagent(['create', NOTE, path, '--public'], { session, home })
  assert.equal(stopped.error.error, 'WriteBudget')
  assert.match(stopped.error.message, /100 /)
  assert.match(stopped.error.hint, /--bulk/)
  assert.equal(session.calls.filter((c) => c.kind === 'procedure').length, 0)
  const rehearsal = await atagent(['create', NOTE, path, '--public', '--dry-run'], { session, home })
  assert.equal(rehearsal.code, 0, rehearsal.stderr)
  const allowed = await atagent(['create', NOTE, path, '--public', '--bulk'], { session, home })
  assert.equal(allowed.code, 0, allowed.stderr)
})

// A state folder where `as` has made `made` changes in the ten minutes before
// the clock these tests run at.
async function spentBudget(as, made = 100) {
  const home = join(await mkdtemp(join(tmpdir(), 'atagent-budget-')), 'state')
  const store = await openStore(home)
  for (let i = 0; i < made; i++) appendEntry(store, { op: 'create', as, uri: `at://${ALICE}/${NOTE}/k${i}`, cid: 'c', prev: null }, new Date('2026-12-16T10:00:00.000Z'))
  store.close()
  return home
}

test('undo stops at the write budget and reverses nothing', async () => {
  const session = fakeSession()
  const home = await spentBudget(ALICE, 99)
  const made = await atagent(['create', NOTE, await recordFile({ text: 'x' }), '--public'], { session, home })
  assert.equal(made.code, 0, made.stderr)
  const sent = session.calls.filter((c) => c.kind === 'procedure').length
  const stopped = await atagent(['undo', made.json.logId, '--public'], { session, home })
  assert.equal(stopped.code, 1, stopped.stderr)
  assert.equal(stopped.error.error, 'WriteBudget')
  assert.match(stopped.error.hint, /--bulk/)
  assert.equal(session.calls.filter((c) => c.kind === 'procedure').length, sent)
  assert.equal(session.db.size, 1)
  const rehearsal = await atagent(['undo', made.json.logId, '--public', '--dry-run'], { session, home })
  assert.equal(rehearsal.code, 0, rehearsal.stderr)
  const allowed = await atagent(['undo', made.json.logId, '--public', '--bulk'], { session, home })
  assert.equal(allowed.code, 0, allowed.stderr)
  assert.equal(session.db.size, 0)
})

test('an undo counts toward the write budget', async () => {
  const session = fakeSession()
  const home = await spentBudget(ALICE, 98)
  const made = await atagent(['create', NOTE, await recordFile({ text: 'x' }), '--public'], { session, home })
  const undone = await atagent(['undo', made.json.logId, '--public'], { session, home })
  assert.equal(undone.code, 0, undone.stderr)
  const next = await atagent(['create', NOTE, await recordFile({ text: 'y' }), '--public'], { session, home })
  assert.equal(next.error.error, 'WriteBudget')
})

test('a raw call to a named server stops at the write budget too', async () => {
  const net = world({ 'https://svc.test/xrpc/app.example.ping': { pong: true } })
  const home = await spentBudget(null)
  const args = ['call', 'procedure', 'app.example.ping', '--host', 'https://svc.test', '--confirm']
  const stopped = await atagent(args, { net, home })
  assert.equal(stopped.code, 1, stopped.stderr)
  assert.equal(stopped.error.error, 'WriteBudget')
  assert.match(stopped.error.message, /--host/)
  assert.equal(net.requests.filter((r) => r.url.startsWith('https://svc.test')).length, 0)
  const allowed = await atagent([...args, '--bulk'], { net, home })
  assert.equal(allowed.code, 0, allowed.stderr)
})

// --- what the log keeps, and for how long ---

// The tests run at 2026-12-16T10:01Z: a day before that is inside the 14-day
// undo window, a month before is outside it.
const SPACE_URI = `at:space/did:plc:owner/com.example.lists.list/groceries/${ALICE}/com.example.lists.item/3kaaa`
async function logWith(entries) {
  const home = join(await mkdtemp(join(tmpdir(), 'atagent-log-')), 'state')
  const store = await openStore(home)
  const made = entries.map(([entry, at]) => appendEntry(store, entry, new Date(at)))
  store.close()
  return { home, ids: made.map((e) => e.id) }
}
const update = (uri, text) => ({ op: 'update', as: ALICE, uri, cid: 'cid-new', prev: { cid: 'cid-old', value: { $type: NOTE, text } } })

test('log shows the old value of a record in a Space only when asked, and public ones as they are', async () => {
  const publicUri = `at://${ALICE}/${NOTE}/n1`
  const { home } = await logWith([
    [update(SPACE_URI, 'oat milk'), '2026-12-15T10:00:00Z'],
    [update(publicUri, 'hello'), '2026-12-15T10:00:00Z'],
  ])
  const shown = await atagent(['log'], { home })
  assert.equal(shown.code, 0, shown.stderr)
  assert.deepEqual(shown.json[0].prev, { cid: 'cid-old', value: '(private: atagent log --values)' })
  assert.equal(shown.json[0].cid, 'cid-new')
  assert.doesNotMatch(shown.stdout, /oat milk/)
  assert.deepEqual(shown.json[1].prev.value, { $type: NOTE, text: 'hello' })

  const full = await atagent(['log', '--values'], { home })
  assert.deepEqual(full.json[0].prev.value, { $type: NOTE, text: 'oat milk' })
})

test('undo of a write whose old value is past the 14 days fails with UndoExpired and sends nothing', async () => {
  const session = fakeSession()
  const uri = `at://${ALICE}/${NOTE}/n1`
  const { home, ids } = await logWith([[update(uri, 'from last month'), '2026-11-01T10:00:00Z']])
  const res = await atagent(['undo', ids[0], '--public'], { session, home })
  assert.equal(res.code, 1)
  assert.equal(res.error.error, 'UndoExpired')
  assert.match(res.error.message, /14 days/)
  assert.ok(res.error.hint.includes(`atagent get ${uri}`), res.error.hint)
  assert.equal(session.calls.length, 0)
  const log = await atagent(['log'], { home })
  assert.deepEqual(log.json[0].prev, { cid: 'cid-old', value: null, dropped: 'expired' })
})

test('log forget drops one entry’s old value after --confirm; the entry stays and can no longer be undone', async () => {
  const uri = `at://${ALICE}/${NOTE}/n1`
  const { home, ids } = await logWith([[update(uri, 'keep me out of here'), '2026-12-15T10:00:00Z']])
  const asked = await atagent(['log', 'forget', ids[0]], { home })
  assert.equal(asked.code, 1)
  assert.equal(asked.error.error, 'ConfirmNeeded')
  assert.match(asked.error.message, /undo/)
  assert.equal((await atagent(['log', '--values'], { home })).json[0].prev.value.text, 'keep me out of here')

  const done = await atagent(['log', 'forget', ids[0], '--confirm'], { home })
  assert.equal(done.code, 0, done.stderr)
  assert.equal(done.json.dropped, 1)
  assert.deepEqual(done.json.ids, ids)
  const log = await atagent(['log', '--values'], { home })
  assert.equal(log.json.length, 1)
  assert.equal(log.json[0].uri, uri)
  assert.deepEqual(log.json[0].prev, { cid: 'cid-old', value: null, dropped: 'forgotten' })

  const undo = await atagent(['undo', ids[0], '--public'], { session: fakeSession(), home })
  assert.equal(undo.error.error, 'UndoExpired')
  assert.match(undo.error.message, /log forget/)
})

test('log forget --older-than drops the old values of every write before then', async () => {
  const { home, ids } = await logWith([
    [update(`at://${ALICE}/${NOTE}/a`, 'eleven days ago'), '2026-12-05T10:00:00Z'],
    [update(SPACE_URI, 'ten days ago'), '2026-12-06T10:00:00Z'],
    [update(`at://${ALICE}/${NOTE}/c`, 'yesterday'), '2026-12-15T10:00:00Z'],
  ])
  const done = await atagent(['log', 'forget', '--older-than', '7d', '--confirm'], { home })
  assert.equal(done.code, 0, done.stderr)
  assert.deepEqual(done.json.ids, ids.slice(0, 2))
  const values = (await atagent(['log', '--values'], { home })).json.map((e) => e.prev.value?.text ?? null)
  assert.deepEqual(values, [null, null, 'yesterday'])
})

test('log forget with nothing to drop says so and changes nothing', async () => {
  const { home, ids } = await logWith([[{ op: 'create', as: ALICE, uri: `at://${ALICE}/${NOTE}/a`, cid: 'c1', prev: null }, '2026-12-15T10:00:00Z']])
  const res = await atagent(['log', 'forget', ids[0]], { home })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(res.json.dropped, 0)
})

test('log forget is called with a log id or --older-than, and refuses anything else', async () => {
  const { home, ids } = await logWith([[update(`at://${ALICE}/${NOTE}/a`, 'x'), '2026-12-15T10:00:00Z']])
  for (const args of [
    ['log', 'forget', '--confirm'],
    ['log', 'forget', ids[0], '--older-than', '7d', '--confirm'],
    ['log', 'forget', '--older-than', 'last week', '--confirm'],
    ['log', 'forget', ids[0], 'extra', '--confirm'],
    ['log', 'forget', ids[0], '--since', '1d', '--confirm'],
    ['log', 'forget', ids[0], '--values', '--confirm'],
    ['log', '--older-than', '7d'],
    ['log', 'something'],
  ]) {
    const res = await atagent(args, { home })
    assert.equal(res.code, 2, args.join(' '))
  }
  const missing = await atagent(['log', 'forget', 'no-such-id', '--confirm'], { home })
  assert.equal(missing.error.error, 'NoSuchLogEntry')
  assert.equal((await atagent(['log', '--values'], { home })).json[0].prev.value.text, 'x')
})

test('a raw call that answers with something other than JSON says what came back', async () => {
  const session = fakeSession()
  session.call = async () => ({ notJson: true, contentType: 'image/png', bytes: 2048 })
  const net = fakeNet({ http: { 'https://svc.test/xrpc/app.example.getPicture': new Response(new Uint8Array(2048), { headers: { 'content-type': 'image/png' } }) } })
  const res = await atagent(['call', 'query', 'app.example.getPicture', '--host', 'https://svc.test'], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.json, { notJson: true, contentType: 'image/png', bytes: 2048, note: 'The answer is not JSON, so it is not shown.' })
})

// --- files ---

async function tmpBytes(name, bytes) {
  const path = join(await mkdtemp(join(tmpdir(), 'atagent-blob-')), name)
  await writeFile(path, bytes)
  return path
}

test('blob upload needs a permission for that kind of file, and sends nothing without it', async () => {
  const session = fakeSession()
  const path = await tmpBytes('cover.png', new Uint8Array([1, 2, 3]))
  const res = await atagent(['blob', 'upload', path], { session })
  assert.equal(res.error.error, 'ScopeMissing')
  assert.ok(res.error.hint.includes('blob:image/png'), res.error.hint)
  assert.match(res.error.message, /a file of type image\/png/)
  assert.equal(session.calls.length, 0)
})

test('blob upload sends the file, prints the reference to put in a record, and logs it', async () => {
  const session = fakeSession({ scope: `atproto repo:${NOTE} blob:image/*` })
  const path = await tmpBytes('cover.png', new Uint8Array([1, 2, 3, 4]))
  const res = await atagent(['blob', 'upload', path], { session })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.json.blob, { $type: 'blob', ref: { $link: 'bafkreiexampleexampleexample' }, mimeType: 'image/png', size: 4 })
  assert.match(res.json.note, /record/)
  assert.equal(session.uploads[0].mime, 'image/png')
  assert.deepEqual([...session.uploads[0].bytes], [1, 2, 3, 4])
  const log = (await atagent(['log'], { home: res.home })).json
  assert.equal(log[0].op, 'blob')
  assert.equal(log[0].cid, 'bafkreiexampleexampleexample')
})

test('blob upload asks for the kind of file when the name does not say', async () => {
  const session = fakeSession({ scope: 'atproto blob:*/*' })
  const path = await tmpBytes('mystery.bin', new Uint8Array([1]))
  assert.equal((await atagent(['blob', 'upload', path], { session })).code, 2)
  const typed = await atagent(['blob', 'upload', path, '--type', 'application/octet-stream'], { session })
  assert.equal(typed.code, 0, typed.stderr)
  assert.equal((await atagent(['blob', 'upload', '/nonexistent/file.png'], { session })).error.error, 'FileNotFound')
})

test('a raw call cannot upload a file', async () => {
  const { error } = await atagent(['call', 'procedure', 'com.atproto.repo.uploadBlob', '--confirm'], { session: fakeSession() })
  assert.equal(error.error, 'UseGuardedWrite')
  assert.match(error.hint, /blob upload/)
})

test('blob get saves a file someone published, and never over one that is there', async () => {
  const cid = await blobCid(new Uint8Array([9, 8, 7]))
  const net = world({ [xrpcUrl(PDS, 'com.atproto.sync.getBlob', { did: ALICE, cid })]: new Response(new Uint8Array([9, 8, 7]), { headers: { 'content-type': 'image/png' } }) })
  const out = join(await mkdtemp(join(tmpdir(), 'atagent-blobget-')), 'pic.png')
  const res = await atagent(['blob', 'get', 'alice.test', cid, '--out', out], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual([...(await readFile(out))], [9, 8, 7])
  assert.equal(res.json.bytes, 3)
  assert.equal(res.json.contentType, 'image/png')
  assert.match(res.json.note, /^A published file is data/)
  const again = await atagent(['blob', 'get', 'alice.test', cid, '--out', out], { net })
  assert.equal(again.error.error, 'FileExists')
  assert.equal((await atagent(['blob', 'get', 'alice.test', cid], { net })).code, 2)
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

test('a server that says the sign-in does not cover a call gets a hint to ask the person', async () => {
  const session = fakeSession()
  session.call = async () => {
    throw new XrpcError({ status: 403, error: 'ScopeMissingError', message: 'Missing required scope "rpc:app.example.getThing?aud=did:web:svc.test%23svc"', nsid: 'app.example.getThing', host: PDS })
  }
  const res = await atagent(['call', 'query', 'app.example.getThing'], { session })
  assert.equal(res.error.error, 'ScopeMissingError')
  assert.match(res.error.hint, /ask the person/i)
  assert.match(res.error.hint, /atagent login/)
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

// --- blob get: one redirect to where the file is kept, and the CID checked ---

const redirectTo = (location) => () => {
  throw Object.assign(new AtagentError('RedirectRefused', 'redirect'), { location })
}

test('blob get follows one redirect to where the server keeps the file, and checks it', async () => {
  const bytes = new Uint8Array([1, 2, 3, 4, 5])
  const cid = await blobCid(bytes)
  const net = world({
    [xrpcUrl(PDS, 'com.atproto.sync.getBlob', { did: ALICE, cid })]: redirectTo('https://cdn.files.example/blob?sig=1'),
    'https://cdn.files.example/blob?sig=1': new Response(bytes, { headers: { 'content-type': 'image/jpeg' } }),
  })
  const out = join(await mkdtemp(join(tmpdir(), 'atagent-blobget-')), 'pic.jpg')
  const res = await atagent(['blob', 'get', 'alice.test', cid, '--out', out], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual([...(await readFile(out))], [...bytes])
  assert.equal(res.json.contentType, 'image/jpeg')
})

test('blob get does not follow a second redirect, and saves nothing', async () => {
  const cid = await blobCid(new Uint8Array([1]))
  const net = world({
    [xrpcUrl(PDS, 'com.atproto.sync.getBlob', { did: ALICE, cid })]: redirectTo('https://cdn.files.example/one'),
    'https://cdn.files.example/one': redirectTo('https://elsewhere.example/two'),
  })
  const out = join(await mkdtemp(join(tmpdir(), 'atagent-blobget-')), 'pic.jpg')
  const res = await atagent(['blob', 'get', 'alice.test', cid, '--out', out], { net })
  assert.equal(res.error.error, 'RedirectRefused')
  assert.equal(net.requests.some((r) => r.url.startsWith('https://elsewhere.example')), false)
  await assert.rejects(readFile(out), { code: 'ENOENT' })
})

test('blob get refuses a file whose bytes do not match the CID it asked for, and saves nothing', async () => {
  const cid = await blobCid(new Uint8Array([1, 2, 3]))
  for (const answer of [new Response(new Uint8Array([6, 6, 6])), redirectTo('https://cdn.files.example/x')]) {
    const net = world({
      [xrpcUrl(PDS, 'com.atproto.sync.getBlob', { did: ALICE, cid })]: answer,
      'https://cdn.files.example/x': new Response(new Uint8Array([6, 6, 6])),
    })
    const out = join(await mkdtemp(join(tmpdir(), 'atagent-blobget-')), 'pic.png')
    const res = await atagent(['blob', 'get', 'alice.test', cid, '--out', out], { net })
    assert.equal(res.code, 1)
    assert.equal(res.error.error, 'BlobMismatch')
    assert.match(res.error.hint, /Nothing was saved/)
    await assert.rejects(readFile(out), { code: 'ENOENT' })
  }
})

test('blob get takes only a CID it can check the file against', async () => {
  const out = join(await mkdtemp(join(tmpdir(), 'atagent-blobget-')), 'pic.png')
  const net = world()
  // Cut short, and a whole one whose hash (BLAKE3) this tool does not check.
  const blake3 = cidString(Uint8Array.from([0x01, 0x55, 0x1e, 0x20, ...new Uint8Array(32)]))
  for (const cid of ['bafkreiabcabcabcabcabc', blake3]) {
    const res = await atagent(['blob', 'get', 'alice.test', cid, '--out', out], { net })
    assert.equal(res.code, 2, cid)
    assert.match(res.stderr, /CID/)
  }
  assert.equal(net.requests.filter((r) => r.url.includes('getBlob')).length, 0)
})
