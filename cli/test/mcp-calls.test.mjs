// Tests for MCP tools/call execution: argument and flag translation, input
// validation, error reporting, and protocol-era structuredContent rules.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { META, connect, handshake, fakeRunner, tool } from './support/mcp-fixture.mjs'

test('a call runs the command with its args, flags as options and input as standard input', async () => {
  const { runner, calls } = fakeRunner(() => ({ stdout: '{\n  "uri": "at://did:plc:a/x.y.z/1"\n}\n', stderr: 'acting as alice.test (did:plc:a)\n' }))
  const client = connect({ runner, env: { ATAGENT_HOME: '/tmp/x', ATAGENT_MCP_ALLOWED_DIRS: process.cwd() } })
  const reply = await client.call('atagent_create', {
    args: ['app.example.thing', '-'],
    flags: { public: true, as: 'alice.test', schema: ['a.json', 'b.json'], 'dry-run': false, limit: 5 },
    input: '{"text":"hi"}',
  })
  assert.deepEqual(calls[0].argv, ['create', '--public', '--as=alice.test', '--schema=a.json', '--schema=b.json', '--limit=5', '--', 'app.example.thing', '-'])
  assert.equal(calls[0].stdin, '{"text":"hi"}')
  assert.equal(calls[0].env.ATAGENT_HOME, '/tmp/x')
  const { result } = reply
  assert.equal(result.resultType, 'complete')
  assert.equal(result.isError, false)
  assert.equal(result.content[0].type, 'text')
  assert.equal(result.content[0].text, '{\n  "uri": "at://did:plc:a/x.y.z/1"\n}\n')
  assert.deepEqual(result.structuredContent, { uri: 'at://did:plc:a/x.y.z/1' })
  assert.equal(result.content[1].text, 'acting as alice.test (did:plc:a)')
  await client.close()
})

test('a word that looks like a flag stays a word, and a record can be given as an object', async () => {
  const { runner, calls } = fakeRunner()
  const client = connect({ runner })
  await client.call('atagent_get', { args: ['--public'] })
  assert.deepEqual(calls[0].argv, ['get', '--', '--public'])
  await client.call('atagent_validate', { args: ['app.example.thing', '-'], input: { text: 'hi' } })
  assert.equal(calls[1].stdin, '{"text":"hi"}')
  await client.close()
})

test('output that is not JSON is passed on as text, with no structured content', async () => {
  const { runner } = fakeRunner(() => ({ stdout: 'atproto repo:app.example.thing?action=create\n' }))
  const client = connect({ runner })
  const reply = await client.call('atagent_scope', { flags: { create: ['app.example.thing'] } })
  assert.equal(reply.result.content[0].text, 'atproto repo:app.example.thing?action=create\n')
  assert.equal(reply.result.structuredContent, undefined)
  await client.close()
})

test('a failing command is a tool error carrying its error JSON, with the notes after it', async () => {
  const error = { error: 'SignInExpired', message: 'The sign-in for alice.test is no longer usable.', hint: 'Ask the person to approve again: atagent login alice.test' }
  const { runner } = fakeRunner(() => ({ code: 1, stderr: `note: something to know\n${JSON.stringify(error)}\n` }))
  const client = connect({ runner })
  const { result } = await client.call('atagent_delete', { args: ['at://did:plc:a/x.y.z/1'], flags: { public: true } })
  assert.equal(result.isError, true)
  assert.deepEqual(JSON.parse(result.content[0].text), error)
  assert.deepEqual(result.structuredContent, error)
  assert.equal(result.content[1].text, 'note: something to know')
  await client.close()
})

test('a command that fails with a result on stdout (validate) keeps that result', async () => {
  const { runner } = fakeRunner(() => ({ code: 1, stdout: '{"valid":false,"error":"text is required"}\n' }))
  const client = connect({ runner })
  const { result } = await client.call('atagent_validate', { args: ['app.example.thing', '-'], input: '{}' })
  assert.equal(result.isError, true)
  assert.deepEqual(result.structuredContent, { valid: false, error: 'text is required' })
  await client.close()
})

test('a usage error is a tool error with the message and the usage of that command', async () => {
  const { runner } = fakeRunner(() => ({ code: 2, stderr: '"atagent whois" takes at most 1 word after its name, so it does one thing at a time. Left over: b\nRun "atagent help" for the list of commands.\n' }))
  const client = connect({ runner })
  const { result } = await client.call('atagent_whois', { args: ['a', 'b'] })
  assert.equal(result.isError, true)
  assert.equal(result.structuredContent.error, 'Usage')
  assert.match(result.structuredContent.message, /takes at most 1 word/)
  assert.doesNotMatch(result.content[0].text, /Run "atagent help"/)
  assert.match(result.content.map((c) => c.text).join('\n'), /atagent whois <handle\|did>/)
  assert.match(result.structuredContent.hint, /atagent_help/)
  await client.close()
})

test('a flag the tool does not know, or of the wrong kind, is a tool error and nothing runs', async () => {
  const { runner, calls } = fakeRunner()
  const client = connect({ runner })
  const bad = [
    [{ args: ['a.test'], flags: { nope: true } }, /nope/],
    [{ args: ['a.test'], flags: { public: 'yes' } }, /--public/],
    [{ args: ['a.test'], flags: { as: true } }, /--as/],
    [{ args: ['a.test'], flags: { as: ['a', 'b'] } }, /--as/],
    [{ args: ['a.test'], flags: { help: true } }, /atagent_help/],
    [{ args: 'a.test' }, /args/],
    [{ args: [{}] }, /args/],
    [{ args: ['a.test'], stuff: 1 }, /stuff/],
    [{ args: ['a.test'], input: '{}' }, /"-"/],
    [{ args: ['x.y.z', '-'] }, /input/],
  ]
  for (const [args, pattern] of bad) {
    const { result } = await client.call('atagent_whois', args)
    assert.equal(result.isError, true, JSON.stringify(args))
    assert.equal(result.structuredContent.error, 'Usage', JSON.stringify(args))
    assert.match(result.structuredContent.message, pattern, JSON.stringify(args))
    assert.deepEqual(JSON.parse(result.content[0].text).message, result.structuredContent.message)
  }
  assert.equal(calls.length, 0)
  await client.close()
})

test('an unknown tool, or a call without a name or with arguments that are not an object, is a JSON-RPC error', async () => {
  const client = connect({ runner: fakeRunner().runner })
  assert.equal((await client.call('atagent_nope', {})).error.code, -32602)
  assert.equal((await client.request('tools/call', { _meta: META, arguments: {} })).error.code, -32602)
  assert.equal((await client.request('tools/call', { _meta: META, name: 'atagent_whois', arguments: ['a'] })).error.code, -32602)
  await client.close()
})

test('a handshake from before structured results gets no structuredContent and no annotations', async () => {
  const { runner } = fakeRunner()
  const client = connect({ runner })
  await handshake(client, '2024-11-05')
  const list = await client.request('tools/list')
  assert.equal(tool(list, 'atagent_ls').annotations, undefined)
  const reply = await client.request('tools/call', { name: 'atagent_whois', arguments: { args: ['a.test'] } })
  assert.equal(reply.result.structuredContent, undefined)
  assert.equal(reply.result.content[0].text, '{"ok":true}\n')
  await client.close()
})

test('a handshake-era client gets structuredContent only when it is an object', async () => {
  const { runner } = fakeRunner((argv) => ({ stdout: argv[0] === 'log' ? '[{"id":"1"}]\n' : '{"ok":true}\n' }))
  const client = connect({ runner })
  await handshake(client, '2025-06-18')
  const log = await client.request('tools/call', { name: 'atagent_log', arguments: {} })
  assert.equal(log.result.structuredContent, undefined)
  assert.equal(log.result.resultType, undefined)
  const whois = await client.request('tools/call', { name: 'atagent_whois', arguments: { args: ['a.test'] } })
  assert.deepEqual(whois.result.structuredContent, { ok: true })
  // The current protocol takes any JSON value.
  assert.deepEqual((await client.call('atagent_log', {})).result.structuredContent, [{ id: '1' }])
  await client.close()
})
