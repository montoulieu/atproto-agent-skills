// Tests for MCP integration with real CLI commands, the "atagent mcp" entry
// point and help page, and spawned stdio child-process isolation.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { spawn } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from '../src/main.mjs'
import { XrpcError, xrpcUrl } from '../src/xrpc.mjs'
import { fakeNet, didDoc, getRecordUrl } from './helpers.mjs'
import { META, connect } from './support/mcp-fixture.mjs'

const BIN = fileURLToPath(new URL('../bin/atagent.mjs', import.meta.url))
const MCP_SRC = new URL('../src/mcp.mjs', import.meta.url)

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

test('bundled stdio server loads a configured push module and emits JSON-RPC hints', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'atagent-push-'))
  const adapter = join(directory, 'source.mjs')
  await writeFile(adapter, `export default {
    subscribe({ signal, onChange }) {
      queueMicrotask(() => { if (!signal.aborted) onChange({ id: 'synthetic' }) })
    },
    authorize() { return true },
    read() { return { pending: 1 } },
  }`)
  const bundle = fileURLToPath(new URL('../dist/atagent.mjs', import.meta.url))
  const client = child(process.execPath, [bundle, 'mcp'], { ATAGENT_MCP_NOTIFICATION_SOURCE: adapter })
  try {
    const init = await client.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    assert.equal(init.result.capabilities.resources.subscribe, true)
    const uri = 'atagent://notifications'
    await client.request('resources/subscribe', { uri })
    await client.request('ping')
    assert.ok(client.lines.map(JSON.parse).some(message => message.method === 'notifications/resources/updated' && message.params.uri === uri))
    const read = await client.request('resources/read', { uri })
    assert.deepEqual(JSON.parse(read.result.contents[0].text), { pending: 1 })
  } finally {
    assert.equal(await client.close(), 0)
  }
})
