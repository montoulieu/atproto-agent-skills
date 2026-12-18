// CLI tests for public read, identity, discovery, and record validation commands:
// whois, agent, get, describe, ls, lex, validate, uses, find, and network notices.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../src/main.mjs'
import { xrpcUrl } from '../src/xrpc.mjs'
import { fakeNet, didDoc, getRecordUrl } from './helpers.mjs'
import { ALICE, PDS, NOTE, world, atagent, recordFile } from './support/main-fixture.mjs'

test('whois prints the identity as JSON', async () => {
  const { code, json } = await atagent(['whois', 'alice.test'])
  assert.equal(code, 0)
  assert.deepEqual(json, {
    did: ALICE,
    handle: 'alice.test',
    handleVerified: true,
    pds: PDS,
    agentOf: [],
    active: 'unknown',
    services: [{ service: `${ALICE}#atproto_pds`, type: 'AtprotoPersonalDataServer', endpoint: PDS }],
  })
})

test('agent reports whether the account is a confirmed agent', async () => {
  const { json } = await atagent(['agent', ALICE])
  assert.equal(json.isAgent, false)
})

test('get reads a record, resolving a handle in the URI', async () => {
  const { json, stderr } = await atagent(['get', `at://alice.test/${NOTE}/n1`])
  assert.equal(json.value.text, 'hi')
  // The fake account publishes no signing key, so nothing was checked.
  assert.equal(json.verified, false)
  assert.match(stderr, /^note: .*not checked/m)
})

test('describe lists the collections in a repository', async () => {
  const { json } = await atagent(['describe', 'alice.test'])
  assert.deepEqual(json.collections, [NOTE])
})

test('ls lists records and passes the limit through', async () => {
  const { json } = await atagent(['ls', 'alice.test', NOTE, '--limit', '2'])
  assert.equal(json.records.length, 1)
  assert.equal(json.cursor, 'next')
})

test('lex prints the schema found on the network', async () => {
  const { json } = await atagent(['lex', NOTE])
  assert.equal(json.schema.id, NOTE)
  assert.equal(json.publisher, ALICE)
})

test('validate accepts a good record and exits 0', async () => {
  const { code, json } = await atagent(['validate', NOTE, await recordFile({ text: 'ok' })])
  assert.equal(code, 0)
  assert.equal(json.valid, true)
})

test('validate rejects a bad record and exits 1', async () => {
  const { code, json } = await atagent(['validate', NOTE, await recordFile({ nope: 1 })])
  assert.equal(code, 1)
  assert.equal(json.valid, false)
})

test('validate checks createdAt against the clock and honours --as-dated', async () => {
  const datedSchema = {
    lexicon: 1,
    id: NOTE,
    defs: {
      main: {
        type: 'record',
        key: 'tid',
        record: {
          type: 'object',
          required: ['text', 'createdAt'],
          properties: { text: { type: 'string' }, createdAt: { type: 'string', format: 'datetime' } },
        },
      },
    },
  }
  const net = world({
    [getRecordUrl(PDS, ALICE, 'com.atproto.lexicon.schema', NOTE)]: {
      uri: 'x',
      cid: 'y',
      value: { $type: 'com.atproto.lexicon.schema', ...datedSchema },
    },
  })
  const stale = await recordFile({ text: 'old', createdAt: '2020-01-01T00:00:00Z' })
  const bad = await atagent(['validate', NOTE, stale], { net })
  assert.equal(bad.code, 1)
  assert.equal(bad.json.valid, false)
  assert.match(bad.json.error, /createdAt/)
  assert.match(bad.json.hint, /--as-dated/)

  const ok = await atagent(['validate', NOTE, stale, '--as-dated'], { net })
  assert.equal(ok.code, 0, ok.stderr)
  assert.equal(ok.json.valid, true)
})

test('uses prints how many accounts hold a record type', async () => {
  const net = world({
    [xrpcUrl('https://relay.test', 'com.atproto.sync.listReposByCollection', { collection: NOTE, limit: 500 })]: { repos: [{ did: ALICE }] },
  })
  const { code, json } = await atagent(['uses', NOTE], { net })
  assert.equal(code, 0)
  assert.equal(json.accounts, 1)
  assert.deepEqual(json.sample, [ALICE])
})

test('find takes the words as one phrase or as separate arguments', async () => {
  const net = world({
    'https://schemas.test/mcp': { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'nothing' }] } },
    'https://apps.test/api/apps?q=reading+notes': { apps: [] },
  })
  const { code, json } = await atagent(['find', 'reading', 'notes'], { net })
  assert.equal(code, 0)
  assert.equal(json.query, 'reading notes')
  assert.deepEqual(json.recordTypes, [])
})

// --- a handle nobody confirmed, and settings that leave the real network ---

test('reading by a handle its account does not claim says so', async () => {
  const net = fakeNet({
    txt: { '_atproto.oneway.test': [`did=${ALICE}`] },
    http: {
      [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, handle: 'alice.test', pds: 'https://pds.test' }),
      [`https://pds.test/xrpc/com.atproto.repo.describeRepo?repo=${encodeURIComponent(ALICE)}`]: { did: ALICE, handle: 'alice.test', collections: [NOTE] },
    },
  })
  const res = await atagent(['describe', 'oneway.test'], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.match(res.stderr, /oneway\.test.*not confirmed/)
})

test('a run that is not on the real network says so', async () => {
  const out = []
  const err = []
  await run(['whois', 'did:plc:nobody'], { env: { ATAGENT_HOME: join(await mkdtemp(join(tmpdir(), 'atagent-ts-')), 's'), ATAGENT_PLC_URL: 'http://localhost:1' }, net: { ...fakeNet(), testSettings: ['ATAGENT_PLC_URL'] }, stdout: (s) => out.push(s), stderr: (s) => err.push(s) })
  assert.match(err.join(''), /test settings.*ATAGENT_PLC_URL/)
})

test('whois lists the services an account names and whether the account is active', async () => {
  const doc = didDoc({ did: ALICE, handle: 'alice.test', pds: PDS })
  doc.service.push({ id: '#bsky_appview', type: 'BskyAppView', serviceEndpoint: 'https://api.test' })
  const net = world({
    [`https://plc.test/${ALICE}`]: doc,
    [xrpcUrl(PDS, 'com.atproto.sync.getRepoStatus', { did: ALICE })]: { did: ALICE, active: false, status: 'deactivated' },
  })
  const res = await atagent(['whois', 'alice.test'], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.json.services, [
    { service: `${ALICE}#atproto_pds`, type: 'AtprotoPersonalDataServer', endpoint: PDS },
    { service: `${ALICE}#bsky_appview`, type: 'BskyAppView', endpoint: 'https://api.test' },
  ])
  assert.equal(res.json.active, false)
  assert.equal(res.json.status, 'deactivated')
})

test('whois says "unknown" when the server will not say whether the account is active', async () => {
  const res = await atagent(['whois', 'alice.test'])
  assert.equal(res.json.active, 'unknown')
})
