// Keep the portable manifests as the inputs. Hosts can read the committed
// adapters directly, even when they install without running npm.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function hostManifests(plugin, mcp) {
  const { name, version, description, author, license, keywords } = plugin
  const displayName = name.replaceAll('-', ' ')
  const metadata = { description, version, ...(author ? { author } : {}), license, keywords }
  const owner = { name }
  const summary = 'Skills for an agent that lives on atproto and can build apps there.'
  const source = './'
  const { command, args } = mcp.mcpServers.atagent

  function servers(root, separator = '/') {
    const expand = arg => arg.replace('${PLUGIN_ROOT}', root).replaceAll('/', separator)
    return { atagent: { command, args: args.map(expand) } }
  }

  return {
    '.agents/plugins/marketplace.json': {
      name, interface: { displayName },
      plugins: [{
        name, source: { source: 'local', path: source },
        policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
        category: 'Productivity',
      }],
    },
    '.claude-plugin/marketplace.json': {
      name, description: summary, owner,
      plugins: [{ name, description, source, version, category: 'development' }],
    },
    '.claude-plugin/plugin.json': {
      name, ...metadata, mcpServers: servers('${CLAUDE_PLUGIN_ROOT}'),
    },
    '.cursor-plugin/marketplace.json': {
      name, owner, metadata: { description: summary }, plugins: [{ name, source, description }],
    },
    '.cursor-plugin/plugin.json': {
      name, displayName, ...metadata, mcpServers: servers('${CURSOR_PLUGIN_ROOT}'),
    },
    'gemini-extension.json': {
      name, version, description, contextFileName: 'GEMINI.md',
      mcpServers: servers('${extensionPath}', '${/}'),
    },
    'mcp_config.json': { mcpServers: servers('${PLUGIN_ROOT}') },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = join(import.meta.dirname, '../..')
  const read = async file => JSON.parse(await readFile(join(root, file), 'utf8'))
  const files = hostManifests(await read('plugin.json'), await read('mcp.json'))
  for (const [file, contents] of Object.entries(files)) {
    const path = join(root, file)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify(contents, null, 2) + '\n')
  }
}
