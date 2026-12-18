// The plugin manifests: one plugin, described the same way to every host, and
// every MCP server entry starting the bundle by that host's own root variable.
// check-manifests.mjs checks them against the JSON Schemas the hosts publish.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const json = async (path) => JSON.parse(await readFile(join(repo, path), 'utf8'))

const NAME = 'atproto-agent-skills'

// Each manifest that describes the plugin, and the root variable its host
// expands in an MCP server's arguments.
const PLUGINS = {
  'plugin.json': null,
  '.claude-plugin/plugin.json': null,
  '.cursor-plugin/plugin.json': '${CURSOR_PLUGIN_ROOT}',
  'gemini-extension.json': '${extensionPath}',
}
// mcp_config.json is Antigravity's own: it reads mcp.json only while its
// Agent Plugins flag (enable-agent-plugins-spec) is on.
const SERVERS = {
  'mcp.json': '${PLUGIN_ROOT}',
  'mcp_config.json': '${PLUGIN_ROOT}',
  // Inline, not a root .mcp.json: Claude Code would also load that file as
  // this repo's own project config, where its root variable is not set.
  '.claude-plugin/plugin.json': '${CLAUDE_PLUGIN_ROOT}',
  '.cursor-plugin/plugin.json': '${CURSOR_PLUGIN_ROOT}',
  'gemini-extension.json': '${extensionPath}',
}

test('every manifest names the same plugin, version and description', async () => {
  const all = await Promise.all(Object.keys(PLUGINS).map(async (path) => [path, await json(path)]))
  const [, first] = all[0]
  assert.match(first.version, /^\d+\.\d+\.\d+$/)
  for (const [path, m] of all) {
    assert.equal(m.name, NAME, path)
    assert.equal(m.version, first.version, path)
    assert.equal(m.description, first.description, path)
  }
  for (const path of ['plugin.json', '.claude-plugin/plugin.json', '.cursor-plugin/plugin.json']) {
    const m = await json(path)
    assert.equal(m.license, 'MIT OR Apache-2.0', path)
    assert.deepEqual(m.keywords, first.keywords, path)
  }
})

test('the marketplaces list the one plugin, at the root of the repo, at the same version', async () => {
  const { version, description } = await json('plugin.json')
  const claude = await json('.claude-plugin/marketplace.json')
  assert.equal(claude.plugins.length, 1)
  assert.deepEqual([claude.plugins[0].name, claude.plugins[0].source, claude.plugins[0].version], [NAME, './', version])
  assert.equal(claude.plugins[0].description, description)
  const codex = await json('.agents/plugins/marketplace.json')
  assert.equal(codex.plugins.length, 1)
  assert.deepEqual(codex.plugins[0].source, { source: 'local', path: './' })
  assert.equal(codex.plugins[0].name, NAME)
  const cursor = await json('.cursor-plugin/marketplace.json')
  assert.deepEqual(cursor.plugins, [{ name: NAME, source: './', description }])
})

test('every MCP server entry starts the bundle with node, from its host\'s plugin root', async () => {
  for (const [path, root] of Object.entries(SERVERS)) {
    const { mcpServers } = await json(path)
    assert.deepEqual(Object.keys(mcpServers), ['atagent'], path)
    const server = mcpServers.atagent
    assert.equal(server.command, 'node', path)
    const [file, ...rest] = server.args
    assert.deepEqual(rest, ['mcp'], path)
    assert.ok(file.startsWith(root), `${path}: ${file} should start with ${root}`)
    const relative = file.slice(root.length).replaceAll('${/}', '/')
    assert.equal(relative, '/cli/dist/atagent.mjs', path)
    assert.ok((await stat(join(repo, relative))).isFile(), `${path}: ${relative} is missing`)
  }
  assert.equal((await json('mcp.json')).mcpServers.atagent.type, 'stdio')
})

test('there is no root .mcp.json, which Claude Code would load as this repo\'s own MCP config', async () => {
  await assert.rejects(stat(join(repo, '.mcp.json')), { code: 'ENOENT' })
})

test('the plugin names its author, and the hosts that take one say the same', async () => {
  const { author } = await json('plugin.json')
  assert.equal(typeof author?.name, 'string')
  assert.ok(author.name.length > 0)
  for (const path of ['.claude-plugin/plugin.json', '.cursor-plugin/plugin.json']) {
    assert.deepEqual((await json(path)).author, author, path)
  }
})

test('no manifest carries a placeholder for a homepage or a repository', async () => {
  const paths = [...new Set([...Object.keys(PLUGINS), ...Object.keys(SERVERS)])]
  paths.push('.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json', '.cursor-plugin/marketplace.json')
  for (const path of paths) {
    const text = await readFile(join(repo, path), 'utf8')
    for (const field of ['homepage', 'repository']) assert.doesNotMatch(text, new RegExp(`"${field}"`), `${path}: ${field}`)
    assert.doesNotMatch(text, /TODO|example\.com|your-|<[a-z-]+>/i, path)
  }
})

test('the Gemini context file sends the agent to atproto-start and to the bundle', async () => {
  const { contextFileName } = await json('gemini-extension.json')
  const text = await readFile(join(repo, contextFileName), 'utf8')
  assert.match(text, /atproto-start/)
  assert.match(text, /cli\/dist\/atagent\.mjs/)
  assert.match(text, /atagent_\*/)
})

test('the tool says the same version as the plugin, and so do its package and lockfile', async () => {
  const { VERSION } = await import('../src/main.mjs')
  const { version } = await json('plugin.json')
  assert.equal(VERSION, version, 'VERSION in cli/src/main.mjs')
  assert.equal((await json('cli/package.json')).version, version, 'cli/package.json')
  const lock = await json('cli/package-lock.json')
  assert.equal(lock.version, version, 'cli/package-lock.json')
  assert.equal(lock.packages[''].version, version, 'cli/package-lock.json, its root package')
})

test('all host manifests are reproducible from the portable plugin and MCP files', async () => {
  const { hostManifests } = await import('../scripts/manifests.mjs')
  const outputs = hostManifests(await json('plugin.json'), await json('mcp.json'))
  const paths = [
    '.agents/plugins/marketplace.json', '.claude-plugin/marketplace.json',
    '.cursor-plugin/marketplace.json', '.claude-plugin/plugin.json',
    '.cursor-plugin/plugin.json', 'gemini-extension.json', 'mcp_config.json',
  ]
  assert.deepEqual(Object.keys(outputs).sort(), paths.sort())
  for (const path of paths) {
    assert.deepEqual(await json(path), outputs[path], path + ' is stale. Run npm run manifests in cli/')
  }
})
