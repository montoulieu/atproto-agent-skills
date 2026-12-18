import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, access } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { realNet } from '../src/net.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

test('the package installs one command, atagent', async () => {
  const pkg = JSON.parse(await readFile(`${root}package.json`, 'utf8'))
  assert.equal(pkg.name, 'atagent')
  assert.deepEqual(Object.keys(pkg.bin), ['atagent'])
  await access(`${root}${pkg.bin.atagent}`)
})

test('the project is licensed MIT, in every manifest and at the root', async () => {
  const repo = `${root}../`
  for (const manifest of ['package.json', 'cli/package.json', 'checks/package.json', '.claude-plugin/plugin.json']) {
    const json = JSON.parse(await readFile(`${repo}${manifest}`, 'utf8'))
    assert.equal(json.license, 'MIT', manifest)
  }
  assert.match(await readFile(`${repo}LICENSE.txt`, 'utf8'), /^MIT License\n\nCopyright \(c\) 2026 Bluesky Social PBC and contributors\n/)
})

test('ATAGENT_PLC_URL points the tool at another directory', () => {
  assert.equal(realNet({ ATAGENT_PLC_URL: 'http://localhost:2582/' }).plcUrl, 'http://localhost:2582')
  assert.equal(realNet({}).plcUrl, 'https://plc.directory')
})

test('the old ATP_ setting names are not read', async () => {
  const { defaultStateDir } = await import('../src/store.mjs')
  assert.equal(realNet({ ATP_PLC_URL: 'http://localhost:2582' }).plcUrl, 'https://plc.directory')
  assert.notEqual(defaultStateDir({ ATP_HOME: '/x/old' }), '/x/old')
})

test('the relay and the two directories have defaults and can be pointed elsewhere', () => {
  const net = realNet({})
  assert.equal(net.relayUrl, 'https://bsky.network')
  assert.equal(net.appsDirectoryUrl, 'https://agentapps.at')
  assert.equal(net.schemaSearchUrl, 'https://lexicon.garden')
  const other = realNet({ ATAGENT_RELAY_URL: 'http://localhost:2470/', ATAGENT_APPS_URL: 'http://localhost:1/', ATAGENT_SCHEMA_SEARCH_URL: 'http://localhost:2/' })
  assert.equal(other.relayUrl, 'http://localhost:2470')
  assert.equal(other.appsDirectoryUrl, 'http://localhost:1')
  assert.equal(other.schemaSearchUrl, 'http://localhost:2')
})

test('ATAGENT_LEXICON_AUTHORITY names one schema publisher, for a test network with no DNS', () => {
  assert.equal(realNet({}).lexiconAuthority, undefined)
  assert.equal(realNet({ ATAGENT_LEXICON_AUTHORITY: 'did:plc:abc123' }).lexiconAuthority, 'did:plc:abc123')
  assert.equal(realNet({ ATAGENT_LEXICON_AUTHORITY: 'not a did' }).lexiconAuthority, undefined)
})
