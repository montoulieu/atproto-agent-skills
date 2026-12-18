// Shared fixture helpers for the CLI integration tests in cli/test/main-*.test.mjs.
// Provides a stand-in network world, CLI runner, fake session, temp record files, and seeded audit logs.

import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../../src/main.mjs'
import { XrpcError, xrpcUrl } from '../../src/xrpc.mjs'
import { fakeNet, didDoc, getRecordUrl } from '../helpers.mjs'
import { openStore } from '../../src/store.mjs'
import { appendEntry } from '../../src/journal.mjs'

export const ALICE = 'did:plc:alice111'
export const PDS = 'https://pds.test'
export const NOTE = 'test.example.note'
export const SPACE_URI = `at:space/did:plc:owner/com.example.lists.list/groceries/${ALICE}/com.example.lists.item/3kaaa`

export const noteSchema = {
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

export function world(extraHttp = {}) {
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
export async function atagent(args, { net = world(), session, home, now = '2026-12-16T10:01:00.000Z' } = {}) {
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

export function fakeSession({ scope = `atproto repo:${NOTE}` } = {}) {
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

export async function recordFile(record) {
  const path = join(await mkdtemp(join(tmpdir(), 'atagent-rec-')), 'record.json')
  await writeFile(path, JSON.stringify(record))
  return path
}

export async function logWith(entries) {
  const home = join(await mkdtemp(join(tmpdir(), 'atagent-log-')), 'state')
  const store = await openStore(home)
  const made = entries.map(([entry, at]) => appendEntry(store, entry, new Date(at)))
  store.close()
  return { home, ids: made.map((e) => e.id) }
}
