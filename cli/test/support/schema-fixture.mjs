// Shared fixtures, fake network/session builders, and CLI runner for schema*.test.mjs.

import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../../src/main.mjs'
import { XrpcError } from '../../src/xrpc.mjs'
import { fakeNet, didDoc, getRecordUrl, xrpcError } from '../helpers.mjs'

export const ALICE = 'did:plc:alice111'
export const OTHER = 'did:plc:other222'
export const ATP = 'did:plc:atproto333'
export const PDS = 'https://pds.test'
export const SCHEMA = 'com.atproto.lexicon.schema'
export const PUBLISH_SCOPE = `repo:${SCHEMA}?action=create&action=update`

export const strongRef = {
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
export function book(extra = {}) {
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

export const published = (doc, cid = 'bafypublished') => ({ uri: `at://${ALICE}/${SCHEMA}/${doc.id}`, cid, value: { $type: SCHEMA, ...doc } })

export function world({ txt = {}, http = {} } = {}) {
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
export function aliceWorld({ book: doc, txt = { '_lexicon.example.com': [`did=${ALICE}`] }, http = {} } = {}) {
  return world({
    txt,
    http: {
      [getRecordUrl(PDS, ALICE, SCHEMA, 'com.example.book')]: doc ? published(doc) : xrpcError('RecordNotFound', 'Could not locate record'),
      ...http,
    },
  })
}

export function failingDns(net) {
  return {
    ...net,
    resolveTxt: async (name) => {
      const err = new Error(`queryTxt ESERVFAIL ${name}`)
      err.code = 'ESERVFAIL'
      throw err
    },
  }
}

export async function atagent(args, { net = world(), session, home } = {}) {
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

export async function folder() {
  return mkdtemp(join(tmpdir(), 'atagent-lex-'))
}

export async function file(doc, name = 'schema.json') {
  const path = join(await folder(), name)
  await writeFile(path, typeof doc === 'string' ? doc : JSON.stringify(doc))
  return path
}

// A signed-in account whose public repository is a Map of schema records:
// record key -> { value, cid }.
export function fakeSession({ scope = `atproto ${PUBLISH_SCOPE}`, repo = new Map() } = {}) {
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

export const writes = (session) => session.calls.filter((c) => c.kind === 'procedure')

// Replace the starting text so the schema is finished.
export function finish(value) {
  if (typeof value === 'string') return value.startsWith('TODO') ? 'Filled in. Does not require authentication.' : value
  if (Array.isArray(value)) return value.map(finish)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, finish(v)]))
  return value
}
