// Unit tests for Lexicon naming style, starter schemas, and local schema validation/style findings.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { starterSchema, nameProblems, localFindings } from '../src/lexcheck.mjs'
import { book, finish } from './support/schema-fixture.mjs'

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
