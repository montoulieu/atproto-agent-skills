// Tests for per-command MCP file-path checking: every file argument and flag,
// non-path names, ATAGENT_HOME state isolation, and undeclared commands.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildTools, FILES } from '../src/mcp.mjs'
import { loadCommands } from '../src/commands.mjs'
import { makeClient, fakeRunner } from './support/mcp-fixture.mjs'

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
