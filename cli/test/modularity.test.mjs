// Modularity and documentation guards for hand-authored code across the repo.
// Keeps source modules, scripts, and tests concise (<= 300 lines), ensures
// every source module opens with a header comment describing its role, and
// ensures every source module with exports documents them with JSDoc.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const CLI_DIR = fileURLToPath(new URL('../', import.meta.url))
const REPO_DIR = fileURLToPath(new URL('../../', import.meta.url))
const MAX_LINES = 300
const SKIP_DIRS = new Set(['dist', 'node_modules', 'target'])

function codeFilesIn(dir) {
  const found = []
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || name.startsWith('.')) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      found.push(...codeFilesIn(full))
    } else if (/\.(m?js|cjs|ts|sh|rs)$/.test(name) || relative(REPO_DIR, full) === 'bin/atagent') {
      found.push(full)
    }
  }
  return found.sort()
}

function lineCount(file) {
  const text = readFileSync(file, 'utf8')
  if (!text) return 0
  return text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length
}

test(`every hand-authored script, source module, and test in the repo is at most ${MAX_LINES} lines`, () => {
  const over = codeFilesIn(REPO_DIR)
    .map((file) => ({ file: relative(REPO_DIR, file), lines: lineCount(file) }))
    .filter(({ lines }) => lines > MAX_LINES)
  assert.deepEqual(over, [], `Files over ${MAX_LINES} lines:\n${over.map((x) => `  ${x.lines} ${x.file}`).join('\n')}`)
})

test('every source module in cli/src/ starts with a file header comment', () => {
  const missing = codeFilesIn(join(CLI_DIR, 'src'))
    .filter((file) => {
      const firstLine = readFileSync(file, 'utf8').trimStart().split('\n')[0] ?? ''
      return !firstLine.startsWith('//') && !firstLine.startsWith('/*')
    })
    .map((file) => relative(REPO_DIR, file))
  assert.deepEqual(missing, [])
})

test('every source module in cli/src/ with exports includes JSDoc documentation', () => {
  const missing = codeFilesIn(join(CLI_DIR, 'src'))
    .filter((file) => {
      const text = readFileSync(file, 'utf8')
      const hasExports = /^export\s+(?:async\s+)?(?:function|const|class|let)\b/m.test(text)
      return hasExports && !text.includes('/**')
    })
    .map((file) => relative(REPO_DIR, file))
  assert.deepEqual(missing, [])
})
