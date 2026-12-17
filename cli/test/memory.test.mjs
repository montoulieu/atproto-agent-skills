import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { run } from '../src/main.mjs'
import { openMemory, looksSecret, memoryPath } from '../src/commands/memory.mjs'
import { command as memoryCommand } from '../src/commands/memory.mjs'
import { TOPICS } from '../src/help.mjs'
import { fakeNet, didDoc } from './helpers.mjs'

const ALICE = 'did:plc:alice111'

const world = () =>
  fakeNet({
    txt: { '_atproto.alice.test': [`did=${ALICE}`] },
    http: { [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, handle: 'alice.test', pds: 'https://pds.test' }) },
  })

async function home() {
  return join(await mkdtemp(join(tmpdir(), 'atagent-memory-')), 'state')
}

async function atagent(args, { dir, net = world(), now = '2026-12-17T10:00:00.000Z' } = {}) {
  const out = []
  const err = []
  const code = await run(args, { now: () => new Date(now), env: { ATAGENT_HOME: dir ?? (await home()) }, net, stdout: (s) => out.push(s), stderr: (s) => err.push(s) })
  const parse = (text) => {
    try {
      return JSON.parse(text)
    } catch {
      return undefined
    }
  }
  const stderr = err.join('')
  return { code, stdout: out.join(''), stderr, json: parse(out.join('')), error: parse(stderr.split('\n').filter((l) => l.startsWith('{')).join('')) }
}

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

test('text that looks like a secret is refused with LooksSecret, and --confirm does not change that', async () => {
  const dir = await home()
  for (const text of ['my password is hunter2', 'card 4111 1111 1111 1111', 'key sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345']) {
    const res = await atagent(['memory', 'add', text, '--confirm'], { dir })
    assert.equal(res.code, 1, text)
    assert.equal(res.error.error, 'LooksSecret')
    assert.match(res.error.hint, /not.*keep.*secret|no place for/i)
    assert.doesNotMatch(res.stderr, /hunter2|4111|abcdefghijklmnop/)
  }
  const listed = await atagent(['memory', 'list'], { dir })
  assert.deepEqual(listed.json.items, [])
})

test('a secret is refused in an update, and in the topic or tags as well as the text', async () => {
  const dir = await home()
  const { json } = await atagent(['memory', 'add', 'Bank is ING'], { dir })
  const update = await atagent(['memory', 'update', json.item.id, 'PIN is 4821'], { dir })
  assert.equal(update.error.error, 'LooksSecret')
  const tagged = await atagent(['memory', 'add', 'login details', '--tag', 'password: Tr0ub4dor&3'], { dir })
  assert.equal(tagged.error.error, 'LooksSecret')
  assert.equal((await atagent(['memory', 'get', json.item.id], { dir })).json.item.text, 'Bank is ING')
})

test('looksSecret catches the kinds of secret on its list and leaves ordinary notes alone', () => {
  const secret = [
    ['my password is hunter2', 'a password'],
    ['Password: correct-horse', 'a password'],
    ['wifi passphrase is purplemonkeydishwasher', 'a password'],
    ['the door code is 1234', 'a code'],
    ['PIN 4821', 'a code'],
    ['api_key=abcd1234efgh5678', 'a key or token'],
    ['token: ghp_0123456789abcdefghijklmnopqrstuvwxyz', 'a key or token'],
    ['AKIAIOSFODNN7EXAMPLE', 'a key or token'],
    ['xoxb-123456789012-abcdefghijkl', 'a key or token'],
    ['sk_live_0123456789abcdefABCDEF', 'a key or token'],
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop', 'a key or token'],
    ['Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456', 'a key or token'],
    ['app password abcd-efgh-ijkl-mnop', 'an app password'],
    ['-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk=\n-----END OPENSSH PRIVATE KEY-----', 'a private key'],
    ['visa 4111-1111-1111-1111 exp 12/29', 'a card number'],
    ['5500 0000 0000 0004', 'a card number'],
    ['SSN 123-45-6789', 'a government id number'],
    ['passport number X1234567', 'a government id number'],
    ['IBAN GB82 WEST 1234 5698 7654 32', 'a bank account number'],
    ['recovery phrase: abandon ability able about above absent', 'a recovery phrase'],
  ]
  for (const [text, kind] of secret) assert.equal(looksSecret(text)?.kind, kind, text)
  const plain = [
    'Prefers oat milk in coffee',
    'The password manager is 1Password',
    'Reset the router password is on the to-do list',
    'Their password is stored in the family vault',
    'Order number 12345678 shipped on Monday',
    'Call back at +32 470 12 34 56',
    'Commit 3f2a9c1d4e5b6a7c8d9e0f1a2b3c4d5e6f7a8b9c is deployed',
    'Flight KL1234 leaves at 07:40',
    'The tokens for the arcade are in the drawer',
    'Book ISBN 9780140449136',
  ]
  for (const text of plain) assert.equal(looksSecret(text), null, text)
})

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

test('memory export writes every item as JSON to an owner-only file, and import brings them back once', async () => {
  const from = await home()
  await atagent(['memory', 'add', 'Prefers tea', '--kind', 'preference', '--tag', 'drinks'], { dir: from })
  await atagent(['memory', 'add', 'Lives in Ghent', '--kind', 'fact', '--for', ALICE], { dir: from, net: fakeNet() })
  const out = join(await mkdtemp(join(tmpdir(), 'atagent-memory-out-')), 'memory.json')
  const exported = await atagent(['memory', 'export', '--out', out], { dir: from })
  assert.equal(exported.code, 0, exported.stderr)
  assert.equal(exported.json.items, 2)
  assert.equal((await stat(out)).mode & 0o777, 0o600)
  const file = JSON.parse(await readFile(out, 'utf8'))
  assert.equal(file.items.length, 2)
  assert.equal((await atagent(['memory', 'export', '--out', out], { dir: from })).error.error, 'FileExists')

  const to = await home()
  const first = await atagent(['memory', 'import', out], { dir: to })
  assert.equal(first.code, 0, first.stderr)
  assert.equal(first.json.imported, 2)
  const again = await atagent(['memory', 'import', out], { dir: to })
  assert.equal(again.json.imported, 0)
  assert.equal(again.json.duplicates, 2)
  const items = (await atagent(['memory', 'list'], { dir: to })).json.items
  assert.deepEqual(items.map((i) => i.text).sort(), ['Lives in Ghent', 'Prefers tea'])
  assert.equal(items.find((i) => i.text === 'Lives in Ghent').for, ALICE)
})

test('memory export with no --out prints the items', async () => {
  const dir = await home()
  await atagent(['memory', 'add', 'Prefers tea'], { dir })
  const res = await atagent(['memory', 'export'], { dir })
  assert.equal(res.json.format, 'atagent-memory')
  assert.equal(res.json.items[0].text, 'Prefers tea')
})

test('memory import skips the same text kept under a new id, items that are not valid, and secrets', async () => {
  const dir = await home()
  await atagent(['memory', 'add', 'Prefers tea', '--kind', 'preference'], { dir })
  const path = join(await mkdtemp(join(tmpdir(), 'atagent-memory-in-')), 'in.json')
  await writeFile(
    path,
    JSON.stringify({
      items: [
        { id: 'other-id', kind: 'preference', text: 'Prefers tea', tags: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
        { kind: 'fact', text: 'Has two cats' },
        { kind: 'weird', text: 'Bad kind' },
        { kind: 'note', text: 'my password is hunter2' },
        { kind: 'note' },
        'not an item',
      ],
    }),
  )
  const res = await atagent(['memory', 'import', path], { dir })
  assert.equal(res.code, 0, res.stderr)
  assert.equal(res.json.imported, 1)
  assert.equal(res.json.duplicates, 1)
  assert.deepEqual(res.json.skipped.map((s) => s.index), [2, 3, 4, 5])
  assert.match(res.json.skipped.find((s) => s.index === 3).reason, /secret/)
  assert.doesNotMatch(res.stdout, /hunter2/)
  const cats = (await atagent(['memory', 'search', 'cats'], { dir })).json.items[0]
  assert.equal(cats.source, 'memory import')
})

test('memory import refuses a file that is not memory, or is not there', async () => {
  const dir = await home()
  const path = join(await mkdtemp(join(tmpdir(), 'atagent-memory-in-')), 'in.json')
  await writeFile(path, '{"hello": 1}')
  assert.equal((await atagent(['memory', 'import', path], { dir })).error.error, 'NotMemoryFile')
  await writeFile(path, 'not json')
  assert.equal((await atagent(['memory', 'import', path], { dir })).error.error, 'InvalidJson')
  assert.equal((await atagent(['memory', 'import', path + '.missing'], { dir })).error.error, 'FileNotFound')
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
