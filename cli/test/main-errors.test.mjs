// CLI tests for structured error codes, network/server failures, rate limits,
// inactive repositories, missing files, and server scope errors.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { XrpcError, xrpcUrl } from '../src/xrpc.mjs'
import { xrpcError } from './helpers.mjs'
import { ALICE, PDS, NOTE, world, atagent, fakeSession } from './support/main-fixture.mjs'

test('a DID with no document fails with the code DidNotFound', async () => {
  const r = await atagent(['whois', 'did:plc:nobody999'])
  assert.equal(r.code, 1)
  assert.equal(r.error.error, 'DidNotFound')
})

test('a handle that does not resolve fails with the code HandleNotFound', async () => {
  const r = await atagent(['whois', 'nobody.test'])
  assert.equal(r.code, 1)
  assert.equal(r.error.error, 'HandleNotFound')
})

test('a record type with no published Lexicon fails with the code LexiconNotFound and says how to go on', async () => {
  const r = await atagent(['lex', 'org.unpublished.thing'])
  assert.equal(r.code, 1)
  assert.equal(r.error.error, 'LexiconNotFound')
  assert.match(r.error.hint, /--schema/)
})

test('something that is neither a handle nor a DID fails with the code InvalidIdentifier', async () => {
  const r = await atagent(['whois', 'not a handle'])
  assert.equal(r.code, 1)
  assert.equal(r.error.error, 'InvalidIdentifier')
})

test('a malformed record address fails with the code InvalidUri', async () => {
  const r = await atagent(['get', 'https://example.com/x'])
  assert.equal(r.code, 1)
  assert.equal(r.error.error, 'InvalidUri')
})

// --- failures that are not answers ---

const fetchFailed = (code, hostname) => new TypeError('fetch failed', { cause: Object.assign(new Error(`getaddrinfo ${code} ${hostname}`), { code, hostname }) })

test('a server that cannot be reached is "could not find out", and the error names the host', async () => {
  const net = world()
  net.fetch = async () => {
    throw fetchFailed('ENOTFOUND', 'plc.test')
  }
  const res = await atagent(['whois', ALICE], { net })
  assert.equal(res.code, 1)
  const error = JSON.parse(res.stderr)
  assert.equal(error.error, 'ServerUnreachable')
  assert.match(error.message, /plc\.test/)
  assert.match(error.message, /ENOTFOUND/)
  assert.match(error.hint, /not an answer/)
})

test('a server that does not answer in time is reported the same way', async () => {
  const net = world()
  net.fetch = async () => {
    throw Object.assign(new DOMException('The operation was aborted due to timeout', 'TimeoutError'), { host: 'plc.test' })
  }
  const error = JSON.parse((await atagent(['whois', ALICE], { net })).stderr)
  assert.equal(error.error, 'ServerUnreachable')
  assert.match(error.message, /plc\.test/)
  assert.match(error.message, /in time/)
})

test('a fault inside the tool is not passed off as a connection failure', async () => {
  const net = world()
  net.fetch = async () => {
    throw new TypeError("Cannot read properties of undefined (reading 'x')")
  }
  const error = JSON.parse((await atagent(['whois', ALICE], { net })).stderr)
  assert.equal(error.error, 'TypeError')
})

test('a record file that is not there says so, and says what to give instead', async () => {
  const res = await atagent(['validate', NOTE, '/no/such/file.json'])
  assert.equal(res.code, 1)
  const error = JSON.parse(res.stderr)
  assert.equal(error.error, 'FileNotFound')
  assert.match(error.message, /\/no\/such\/file\.json/)
  assert.match(error.hint, /"-"/)
})

// --- servers that say no ---

test('a rate limit says how long to wait and not to loop', async () => {
  const limited = new Response(JSON.stringify({ error: 'RateLimitExceeded', message: 'Rate Limit Exceeded' }), { status: 429, headers: { 'retry-after': '120' } })
  const net = world({ [xrpcUrl(PDS, 'com.atproto.repo.describeRepo', { repo: ALICE })]: limited })
  const res = await atagent(['describe', 'alice.test'], { net })
  assert.equal(res.error.error, 'RateLimitExceeded')
  assert.match(res.error.hint, /120 seconds|2 minutes/)
  assert.match(res.error.hint, /loop/)
})

test('an account that is not active is reported as that, not as a missing record', async () => {
  for (const [code, word] of [['RepoTakendown', /taken down/], ['RepoDeactivated', /deactivated/], ['RepoSuspended', /suspended/]]) {
    const net = world({ [xrpcUrl(PDS, 'com.atproto.repo.describeRepo', { repo: ALICE })]: xrpcError(code, 'Repo is not available') })
    const res = await atagent(['describe', 'alice.test'], { net })
    assert.equal(res.error.error, code)
    assert.match(res.error.hint, word)
  }
})

test('a server that says the sign-in does not cover a call gets a hint to ask the person', async () => {
  const session = fakeSession()
  session.call = async () => {
    throw new XrpcError({ status: 403, error: 'ScopeMissingError', message: 'Missing required scope "rpc:app.example.getThing?aud=did:web:svc.test%23svc"', nsid: 'app.example.getThing', host: PDS })
  }
  const res = await atagent(['call', 'query', 'app.example.getThing'], { session })
  assert.equal(res.error.error, 'ScopeMissingError')
  assert.match(res.error.hint, /ask the person/i)
  assert.match(res.error.hint, /atagent login/)
})
