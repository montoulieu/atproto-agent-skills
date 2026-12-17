import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../src/main.mjs'
import { XrpcError } from '../src/xrpc.mjs'
import { fakeNet, didDoc, getRecordUrl, xrpcError } from './helpers.mjs'
import { starterSchema, nameProblems, localFindings, checkSchemas, diffSchemas, nextName } from '../src/lexcheck.mjs'

const ALICE = 'did:plc:alice111'
const OTHER = 'did:plc:other222'
const ATP = 'did:plc:atproto333'
const PDS = 'https://pds.test'
const SCHEMA = 'com.atproto.lexicon.schema'
const PUBLISH_SCOPE = `repo:${SCHEMA}?action=create&action=update`

const strongRef = {
  lexicon: 1,
  id: 'com.atproto.repo.strongRef',
  description: 'A URI with a content-hash fingerprint.',
  defs: {
    main: {
      type: 'object',
      required: ['uri', 'cid'],
      properties: { uri: { type: 'string', format: 'at-uri' }, cid: { type: 'string', format: 'cid' } },
    },
  },
}

// A record schema that follows the style guide, to change in each test.
function book(extra = {}) {
  return {
    lexicon: 1,
    id: 'com.example.book',
    defs: {
      main: {
        type: 'record',
        description: 'A book on a shelf.',
        key: 'tid',
        record: {
          type: 'object',
          required: ['title', 'createdAt'],
          properties: {
            title: { type: 'string', maxGraphemes: 100, maxLength: 1000, description: 'The title.' },
            status: { type: 'string', maxGraphemes: 32, maxLength: 320, knownValues: ['reading', 'want-to-read'] },
            createdAt: { type: 'string', format: 'datetime' },
          },
        },
      },
    },
    ...extra,
  }
}

const published = (doc, cid = 'bafypublished') => ({ uri: `at://${ALICE}/${SCHEMA}/${doc.id}`, cid, value: { $type: SCHEMA, ...doc } })

function world({ txt = {}, http = {} } = {}) {
  return fakeNet({
    txt: { '_atproto.alice.test': [`did=${ALICE}`], '_lexicon.repo.atproto.com': [`did=${ATP}`], ...txt },
    http: {
      [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, handle: 'alice.test', pds: PDS }),
      [`https://plc.test/${ATP}`]: didDoc({ did: ATP, pds: PDS }),
      [getRecordUrl(PDS, ATP, SCHEMA, 'com.atproto.repo.strongRef')]: published(strongRef),
      ...http,
    },
  })
}

// Alice publishes com.example.*; com.example.book is either published or not.
function aliceWorld({ book: doc, txt = { '_lexicon.example.com': [`did=${ALICE}`] }, http = {} } = {}) {
  return world({
    txt,
    http: {
      [getRecordUrl(PDS, ALICE, SCHEMA, 'com.example.book')]: doc ? published(doc) : xrpcError('RecordNotFound', 'Could not locate record'),
      ...http,
    },
  })
}

function failingDns(net) {
  return {
    ...net,
    resolveTxt: async (name) => {
      const err = new Error(`queryTxt ESERVFAIL ${name}`)
      err.code = 'ESERVFAIL'
      throw err
    },
  }
}

async function atagent(args, { net = world(), session, home } = {}) {
  const out = []
  const err = []
  const dir = home ?? join(await mkdtemp(join(tmpdir(), 'atagent-schema-')), 'state')
  const code = await run(args, {
    now: () => new Date('2026-12-17T10:00:00.000Z'),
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

async function folder() {
  return mkdtemp(join(tmpdir(), 'atagent-lex-'))
}

async function file(doc, name = 'schema.json') {
  const path = join(await folder(), name)
  await writeFile(path, typeof doc === 'string' ? doc : JSON.stringify(doc))
  return path
}

// A signed-in account whose public repository is a Map of schema records:
// record key -> { value, cid }.
function fakeSession({ scope = `atproto ${PUBLISH_SCOPE}`, repo = new Map() } = {}) {
  const calls = []
  return {
    did: ALICE,
    handle: 'alice.test',
    scope,
    calls,
    repo,
    async call(kind, nsid, { params, body } = {}) {
      calls.push({ kind, nsid, params, body })
      if (nsid === 'com.atproto.repo.getRecord') {
        const found = repo.get(params.rkey)
        if (!found) throw new XrpcError({ status: 400, error: 'RecordNotFound', nsid })
        return { uri: `at://${ALICE}/${params.collection}/${params.rkey}`, ...found }
      }
      if (nsid === 'com.atproto.repo.createRecord' || nsid === 'com.atproto.repo.putRecord') {
        const cid = `bafy${JSON.stringify(body.record).length}`
        repo.set(body.rkey, { value: body.record, cid })
        return { uri: `at://${ALICE}/${body.collection}/${body.rkey}`, cid }
      }
      throw new Error(`unexpected ${nsid}`)
    },
  }
}

const writes = (session) => session.calls.filter((c) => c.kind === 'procedure')

// Replace the starting text so the schema is finished.
function finish(value) {
  if (typeof value === 'string') return value.startsWith('TODO') ? 'Filled in. Does not require authentication.' : value
  if (Array.isArray(value)) return value.map(finish)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, finish(v)]))
  return value
}

const rulesOf = (findings) => findings.map((f) => f.rule)
const at = (findings, path) => findings.filter((f) => f.path === path)

// --- names -----------------------------------------------------------------

test('a name that follows the style guide has no problems', () => {
  assert.deepEqual(nameProblems('com.example.book', 'record'), [])
  assert.deepEqual(nameProblems('com.example.listBooks', 'query'), [])
  assert.deepEqual(nameProblems('com.example.describeShelf', 'query'), [], 'the verbs in the guide are common ones, not the only ones')
  assert.deepEqual(nameProblems('com.example.putBook', 'procedure'), [])
  assert.deepEqual(nameProblems('app.bsky.graph.listitem', 'record'), [])
})

test('names that break the style guide are each found, with a fix', () => {
  const cases = [
    ['com.example.Book', 'record', /lowerCamelCase/],
    ['com.Example.book', 'record', /lowercase/],
    ['com.example.getBook', 'record', /like a call/],
    ['com.example.books', 'query', /verb-noun/],
    ['com.example.createBook', 'query', /procedure/],
    ['com.example.listBooks', 'procedure', /query/],
    ['com.example.default', 'record', /generic/],
    ['com.example.defs', 'record', /shared definitions/],
  ]
  for (const [nsid, kind, pattern] of cases) {
    const found = nameProblems(nsid, kind)
    assert.ok(found.length, `${nsid} as a ${kind}`)
    assert.match(found.map((p) => `${p.rule} ${p.problem}`).join(' '), pattern, nsid)
    assert.ok(found.every((p) => p.fix), nsid)
  }
})

// --- starting schemas ------------------------------------------------------

test('every starting schema is a valid Lexicon, unfinished until its TODO text is replaced', () => {
  const kinds = [
    { nsid: 'com.example.book', kind: 'record', key: 'tid' },
    { nsid: 'com.example.listBooks', kind: 'query' },
    { nsid: 'com.example.getBook', kind: 'query' },
    { nsid: 'com.example.putBook', kind: 'procedure' },
    { nsid: 'com.example.shelf', kind: 'space', key: 'any', collections: ['com.example.book'] },
  ]
  for (const spec of kinds) {
    const doc = starterSchema(spec)
    const raw = localFindings(doc)
    assert.ok(raw.errors.length > 0, `${spec.nsid} starts unfinished`)
    assert.ok(raw.errors.every((e) => /TODO|starting text/.test(e.problem)), JSON.stringify(raw.errors))
    const done = localFindings(finish(doc))
    assert.deepEqual(done.errors, [], spec.nsid)
    assert.deepEqual(done.warnings, [], `${spec.nsid} follows the style guide: ${JSON.stringify(done.warnings)}`)
  }
})

test('a starting record has createdAt as a datetime, knownValues and never enum', () => {
  const doc = starterSchema({ nsid: 'com.example.book', kind: 'record', key: 'literal:self' })
  const main = doc.defs.main
  assert.equal(main.key, 'literal:self')
  assert.equal(main.record.properties.createdAt.format, 'datetime')
  assert.ok(main.record.required.includes('createdAt'))
  assert.doesNotMatch(JSON.stringify(doc), /"enum"/)
  assert.match(JSON.stringify(doc), /knownValues/)
})

test('a starting list query pages with limit and cursor; a get query does not', () => {
  const list = starterSchema({ nsid: 'com.example.listBooks', kind: 'query' }).defs.main
  assert.equal(list.parameters.properties.limit.type, 'integer')
  assert.equal(list.parameters.properties.cursor.type, 'string')
  assert.equal(list.output.encoding, 'application/json')
  assert.ok(list.output.schema.properties.cursor)
  assert.deepEqual(list.output.schema.required, ['books'])
  const get = starterSchema({ nsid: 'com.example.getBook', kind: 'query' }).defs.main
  assert.equal(get.parameters?.properties?.limit, undefined)
  assert.equal(get.output.encoding, 'application/json')
})

// --- local check -----------------------------------------------------------

test('an invalid Lexicon is an error with the path to the problem', () => {
  const doc = book()
  doc.defs.main.record.properties.title.format = 'words'
  const { errors } = localFindings(doc)
  assert.ok(errors.some((e) => e.path === 'defs.main.record.properties.title.format'), JSON.stringify(errors))
})

test('a misspelt keyword is an error, with the word it was probably meant to be', () => {
  const doc = book()
  doc.defs.main.record.requried = doc.defs.main.record.required
  delete doc.defs.main.record.required
  const { errors } = localFindings(doc)
  const found = at(errors, 'defs.main.record.requried')
  assert.equal(found.length, 1, JSON.stringify(errors))
  assert.match(found[0].fix, /"required"/)
})

test('a record key type the spec does not have is an error; a missing one is a warning', () => {
  const bad = book()
  bad.defs.main.key = 'uuid'
  assert.ok(at(localFindings(bad).errors, 'defs.main.key').length)
  const none = book()
  delete none.defs.main.key
  assert.ok(at(localFindings(none).warnings, 'defs.main').some((w) => /key/.test(w.rule)))
})

test('a field name starting with $ is an error, and a ref to a missing local definition too', () => {
  const doc = book()
  doc.defs.main.record.properties.$kind = { type: 'string', maxLength: 10 }
  doc.defs.main.record.properties.reply = { type: 'ref', ref: '#replyRef' }
  const { errors } = localFindings(doc)
  assert.ok(at(errors, 'defs.main.record.properties.$kind').length, JSON.stringify(errors))
  assert.ok(at(errors, 'defs.main.record.properties.reply.ref').length, JSON.stringify(errors))
})

test('style findings are warnings, each with the rule and a fix', () => {
  const doc = book()
  const props = doc.defs.main.record.properties
  props.genre = { type: 'string', enum: ['fiction', 'non-fiction'] }
  props.note = { type: 'string' }
  props.isbn = { type: 'string', format: 'uri', maxLength: 100 }
  props.blurb = { type: 'string', maxGraphemes: 300 }
  props.hidden = { type: 'boolean', default: true }
  props.owner = { type: 'string', format: 'handle' }
  props.kind = { type: 'string', maxGraphemes: 10, maxLength: 100, knownValues: ['paper_back'] }
  props.embed = { type: 'union', refs: ['com.atproto.repo.strongRef'], closed: true }
  props.Shelf = { type: 'string', maxLength: 100, maxGraphemes: 10 }
  delete doc.defs.main.description
  const { errors, warnings } = localFindings(doc)
  assert.deepEqual(errors, [])
  const expect = {
    'defs.main': /description/,
    'defs.main.record.properties.genre': /enum/,
    'defs.main.record.properties.note': /maximum length/,
    'defs.main.record.properties.isbn': /format and length/,
    'defs.main.record.properties.blurb': /byte/,
    'defs.main.record.properties.hidden': /false/,
    'defs.main.record.properties.owner': /DID/,
    'defs.main.record.properties.kind': /kebab-case/,
    'defs.main.record.properties.embed': /open/,
    'defs.main.record.properties.Shelf': /lowerCamelCase/,
  }
  for (const [path, rule] of Object.entries(expect)) {
    const found = at(warnings, path)
    assert.ok(found.some((w) => rule.test(w.rule)), `${path}: ${JSON.stringify(found)}`)
  }
  for (const w of warnings) {
    assert.ok(w.rule && w.problem && w.fix, JSON.stringify(w))
  }
})

test('a query: auth in the description, an output, pagination, and error names', () => {
  const doc = {
    lexicon: 1,
    id: 'com.example.listBooks',
    defs: {
      main: {
        type: 'query',
        description: 'Lists books.',
        parameters: { type: 'params', required: ['cursor'], properties: { cursor: { type: 'string' }, owner: { type: 'string', format: 'handle' } } },
        errors: [{ name: 'not_found' }],
      },
    },
  }
  const { warnings } = localFindings(doc)
  const rules = rulesOf(warnings).join('\n')
  assert.match(rules, /authentication/)
  assert.match(rules, /output/)
  assert.match(rules, /limit/)
  assert.match(rules, /UpperCamelCase/)
  assert.match(rules, /at-identifier/)
  assert.ok(warnings.some((w) => /cursor/.test(w.problem) && /required/.test(w.problem)), JSON.stringify(warnings))
})

// --- refs ------------------------------------------------------------------

const resolver = (table) => async (nsid) => table[nsid] ?? { missing: `No Lexicon publisher found for ${nsid}.` }

test('refs resolve against the other files given, then published schemas', async () => {
  const doc = book()
  doc.defs.main.record.properties.shelf = { type: 'ref', ref: 'com.example.shelf#shelfRef' }
  doc.defs.main.record.properties.source = { type: 'ref', ref: 'com.atproto.repo.strongRef' }
  const shelf = { lexicon: 1, id: 'com.example.shelf', defs: { shelfRef: { type: 'object', description: 'A shelf.', properties: {} } } }
  const ok = await checkSchemas([{ file: 'book.json', doc }, { file: 'shelf.json', doc: shelf }], resolver({ 'com.atproto.repo.strongRef': { doc: strongRef } }))
  assert.deepEqual(ok.errors, [])
  const alone = await checkSchemas([{ file: 'book.json', doc }], resolver({ 'com.atproto.repo.strongRef': { doc: strongRef } }))
  assert.equal(alone.errors.length, 1)
  assert.equal(alone.errors[0].path, 'defs.main.record.properties.shelf.ref')
  assert.match(alone.errors[0].problem, /not published/)
})

test('a ref whose schema could not be looked up is an error that says so, not "missing"', async () => {
  const doc = book()
  doc.defs.main.record.properties.source = { type: 'ref', ref: 'com.atproto.repo.strongRef' }
  const { errors } = await checkSchemas([{ file: 'book.json', doc }], async () => ({ failed: 'the DNS lookup failed (ESERVFAIL)' }))
  assert.equal(errors.length, 1)
  assert.match(errors[0].problem, /could not be looked up/)
  assert.doesNotMatch(errors[0].problem, /not published/)
})

test('a ref to a definition the other schema does not have is an error', async () => {
  const doc = book()
  doc.defs.main.record.properties.source = { type: 'ref', ref: 'com.atproto.repo.strongRef#nope' }
  const { errors } = await checkSchemas([{ file: 'book.json', doc }], resolver({ 'com.atproto.repo.strongRef': { doc: strongRef } }))
  assert.match(errors[0].problem, /no definition "nope"/)
})

// --- evolution -------------------------------------------------------------

test('a new optional field is not breaking', () => {
  const after = book()
  after.defs.main.record.properties.pages = { type: 'integer', minimum: 1 }
  const { breaking, nonBreaking } = diffSchemas(book(), after)
  assert.deepEqual(breaking, [])
  assert.deepEqual(nonBreaking.map((c) => [c.path, c.change]), [['defs.main.record.properties.pages', 'new optional field']])
})

test('each breaking change is named with its path', () => {
  const cases = [
    ['new required field', (d) => { d.defs.main.record.properties.isbn = { type: 'string', maxLength: 20 }; d.defs.main.record.required.push('isbn') }, 'defs.main.record.properties.isbn'],
    ['removed field', (d) => delete d.defs.main.record.properties.status, 'defs.main.record.properties.status'],
    ['changed type', (d) => (d.defs.main.record.properties.status = { type: 'integer' }), 'defs.main.record.properties.status'],
    ['renamed field', (d) => { d.defs.main.record.properties.state = d.defs.main.record.properties.status; delete d.defs.main.record.properties.status }, 'defs.main.record.properties.status'],
    ['changed length limit', (d) => (d.defs.main.record.properties.title.maxGraphemes = 200), 'defs.main.record.properties.title.maxGraphemes'],
    ['added length limit', (d) => (d.defs.main.record.properties.title.minLength = 1), 'defs.main.record.properties.title.minLength'],
    ['removed length limit', (d) => delete d.defs.main.record.properties.title.maxLength, 'defs.main.record.properties.title.maxLength'],
    ['changed record key', (d) => (d.defs.main.key = 'any'), 'defs.main.key'],
    ['required field made optional', (d) => (d.defs.main.record.required = ['createdAt']), 'defs.main.record.properties.title'],
  ]
  for (const [change, edit, path] of cases) {
    const after = book()
    edit(after)
    const { breaking } = diffSchemas(book(), after)
    assert.ok(breaking.some((b) => b.change === change && b.path === path), `${change}: ${JSON.stringify(breaking)}`)
    assert.ok(breaking.every((b) => b.why), change)
  }
})

test('a closed union may not change; an open one may grow', () => {
  const withUnion = (refs, closed) => {
    const d = book()
    d.defs.main.record.properties.embed = { type: 'union', refs, ...(closed ? { closed: true } : {}) }
    return d
  }
  assert.ok(diffSchemas(withUnion(['#a'], true), withUnion(['#a', '#b'], true)).breaking.some((b) => b.change === 'changed closed union'))
  assert.deepEqual(diffSchemas(withUnion(['#a']), withUnion(['#a', '#b'])).breaking, [])
  assert.ok(diffSchemas(withUnion(['#a']), withUnion(['#a'], true)).breaking.length)
})

test('a breaking change needs a new name: the next one is suggested', () => {
  assert.equal(nextName('com.example.book'), 'com.example.bookV2')
  assert.equal(nextName('com.example.bookV2'), 'com.example.bookV3')
})

// --- the command -----------------------------------------------------------

test('schema new writes a starting schema, and never overwrites', async () => {
  const out = join(await folder(), 'book.json')
  const made = await atagent(['schema', 'new', 'com.example.book', '--record', '--out', out])
  assert.equal(made.code, 0, made.stderr)
  assert.equal(made.json.created, out)
  const doc = JSON.parse(await readFile(out, 'utf8'))
  assert.equal(doc.id, 'com.example.book')
  assert.equal(doc.defs.main.type, 'record')
  const before = await readFile(out, 'utf8')
  const again = await atagent(['schema', 'new', 'com.example.book', '--record', '--key', 'literal:self', '--out', out])
  assert.equal(again.code, 1)
  assert.equal(again.error.error, 'FileExists')
  assert.equal(await readFile(out, 'utf8'), before)
})

test('schema new puts the file under lexicons/ in the current folder by default', async () => {
  const dir = await folder()
  const was = process.cwd()
  process.chdir(dir)
  try {
    const made = await atagent(['schema', 'new', 'com.example.lists.list', '--space', 'com.example.lists.item'])
    assert.equal(made.code, 0, made.stderr)
    assert.equal(made.json.created, join('lexicons', 'com', 'example', 'lists', 'list.json'))
    const doc = JSON.parse(await readFile(join(dir, made.json.created), 'utf8'))
    assert.deepEqual(doc.defs.main.collections, ['com.example.lists.item'])
  } finally {
    process.chdir(was)
  }
})

test('schema new refuses a name that is not an NSID or breaks the style guide, writing nothing', async () => {
  const dir = await folder()
  const bad = await atagent(['schema', 'new', 'not-an-nsid', '--record', '--out', join(dir, 'a.json')])
  assert.equal(bad.error.error, 'InvalidNsid')
  const styled = await atagent(['schema', 'new', 'com.example.Book', '--record', '--out', join(dir, 'b.json')])
  assert.equal(styled.code, 1)
  assert.equal(styled.error.error, 'SchemaNameStyle')
  assert.match(styled.error.hint, /book/)
  await assert.rejects(readFile(join(dir, 'b.json')))
})

test('schema new needs exactly one kind, and a key only where keys exist', async () => {
  const out = join(await folder(), 'x.json')
  assert.equal((await atagent(['schema', 'new', 'com.example.book', '--out', out])).code, 2)
  assert.equal((await atagent(['schema', 'new', 'com.example.book', '--record', '--query', '--out', out])).code, 2)
  assert.equal((await atagent(['schema', 'new', 'com.example.getBook', '--query', '--key', 'tid', '--out', out])).code, 2)
  assert.equal((await atagent(['schema', 'new', 'com.example.book', '--record', '--key', 'uuid', '--out', out])).code, 2)
  assert.equal((await atagent(['schema', 'new', 'com.example.shelf', '--space', 'at:space/x', '--out', out])).code, 2)
})

test('schema check prints errors and warnings, and exits 1 on errors only', async () => {
  const warned = book()
  warned.defs.main.record.properties.genre = { type: 'string', enum: ['a', 'b'] }
  const ok = await atagent(['schema', 'check', await file(warned)])
  assert.equal(ok.code, 0, ok.stderr)
  assert.equal(ok.json.valid, true)
  assert.ok(ok.json.warnings.some((w) => w.path === 'defs.main.record.properties.genre'))
  const broken = book()
  broken.defs.main.record.properties.title.type = 'text'
  const bad = await atagent(['schema', 'check', await file(broken)])
  assert.equal(bad.code, 1)
  assert.equal(bad.json.valid, false)
  assert.ok(bad.json.errors.length)
})

test('schema check takes "atagent lex" output, and resolves refs on the network', async () => {
  const doc = book()
  doc.defs.main.record.properties.source = { type: 'ref', ref: 'com.atproto.repo.strongRef' }
  const lexOutput = { nsid: doc.id, publisher: ALICE, uri: 'at://x', cid: 'y', schema: doc }
  const res = await atagent(['schema', 'check', await file(lexOutput)])
  assert.equal(res.code, 0, res.stdout + res.stderr)
  assert.deepEqual(res.json.errors, [])
  const unchecked = await atagent(['schema', 'check', await file(doc)], { net: failingDns(world()) })
  assert.equal(unchecked.code, 1)
  assert.match(unchecked.json.errors[0].problem, /could not be looked up/)
})

test('schema diff: against a file, and against the published version', async () => {
  const added = book()
  added.defs.main.record.properties.pages = { type: 'integer', minimum: 1 }
  const fine = await atagent(['schema', 'diff', await file(added), '--against', await file(book())])
  assert.equal(fine.code, 0, fine.stderr)
  assert.equal(fine.json.compatible, true)
  const required = book()
  required.defs.main.record.properties.isbn = { type: 'string', maxLength: 20 }
  required.defs.main.record.required.push('isbn')
  const broke = await atagent(['schema', 'diff', await file(required)], { net: aliceWorld({ book: book() }) })
  assert.equal(broke.code, 1)
  assert.equal(broke.json.breaking[0].path, 'defs.main.record.properties.isbn')
  assert.match(broke.json.next, /com\.example\.bookV2/)
  const fresh = await atagent(['schema', 'diff', await file(required)], { net: aliceWorld() })
  assert.equal(fresh.code, 0, fresh.stderr)
  assert.equal(fresh.json.published, false)
  const failed = await atagent(['schema', 'diff', await file(required)], { net: failingDns(aliceWorld()) })
  assert.equal(failed.error.error, 'LexiconLookupFailed')
})

test('schema dns names the TXT record and says whether DNS has it, telling a failed lookup from a missing one', async () => {
  const set = await atagent(['schema', 'dns', 'com.example.book', '--did', ALICE], { net: aliceWorld() })
  assert.equal(set.code, 0, set.stderr)
  assert.deepEqual(set.json.record, { type: 'TXT', name: '_lexicon.example.com', value: `did=${ALICE}` })
  assert.equal(set.json.status, 'set')
  const elsewhere = await atagent(['schema', 'dns', 'com.example.book', '--did', OTHER], { net: aliceWorld() })
  assert.equal(elsewhere.json.status, 'points-elsewhere')
  const missing = await atagent(['schema', 'dns', 'com.example.feed.post', '--did', ALICE], { net: aliceWorld() })
  assert.equal(missing.json.record.name, '_lexicon.feed.example.com')
  assert.equal(missing.json.status, 'missing')
  const failed = await atagent(['schema', 'dns', 'com.example.book'], { net: failingDns(aliceWorld()) })
  assert.equal(failed.code, 1)
  assert.equal(failed.json.status, 'lookup-failed')
  const byHandle = await atagent(['schema', 'dns', 'com.example.book', '--did', 'alice.test'], { net: aliceWorld() })
  assert.equal(byHandle.json.record.value, `did=${ALICE}`)
})

test('schema dns takes one --did; a second is a usage error', async () => {
  const two = await atagent(['schema', 'dns', 'com.example.book', '--did', ALICE, '--did', OTHER], { net: aliceWorld() })
  assert.equal(two.code, 2, two.stderr)
  assert.match(two.stderr, /one --did/)
})

test('schema publish needs --confirm; --public is not enough, and nothing is sent', async () => {
  const session = fakeSession()
  const res = await atagent(['schema', 'publish', await file(book()), '--public'], { net: aliceWorld(), session })
  assert.equal(res.error.error, 'ConfirmNeeded')
  assert.match(res.error.hint, /--public is not enough/)
  assert.equal(session.calls.length, 0)
})

test('schema publish refuses an unfinished or invalid schema before signing anything', async () => {
  const session = fakeSession()
  const doc = finish(starterSchema({ nsid: 'com.example.book', kind: 'record', key: 'tid' }))
  doc.defs.main.description = 'TODO: say what it is'
  const res = await atagent(['schema', 'publish', await file(doc), '--confirm'], { net: aliceWorld(), session })
  assert.equal(res.error.error, 'SchemaInvalid')
  assert.match(res.error.hint, /atagent schema check/)
  assert.equal(session.calls.length, 0)
})

test('schema publish checks the permission before any request', async () => {
  const net = aliceWorld()
  const session = fakeSession({ scope: 'atproto repo:com.example.book' })
  const res = await atagent(['schema', 'publish', await file(book()), '--confirm'], { net, session })
  assert.equal(res.error.error, 'ScopeMissing')
  assert.ok(res.error.hint.includes(PUBLISH_SCOPE), res.error.hint)
  assert.deepEqual(net.requests, [])
  assert.equal(session.calls.length, 0)
})

test('schema publish refuses when DNS does not name the account, with the exact record to add', async () => {
  const session = fakeSession()
  const none = await atagent(['schema', 'publish', await file(book()), '--confirm'], { net: aliceWorld({ txt: {} }), session })
  assert.equal(none.error.error, 'DnsNotSet')
  assert.ok(none.error.hint.includes('_lexicon.example.com'), none.error.hint)
  assert.ok(none.error.hint.includes(`did=${ALICE}`), none.error.hint)
  const other = await atagent(['schema', 'publish', await file(book()), '--confirm'], { net: aliceWorld({ txt: { '_lexicon.example.com': [`did=${OTHER}`] } }), session })
  assert.equal(other.error.error, 'DnsNotSet')
  assert.match(other.error.message, new RegExp(OTHER))
  const failed = await atagent(['schema', 'publish', await file(book()), '--confirm'], { net: failingDns(aliceWorld()), session })
  assert.equal(failed.error.error, 'LexiconLookupFailed')
  assert.deepEqual(writes(session), [])
})

test('schema publish refuses a breaking change to what is published', async () => {
  const session = fakeSession()
  const changed = book()
  changed.defs.main.record.properties.status = { type: 'integer' }
  const res = await atagent(['schema', 'publish', await file(changed), '--confirm'], { net: aliceWorld({ book: book() }), session })
  assert.equal(res.error.error, 'BreakingChange')
  assert.match(res.error.hint, /com\.example\.bookV2/)
  assert.deepEqual(writes(session), [])
})

test('schema publish writes the schema record keyed by its NSID, through the guarded write', async () => {
  const session = fakeSession()
  const res = await atagent(['schema', 'publish', await file(book()), '--confirm'], { net: aliceWorld(), session })
  assert.equal(res.code, 0, res.stderr)
  const [write] = writes(session)
  assert.equal(write.nsid, 'com.atproto.repo.createRecord')
  assert.equal(write.body.collection, SCHEMA)
  assert.equal(write.body.rkey, 'com.example.book')
  assert.equal(write.body.record.$type, SCHEMA)
  assert.equal(write.body.record.lexicon, 1)
  assert.equal(write.body.record.id, 'com.example.book')
  assert.equal(res.json.uri, `at://${ALICE}/${SCHEMA}/com.example.book`)
  assert.equal(res.json.verified, true)
  assert.ok(res.json.logId)
  assert.match(res.json.note, /Anyone can now read/)
  assert.match(res.json.note, /rely/)
  assert.equal(res.json.undeclaredFields, undefined)
  assert.match(res.stderr, /acting as alice\.test/)
  const log = await atagent(['log'], { home: res.home })
  assert.equal(log.json[0].uri, res.json.uri)
})

test('schema publish of a compatible new version updates the record it was compared with', async () => {
  const current = book()
  const repo = new Map([['com.example.book', { value: { $type: SCHEMA, ...current }, cid: 'bafypublished' }]])
  const session = fakeSession({ repo })
  const added = book()
  added.defs.main.record.properties.pages = { type: 'integer', minimum: 1 }
  const res = await atagent(['schema', 'publish', await file(added), '--confirm'], { net: aliceWorld({ book: current }), session })
  assert.equal(res.code, 0, res.stderr)
  const [write] = writes(session)
  assert.equal(write.nsid, 'com.atproto.repo.putRecord')
  assert.equal(write.body.swapRecord, 'bafypublished')
  assert.deepEqual(res.json.changes.map((c) => c.change), ['new optional field'])
})

test('schema publish of what is already published sends nothing', async () => {
  const session = fakeSession()
  const res = await atagent(['schema', 'publish', await file(book()), '--confirm'], { net: aliceWorld({ book: book() }), session })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(res.json.unchanged, true)
  assert.deepEqual(writes(session), [])
})

test('schema publish --dry-run runs every check and shows the record without --confirm or a write', async () => {
  const session = fakeSession()
  const res = await atagent(['schema', 'publish', await file(book()), '--dry-run'], { net: aliceWorld(), session })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(res.json.dryRun, true)
  assert.equal(res.json.request.rkey, 'com.example.book')
  assert.deepEqual(writes(session), [])
})

test('--dry-run and the flags of one subcommand are refused on the others', async () => {
  assert.equal((await atagent(['schema', 'check', await file(book()), '--dry-run'])).code, 2)
  assert.equal((await atagent(['schema', 'check', await file(book()), '--confirm'])).code, 2)
  assert.equal((await atagent(['schema', 'dns', 'com.example.book', '--against', 'x.json'])).code, 2)
  assert.equal((await atagent(['schema', 'nope'])).code, 2)
})
