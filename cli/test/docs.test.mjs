import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative, resolve } from 'node:path'
import { buildDocs, slug } from '../scripts/docs.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))

function markdownUnder(dir) {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(join(ROOT, path)).isDirectory()) return markdownUnder(path)
    return name.endsWith('.md') ? [path] : []
  })
}

const PAGES = ['README.md', 'AGENTS.md', ...markdownUnder('docs')].filter((p) => existsSync(join(ROOT, p)))

// The text outside fenced code blocks, where links and headings count.
function prose(text) {
  let inFence = false
  return text
    .split('\n')
    .filter((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence
        return false
      }
      return !inFence
    })
    .join('\n')
}

function anchorsOf(path) {
  const seen = new Map()
  const anchors = new Set()
  for (const m of prose(readFileSync(path, 'utf8')).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const text = m[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    const base = slug(text)
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    anchors.add(n ? `${base}-${n}` : base)
  }
  return anchors
}

test('the generated reference pages match the help (if not: cd cli && npm run docs)', async () => {
  for (const [path, text] of Object.entries(await buildDocs())) {
    const file = join(ROOT, path)
    assert.ok(existsSync(file), `${path} is missing. Run: cd cli && npm run docs`)
    assert.ok(readFileSync(file, 'utf8') === text, `${path} is out of date with the help. Run: cd cli && npm run docs`)
  }
})

test('every relative link in README.md, AGENTS.md and docs/ leads to a file, and every anchor to a heading', () => {
  const broken = []
  for (const page of PAGES) {
    const text = prose(readFileSync(join(ROOT, page), 'utf8')).replace(/`[^`\n]*`/g, '')
    for (const m of text.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = m[1]
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue // http:, https:, mailto:
      const [path, anchor] = target.split('#')
      const file = path ? resolve(dirname(join(ROOT, page)), decodeURI(path)) : join(ROOT, page)
      if (!existsSync(file)) {
        broken.push(`${page}: ${target} (no such file)`)
        continue
      }
      if (anchor && file.endsWith('.md') && !anchorsOf(file).has(anchor)) {
        broken.push(`${page}: ${target} (no heading "${anchor}" in ${relative(ROOT, file)})`)
      }
    }
  }
  assert.deepEqual(broken, [])
})

test('every wiki page starts with a breadcrumb back to the wiki home', () => {
  const missing = PAGES.filter((p) => p.startsWith('docs/') && p !== 'docs/README.md').filter(
    (p) => !readFileSync(join(ROOT, p), 'utf8').startsWith('[Wiki]('),
  )
  assert.deepEqual(missing, [])
})
