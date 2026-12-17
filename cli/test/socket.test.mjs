import { test } from 'node:test'
import assert from 'node:assert/strict'
import { realNet } from '../src/net.mjs'

// A WebSocket constructor that records what it was asked to open.
function recorder() {
  const opened = []
  class Socket {
    constructor(url, protocols) {
      opened.push({ url: String(url), protocols })
      this.url = String(url)
    }
  }
  return { opened, Socket }
}

const publicLookup = async (host) => (host === 'inside.example' ? [{ address: '10.1.2.3', family: 4 }] : [{ address: '93.184.216.34', family: 4 }])

test('a socket opens only to a public wss address, with the subprotocol asked for', async () => {
  const { opened, Socket } = recorder()
  const net = realNet({}, { lookup: publicLookup, WebSocket: Socket })
  const socket = await net.openSocket('wss://stream.example/xrpc/a.b.c?x=1', ['xrpc.v1.json'])
  assert.equal(socket.url, 'wss://stream.example/xrpc/a.b.c?x=1')
  assert.deepEqual(opened, [{ url: 'wss://stream.example/xrpc/a.b.c?x=1', protocols: ['xrpc.v1.json'] }])
})

test('a socket to plain ws, https, a private or a local address is refused before anything is opened', async () => {
  const { opened, Socket } = recorder()
  const net = realNet({}, { lookup: publicLookup, WebSocket: Socket })
  for (const url of ['ws://stream.example/x', 'https://stream.example/x', 'wss://127.0.0.1/x', 'wss://[::1]/x', 'wss://inside.example/x', 'wss://printer.local/x', 'wss://localhost/x']) {
    await assert.rejects(net.openSocket(url, ['xrpc.v1.json']), { code: 'AddressRefused' }, url)
  }
  assert.equal(opened.length, 0)
})

test('the local test network switch lets a socket reach ws and loopback', async () => {
  const { opened, Socket } = recorder()
  const net = realNet({ ATAGENT_ALLOW_HTTP: '1' }, { lookup: async () => [{ address: '127.0.0.1', family: 4 }], WebSocket: Socket })
  await net.openSocket('ws://localhost:6008/subscribe', [])
  assert.equal(opened.length, 1)
})

test('a refused redirect carries where it pointed, for a caller that checks what it gets', async () => {
  const net = realNet({}, { lookup: publicLookup, fetch: async () => new Response(null, { status: 302, headers: { location: '/files/abc?sig=1' } }) })
  await assert.rejects(net.fetch('https://pds.example/xrpc/com.atproto.sync.getBlob'), (err) => {
    assert.equal(err.code, 'RedirectRefused')
    assert.equal(err.location, 'https://pds.example/files/abc?sig=1')
    return true
  })
})

test('the real network has a socket opener by default', () => {
  assert.equal(typeof realNet({}).openSocket, 'function')
})
