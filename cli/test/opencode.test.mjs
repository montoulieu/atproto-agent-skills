import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const json = async name => JSON.parse(await readFile(join(root, name), 'utf8'))

test('OpenCode can load the same plugin from a checkout or a packaged Git install', async () => {
  const pkg = await json('package.json')
  const manifest = await json('plugin.json')
  assert.equal(pkg.version, manifest.version)
  assert.equal(pkg.name, manifest.name)
  assert.deepEqual((await json('opencode.json')).plugins, ['./'])
  assert.equal(pkg.exports['.'], './opencode.mjs')
  assert.equal(pkg.bin.atagent, 'cli/dist/atagent.mjs')
  assert.ok(pkg.files.includes('skills'))
  assert.ok(pkg.files.includes('cli/dist/atagent.mjs'))
  assert.equal((await import('../../opencode.mjs')).default.id, manifest.name)
})

test('OpenCode exposes bundled skills and stdio once, respecting existing skills and disabled servers', async () => {
  const plugin = (await import('../../opencode.mjs')).default
  const skills = new Map()
  const servers = new Map()
  const ctx = {
    skill: { transform: fn => fn({ get: id => skills.get(id), add: skill => {
      assert.ok(!skills.has(skill.id))
      skills.set(skill.id, skill)
    } }) },
    mcp: { transform: fn => fn({ get: id => servers.get(id), set: (id, entry) => servers.set(id, entry) }) },
  }
  await plugin.setup(ctx)
  assert.deepEqual([...servers.keys()], ['atagent'])
  assert.deepEqual(servers.get('atagent').command, ['node', join(root, 'cli/dist/atagent.mjs'), 'mcp'])
  assert.equal(servers.get('atagent').type, 'local')
  const dirs = (await readdir(join(root, 'skills'))).filter(name => name.startsWith('atproto-'))
  assert.deepEqual([...skills.keys()].sort(), dirs.sort())
  for (const [name, skill] of skills) {
    assert.equal(skill.name, name)
    assert.equal(skill.path, join(root, 'skills', name, 'SKILL.md'))
    assert.ok(skill.description.length > 20)
    assert.match(skill.content, /^# /)
  }
  servers.set('atagent', { disabled: true })
  skills.set('atproto-spaces', { name: 'mine' })
  await plugin.setup(ctx)
  assert.deepEqual(servers.get('atagent'), { disabled: true })
  assert.deepEqual(skills.get('atproto-spaces'), { name: 'mine' })
})

test('agents can start from the repository root without installing packages', async () => {
  const pkg = await json('package.json')
  assert.equal(pkg.scripts.start, 'node cli/dist/atagent.mjs')
  const agents = await readFile(join(root, 'AGENTS.md'), 'utf8')
  assert.match(agents, /atagent_help/)
  assert.match(agents, /skills\/atproto-start\/SKILL.md/)
  assert.match(agents, /node cli\/dist\/atagent.mjs help/)
})
