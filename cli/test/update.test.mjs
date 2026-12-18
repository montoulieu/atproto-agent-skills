import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, writeFile, readFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../src/main.mjs'
import { AtagentError, UsageError } from '../src/errors.mjs'
import { command, updateIn } from '../src/commands/update.mjs'
import { fakeNet } from './helpers.mjs'

const exec = promisify(execFile)

// Every test works on git repositories it makes in a temporary folder: an
// "origin" and a clone of it. Nothing reaches the network.
const git = (cwd, ...args) =>
  exec('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd })

async function release(origin, version) {
  await writeFile(join(origin, 'plugin.json'), JSON.stringify({ name: 'atproto-agent-skills', version }))
  await mkdir(join(origin, 'skills', 'atproto-start'), { recursive: true })
  await writeFile(join(origin, 'skills', 'atproto-start', 'SKILL.md'), `---\nname: atproto-start\n---\n\nversion ${version}\n`)
  await git(origin, 'add', '-A')
  await git(origin, 'commit', '-q', '-m', `release ${version}`)
  await git(origin, 'tag', `v${version}`)
}

// An origin at 0.1.0 and a clone of it; then the origin moves on to 0.2.0.
async function repos(t, { ahead = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'atagent-update-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const origin = join(dir, 'origin')
  const copy = join(dir, 'copy')
  await mkdir(origin)
  await git(origin, 'init', '-q', '-b', 'main')
  await release(origin, '0.1.0')
  await git(dir, 'clone', '-q', origin, copy)
  if (ahead) await release(origin, '0.2.0')
  return { dir, origin, copy }
}

function context() {
  const printed = []
  const notes = []
  return { printed, notes, ctx: { print: (v) => printed.push(v), stderr: (s) => notes.push(s), env: {}, AtagentError, UsageError } }
}

const versionIn = async (root) => JSON.parse(await readFile(join(root, 'plugin.json'), 'utf8')).version

async function fails(promise, code) {
  const err = await promise.then(() => null, (e) => e)
  assert.ok(err instanceof AtagentError, `expected ${code}, got ${err}`)
  assert.equal(err.code, code)
  assert.ok(err.hint, 'the error has a hint')
  return err
}

test('update pulls a newer version into a clean checkout and says what changed', async (t) => {
  const { copy } = await repos(t)
  const { ctx, printed, notes } = context()
  assert.equal(await updateIn(copy, { skillFolders: [] }, ctx), 0)
  const [result] = printed
  assert.equal(result.updated, true)
  assert.equal(result.root, copy)
  assert.equal(result.from.version, '0.1.0')
  assert.equal(result.to.version, '0.2.0')
  assert.notEqual(result.from.commit, result.to.commit)
  assert.equal(result.commits, 1)
  assert.equal(await versionIn(copy), '0.2.0')
  assert.match(await readFile(join(copy, 'skills', 'atproto-start', 'SKILL.md'), 'utf8'), /version 0\.2\.0/)
  assert.ok(notes.some((n) => n.startsWith('note: ') && /new session/.test(n)), notes.join(''))
})

test('update on a current checkout changes nothing and says it is up to date', async (t) => {
  const { copy } = await repos(t, { ahead: false })
  const { ctx, printed } = context()
  assert.equal(await updateIn(copy, { skillFolders: [] }, ctx), 0)
  assert.equal(printed[0].updated, false)
  assert.equal(printed[0].upToDate, true)
  assert.equal(printed[0].version, '0.1.0')
})

test('update --dry-run says what would come and leaves the checkout alone', async (t) => {
  const { copy } = await repos(t)
  const { ctx, printed } = context()
  assert.equal(await updateIn(copy, { dryRun: true, skillFolders: [] }, ctx), 0)
  assert.equal(printed[0].dryRun, true)
  assert.equal(printed[0].updated, false)
  assert.equal(printed[0].commits, 1)
  assert.equal(printed[0].from.version, '0.1.0')
  assert.equal(printed[0].to.version, '0.2.0')
  assert.equal(await versionIn(copy), '0.1.0')
})

test('update refuses a checkout with changed files, and changes nothing', async (t) => {
  const { copy } = await repos(t)
  await writeFile(join(copy, 'plugin.json'), JSON.stringify({ version: 'mine' }))
  const err = await fails(updateIn(copy, { skillFolders: [] }, context().ctx), 'UpdateBlocked')
  assert.match(err.message, /plugin\.json/)
  assert.equal(await versionIn(copy), 'mine')
})

test('update refuses a checkout with commits of its own that the source lacks', async (t) => {
  const { copy } = await repos(t)
  await writeFile(join(copy, 'local.txt'), 'mine')
  await git(copy, 'add', '-A')
  await git(copy, 'commit', '-q', '-m', 'local work')
  await fails(updateIn(copy, { skillFolders: [] }, context().ctx), 'UpdateBlocked')
  assert.equal(await versionIn(copy), '0.1.0')
})

test('update refuses a checkout pinned to a tag, and names the pin', async (t) => {
  const { copy } = await repos(t)
  await git(copy, 'checkout', '-q', 'v0.1.0')
  const err = await fails(updateIn(copy, { skillFolders: [] }, context().ctx), 'UpdateBlocked')
  assert.match(err.message, /v0\.1\.0/)
  assert.equal(await versionIn(copy), '0.1.0')
})

test('update in a copy that is not a git checkout says who updates it instead', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'atagent-update-copy-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'plugin.json'), JSON.stringify({ version: '0.1.0' }))
  const err = await fails(updateIn(dir, { skillFolders: [] }, context().ctx), 'NotACheckout')
  assert.match(err.hint, /atagent help update/)
})

// A copy inside someone else's repository is not a checkout of this tool.
test('update does not pull the repository a plain copy happens to sit inside', async (t) => {
  const { copy } = await repos(t)
  const inner = join(copy, 'vendor', 'atagent')
  await mkdir(inner, { recursive: true })
  await fails(updateIn(inner, { skillFolders: [] }, context().ctx), 'NotACheckout')
  assert.equal(await versionIn(copy), '0.1.0')
})

test('update that cannot reach the source fails without changing anything', async (t) => {
  const { copy, origin } = await repos(t)
  await rm(origin, { recursive: true, force: true })
  const err = await fails(updateIn(copy, { skillFolders: [] }, context().ctx), 'UpdateFailed')
  assert.match(err.message, /Nothing was changed/)
  assert.equal(await versionIn(copy), '0.1.0')
})

test('update reports skills installed elsewhere that no longer follow this copy', async (t) => {
  const { dir, copy } = await repos(t)
  const folder = join(dir, 'agent-skills')
  await mkdir(join(folder, 'atproto-start'), { recursive: true })
  await writeFile(join(folder, 'atproto-start', 'SKILL.md'), 'an older copy')
  const other = join(dir, 'other-skills')
  await mkdir(other)
  await symlink(join(dir, 'gone', 'atproto-start'), join(other, 'atproto-start'))
  const linked = join(dir, 'linked-skills')
  await mkdir(linked)
  await symlink(join(copy, 'skills', 'atproto-start'), join(linked, 'atproto-start'))

  const { ctx, printed } = context()
  await updateIn(copy, { skillFolders: [folder, other, linked, join(dir, 'missing')] }, ctx)
  assert.deepEqual(printed[0].skills, [
    { folder, differs: ['atproto-start'] },
    { folder: other, brokenLinks: ['atproto-start'] },
  ])
})

test('the command honours --dry-run, takes no words and is explained in the help', async () => {
  assert.equal(command.name, 'update')
  assert.equal(command.dryRun, true)
  assert.equal(command.maxArgs, 0)
  for (const code of ['NotACheckout', 'UpdateBlocked', 'UpdateFailed']) assert.ok(command.errors[code], code)
  const out = []
  const home = await mkdtemp(join(tmpdir(), 'atagent-update-home-'))
  const io = { net: fakeNet(), env: { ATAGENT_HOME: home }, stdout: (s) => out.push(s), stderr: () => {} }
  assert.equal(await run(['help', 'update'], io), 0)
  assert.match(out.join(''), /atagent update \[--dry-run\]/)
  assert.equal(await run(['update', 'now'], io), 2)
})
