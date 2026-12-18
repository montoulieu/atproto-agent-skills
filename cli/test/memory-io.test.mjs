// Tests memory export and import: owner-only JSON files, stdout export,
// duplicate/invalid/secret item skipping, and file format/existence errors.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fakeNet } from './helpers.mjs'
import { ALICE, home, atagent } from './support/memory-fixture.mjs'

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
