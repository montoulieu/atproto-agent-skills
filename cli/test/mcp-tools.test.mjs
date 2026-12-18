// Tests for MCP tool discovery: tool schemas, read-only/destructive
// annotations, module command loading, atagent_help, and atagent_clock.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { EFFECTS, LEFT_OUT } from '../src/mcp.mjs'
import { BUILT_IN, loadCommands } from '../src/commands.mjs'
import { fakeNet } from './helpers.mjs'
import { META, connect, handshake, fakeRunner, tool } from './support/mcp-fixture.mjs'

test('tools/list has one tool per command, named atagent_<command>, with the args, flags and input schema', async () => {
  const client = connect({ runner: fakeRunner().runner })
  await handshake(client)
  const list = await client.request('tools/list')
  const names = list.result.tools.map((t) => t.name)
  for (const name of ['whois', 'agent', 'describe', 'ls', 'get', 'lex', 'validate', 'scope', 'login', 'status', 'logout', 'create', 'put', 'delete', 'log', 'undo', 'app', 'uses', 'find', 'db', 'call', 'space', 'blob']) {
    assert.ok(names.includes(`atagent_${name}`), `atagent_${name} is missing`)
  }
  assert.ok(names.includes('atagent_help'))
  assert.ok(names.includes('atagent_login_wait'))
  for (const left of ['atagent_mcp', 'atagent_resolve']) assert.ok(!names.includes(left), `${left} should not be a tool`)
  assert.equal(new Set(names).size, names.length, 'names are unique')
  for (const t of list.result.tools) {
    assert.match(t.name, /^[A-Za-z0-9_.-]{1,128}$/)
    assert.equal(t.inputSchema.type, 'object')
    assert.ok(t.description.length > 40, t.name)
    assert.ok(t.description.split(/\s+/).length < 450, `${t.name}: ${t.description.split(/\s+/).length} words`)
  }
  const ls = tool(list, 'atagent_ls')
  assert.deepEqual(Object.keys(ls.inputSchema.properties), ['args', 'flags', 'input'])
  assert.deepEqual(ls.inputSchema.properties.args, { type: 'array', items: { type: 'string' }, description: ls.inputSchema.properties.args.description })
  assert.equal(ls.inputSchema.properties.flags.type, 'object')
  assert.equal(ls.inputSchema.properties.input.type, 'string')
  assert.match(ls.description, /atagent ls <handle\|did> <collection>/)
  assert.match(ls.description, /atagent_help/)
  // The flags its page names are typed, so a model can see them.
  assert.deepEqual(ls.inputSchema.properties.flags.properties.limit, { type: 'string' })
  assert.deepEqual(ls.inputSchema.properties.flags.properties.reverse, { type: 'boolean' })
  assert.deepEqual(tool(list, 'atagent_create').inputSchema.properties.flags.properties.schema, { type: 'array', items: { type: 'string' } })
  // Only flags from the usage lines: whois's page mentions --aud and --proxy
  // in passing, but they are not whois flags.
  assert.deepEqual(tool(list, 'atagent_whois').inputSchema.properties.flags.properties, {})
  assert.ok(tool(list, 'atagent_space').inputSchema.properties.flags.properties['can-write'])
  assert.ok(tool(list, 'atagent_scope').inputSchema.properties.flags.properties['read-own'])
  assert.match(tool(list, 'atagent_space').description, /space add <space> <handle\|did>/)
  assert.deepEqual(Object.keys(tool(list, 'atagent_help').inputSchema.properties), ['topic'])
  assert.deepEqual(Object.keys(tool(list, 'atagent_login_wait').inputSchema.properties), ['account'])
  assert.match(tool(list, 'atagent_login').description, /atagent_login_wait/)
  assert.doesNotMatch(tool(list, 'atagent_login').description, /run it in the background/)
  await client.close()
})

test('tools that change something are marked so, those that delete or replace are destructive, and the rest are read-only', async () => {
  const client = connect({ runner: fakeRunner().runner })
  await handshake(client)
  const list = await client.request('tools/list')
  const hints = (name) => tool(list, `atagent_${name}`).annotations
  const writes = ['create', 'put', 'delete', 'undo', 'space', 'blob', 'call', 'login', 'logout', 'db']
  const destroys = ['put', 'delete', 'undo', 'space', 'call', 'logout', 'db']
  for (const name of writes) assert.equal(hints(name).readOnlyHint, false, name)
  for (const name of destroys) assert.equal(hints(name).destructiveHint, true, name)
  for (const name of writes.filter((n) => !destroys.includes(n))) assert.equal(hints(name).destructiveHint, false, name)
  for (const name of ['whois', 'agent', 'describe', 'ls', 'get', 'lex', 'validate', 'scope', 'status', 'log', 'app', 'uses', 'find', 'help', 'login_wait', 'clock']) {
    assert.equal(hints(name).readOnlyHint, true, name)
  }
  for (const t of list.result.tools) assert.equal(typeof t.annotations.readOnlyHint, 'boolean', t.name)
  await client.close()
})

test('every command the tool ships is either a tool with its effects written down, or left out for a stated reason', async () => {
  const modules = await loadCommands()
  for (const name of [...BUILT_IN, ...modules.map((c) => c.name)]) {
    assert.ok(EFFECTS[name] || LEFT_OUT[name], `"${name}" has no entry in EFFECTS (src/mcp.mjs): say whether it reads, adds or changes`)
  }
  assert.ok(LEFT_OUT.mcp && LEFT_OUT.help && LEFT_OUT.resolve)
})

test('a module command is a tool too, runs through the command line, and counts as a change until it says otherwise', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'atagent-mcp-mod-'))
  await writeFile(
    join(dir, 'echo.mjs'),
    `export const command = {
      name: 'echo', group: 'Testing', summary: { usage: 'atagent echo <word>', text: 'say a word back' },
      help: 'atagent echo <word> [--loud]\\n\\nSays the word back.', options: { loud: { type: 'boolean' } }, maxArgs: 1, files: () => [],
      async run(args, flags, ctx) { ctx.print({ said: flags.loud ? args[0].toUpperCase() : args[0] }); return 0 },
    }`,
  )
  const commands = await loadCommands(pathToFileURL(dir + '/'))
  const home = await mkdtemp(join(tmpdir(), 'atagent-mcp-home-'))
  const client = connect({ commands, env: { ATAGENT_HOME: home }, runIo: { net: fakeNet() } })
  const list = await client.request('tools/list', { _meta: META })
  const echo = tool(list, 'atagent_echo')
  assert.match(echo.description, /Says the word back/)
  assert.deepEqual(echo.inputSchema.properties.flags.properties.loud, { type: 'boolean' })
  assert.equal(echo.annotations.readOnlyHint, false)
  assert.equal(echo.annotations.destructiveHint, true)
  const said = await client.call('atagent_echo', { args: ['hi'], flags: { loud: true } })
  assert.equal(said.result.isError, false)
  assert.deepEqual(said.result.structuredContent, { said: 'HI' })
  await client.close()
})

test('atagent_help runs "atagent help" with the topic', async () => {
  const { runner, calls } = fakeRunner(() => ({ stdout: 'atagent help errors\n\nEvery failure...\n' }))
  const client = connect({ runner })
  const reply = await client.call('atagent_help', { topic: 'errors' })
  assert.deepEqual(calls[0].argv, ['help', '--', 'errors'])
  assert.match(reply.result.content[0].text, /Every failure/)
  await client.call('atagent_help', {})
  assert.deepEqual(calls[1].argv, ['help'])
  await client.close()
})

test('atagent_clock gives the time in the form "date -u" prints, since there is no shell to run it', async () => {
  const client = connect({ runner: fakeRunner().runner, runIo: { now: () => new Date('2026-12-17T09:08:07.654Z') } })
  const list = await client.request('tools/list', { _meta: META })
  assert.match(tool(list, 'atagent_clock').description, /date -u/)
  const { result } = await client.call('atagent_clock', {})
  assert.deepEqual(result.structuredContent, { now: '2026-12-17T09:08:07Z' })
  assert.equal(result.isError, false)
  const wrong = await client.call('atagent_clock', { zone: 'utc' })
  assert.equal(wrong.result.structuredContent.error, 'Usage')
  assert.match((await client.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } })).result.instructions, /atagent_clock/)
  await client.close()
})
