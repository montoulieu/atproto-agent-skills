import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, readFile, copyFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bundle, commandsModule } from '../build.mjs'
import { loadCommands } from '../src/commands.mjs'

const exec = promisify(execFile)
const cli = join(dirname(fileURLToPath(import.meta.url)), '..')
const repo = join(cli, '..')
const DIST = join(cli, 'dist', 'atagent.mjs')
const SOURCE = join(cli, 'bin', 'atagent.mjs')

async function tempDir(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

// Runs one file of the tool with node; failures come back as a result too.
async function node(file, args, { home, cwd } = {}) {
  const env = { ...process.env, ATAGENT_HOME: home ?? join(tmpdir(), 'atagent-bundle-unused') }
  try {
    const { stdout, stderr } = await exec(process.execPath, [file, ...args], { env, cwd })
    return { code: 0, stdout, stderr }
  } catch (err) {
    if (typeof err.code !== 'number') throw err
    return { code: err.code, stdout: err.stdout, stderr: err.stderr }
  }
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

test('the committed bundle is built from the current sources', async (t) => {
  const dir = await tempDir(t, 'atagent-build-')
  await bundle({ outfile: join(dir, 'atagent.mjs') })
  const fresh = sha256(await readFile(join(dir, 'atagent.mjs')))
  const committed = sha256(await readFile(DIST).catch(() => ''))
  assert.equal(committed, fresh, 'cli/dist/atagent.mjs is older than its sources. Run "npm run build" in cli/ and commit cli/dist/atagent.mjs.')
})

test('the bundle starts with a hashbang, so it can be run as a program', async () => {
  const text = await readFile(DIST, 'utf8')
  assert.equal(text.split('\n')[0], '#!/usr/bin/env node')
  assert.equal(text.match(/^#!/gm).length, 1)
})

test('the bundle prints the same version, help and error codes as the sources', async () => {
  for (const args of [['--version'], ['help'], ['help', 'errors'], ['help', 'limits']]) {
    const [built, source] = await Promise.all([node(DIST, args), node(SOURCE, args)])
    assert.equal(built.code, 0, built.stderr)
    assert.equal(built.stdout, source.stdout, `atagent ${args.join(' ')}`)
  }
})

test('the bundle has the same commands as the folder, each with the same help page', async () => {
  const commands = await loadCommands()
  for (const { name } of commands) {
    const [built, source] = await Promise.all([node(DIST, ['help', name]), node(SOURCE, ['help', name])])
    assert.equal(built.code, 0, `${name}: ${built.stderr}`)
    assert.equal(built.stdout, source.stdout, name)
  }
})

test('the bundle needs nothing else: no node_modules, no sources', async (t) => {
  const dir = await tempDir(t, 'atagent-alone-')
  await copyFile(DIST, join(dir, 'atagent.mjs'))
  const version = await node(join(dir, 'atagent.mjs'), ['--version'], { cwd: dir })
  assert.equal(version.code, 0, version.stderr)
  assert.match(version.stdout, /^\d+\.\d+\.\d+\n$/)
  const scope = await node(join(dir, 'atagent.mjs'), ['scope', '--create', 'app.example.thing'], { cwd: dir, home: join(dir, 'state') })
  assert.equal(scope.code, 0, scope.stderr)
  assert.match(scope.stdout, /repo:app\.example\.thing/)
})

test('the SQLite built into Node works inside the bundle', async (t) => {
  const home = await tempDir(t, 'atagent-bundle-db-')
  const created = await node(DIST, ['db', 'create', 'demo'], { home })
  assert.equal(created.code, 0, created.stderr)
  const made = await node(DIST, ['db', 'exec', 'demo', 'CREATE TABLE notes (body TEXT); INSERT INTO notes VALUES (\'hello\')'], { home })
  assert.equal(made.code, 0, made.stderr)
  const read = await node(DIST, ['db', 'query', 'demo', 'SELECT body FROM notes'], { home })
  assert.equal(read.code, 0, read.stderr)
  assert.deepEqual(JSON.parse(read.stdout), [{ body: 'hello' }])
  assert.equal(read.stderr, '')
})

test('the build lists every module in the commands folder, in file-name order, and nothing else', async (t) => {
  const dir = await tempDir(t, 'atagent-cmds-')
  for (const name of ['b.mjs', 'a.mjs', 'notes.md', 'c.js']) await writeFile(join(dir, name), 'export const command = null\n')
  const source = await commandsModule(dir)
  const files = [...source.matchAll(/^import \* as \w+ from (".*")$/gm)].map((m) => JSON.parse(m[1]))
  assert.deepEqual(files, [join(dir, 'a.mjs'), join(dir, 'b.mjs')])
  assert.match(source, /export const BUNDLED_COMMANDS = \[\["a\.mjs", \w+\], \["b\.mjs", \w+\]\]/)
})

// Adding a command is adding a file; the build needs no edit to pick it up.
test('a new file in the commands folder is in the next bundle, with no other change', async (t) => {
  const dir = await tempDir(t, 'atagent-newcmd-')
  await mkdir(join(dir, 'commands'))
  await writeFile(
    join(dir, 'commands', 'echo.mjs'),
    `export const command = {
  name: 'echo', group: 'Testing',
  summary: { usage: 'atagent echo <word>', text: 'say a word back' },
  help: 'atagent echo <word>', maxArgs: 1,
  async run(args, flags, ctx) { ctx.print({ said: args[0] }); return 0 },
}
`,
  )
  const outfile = join(dir, 'atagent.mjs')
  await bundle({ outfile, commandsDir: join(dir, 'commands') })
  assert.match((await node(outfile, ['help'])).stdout, /Testing\n  atagent echo <word> +say a word back/)
  const said = await node(outfile, ['echo', 'hi'])
  assert.equal(said.code, 0, said.stderr)
  assert.deepEqual(JSON.parse(said.stdout), { said: 'hi' })
})

test('the bundle carries the licences of the packages built into it', async () => {
  const text = await readFile(DIST, 'utf8')
  const tail = text.slice(text.indexOf('// Third-party software in this file'))
  assert.ok(tail.length < text.length, 'no third-party notice at the end of the bundle')
  for (const name of ['@atproto/oauth-client-node', 'undici', 'jose', 'zod']) assert.match(tail, new RegExp(`^// ${name.replace('/', '\\/')}@\\S+ `, 'm'), name)
  assert.match(tail, /Permission is hereby granted/)
})

test('the bundle finds the skills folder of the repo it sits in', async (t) => {
  const built = await node(DIST, ['skills', 'path'])
  assert.equal(built.code, 0, built.stderr)
  assert.equal(JSON.parse(built.stdout), join(repo, 'skills'))

  // Node runs a program from its real path (on macOS the temp folder is a link).
  const dir = await realpath(await tempDir(t, 'atagent-layout-'))
  await mkdir(join(dir, 'cli', 'dist'), { recursive: true })
  await mkdir(join(dir, 'skills', 'demo'), { recursive: true })
  await writeFile(join(dir, 'skills', 'demo', 'SKILL.md'), '---\nname: demo\ndescription: Use when testing.\n---\n\n# Demo\n')
  await copyFile(DIST, join(dir, 'cli', 'dist', 'atagent.mjs'))
  const listed = await node(join(dir, 'cli', 'dist', 'atagent.mjs'), ['skills', 'list'])
  assert.equal(listed.code, 0, listed.stderr)
  assert.deepEqual(JSON.parse(listed.stdout), [{ name: 'demo', description: 'Use when testing.', path: join(dir, 'skills', 'demo') }])
})
