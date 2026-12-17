// Checks the plugin manifests against the JSON Schemas their hosts publish.
//
//   npm run check:manifests                       fetches the schemas
//   node check-manifests.mjs --schemas <folder>   reads them from a folder,
//                                                 by the file names below
//
// Exit code 0 when every manifest fits its schema, 1 when one does not.
// test/manifests.test.mjs checks the rest (same name, version and server
// everywhere) without the network.

import { readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import Ajv from 'ajv'
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')

// Agent Plugins 1.0.0, not 1.1.0: Codex refuses 1.1.0.
const CHECKS = [
  { manifest: 'plugin.json', file: 'agent-plugins-1.0.0-plugin.schema.json', url: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json' },
  { manifest: 'mcp.json', file: 'agent-plugins-1.0.0-mcp.schema.json', url: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json' },
  { manifest: '.cursor-plugin/plugin.json', file: 'cursor-plugin.schema.json', url: 'https://raw.githubusercontent.com/cursor/plugins/main/schemas/plugin.schema.json' },
  { manifest: '.cursor-plugin/marketplace.json', file: 'cursor-marketplace.schema.json', url: 'https://raw.githubusercontent.com/cursor/plugins/main/schemas/marketplace.schema.json' },
]

async function schemaFor({ file, url }, folder) {
  if (folder) return JSON.parse(await readFile(join(folder, file), 'utf8'))
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) })
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return response.json()
}

function validatorFor(schema) {
  const draft2020 = String(schema.$schema).includes('2020-12')
  const ajv = draft2020 ? new Ajv2020({ allErrors: true, strict: false }) : new Ajv({ allErrors: true, strict: false })
  addFormats(ajv)
  return ajv.compile(schema)
}

const { values } = parseArgs({ options: { schemas: { type: 'string' } } })
let failed = false
for (const check of CHECKS) {
  const schema = await schemaFor(check, values.schemas)
  const validate = validatorFor(schema)
  const manifest = JSON.parse(await readFile(join(REPO, check.manifest), 'utf8'))
  if (validate(manifest)) {
    process.stdout.write(`ok    ${check.manifest}  (${schema.$id ?? check.url})\n`)
    continue
  }
  failed = true
  process.stdout.write(`FAIL  ${check.manifest}  (${schema.$id ?? check.url})\n`)
  for (const error of validate.errors) process.stdout.write(`      ${error.instancePath || '/'} ${error.message}\n`)
}
process.exitCode = failed ? 1 : 0
