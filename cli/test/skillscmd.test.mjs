import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, writeFile, readFile, readdir, lstat, readlink, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from '../src/main.mjs'
import { fakeNet } from './helpers.mjs'

const exec = promisify(execFile)
const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SKILLS = join(repo, 'skills')
const DIST = join(repo, 'cli', 'dist', 'atagent.mjs')

async function tempDir(t, prefix = 'atagent-skills-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function atagent(argv, env = {}) {
  const out = []
  const err = []
  const home = await mkdtemp(join(tmpdir(), 'atagent-skills-home-'))
  const code = await run(argv, { net: fakeNet(), env: { ATAGENT_HOME: home, ...env }, stdout: (s) => out.push(s), stderr: (s) => err.push(s) })
  const stdout = out.join('')
  let json
  try {
    json = JSON.parse(stdout)
  } catch {}
  return { code, stdout, stderr: err.join(''), json }
}

// The folders in skills/ that hold a SKILL.md: what the command should see.
async function bundledSkills() {
  const names = []
  for (const entry of await readdir(SKILLS, { withFileTypes: true })) {
    if (entry.isDirectory() && (await lstat(join(SKILLS, entry.name, 'SKILL.md')).catch(() => null))) names.push(entry.name)
  }
  return names.sort()
}

test('skills path prints the skills folder that comes with the tool', async () => {
  const result = await atagent(['skills', 'path'])
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.json, SKILLS)
})

test('skills list gives each skill with the name and description from its SKILL.md', async () => {
  const result = await atagent(['skills', 'list'])
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(result.json.map((s) => s.name), await bundledSkills())
  const start = result.json.find((s) => s.name === 'atproto-start')
  assert.equal(start.path, join(SKILLS, 'atproto-start'))
  const front = (await readFile(join(SKILLS, 'atproto-start', 'SKILL.md'), 'utf8')).match(/^description: (.*)$/m)[1]
  assert.equal(start.description, front)
  for (const skill of result.json) assert.ok(skill.description.length > 20, skill.name)
})

test('skills install links each skill into the folder, making the folder if needed', async (t) => {
  const to = join(await tempDir(t), 'agents', 'skills')
  const result = await atagent(['skills', 'install', '--to', to])
  assert.equal(result.code, 0, result.stderr)
  const names = await bundledSkills()
  assert.equal(result.json.to, to)
  assert.deepEqual(result.json.linked.map((s) => s.name), names)
  assert.deepEqual((await readdir(to)).sort(), names)
  for (const name of names) {
    assert.ok((await lstat(join(to, name))).isSymbolicLink(), name)
    assert.equal(await realpath(join(to, name)), await realpath(join(SKILLS, name)))
    assert.equal(await readFile(join(to, name, 'SKILL.md'), 'utf8'), await readFile(join(SKILLS, name, 'SKILL.md'), 'utf8'))
  }
  assert.deepEqual(result.json.linked[0], { name: names[0], from: join(SKILLS, names[0]), at: join(to, names[0]) })
})

test('installing again over its own links changes nothing and says so', async (t) => {
  const to = await tempDir(t)
  assert.equal((await atagent(['skills', 'install', '--to', to])).code, 0)
  const again = await atagent(['skills', 'install', '--to', to])
  assert.equal(again.code, 0, again.stderr)
  assert.deepEqual(again.json.linked, [])
  assert.deepEqual(again.json.alreadyLinked, await bundledSkills())
})

test('skills install refuses to replace anything already there, and then links nothing', async (t) => {
  const to = await tempDir(t)
  await mkdir(join(to, 'atproto-start'))
  await writeFile(join(to, 'atproto-start', 'SKILL.md'), 'mine')
  const result = await atagent(['skills', 'install', '--to', to])
  assert.equal(result.code, 1)
  const error = JSON.parse(result.stderr)
  assert.equal(error.error, 'SkillExists')
  assert.match(error.message, /atproto-start/)
  assert.match(error.message, /Nothing was changed/)
  assert.deepEqual(await readdir(to), ['atproto-start'])
  assert.equal(await readFile(join(to, 'atproto-start', 'SKILL.md'), 'utf8'), 'mine')
})

test('a link that points somewhere else counts as something already there', async (t) => {
  const to = await tempDir(t)
  const elsewhere = await tempDir(t)
  const { symlink } = await import('node:fs/promises')
  await symlink(elsewhere, join(to, 'atproto-lookup'), 'junction')
  const result = await atagent(['skills', 'install', '--to', to])
  assert.equal(result.code, 1)
  assert.equal(JSON.parse(result.stderr).error, 'SkillExists')
  assert.equal(await readlink(join(to, 'atproto-lookup')), elsewhere)
})

test('skills install --copy copies the folders instead of linking them', async (t) => {
  const to = await tempDir(t)
  const result = await atagent(['skills', 'install', '--to', to, '--copy'])
  assert.equal(result.code, 0, result.stderr)
  const names = await bundledSkills()
  assert.deepEqual(result.json.copied.map((s) => s.name), names)
  for (const name of names) {
    const stat = await lstat(join(to, name))
    assert.ok(stat.isDirectory() && !stat.isSymbolicLink(), name)
    assert.equal(await readFile(join(to, name, 'SKILL.md'), 'utf8'), await readFile(join(SKILLS, name, 'SKILL.md'), 'utf8'))
  }
  const again = await atagent(['skills', 'install', '--to', to, '--copy'])
  assert.equal(again.code, 1)
  assert.equal(JSON.parse(again.stderr).error, 'SkillExists')
})

test('a folder given as ~/ is under the home folder', async (t) => {
  const home = await tempDir(t)
  const result = await atagent(['skills', 'install', '--to', '~/.agents/skills'], { HOME: home })
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.json.to, join(home, '.agents', 'skills'))
  assert.deepEqual((await readdir(join(home, '.agents', 'skills'))).sort(), await bundledSkills())
})

test('skills install needs --to, and the subcommand must be one it knows', async () => {
  const bare = await atagent(['skills', 'install'])
  assert.equal(bare.code, 2)
  assert.match(bare.stderr, /--to/)
  assert.equal((await atagent(['skills'])).code, 2)
  assert.equal((await atagent(['skills', 'remove'])).code, 2)
  assert.equal((await atagent(['skills', 'list', 'extra'])).code, 2)
  assert.equal((await atagent(['skills', 'list', '--copy'])).code, 2)
})

test('the skills help page fits 80 columns, and its errors are in "atagent help errors"', async () => {
  const page = await atagent(['help', 'skills'])
  assert.equal(page.code, 0)
  assert.match(page.stdout, /atagent skills install --to <folder>/)
  for (const line of page.stdout.split('\n')) assert.ok(line.length <= 80, line)
  const general = await atagent(['help'])
  assert.match(general.stdout, /atagent skills /)
  for (const line of general.stdout.split('\n')) assert.ok(line.length <= 80, line)
  const errors = await atagent(['help', 'errors'])
  assert.match(errors.stdout, /SkillExists/)
  assert.match(errors.stdout, /SkillsNotFound/)
})

test('skills install works from the bundle too', async (t) => {
  const to = await tempDir(t)
  const { stdout } = await exec(process.execPath, [DIST, 'skills', 'install', '--to', to], { env: { ...process.env, ATAGENT_HOME: join(to, '.state') } })
  assert.deepEqual(JSON.parse(stdout).linked.map((s) => s.name), await bundledSkills())
  assert.equal(await realpath(join(to, 'atproto-start')), await realpath(join(SKILLS, 'atproto-start')))
})

test('without a skills folder next to the tool, skills says it cannot find one', async (t) => {
  const dir = await tempDir(t)
  const { copyFile } = await import('node:fs/promises')
  await copyFile(DIST, join(dir, 'atagent.mjs'))
  const failure = await exec(process.execPath, [join(dir, 'atagent.mjs'), 'skills', 'list'], { env: { ...process.env, ATAGENT_HOME: join(dir, '.state') } }).then(
    () => null,
    (err) => err,
  )
  assert.ok(failure, 'expected a failure')
  assert.equal(failure.code, 1)
  assert.equal(JSON.parse(failure.stderr).error, 'SkillsNotFound')
})

test('a checkout exposes the shared skills through a relative .agents link', async () => {
  const alias = join(repo, '.agents', 'skills')
  if ((await lstat(alias)).isFile()) {
    // Git represents the link as text on systems with core.symlinks=false.
    assert.equal(await readFile(alias, 'utf8'), '../skills')
    return
  }
  assert.equal(await readlink(alias), '../skills')
  assert.equal(await realpath(alias), await realpath(SKILLS))
})

test('installing through a link to the entire skills directory is a no-op', async (t) => {
  const { symlink } = await import('node:fs/promises')
  const to = join(await tempDir(t), 'skills')
  await symlink(SKILLS, to, 'junction')
  const result = await atagent(['skills', 'install', '--to', to])
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(result.json.linked, [])
  assert.deepEqual(result.json.alreadyLinked, await bundledSkills())
  const copy = await atagent(['skills', 'install', '--to', to, '--copy'])
  assert.equal(copy.code, 1)
  assert.equal(JSON.parse(copy.stderr).error, 'SkillExists')
})
