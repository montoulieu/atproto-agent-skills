// Tests for the MCP server handshake, protocol version negotiation,
// JSON-RPC error framing, request cancellation, and onboarding guidance.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PROTOCOL_VERSIONS } from '../src/mcp.mjs'
import { MODERN, META, connect, handshake, fakeRunner, deferred, tool } from './support/mcp-fixture.mjs'

test('initialize answers with the version asked for when it knows it, and its newest handshake version otherwise', async () => {
  const client = connect({ runner: fakeRunner().runner })
  const same = await handshake(client, '2025-06-18')
  assert.equal(same.result.protocolVersion, '2025-06-18')
  assert.deepEqual(Object.keys(same.result.capabilities), ['tools'])
  assert.equal(same.result.serverInfo.name, 'atagent')
  assert.match(same.result.serverInfo.version, /^\d+\.\d+\.\d+$/)
  assert.match(same.result.instructions, /atagent_help/)
  assert.equal(same.result.resultType, undefined, 'a handshake-era result has no resultType')
  const other = await client.request('initialize', { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 't', version: '1' } })
  assert.equal(other.result.protocolVersion, '2025-11-25')
  await client.close()
  // The initialized notification gets no answer of its own.
  assert.equal(client.lines.length, 2)
})

test('a request that names a current version in _meta is served with no handshake, and server/discover lists the versions', async () => {
  const client = connect({ runner: fakeRunner().runner })
  const found = await client.request('server/discover', { _meta: META })
  assert.equal(found.result.resultType, 'complete')
  assert.ok(found.result.supportedVersions.includes(MODERN))
  assert.ok(found.result.supportedVersions.includes('2025-11-25'))
  assert.deepEqual(found.result.supportedVersions, PROTOCOL_VERSIONS)
  assert.ok(found.result.capabilities.tools)
  assert.equal(typeof found.result.ttlMs, 'number')
  assert.ok(['public', 'private'].includes(found.result.cacheScope))
  assert.equal(found.result._meta['io.modelcontextprotocol/serverInfo'].name, 'atagent')
  const list = await client.request('tools/list', { _meta: META })
  assert.equal(list.result.resultType, 'complete')
  assert.equal(typeof list.result.ttlMs, 'number')
  assert.ok(tool(list, 'atagent_whois'))
  await client.close()
})

test('a version the server does not support is refused with -32022, naming the ones it does', async () => {
  const client = connect({ runner: fakeRunner().runner })
  const reply = await client.request('tools/list', { _meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '2099-01-01' } })
  assert.equal(reply.error.code, -32022)
  assert.deepEqual(reply.error.data, { supported: PROTOCOL_VERSIONS, requested: '2099-01-01' })
  await client.close()
})

test('a request with no version and no handshake, or without client capabilities, is invalid params', async () => {
  const client = connect({ runner: fakeRunner().runner })
  const bare = await client.request('tools/list')
  assert.equal(bare.error.code, -32602)
  assert.match(bare.error.message, /initialize|protocolVersion/)
  const noCaps = await client.request('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } })
  assert.equal(noCaps.error.code, -32602)
  assert.match(noCaps.error.message, /clientCapabilities/)
  await client.close()
})

test('ping is answered before and after the handshake', async () => {
  const client = connect({ runner: fakeRunner().runner })
  assert.deepEqual((await client.request('ping')).result, {})
  await handshake(client)
  assert.deepEqual((await client.request('ping')).result, {})
  await client.close()
})

test('an unknown method, a line that is not JSON, and a message that is not JSON-RPC get the matching errors', async () => {
  const client = connect({ runner: fakeRunner().runner })
  await handshake(client)
  assert.equal((await client.request('resources/list')).error.code, -32601)
  client.send('this is not json')
  client.send(JSON.stringify({ id: 99, method: 'ping' }))
  await client.request('ping')
  await client.close()
  const parsed = client.lines.map((line) => JSON.parse(line))
  const parseError = parsed.find((m) => m.error?.code === -32700)
  assert.ok(parseError)
  assert.equal(parseError.id, null)
  assert.equal(parsed.find((m) => m.id === 99)?.error.code, -32600)
})

test('a notification never gets an answer, and a cancelled request gets none either', async () => {
  const gate = deferred()
  const { runner } = fakeRunner(() => ({ wait: gate.promise, stdout: '{}' }))
  const client = connect({ runner })
  await handshake(client)
  client.notify('notifications/whatever')
  client.send(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'atagent_whois', arguments: { args: ['a.test'] } } }))
  client.notify('notifications/cancelled', { requestId: 7, reason: 'no longer needed' })
  await new Promise((r) => setTimeout(r, 10))
  gate.resolve()
  await client.request('ping')
  await client.close()
  assert.equal(client.replies.has(7), false)
  assert.equal(client.lines.length, 2, client.lines.join('\n'))
})

test('MCP-only clients get optional tour guidance without running a command', async () => {
  const { runner, calls } = fakeRunner()
  const client = connect({ runner })
  try {
    for (const reply of [await handshake(client), await client.request('server/discover', { _meta: META })]) {
      const { instructions } = reply.result
      assert.match(instructions, /atproto-onboarding/)
      assert.match(instructions, /skip/i)
      assert.match(instructions, /without signing in/i)
    }
    assert.deepEqual(calls, [])
  } finally {
    await client.close()
  }
})
