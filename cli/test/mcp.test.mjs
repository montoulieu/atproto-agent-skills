import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough, Readable } from 'node:stream'
import { spawn } from 'node:child_process'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { serve, EFFECTS, LEFT_OUT, PROTOCOL_VERSIONS } from '../src/mcp.mjs'
import { run } from '../src/main.mjs'
import { BUILT_IN, loadCommands } from '../src/commands.mjs'
import { XrpcError, xrpcUrl } from '../src/xrpc.mjs'
import { fakeNet, didDoc, getRecordUrl } from './helpers.mjs'

const MODERN = '2026-07-28'
const META = { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': {} }
const BIN = fileURLToPath(new URL('../bin/atagent.mjs', import.meta.url))
const MCP_SRC = new URL('../src/mcp.mjs', import.meta.url)

// A client on the other end of the server's streams. Every line the server
// writes is kept as it was written, so a test can check it is JSON-RPC.
function connect(options = {}) {
  const input = new PassThrough()
  const lines = []
  const replies = new Map()
  const waiting = new Map()
  let buffer = ''
  const output = {
    write(text) {
      buffer += text
      let at
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at)
        buffer = buffer.slice(at + 1)
        lines.push(line)
        let message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        replies.set(message.id, message)
        waiting.get(message.id)?.(message)
      }
    },
  }
  const diagnostics = []
  const done = serve({ input, output, stderr: (s) => diagnostics.push(s), loginWaitMs: 50, ...options })
  let next = 1
  const send = (text) => input.write(text + '\n')
  const request = (method, params, id = next++) => {
    const reply = new Promise((resolve) => waiting.set(id, resolve))
    send(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }))
    return reply
  }
  const notify = (method, params) => send(JSON.stringify({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) }))
  const close = async () => {
    input.end()
    await done
  }
  // A tools/call in the modern form, with the version on the request itself.
  const call = (name, args) => request('tools/call', { _meta: META, name, arguments: args })
  return { request, notify, send, close, call, lines, replies, diagnostics }
}

async function handshake(client, version = '2025-11-25') {
  const reply = await client.request('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  client.notify('notifications/initialized')
  return reply
}

// Stands in for the command line: records what it was asked to run and what
// it read on standard input, and answers with whatever the test says.
function fakeRunner(answer = () => ({ code: 0, stdout: '{"ok":true}\n' })) {
  const calls = []
  const runner = async (argv, io) => {
    let stdin = ''
    for await (const chunk of io.stdin) stdin += chunk
    const call = { argv, stdin, env: io.env }
    calls.push(call)
    const { code = 0, stdout = '', stderr = '', wait } = (await answer(argv, io, call)) ?? {}
    if (stderr) io.stderr(stderr)
    if (wait) await wait
    if (stdout) io.stdout(stdout)
    return code
  }
  return { runner, calls }
}

function deferred() {
  let resolve
  const promise = new Promise((r) => (resolve = r))
  return { promise, resolve }
}

const tool = (list, name) => list.result.tools.find((t) => t.name === name)

// --- the handshake and the protocol version ---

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

// --- the tools ---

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

// --- signing in, in two steps ---

const APPROVE = (url) => `Ask the person to approve the sign-in in their browser:\n${url}\nWaiting for approval...\n`
const ACCOUNT = { did: 'did:plc:alice111', handle: 'alice.test', name: null, scope: 'atproto repo:app.example.thing?action=create' }

// A fake "atagent login" that prints the address, then waits until the test
// says how the person answered.
function signIns() {
  const answers = new Map()
  const calls = []
  const runner = async (argv, io) => {
    calls.push({ argv, env: io.env })
    if (argv[0] !== 'login') {
      io.stdout('{}\n')
      return 0
    }
    const who = argv.at(-1)
    if (who === 'nobody.test') {
      io.stderr(JSON.stringify({ error: 'HandleNotFound', message: 'nobody.test is not a handle anyone has.' }) + '\n')
      return 1
    }
    const answer = deferred()
    answers.set(who, answer)
    io.stderr(APPROVE(`https://pds.test/oauth/authorize?request_uri=urn:${who}`))
    const { code, stdout = '', stderr = '' } = await answer.promise
    if (stderr) io.stderr(stderr)
    if (stdout) io.stdout(stdout)
    return code
  }
  return { runner, calls, answer: (who, outcome) => answers.get(who).resolve(outcome) }
}

test('atagent_login returns at once with the address and what to do, with no browser opened by the server', async () => {
  const fake = signIns()
  const client = connect({ runner: fake.runner })
  const { result } = await client.call('atagent_login', { args: ['alice.test'], flags: { create: ['app.example.thing'] } })
  assert.equal(result.isError, false)
  assert.equal(result.structuredContent.status, 'waiting')
  assert.equal(result.structuredContent.url, 'https://pds.test/oauth/authorize?request_uri=urn:alice.test')
  assert.match(result.content[0].text, /https:\/\/pds\.test\/oauth\/authorize\?request_uri=urn:alice\.test/)
  assert.match(result.content[0].text, /atagent_login_wait/)
  assert.match(result.content[0].text, /what they are approving/)
  assert.deepEqual(fake.calls[0].argv, ['login', '--create=app.example.thing', '--no-open', '--', 'alice.test'])
  assert.equal(fake.calls[0].env.ATAGENT_NO_BROWSER, '1')
  await client.close()
})

test('atagent_login_wait says it is still waiting, then returns the account once the person approves', async () => {
  const fake = signIns()
  const client = connect({ runner: fake.runner })
  await client.call('atagent_login', { args: ['alice.test'] })
  const still = await client.call('atagent_login_wait', {})
  assert.equal(still.result.isError, false)
  assert.equal(still.result.structuredContent.status, 'waiting')
  assert.match(still.result.content[0].text, /call atagent_login_wait again/i)
  fake.answer('alice.test', { code: 0, stdout: JSON.stringify(ACCOUNT, null, 2) + '\n' })
  const done = await client.call('atagent_login_wait', { account: 'alice.test' })
  assert.equal(done.result.isError, false)
  assert.deepEqual(done.result.structuredContent, ACCOUNT)
  // Once it has been handed back, nothing is waiting any more.
  const after = await client.call('atagent_login_wait', {})
  assert.equal(after.result.isError, true)
  assert.equal(after.result.structuredContent.error, 'NoLoginPending')
  await client.close()
})

test('atagent_login_wait returns the refusal when the person says no', async () => {
  const fake = signIns()
  const client = connect({ runner: fake.runner })
  await client.call('atagent_login', { args: ['alice.test'] })
  const denied = { error: 'SignInDenied', message: 'The sign-in was not approved: access_denied' }
  fake.answer('alice.test', { code: 1, stderr: JSON.stringify(denied) + '\n' })
  const { result } = await client.call('atagent_login_wait', {})
  assert.equal(result.isError, true)
  assert.deepEqual(result.structuredContent, denied)
  await client.close()
})

test('only one sign-in per account waits at a time; another account may wait alongside', async () => {
  const fake = signIns()
  const client = connect({ runner: fake.runner })
  await client.call('atagent_login', { args: ['alice.test'] })
  const again = await client.call('atagent_login', { args: ['@Alice.test'] })
  assert.equal(again.result.isError, true)
  assert.equal(again.result.structuredContent.error, 'LoginPending')
  assert.match(again.result.structuredContent.hint, /atagent_login_wait/)
  const bob = await client.call('atagent_login', { args: ['bob.test'] })
  assert.equal(bob.result.isError, false)
  // With two waiting, the wait has to be told which.
  const which = await client.call('atagent_login_wait', {})
  assert.equal(which.result.structuredContent.error, 'Usage')
  assert.match(which.result.content[0].text, /alice\.test/)
  assert.equal(fake.calls.filter((c) => c.argv[0] === 'login').length, 2)
  await client.close()
})

test('"atagent login" prints the approval address on a line of its own, which is how the server finds it', async () => {
  const source = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(source, /notify: \(url\) => stderr\(`[^`]*\\n\$\{url\}\\n/)
})

test('a sign-in that fails before any address appears returns its error at once', async () => {
  const fake = signIns()
  const client = connect({ runner: fake.runner })
  const { result } = await client.call('atagent_login', { args: ['nobody.test'] })
  assert.equal(result.isError, true)
  assert.equal(result.structuredContent.error, 'HandleNotFound')
  assert.equal((await client.call('atagent_login_wait', {})).result.structuredContent.error, 'NoLoginPending')
  await client.close()
})

// --- the real command line underneath ---

const ALICE = 'did:plc:alice111'
const PDS = 'https://pds.test'
const NOTE = 'test.example.note'
const noteSchema = { lexicon: 1, id: NOTE, defs: { main: { type: 'record', key: 'tid', record: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } } } } }

function world() {
  return fakeNet({
    txt: { '_atproto.alice.test': [`did=${ALICE}`], '_lexicon.example.test': [`did=${ALICE}`] },
    http: {
      [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, handle: 'alice.test', pds: PDS }),
      [getRecordUrl(PDS, ALICE, 'com.atproto.lexicon.schema', NOTE)]: { uri: 'x', cid: 'y', value: { $type: 'com.atproto.lexicon.schema', ...noteSchema } },
      [xrpcUrl(PDS, 'com.atproto.repo.describeRepo', { repo: ALICE })]: { did: ALICE, handle: 'alice.test', collections: [NOTE] },
    },
  })
}

function fakeSession() {
  const db = new Map()
  return {
    did: ALICE,
    handle: 'alice.test',
    scope: `atproto repo:${NOTE}`,
    db,
    async call(kind, nsid, { params, body } = {}) {
      if (nsid === 'com.atproto.repo.getRecord') {
        const value = db.get(params.rkey)
        if (!value) throw new XrpcError({ status: 400, error: 'RecordNotFound', nsid })
        return { uri: `at://${ALICE}/${NOTE}/${params.rkey}`, cid: `cid-${JSON.stringify(value).length}`, value }
      }
      if (nsid === 'com.atproto.repo.createRecord') {
        db.set(body.rkey, body.record)
        return { uri: `at://${ALICE}/${NOTE}/${body.rkey}`, cid: `cid-${JSON.stringify(body.record).length}` }
      }
      throw new Error(`unexpected ${nsid}`)
    },
  }
}

test('the guardrails are the commands\' own: a public write without --public is refused, and with it the record goes in', async () => {
  const session = fakeSession()
  const home = await mkdtemp(join(tmpdir(), 'atagent-mcp-home-'))
  const client = connect({ env: { ATAGENT_HOME: home }, runIo: { net: world(), openSession: async () => session } })
  const refused = await client.call('atagent_create', { args: [NOTE, '-'], input: '{"text":"hi"}' })
  assert.equal(refused.result.isError, true)
  assert.equal(refused.result.structuredContent.error, 'PublicNotAcknowledged')
  assert.equal(session.db.size, 0)
  const made = await client.call('atagent_create', { args: [NOTE, '-'], flags: { public: true }, input: '{"text":"hi"}' })
  assert.equal(made.result.isError, false, made.result.content[0].text)
  assert.equal(made.result.structuredContent.verified, true)
  assert.match(made.result.content[1].text, /acting as alice\.test/)
  assert.equal(session.db.size, 1)
  const log = await client.call('atagent_log', {})
  assert.equal(log.result.structuredContent.length, 1)
  const whois = await client.call('atagent_whois', { args: ['alice.test'] })
  assert.equal(whois.result.structuredContent.did, ALICE)
  await client.close()
})

test('"atagent mcp" serves on the standard input and output it is given', async () => {
  const home = await mkdtemp(join(tmpdir(), 'atagent-mcp-home-'))
  const out = []
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'atagent_scope', arguments: { flags: { create: [NOTE] } } } },
  ]
  const code = await run(['mcp'], { env: { ATAGENT_HOME: home }, net: world(), stdin: Readable.from([lines.map((l) => JSON.stringify(l)).join('\n') + '\n']), stdout: (s) => out.push(s), stderr: () => {} })
  assert.equal(code, 0)
  const replies = out.join('').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(replies.length, 2)
  assert.equal(replies[1].result.content[0].text.trim(), `atproto repo:${NOTE}?action=create`)
})

test('"atagent mcp" takes no words, and its help page says how a host starts it and how sign-in works', async () => {
  const err = []
  assert.equal(await run(['mcp', 'extra'], { stdout: () => {}, stderr: (s) => err.push(s) }), 2)
  const out = []
  assert.equal(await run(['help', 'mcp'], { stdout: (s) => out.push(s), stderr: () => {} }), 0)
  const page = out.join('')
  assert.match(page, /"mcpServers"/)
  assert.match(page, /cli\/dist\/atagent\.mjs", "mcp"/)
  assert.match(page, /atagent_login_wait/)
  assert.match(page, /atagent_<command>/)
  const errors = []
  await run(['help', 'errors'], { stdout: (s) => errors.push(s), stderr: () => {} })
  assert.match(errors.join(''), /LoginPending/)
  assert.match(errors.join(''), /NoLoginPending/)
})

// --- a real process ---

// Talks to a child process the way a host does: one JSON line each way.
function child(command, args, env) {
  const proc = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
  const lines = []
  const waiting = new Map()
  let buffer = ''
  let stderr = ''
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (text) => {
    buffer += text
    let at
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at)
      buffer = buffer.slice(at + 1)
      lines.push(line)
      try {
        const message = JSON.parse(line)
        waiting.get(message.id)?.(message)
      } catch {}
    }
  })
  proc.stderr.on('data', (text) => (stderr += text))
  const exited = new Promise((resolve) => proc.on('close', (code) => resolve(code)))
  let next = 1
  const request = (method, params) => {
    const id = next++
    const reply = new Promise((resolve, reject) => {
      waiting.set(id, resolve)
      setTimeout(() => reject(new Error(`no answer to ${method}; stderr: ${stderr}`)), 20_000).unref()
    })
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }) + '\n')
    return reply
  }
  const notify = (method) => proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n')
  const close = async () => {
    proc.stdin.end()
    return exited
  }
  return { request, notify, close, lines, stderr: () => stderr, proc }
}

test('the real "atagent mcp" process: handshake, tool list, help, and nothing but JSON-RPC on stdout', { timeout: 30_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'atagent-mcp-proc-'))
  const server = child(process.execPath, [BIN, 'mcp'], { ATAGENT_HOME: home, ATAGENT_NO_BROWSER: '1' })
  const hello = await server.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  assert.equal(hello.result.protocolVersion, '2025-11-25')
  server.notify('notifications/initialized')
  const list = await server.request('tools/list')
  assert.ok(list.result.tools.some((t) => t.name === 'atagent_whois'))
  assert.ok(list.result.tools.some((t) => t.name === 'atagent_login_wait'))
  const help = await server.request('tools/call', { name: 'atagent_help', arguments: { topic: 'errors' } })
  assert.equal(help.result.isError, false)
  assert.match(help.result.content[0].text, /PublicNotAcknowledged/)
  assert.match(help.result.content[0].text, /LoginPending/)
  const general = await server.request('tools/call', { name: 'atagent_help', arguments: {} })
  assert.match(general.result.content[0].text, /atagent mcp/)
  const status = await server.request('tools/call', { name: 'atagent_status', arguments: {} })
  assert.deepEqual(status.result.structuredContent, { accounts: [] })
  const modern = await server.request('tools/list', { _meta: META })
  assert.equal(modern.result.resultType, 'complete')
  assert.equal(await server.close(), 0)
  for (const line of server.lines) {
    const message = JSON.parse(line)
    assert.equal(message.jsonrpc, '2.0')
    assert.ok('id' in message)
  }
  assert.equal(server.lines.length, 6)
})

test('in the real process, a stray write to stdout by anything else goes to stderr instead', { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'atagent-mcp-stray-'))
  const script = join(dir, 'stray.mjs')
  await writeFile(
    script,
    `import { serveStdio } from ${JSON.stringify(MCP_SRC.href)}
     await serveStdio({
       runner: async (argv, io) => {
         console.log('a library talking on stdout')
         process.stdout.write('more of the same\\n')
         io.stdout('{"ok":true}\\n')
         return 0
       },
     })`,
  )
  const server = child(process.execPath, [script], {})
  const reply = await server.request('tools/call', { _meta: META, name: 'atagent_whois', arguments: { args: ['a.test'] } })
  assert.deepEqual(reply.result.structuredContent, { ok: true })
  assert.equal(await server.close(), 0)
  assert.equal(server.lines.length, 1)
  assert.match(server.stderr(), /a library talking on stdout/)
  assert.match(server.stderr(), /more of the same/)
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
