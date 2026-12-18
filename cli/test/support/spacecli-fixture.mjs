// Shared Space CLI test fixture: mock multi-server world, common identities,
// schemas, scopes, temp JSON helper, and CLI runner for cli/test/spacecli*.test.mjs.

import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../../src/main.mjs'
import { spaceWorld } from '../spacehost.mjs'

export const ALICE = 'did:plc:alice'
export const BOB = 'did:plc:bob'
export const TYPE = 'com.example.lists.list'
export const ITEM = 'com.example.lists.item'
export const SPACE = `at:space/${ALICE}/${TYPE}/groceries`
export const item = (text) => ({ text, createdAt: '2026-12-17T10:00:00.000Z' })

export const itemSchema = {
  lexicon: 1,
  id: ITEM,
  defs: { main: { type: 'record', key: 'tid', record: { type: 'object', required: ['text', 'createdAt'], properties: { text: { type: 'string' }, createdAt: { type: 'string', format: 'datetime' } } } } },
}
export const listSchema = { lexicon: 1, id: TYPE, defs: { main: { type: 'space', key: 'any', title: 'Example List', collections: [ITEM] } } }

export const full = `atproto space:${TYPE}?authority=${ALICE}&skey=groceries&collection=${ITEM}&action=read&action=create&action=update&action=delete`
export const owner = `atproto space:${TYPE}?collection=${ITEM}&action=read&action=create&action=update&action=delete&manage=create&manage=update&manage=delete`

export async function tmpFile(name, value) {
  const path = join(await mkdtemp(join(tmpdir(), 'atagent-space-')), name)
  await writeFile(path, JSON.stringify(value))
  return path
}

export async function world() {
  const w = await spaceWorld({ [ALICE]: 'https://one.test', [BOB]: 'https://two.test' }, { 'alice.test': ALICE, 'bob.test': BOB })
  const policy = { $type: 'com.atproto.memberspace.policy', publishPolicy: true, publishMembers: true }
  w.addSpace(SPACE, { policy, members: { [BOB]: { read: true, write: true } } })
  // The owner publishes the policy, so members can see the Space is not open.
  w.put(SPACE, ALICE, 'com.atproto.space.policy', 'self', { policy })
  w.put(SPACE, ALICE, ITEM, '3kaaa', { $type: ITEM, ...item('oat milk') })
  w.put(SPACE, BOB, ITEM, '3kbbb', { $type: ITEM, ...item('coffee') })
  return w
}

export async function atagent(args, { w, session, home } = {}) {
  const out = []
  const err = []
  const dir = home ?? join(await mkdtemp(join(tmpdir(), 'atagent-spacecli-')), 'state')
  const code = await run(args, {
    now: () => new Date('2026-12-17T10:01:00.000Z'),
    env: { ATAGENT_HOME: dir },
    net: w?.net,
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    openSession: session ? async () => session : undefined,
  })
  const parse = (text) => {
    try {
      return JSON.parse(text)
    } catch {
      return undefined
    }
  }
  const stderr = err.join('')
  return { code, stdout: out.join(''), stderr, json: parse(out.join('')), error: parse(stderr.split('\n').filter((l) => l.startsWith('{')).join('')), home: dir }
}
