import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = path => readFile(new URL('../../' + path, import.meta.url), 'utf8')

test('Zed declares the atagent server and documents the optional skills and direct MCP setup', async () => {
  const manifest = await read('zed/extension.toml')
  const cargo = await read('zed/Cargo.toml')
  const { version } = JSON.parse(await read('cli/package.json'))
  for (const file of [manifest, cargo]) {
    assert.equal(file.match(/^version = "([^"]+)"$/m)?.[1], version)
  }
  assert.match(manifest, /^id = "atproto-agent-skills"$/m)
  assert.match(manifest, /^\[context_servers\.atagent\]$/m)
  const section = (await read('docs/install.md')).split('## Zed\n')[1]?.split('\n## ')[0]
  assert.ok(section)
  assert.match(section, /Install Dev Extension/)
  assert.match(section, /Settings → AI → MCP Servers/)
  assert.match(section, /node\.path/)
  assert.match(section, /\.agents\/skills/)
  const config = JSON.parse(section.match(/\x60{3}json\n([^]+?)\n\x60{3}/)[1])
  assert.equal(config.context_servers.atagent.command, 'node')
  const [bundle, mode] = config.context_servers.atagent.args
  assert.ok(bundle.endsWith('/cli/dist/atagent.mjs'))
  assert.equal(mode, 'mcp')
})
