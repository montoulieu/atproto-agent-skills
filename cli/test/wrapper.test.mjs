import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, cp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const run = promisify(execFile)
const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

// Claude Code puts a plugin's bin/ folder on PATH, so the wrapper there is how
// an agent reaches the tool as a bare `atagent`.
test('the plugin wrapper runs the tool', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'atagent-wrap-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const { stdout } = await run(join(repo, 'bin', 'atagent'), ['--version'], { env: { ...process.env, ATAGENT_HOME: home } })
  assert.match(stdout.trim(), /^\d+\.\d+\.\d+$/)
})

// A plugin install copies the repo and runs nothing: no npm install. The
// wrapper then runs the bundle, which carries its dependencies inside it.
test('the plugin wrapper runs the bundle, which needs no npm install', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'atagent-copied-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await cp(join(repo, 'bin'), join(dir, 'bin'), { recursive: true })
  await cp(join(repo, 'cli', 'dist'), join(dir, 'cli', 'dist'), { recursive: true })
  const { stdout } = await run(join(dir, 'bin', 'atagent'), ['--version'], { env: { ...process.env, ATAGENT_HOME: join(dir, 'state') } })
  assert.match(stdout.trim(), /^\d+\.\d+\.\d+$/)
})

// Without the bundle (a checkout where it was deleted) the wrapper runs the
// sources, which need their dependencies installed.
test('without its dependencies the tool says how to install them, as one JSON line', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'atagent-bare-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await cp(join(repo, 'bin'), join(dir, 'bin'), { recursive: true })
  await mkdir(join(dir, 'cli'))
  for (const part of ['bin', 'src']) await cp(join(repo, 'cli', part), join(dir, 'cli', part), { recursive: true })
  await cp(join(repo, 'cli', 'package.json'), join(dir, 'cli', 'package.json'))

  const failure = await run(join(dir, 'bin', 'atagent'), ['--version'], { env: { ...process.env, ATAGENT_HOME: join(dir, 'state') } }).then(() => null, (err) => err)
  assert.ok(failure, 'expected a failure')
  assert.equal(failure.code, 1)
  const lines = failure.stderr.trim().split('\n')
  assert.equal(lines.length, 1)
  const error = JSON.parse(lines[0])
  assert.equal(error.error, 'NotInstalled')
  assert.match(error.hint, /npm install --ignore-scripts --prefix ".*cli"/)
})
