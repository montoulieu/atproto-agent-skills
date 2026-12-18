// Tests core memory lifecycle commands (add, get, list, update, forget),
// storage permissions and SQLite schema, input validation, and CLI metadata.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { memoryPath, command as memoryCommand } from '../src/commands/memory.mjs'
import { TOPICS } from '../src/help.mjs'
import { fakeNet } from './helpers.mjs'
import { ALICE, home, atagent } from './support/memory-fixture.mjs'

test('memory add keeps an item with its kind, topic, tags and source, and get reads it back', async () => {
  const dir = await home()
  const added = await atagent(['memory', 'add', 'Prefers oat milk in coffee', '--kind', 'preference', '--about', 'coffee', '--tag', 'drinks', '--tag', 'morning'], { dir })
  assert.equal(added.code, 0, added.stderr)
  const item = added.json.item
  assert.equal(item.text, 'Prefers oat milk in coffee')
  assert.equal(item.kind, 'preference')
  assert.equal(item.about, 'coffee')
  assert.deepEqual(item.tags, ['drinks', 'morning'])
  assert.equal(item.for, null)
  assert.equal(item.source, 'memory add')
  assert.equal(item.createdAt, '2026-12-17T10:00:00.000Z')
  assert.equal(item.updatedAt, item.createdAt)
  const got = await atagent(['memory', 'get', item.id], { dir })
  assert.equal(got.code, 0, got.stderr)
  assert.deepEqual(got.json.item, item)
})

test('memory add takes "note" as the kind when none is given, and refuses a kind it does not know', async () => {
  const dir = await home()
  const added = await atagent(['memory', 'add', 'Meeting moved to Thursday'], { dir })
  assert.equal(added.json.item.kind, 'note')
  const bad = await atagent(['memory', 'add', 'x', '--kind', 'secret'], { dir })
  assert.equal(bad.code, 2)
  assert.match(bad.stderr, /fact, preference, task or note/)
})

test('the memory file is owner-only, in the state folder, and separate from the sign-in store', async () => {
  const dir = await home()
  await atagent(['memory', 'add', 'Lives in Ghent'], { dir })
  const path = memoryPath({ ATAGENT_HOME: dir })
  assert.equal(path, join(dir, 'memory.db'))
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  assert.equal((await stat(dir)).mode & 0o777, 0o700)
})

test('memory add --for keeps the DID of the account the item is about; a handle is looked up first', async () => {
  const dir = await home()
  const byDid = await atagent(['memory', 'add', 'Alice runs the book club', '--for', ALICE], { dir, net: fakeNet() })
  assert.equal(byDid.code, 0, byDid.stderr)
  assert.equal(byDid.json.item.for, ALICE)
  const byHandle = await atagent(['memory', 'add', 'Alice likes sci-fi', '--for', 'alice.test'], { dir })
  assert.equal(byHandle.code, 0, byHandle.stderr)
  assert.equal(byHandle.json.item.for, ALICE)
  const listed = await atagent(['memory', 'list', '--for', 'alice.test'], { dir })
  assert.equal(listed.json.items.length, 2)
})

test('memory list filters by topic, kind and --since, newest first, and says how many there are', async () => {
  const dir = await home()
  await atagent(['memory', 'add', 'Old note', '--about', 'work'], { dir, now: '2026-12-01T10:00:00.000Z' })
  await atagent(['memory', 'add', 'New note', '--about', 'work'], { dir, now: '2026-12-17T09:00:00.000Z' })
  await atagent(['memory', 'add', 'Birthday in May', '--kind', 'fact', '--about', 'family'], { dir, now: '2026-12-17T09:30:00.000Z' })
  const all = await atagent(['memory', 'list'], { dir })
  assert.deepEqual(all.json.items.map((i) => i.text), ['Birthday in May', 'New note', 'Old note'])
  assert.equal(all.json.total, 3)
  assert.deepEqual((await atagent(['memory', 'list', '--about', 'WORK'], { dir })).json.items.map((i) => i.text), ['New note', 'Old note'])
  assert.deepEqual((await atagent(['memory', 'list', '--kind', 'fact'], { dir })).json.items.map((i) => i.text), ['Birthday in May'])
  assert.deepEqual((await atagent(['memory', 'list', '--since', '7d'], { dir })).json.items.map((i) => i.text), ['Birthday in May', 'New note'])
  const limited = await atagent(['memory', 'list', '--limit', '1'], { dir })
  assert.equal(limited.json.items.length, 1)
  assert.equal(limited.json.total, 3)
  assert.equal(limited.json.more, true)
})

test('memory update changes the text and the time it changed, and keeps the rest', async () => {
  const dir = await home()
  const { json } = await atagent(['memory', 'add', 'Meeting on Tuesday', '--kind', 'task', '--about', 'work'], { dir })
  const res = await atagent(['memory', 'update', json.item.id, 'Meeting on Thursday'], { dir, now: '2026-12-18T08:00:00.000Z' })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(res.json.item.text, 'Meeting on Thursday')
  assert.equal(res.json.item.kind, 'task')
  assert.equal(res.json.item.about, 'work')
  assert.equal(res.json.item.createdAt, '2026-12-17T10:00:00.000Z')
  assert.equal(res.json.item.updatedAt, '2026-12-18T08:00:00.000Z')
  assert.equal(res.json.previous.text, 'Meeting on Tuesday')
  assert.equal((await atagent(['memory', 'search', 'thursday'], { dir })).json.items.length, 1)
  assert.equal((await atagent(['memory', 'search', 'tuesday'], { dir })).json.items.length, 0)
})

test('an id that is not there is MemoryNotFound', async () => {
  const dir = await home()
  for (const args of [['get', 'nope'], ['update', 'nope', 'x'], ['forget', 'nope', '--confirm']]) {
    const res = await atagent(['memory', ...args], { dir })
    assert.equal(res.error?.error, 'MemoryNotFound', args.join(' '))
  }
})

test('memory forget needs --confirm, then deletes the item for good', async () => {
  const dir = await home()
  const { json } = await atagent(['memory', 'add', 'Sister is called Ana', '--about', 'family'], { dir })
  const asked = await atagent(['memory', 'forget', json.item.id], { dir })
  assert.equal(asked.error.error, 'ConfirmNeeded')
  assert.match(asked.error.message, /Sister is called Ana/)
  assert.equal((await atagent(['memory', 'get', json.item.id], { dir })).code, 0)
  const done = await atagent(['memory', 'forget', json.item.id, '--confirm'], { dir })
  assert.equal(done.code, 0, done.stderr)
  assert.deepEqual(done.json.forgotten, [json.item.id])
  assert.equal((await atagent(['memory', 'get', json.item.id], { dir })).error.error, 'MemoryNotFound')
  assert.equal((await atagent(['memory', 'search', 'sister'], { dir })).json.items.length, 0)
  // Gone from the file itself, not only from what the tool shows.
  const bytes = await readFile(join(dir, 'memory.db'))
  assert.equal(bytes.includes(Buffer.from('Sister is called Ana')), false)
})

test('memory forget --about forgets every item on the topic, after --confirm, and nothing else', async () => {
  const dir = await home()
  await atagent(['memory', 'add', 'One', '--about', 'trip'], { dir })
  await atagent(['memory', 'add', 'Two', '--about', 'Trip'], { dir })
  await atagent(['memory', 'add', 'Three', '--about', 'work'], { dir })
  const asked = await atagent(['memory', 'forget', '--about', 'trip'], { dir })
  assert.equal(asked.error.error, 'ConfirmNeeded')
  assert.match(asked.error.message, /2 items/)
  const done = await atagent(['memory', 'forget', '--about', 'trip', '--confirm'], { dir })
  assert.equal(done.json.forgotten.length, 2)
  assert.deepEqual((await atagent(['memory', 'list'], { dir })).json.items.map((i) => i.text), ['Three'])
  assert.equal((await atagent(['memory', 'forget', 'x', '--about', 'work', '--confirm'], { dir })).code, 2)
  assert.equal((await atagent(['memory', 'forget', '--confirm'], { dir })).code, 2)
})

test('memory add refuses text that is too long or empty, and asks for one quoted text', async () => {
  const dir = await home()
  assert.equal((await atagent(['memory', 'add', 'x'.repeat(2001)], { dir })).error.error, 'MemoryTooLong')
  assert.equal((await atagent(['memory', 'add', '   '], { dir })).code, 2)
  const loose = await atagent(['memory', 'add', 'likes', 'jazz'], { dir })
  assert.equal(loose.code, 2)
})

test('memory has no dry run and no sign-in, and an unknown subcommand prints the usage', async () => {
  const dir = await home()
  assert.equal((await atagent(['memory', 'add', 'x', '--dry-run'], { dir })).code, 2)
  const res = await atagent(['memory', 'remember', 'x'], { dir })
  assert.equal(res.code, 2)
  assert.match(res.stderr, /memory add/)
})

test('the memory help says memory stays on this machine and treats secrets as refused', () => {
  assert.match(memoryCommand.help, /never leaves this machine/)
  assert.match(memoryCommand.help, /LooksSecret/)
  assert.match(memoryCommand.help, /--confirm does not/)
})

test('every code the memory command raises is explained by its own errors or the shared list', async () => {
  const source = await readFile(new URL('../src/commands/memory.mjs', import.meta.url), 'utf8')
  const raised = [...new Set([...source.matchAll(/AtagentError\(\s*'([A-Za-z]+)'/g)].map((m) => m[1]))]
  for (const code of raised) assert.ok(memoryCommand.errors[code] || new RegExp(`^  ${code}\\b`, 'm').test(TOPICS.errors), code)
})

test('the memory database holds only the memory tables', async () => {
  const dir = await home()
  await atagent(['memory', 'add', 'x'], { dir })
  const db = new DatabaseSync(join(dir, 'memory.db'), { readOnly: true })
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'memory_fts_%'").all().map((r) => r.name).sort()
    assert.deepEqual(tables, ['memory', 'memory_fts'])
  } finally {
    db.close()
  }
})
