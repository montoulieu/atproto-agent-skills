import { test } from 'node:test'
import assert from 'node:assert/strict'
import { realNet } from '../src/net.mjs'
import { readXrpcResponse } from '../src/xrpc.mjs'

test('a request that fails carries the host it was for, and nothing else of the address', async () => {
  const net = realNet({}, {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetch: async () => {
      throw new TypeError('fetch failed')
    },
  })
  await assert.rejects(net.fetch('https://pds.example/xrpc/a.b.c?repo=did:plc:abc'), (err) => err.host === 'pds.example' && !JSON.stringify(err).includes('did:plc:abc'))
})

test('every request is given a time limit', async () => {
  let seen
  const net = realNet({}, {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetch: async (url, init) => {
      seen = init
      return new Response('{}')
    },
  })
  await net.fetch('https://pds.example/')
  assert.ok(seen.signal instanceof AbortSignal)
})

// --- an address taken from someone else's data is not followed anywhere ---

const answering = (res, lookups = {}) =>
  realNet({}, { fetch: async () => res, lookup: async (host) => lookups[host] ?? [{ address: '93.184.216.34', family: 4 }] })

test('a redirect is refused, and the error says where it pointed', async () => {
  const net = answering(new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:9/latest/meta-data' } }))
  await assert.rejects(net.fetch('https://pds.example/xrpc/a.b.c'), (err) => {
    assert.equal(err.code, 'RedirectRefused')
    assert.match(err.message, /pds\.example/)
    assert.match(err.message, /127\.0\.0\.1/)
    return true
  })
})

test('requests are sent with redirects switched off', async () => {
  let seen
  const net = realNet({}, { fetch: async (url, init) => ((seen = init), new Response('{}')), lookup: async () => [{ address: '93.184.216.34', family: 4 }] })
  await net.fetch('https://pds.example/')
  assert.equal(seen.redirect, 'manual')
})

test('plain http and private addresses are refused before anything is sent', async () => {
  let sent = 0
  const net = realNet({}, {
    fetch: async () => (sent++, new Response('{}')),
    lookup: async (host) => (host === 'inside.example' ? [{ address: '10.1.2.3', family: 4 }] : [{ address: '93.184.216.34', family: 4 }]),
  })
  for (const url of [
    'http://pds.example/xrpc/a.b.c',
    'https://127.0.0.1/xrpc/a.b.c',
    'https://localhost/x',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/x',
    'https://192.168.1.10/x',
    'https://inside.example/x',
    'https://printer.local/x',
  ]) {
    await assert.rejects(net.fetch(url), { code: 'AddressRefused' }, url)
  }
  assert.equal(sent, 0)
  await net.fetch('https://pds.example/x')
  assert.equal(sent, 1)
})

test('the local test network switch allows http and loopback, and says it is on', async () => {
  let sent = 0
  const net = realNet({ ATAGENT_ALLOW_HTTP: '1' }, { fetch: async () => (sent++, new Response('{}')), lookup: async () => [{ address: '127.0.0.1', family: 4 }] })
  await net.fetch('http://localhost:2583/xrpc/a.b.c')
  assert.equal(sent, 1)
  assert.deepEqual(net.testSettings, ['ATAGENT_ALLOW_HTTP'])
  assert.deepEqual(realNet({}).testSettings, [])
})

test('a rate-limited answer carries how long to wait', async () => {
  const soon = Math.floor(Date.now() / 1000) + 90
  for (const [headers, least, most] of [[{ 'retry-after': '30' }, 30, 30], [{ 'ratelimit-reset': String(soon) }, 85, 91]]) {
    const res = new Response(JSON.stringify({ error: 'RateLimitExceeded' }), { status: 429, headers })
    await assert.rejects(readXrpcResponse(res, { nsid: 'a.b.c', host: 'https://pds.example' }), (err) => {
      assert.equal(err.status, 429)
      assert.ok(err.retryAfter >= least && err.retryAfter <= most, String(err.retryAfter))
      return true
    })
  }
})
