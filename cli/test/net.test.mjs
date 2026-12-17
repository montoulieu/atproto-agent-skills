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

// --- IPv6: every form that reaches a private or local IPv4, or a non-global range ---

const PRIVATE_V6 = [
  '::', // unspecified
  '::1', // loopback
  '0:0:0:0:0:0:0:1', // loopback, written out
  '::ffff:127.0.0.1', // IPv4-mapped, dotted
  '::ffff:7f00:1', // IPv4-mapped, hex (what WHATWG URL writes)
  '::ffff:a9fe:a9fe', // IPv4-mapped cloud metadata 169.254.169.254
  '::ffff:0a00:0001', // IPv4-mapped 10.0.0.1
  '0:0:0:0:0:ffff:c0a8:0101', // IPv4-mapped 192.168.1.1, written out
  '::ffff:0:7f00:1', // IPv4-translated (SIIT) 127.0.0.1
  '::127.0.0.1', // IPv4-compatible, dotted
  '::7f00:1', // IPv4-compatible, hex
  '::8.8.8.8', // IPv4-compatible, deprecated: refused whatever it wraps
  '64:ff9b::7f00:1', // NAT64
  '64:ff9b::808:808', // NAT64 of a public address: still refused
  '64:ff9b:1::1', // local-use NAT64
  '2002:7f00:1::', // 6to4 wrapping 127.0.0.1
  '2002:808:808::1', // 6to4 of a public address: refused, 6to4 is deprecated
  '2001:0:4136:e378:8000:63bf:3fff:fdd2', // Teredo
  '100::1', // discard-only
  'fc00::1', // unique-local
  'fd12:3456::1', // unique-local
  'fe80::1', // link-local
  'febf::1', // link-local, top of range
  'fec0::1', // site-local
  'feff::1', // site-local, top of range
  'ff02::1', // multicast
  '2001:db8::1', // documentation
]

const PUBLIC_V6 = ['2606:4700:4700::1111', '2001:4860:4860::8888', '2a00:1450:4001:80b::200e']

test('a private or local IPv6 address in the URL is refused, in any spelling', async () => {
  let sent = 0
  const net = realNet({}, { fetch: async () => (sent++, new Response('{}')), lookup: async () => [{ address: '93.184.216.34', family: 4 }] })
  for (const address of PRIVATE_V6) {
    await assert.rejects(net.fetch(`https://[${address}]/x`), { code: 'AddressRefused' }, address)
  }
  assert.equal(sent, 0)
  for (const address of PUBLIC_V6) await net.fetch(`https://[${address}]/x`)
  assert.equal(sent, PUBLIC_V6.length)
})

test('a name that resolves to a private or local IPv6 address is refused, in any spelling', async () => {
  let sent = 0
  for (const address of [...PRIVATE_V6, 'fe80::1%en0']) {
    const net = realNet({}, { fetch: async () => (sent++, new Response('{}')), lookup: async () => [{ address, family: 6 }] })
    await assert.rejects(net.fetch('https://pds.example/x'), { code: 'AddressRefused' }, address)
  }
  assert.equal(sent, 0)
  for (const address of PUBLIC_V6) {
    const net = realNet({}, { fetch: async () => (sent++, new Response('{}')), lookup: async () => [{ address, family: 6 }] })
    await net.fetch('https://pds.example/x')
  }
  assert.equal(sent, PUBLIC_V6.length)
})

test('every private IPv4 range is still refused, and a public one allowed', async () => {
  let sent = 0
  const net = realNet({}, { fetch: async () => (sent++, new Response('{}')), lookup: async () => [] })
  for (const address of ['0.0.0.0', '10.0.0.1', '127.0.0.1', '100.64.0.1', '100.127.255.255', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.0.1', '192.0.0.8', '198.18.0.1', '198.19.255.255', '224.0.0.1', '255.255.255.255']) {
    await assert.rejects(net.fetch(`https://${address}/x`), { code: 'AddressRefused' }, address)
  }
  assert.equal(sent, 0)
  for (const address of ['8.8.8.8', '93.184.216.34', '172.32.0.1', '100.128.0.1']) await net.fetch(`https://${address}/x`)
  assert.equal(sent, 4)
})
