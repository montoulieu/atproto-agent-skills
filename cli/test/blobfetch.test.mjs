import { test } from 'node:test'
import assert from 'node:assert/strict'
import { realNet } from '../src/net.mjs'
import { fetchBlob, sha256Of } from '../src/blobfetch.mjs'
import { blobCid } from './carfile.mjs'
import { sha256 } from '../src/car.mjs'

// The real network with a stand-in for the wire: each address answers from
// the table, and every address asked for is noted.
function wire(answers, lookups = {}) {
  const sent = []
  const net = realNet({}, {
    fetch: async (url) => {
      sent.push(String(url))
      const answer = answers[String(url)]
      return typeof answer === 'function' ? answer() : (answer ?? new Response('Not Found', { status: 404 }))
    },
    lookup: async (host) => lookups[host] ?? [{ address: '93.184.216.34', family: 4 }],
  })
  return { net, sent }
}
const redirect = (location) => () => new Response(null, { status: 302, headers: { location } })
const GET_BLOB = 'https://pds.example/xrpc/com.atproto.sync.getBlob?did=did:plc:a&cid=x'

test('a file kept elsewhere is fetched from there, one step, on the real network', async () => {
  const { net, sent } = wire({ [GET_BLOB]: redirect('https://cdn.example/x?sig=1'), 'https://cdn.example/x?sig=1': () => new Response('the file') })
  const res = await fetchBlob(net, GET_BLOB)
  assert.equal(await res.text(), 'the file')
  assert.deepEqual(sent, [GET_BLOB, 'https://cdn.example/x?sig=1'])
})

test('the step a redirect asks for is held to https and a public address, like any request', async () => {
  for (const [to, lookups] of [
    ['http://cdn.example/x', {}],
    ['https://127.0.0.1/x', {}],
    ['https://inside.example/x', { 'inside.example': [{ address: '10.0.0.5', family: 4 }] }],
    ['https://printer.local/x', {}],
  ]) {
    const { net, sent } = wire({ [GET_BLOB]: redirect(to) }, lookups)
    await assert.rejects(fetchBlob(net, GET_BLOB), { code: 'AddressRefused' }, to)
    assert.deepEqual(sent, [GET_BLOB], to)
  }
})

test('a second redirect is not followed', async () => {
  const { net, sent } = wire({ [GET_BLOB]: redirect('https://cdn.example/1'), 'https://cdn.example/1': redirect('https://cdn.example/2') })
  await assert.rejects(fetchBlob(net, GET_BLOB), { code: 'RedirectRefused' })
  assert.deepEqual(sent, [GET_BLOB, 'https://cdn.example/1'])
})

test('sha256Of gives the digest a blob CID names, and nothing for a CID it cannot check', async () => {
  const bytes = new TextEncoder().encode('a picture')
  assert.ok(sha256Of(await blobCid(bytes)).equals(sha256(bytes)))
  assert.equal(sha256Of('bafkreiabcabcabcabcabc'), null)
  assert.equal(sha256Of('not a cid'), null)
})
