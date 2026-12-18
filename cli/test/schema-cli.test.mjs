// CLI tests for `atagent schema new`, `check`, `diff`, `dns`, and subcommand flag validation.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ALICE, OTHER, book, world, aliceWorld, failingDns, atagent, folder, file } from './support/schema-fixture.mjs'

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

test('--dry-run and the flags of one subcommand are refused on the others', async () => {
  assert.equal((await atagent(['schema', 'check', await file(book()), '--dry-run'])).code, 2)
  assert.equal((await atagent(['schema', 'check', await file(book()), '--confirm'])).code, 2)
  assert.equal((await atagent(['schema', 'dns', 'com.example.book', '--against', 'x.json'])).code, 2)
  assert.equal((await atagent(['schema', 'nope'])).code, 2)
})
