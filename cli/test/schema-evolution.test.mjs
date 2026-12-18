// Unit tests for cross-schema ref resolution and Lexicon evolution / breaking-change diffs.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkSchemas, diffSchemas, nextName } from '../src/lexcheck.mjs'
import { book, strongRef } from './support/schema-fixture.mjs'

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
