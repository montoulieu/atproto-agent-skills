// Tests memory full-text search: multi-word ranking, filtering, prefix/accent/case
// matching, word-form stemming, query escaping, FTS index rebuilds, and plain fallback.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openMemory } from '../src/commands/memory.mjs'
import { home, atagent } from './support/memory-fixture.mjs'

test('memory search finds items by any of the words, best match first, and filters by kind and topic', async () => {
  const dir = await home()
  await atagent(['memory', 'add', 'Prefers oat milk in coffee', '--kind', 'preference', '--about', 'coffee'], { dir })
  await atagent(['memory', 'add', 'Allergic to peanuts', '--kind', 'fact', '--about', 'health'], { dir })
  await atagent(['memory', 'add', 'Buy coffee beans and oat milk on Friday', '--kind', 'task', '--about', 'shopping'], { dir })
  const both = await atagent(['memory', 'search', 'oat', 'coffee'], { dir })
  assert.equal(both.code, 0, both.stderr)
  assert.equal(both.json.items.length, 2)
  const tasks = await atagent(['memory', 'search', 'coffee', '--kind', 'task'], { dir })
  assert.deepEqual(tasks.json.items.map((i) => i.about), ['shopping'])
  const topic = await atagent(['memory', 'search', 'coffee', '--about', 'Coffee'], { dir })
  assert.deepEqual(topic.json.items.map((i) => i.kind), ['preference'])
  const none = await atagent(['memory', 'search', 'bicycle'], { dir })
  assert.deepEqual(none.json.items, [])
})

test('memory search matches the start of a word, ignores accents and case, and finds topics and tags', async () => {
  const dir = await home()
  await atagent(['memory', 'add', 'Favourite café is Kaffeine', '--about', 'Places', '--tag', 'weekend'], { dir })
  assert.equal((await atagent(['memory', 'search', 'CAFE'], { dir })).json.items.length, 1)
  assert.equal((await atagent(['memory', 'search', 'favour'], { dir })).json.items.length, 1)
  assert.equal((await atagent(['memory', 'search', 'places'], { dir })).json.items.length, 1)
  assert.equal((await atagent(['memory', 'search', 'weekend'], { dir })).json.items.length, 1)
})

test('memory search finds other forms of a word: reply finds replies, meeting finds meetings', async () => {
  const dir = await home()
  await atagent(['memory', 'add', 'Prefers short replies'], { dir })
  await atagent(['memory', 'add', 'Weekly meetings are on Tuesday'], { dir })
  await atagent(['memory', 'add', 'Goes running before work'], { dir })
  const texts = async (q) => (await atagent(['memory', 'search', q], { dir })).json.items.map((i) => i.text)
  assert.deepEqual(await texts('reply'), ['Prefers short replies'])
  assert.deepEqual(await texts('meeting'), ['Weekly meetings are on Tuesday'])
  assert.deepEqual(await texts('runs'), ['Goes running before work'])
})

test('a search index made before word forms were matched is made again when the store opens', async () => {
  const dir = await home()
  const first = await openMemory({ dir })
  first.add({ text: 'Prefers short replies', kind: 'preference', about: null, tags: [], for: null, source: 'memory add' }, new Date())
  first.close()
  const db = new DatabaseSync(join(dir, 'memory.db'))
  db.exec('DROP TABLE memory_fts')
  db.exec("CREATE VIRTUAL TABLE memory_fts USING fts5(text, about, tags, tokenize = 'unicode61 remove_diacritics 2')")
  db.exec("INSERT INTO memory_fts (rowid, text, about, tags) SELECT seq, text, '', '' FROM memory")
  db.close()
  const again = await openMemory({ dir })
  try {
    assert.deepEqual(again.search({ words: 'reply' }).map((i) => i.text), ['Prefers short replies'])
  } finally {
    again.close()
  }
})

test('memory search needs a word, and quotes or operators in it are only words', async () => {
  const dir = await home()
  await atagent(['memory', 'add', 'Likes jazz'], { dir })
  assert.equal((await atagent(['memory', 'search'], { dir })).code, 2)
  assert.equal((await atagent(['memory', 'search', '"'], { dir })).code, 2)
  const odd = await atagent(['memory', 'search', 'jazz" OR NOT "x*'], { dir })
  assert.equal(odd.code, 0, odd.stderr)
  assert.equal(odd.json.items.length, 1)
})

test('without full-text search the plain match finds the same items, best match first', async () => {
  const dir = await home()
  const memory = await openMemory({ dir, fts: false })
  try {
    assert.equal(memory.fts, false)
    const now = new Date('2026-12-17T10:00:00.000Z')
    memory.add({ text: 'Prefers oat milk in coffee', kind: 'preference', about: 'coffee', tags: [], for: null, source: 'memory add' }, now)
    memory.add({ text: 'Buy coffee beans', kind: 'task', about: 'shopping', tags: [], for: null, source: 'memory add' }, now)
    memory.add({ text: 'Allergic to peanuts', kind: 'fact', about: 'health', tags: [], for: null, source: 'memory add' }, now)
    const found = memory.search({ words: 'oat coffee' })
    assert.deepEqual(found.map((i) => i.text), ['Prefers oat milk in coffee', 'Buy coffee beans'])
    assert.deepEqual(memory.search({ words: 'coffee', kind: 'task' }).map((i) => i.about), ['shopping'])
  } finally {
    memory.close()
  }
})

test('a store written without full-text search is indexed again when search is back', async () => {
  const dir = await home()
  const plain = await openMemory({ dir, fts: false })
  plain.add({ text: 'Plays the cello', kind: 'fact', about: null, tags: [], for: null, source: 'memory add' }, new Date())
  plain.close()
  const full = await openMemory({ dir })
  try {
    assert.equal(full.fts, true)
    assert.equal(full.search({ words: 'cello' }).length, 1)
  } finally {
    full.close()
  }
})
