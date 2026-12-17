import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { mkdtemp, symlink, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serve, buildTools, FILES } from '../src/mcp.mjs'
import { loadCommands } from '../src/commands.mjs'

function makeClient(options = {}) {
  const input = new PassThrough()
  const pending = new Map()
  const serverRequests = []
  let onServerRequest = options.onServerRequest
  let buf = ''
  const output = {
    write(chunk) {
      buf += chunk
      let at
      while ((at = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, at)
        buf = buf.slice(at + 1)
        if (!line.trim()) continue
        const msg = JSON.parse(line)
        if ('method' in msg && 'id' in msg) {
          serverRequests.push(msg)
          if (onServerRequest) {
            Promise.resolve(onServerRequest(msg)).then((reply) => {
              input.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...reply }) + '\n')
            })
          }
          continue
        }
        const hit = pending.get(msg.id)
        if (hit) {
          pending.delete(msg.id)
          hit(msg)
        }
      }
    },
  }
  const done = serve({ input, output, stderr: () => {}, commands: [], ...options })
  let nextId = 1
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++
      pending.set(id, resolve)
      input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  return {
    serverRequests,
    async init(capabilities = {}) {
      return request('initialize', { protocolVersion: '2025-11-25', capabilities, clientInfo: { name: 'test', version: '1' } })
    },
    call: (name, args = {}) => request('tools/call', { name, arguments: args }),
    async close() {
      input.end()
      return done
    },
  }
}

function fakeRunner() {
  const calls = []
  const runner = async (argv, io) => {
    calls.push(argv)
    io.stdout(JSON.stringify({ ok: true, argv }) + '\n')
    return 0
  }
  return { calls, runner }
}

test('MCP refuses local file paths by default unless ATAGENT_MCP_ALLOWED_DIRS is set, while allowing inline "-" input', async () => {
  const { calls, runner } = fakeRunner()
  const client = makeClient({ runner, env: {} })
  await client.init()

  // Inline stdin input works without filesystem access.
  const ok = await client.call('atagent_create', {
    args: ['app.example.note', '-'],
    flags: { public: true },
    input: '{"text":"hello"}',
  })
  assert.equal(ok.result.isError, false)
  assert.equal(calls.length, 1)

  // File path in create, blob upload, blob get --out, and --schema are refused.
  for (const [tool, args] of [
    ['atagent_create', { args: ['app.example.note', '/etc/passwd'], flags: { public: true } }],
    ['atagent_blob', { args: ['upload', '/Users/alice/.ssh/id_rsa'] }],
    ['atagent_blob', { args: ['get', 'alice.test', 'bafy123'], flags: { out: '/tmp/out.bin' } }],
    ['atagent_create', { args: ['app.example.note', '-'], flags: { public: true, schema: ['/etc/hosts'] }, input: '{}' }],
  ]) {
    const res = await client.call(tool, args)
    assert.equal(res.result.isError, true, `${tool} should refuse path`)
    assert.equal(res.result.structuredContent.error, 'PathRefused')
  }
  // Only the inline create ran.
  assert.equal(calls.length, 1)
  await client.close()
})

test('MCP allows paths inside ATAGENT_MCP_ALLOWED_DIRS and blocks traversal or symlink escapes', async () => {
  const allowed = await mkdtemp(join(tmpdir(), 'atagent-mcp-allowed-'))
  const outside = await mkdtemp(join(tmpdir(), 'atagent-mcp-outside-'))
  const insideFile = join(allowed, 'photo.png')
  const outsideFile = join(outside, 'secret.txt')
  const escapeLink = join(allowed, 'escape.txt')
  const subDirLink = join(allowed, 'out-dir')
  await writeFile(insideFile, 'png')
  await writeFile(outsideFile, 'secret')
  await symlink(outsideFile, escapeLink)
  await symlink(outside, subDirLink)
  await mkdir(join(allowed, 'exports'))

  const { calls, runner } = fakeRunner()
  const client = makeClient({ runner, env: { ATAGENT_MCP_ALLOWED_DIRS: allowed } })
  await client.init()

  // File inside allowed dir succeeds.
  const ok = await client.call('atagent_blob', { args: ['upload', insideFile] })
  assert.equal(ok.result.isError, false)
  assert.equal(calls.length, 1)

  // Path traversal outside allowed dir fails.
  const trav = await client.call('atagent_blob', { args: ['upload', join(allowed, '..', 'secret.txt')] })
  assert.equal(trav.result.isError, true)
  assert.equal(trav.result.structuredContent.error, 'PathRefused')

  // Direct symlink pointing outside allowed dir fails.
  const sym = await client.call('atagent_blob', { args: ['upload', escapeLink] })
  assert.equal(sym.result.isError, true)
  assert.equal(sym.result.structuredContent.error, 'PathRefused')

  // Non-existent --out inside a symlinked directory pointing outside fails.
  const outSym = await client.call('atagent_blob', { args: ['get', 'alice.test', 'bafy123'], flags: { out: join(subDirLink, 'new.png') } })
  assert.equal(outSym.result.isError, true)
  assert.equal(outSym.result.structuredContent.error, 'PathRefused')

  // Non-existent --out inside a real subdirectory of allowed dir succeeds.
  const outOk = await client.call('atagent_blob', { args: ['get', 'alice.test', 'bafy123'], flags: { out: join(allowed, 'exports', 'saved.png') } })
  assert.equal(outOk.result.isError, false)
  assert.equal(calls.length, 2)

  await client.close()
})

test('MCP elicitation asks the host to confirm --public/--confirm/--broad/--bulk calls when supported', async () => {
  const { calls, runner } = fakeRunner()
  let nextAnswer = { result: { action: 'accept', content: { confirm: true } } }
  const client = makeClient({
    runner,
    env: {},
    onServerRequest: () => nextAnswer,
  })
  await client.init({ elicitation: {} })

  // Read-only calls and --dry-run do NOT elicit.
  const ro = await client.call('atagent_whois', { args: ['atproto.com'] })
  assert.equal(ro.result.isError, false)
  assert.equal(client.serverRequests.length, 0)

  const dry = await client.call('atagent_create', { args: ['app.example.note', '-'], flags: { public: true, 'dry-run': true }, input: '{}' })
  assert.equal(dry.result.isError, false)
  assert.equal(client.serverRequests.length, 0)

  // Public write elicits and runs when accepted.
  const accepted = await client.call('atagent_create', { args: ['app.example.note', '-'], flags: { public: true }, input: '{}' })
  assert.equal(accepted.result.isError, false)
  assert.equal(client.serverRequests.length, 1)
  assert.equal(client.serverRequests[0].method, 'elicitation/create')
  assert.equal(calls.length, 3)

  // Declined elicitation refuses with ConfirmationDeclined and does not run the command.
  nextAnswer = { result: { action: 'decline' } }
  const declined = await client.call('atagent_delete', { args: ['at://did:plc:a/x/1'], flags: { public: true } })
  assert.equal(declined.result.isError, true)
  assert.equal(declined.result.structuredContent.error, 'ConfirmationDeclined')
  assert.equal(calls.length, 3)

  await client.close()
})

test('ATAGENT_MCP_REQUIRE_ELICITATION=1 refuses gated writes when the client does not support elicitation', async () => {
  const { calls, runner } = fakeRunner()
  const client = makeClient({ runner, env: { ATAGENT_MCP_REQUIRE_ELICITATION: '1' } })
  await client.init({}) // no elicitation capability

  const res = await client.call('atagent_create', { args: ['app.example.note', '-'], flags: { public: true }, input: '{}' })
  assert.equal(res.result.isError, true)
  assert.equal(res.result.structuredContent.error, 'ConfirmationRequired')
  assert.equal(calls.length, 0)

  await client.close()
})

// --- every file a command reads or writes is checked -------------------------

async function sandbox() {
  const allowed = await mkdtemp(join(tmpdir(), 'atagent-mcp-allowed-'))
  const outside = await mkdtemp(join(tmpdir(), 'atagent-mcp-outside-'))
  await writeFile(join(allowed, 'a.json'), '{}')
  await writeFile(join(outside, 'secret.txt'), 'secret')
  return { allowed, outside, inside: join(allowed, 'a.json'), secret: join(outside, 'secret.txt') }
}

async function realClient(env) {
  const { calls, runner } = fakeRunner()
  const client = makeClient({ runner, env, commands: await loadCommands() })
  await client.init()
  const refused = async (tool, given, why) => {
    const before = calls.length
    const res = await client.call(tool, given)
    assert.equal(res.result.isError, true, `${why}: should be refused`)
    assert.equal(res.result.structuredContent.error, 'PathRefused', why)
    assert.equal(calls.length, before, `${why}: nothing runs`)
  }
  const runs = async (tool, given, why) => {
    const res = await client.call(tool, given)
    assert.equal(res.result.isError, false, `${why}: ${JSON.stringify(res.result.structuredContent)}`)
  }
  return { client, calls, refused, runs }
}

test('schema check checks every file it is given, not only the first', async () => {
  const { allowed, inside, secret } = await sandbox()
  const { client, refused, runs } = await realClient({ ATAGENT_MCP_ALLOWED_DIRS: allowed })
  await refused('atagent_schema', { args: ['check', inside, secret] }, 'second file outside')
  await refused('atagent_schema', { args: ['check', inside, inside, secret] }, 'third file outside')
  await runs('atagent_schema', { args: ['check', inside, inside] }, 'both inside')
  await client.close()
})

test('schema new checks the file it would write by default, under the working folder', async () => {
  const { allowed } = await sandbox()
  const unset = await realClient({})
  await unset.refused('atagent_schema', { args: ['new', 'com.example.thing'], flags: { record: true } }, 'default path, sandbox unset')
  await unset.client.close()
  // The default is lexicons/... under the server's working folder, which is
  // not the allowed folder here.
  const set = await realClient({ ATAGENT_MCP_ALLOWED_DIRS: allowed })
  await set.refused('atagent_schema', { args: ['new', 'com.example.thing'], flags: { record: true } }, 'default path outside')
  await set.runs('atagent_schema', { args: ['new', 'com.example.thing'], flags: { record: true, out: join(allowed, 'thing.json') } }, '--out inside')
  await set.client.close()
})

test('every other file argument and path flag is checked', async () => {
  const { allowed, inside, secret, outside } = await sandbox()
  const { client, refused, runs } = await realClient({ ATAGENT_MCP_ALLOWED_DIRS: allowed })
  await refused('atagent_schema', { args: ['diff', inside], flags: { against: secret } }, 'schema diff --against')
  await refused('atagent_schema', { args: ['diff', secret] }, 'schema diff file')
  await refused('atagent_schema', { args: ['publish', secret], flags: { 'dry-run': true } }, 'schema publish file')
  await refused('atagent_put', { args: ['at://did:plc:a/app.example.note/1', secret] }, 'put file')
  await refused('atagent_validate', { args: ['app.example.note', secret] }, 'validate file')
  await refused('atagent_memory', { args: ['import', secret] }, 'memory import')
  await refused('atagent_memory', { args: ['export'], flags: { out: join(outside, 'mem.json') } }, 'memory export --out')
  await refused('atagent_export', { args: ['alice.test'], flags: { out: join(outside, 'backup') } }, 'export --out')
  await refused('atagent_export', { args: ['alice.test'], flags: { resume: join(outside, 'backup') } }, 'export --resume')
  await refused('atagent_blob', { args: ['upload', inside, secret] }, 'blob upload, second word')
  await runs('atagent_memory', { args: ['import', inside] }, 'memory import inside')
  await runs('atagent_export', { args: ['alice.test'], flags: { out: join(allowed, 'backup') } }, 'export inside')
  await client.close()
})

test('names that are not paths are not refused', async () => {
  const { client, runs } = await realClient({})
  await runs('atagent_watch', { args: ['alice.test'], flags: { resume: 'mine', into: 'notes', for: '1s' } }, 'watch --resume/--into are names')
  await runs('atagent_db', { args: ['create', 'notes'] }, 'db names an app')
  await runs('atagent_memory', { args: ['add', 'likes tea'] }, 'memory add')
  await runs('atagent_memory', { args: ['export'] }, 'memory export to stdout')
  await runs('atagent_schema', { args: ['dns', 'com.example.thing'] }, 'schema dns')
  await client.close()
})

test("atagent's own state folder cannot be named, even inside an allowed folder", async () => {
  const { allowed } = await sandbox()
  const home = join(allowed, 'state')
  await mkdir(home)
  await writeFile(join(home, 'atagent.db'), 'SQLite format 3')
  const { client, refused, runs } = await realClient({ ATAGENT_MCP_ALLOWED_DIRS: allowed, ATAGENT_HOME: home })
  await refused('atagent_blob', { args: ['upload', join(home, 'atagent.db')], flags: { type: 'application/octet-stream' } }, 'upload the sign-in store')
  await refused('atagent_schema', { args: ['check', join(home, 'atagent.db')] }, 'read the sign-in store')
  await refused('atagent_schema', { args: ['new', 'com.example.thing'], flags: { record: true, out: join(home, 'x.json') } }, 'write into the state folder')
  await runs('atagent_schema', { args: ['check', join(allowed, 'a.json')] }, 'beside it is fine')
  await client.close()
})

test('every tool says which files it touches, and a command that does not is refused', async () => {
  const commands = await loadCommands()
  for (const tool of buildTools(commands)) {
    if (['help', 'clock', 'login_wait'].includes(tool.command)) continue
    const mod = commands.find((c) => c.name === tool.command)
    assert.ok(FILES[tool.command] || typeof mod?.files === 'function', `"${tool.command}" has no entry in FILES (src/mcp.mjs) and no files() of its own: say which local files it reads or writes`)
  }
  const mystery = { name: 'mystery', group: 'Testing', summary: { usage: 'atagent mystery', text: 'x' }, help: 'atagent mystery <file>', maxArgs: 1, run: async () => 0 }
  const { calls, runner } = fakeRunner()
  const client = makeClient({ runner, env: {}, commands: [mystery] })
  await client.init()
  const res = await client.call('atagent_mystery', { args: ['/etc/passwd'] })
  assert.equal(res.result.structuredContent.error, 'PathRefused')
  assert.equal(calls.length, 0)
  // One that declares no files runs.
  const plain = { ...mystery, name: 'plain', files: () => [] }
  const other = makeClient({ runner, env: {}, commands: [plain] })
  await other.init()
  assert.equal((await other.call('atagent_plain', { args: ['word'] })).result.isError, false)
  assert.equal(calls.length, 1)
  await client.close()
  await other.close()
})
