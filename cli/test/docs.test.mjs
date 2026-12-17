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

const PAGES = ['README.md', 'AGENTS.md', 'ONBOARDING.md', ...markdownUnder('docs')].filter((p) => existsSync(join(ROOT, p)))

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

test('generated errors.md puts module command errors in their own section without duplicate groups', async () => {
  const { 'docs/reference/errors.md': text } = await buildDocs()
  assert.match(text, /^## From the other commands$/m)
  assert.match(text, /\| `LooksSecret` \| \[From the other commands\]\(#from-the-other-commands\) \|/)
  assert.doesNotMatch(text, /\| `LooksSecret` \| \[Any other code/)
  assert.match(text, /\| `MessageTooLong` \| \[From the other commands\]\(#from-the-other-commands\) \|/)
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

const read = (path) => readFileSync(join(ROOT, path), 'utf8')
const pkg = JSON.parse(read('cli/package.json'))

test('release instructions use the package runtime, version and dependency-free entry point', () => {
  const minimum = pkg.engines.node.replace(/^>=/, '')
  for (const path of ['README.md', 'AGENTS.md', 'docs/getting-started.md', 'docs/for-agents.md', 'skills/atproto-start/SKILL.md']) {
    const page = read(path)
    assert.ok(page.includes('Node ' + minimum), path)
    assert.ok(page.includes('cli/dist/atagent.mjs'), path)
  }
  for (const path of ['README.md', 'docs/getting-started.md']) assert.ok(read(path).includes(pkg.version), path)
})

test('each shipped skill can be found from the README, routing table and reference', () => {
  const skills = readdirSync(join(ROOT, 'skills')).filter(name => existsSync(join(ROOT, 'skills', name, 'SKILL.md')))
  const routes = read('skills/atproto-start/SKILL.md').split('## Which skill next').at(-1).split('\n').filter(line => line.startsWith('|'))
  assert.ok(read('README.md').includes(skills.length + ' skills'))
  for (const name of skills) {
    const path = 'skills/' + name + '/SKILL.md'
    assert.ok(read('README.md').includes('](' + path + ')'), name)
    assert.ok(read('docs/reference/skills.md').includes('](../../' + path + ')'), name)
    if (name !== 'atproto-start') assert.ok(routes.some(line => line.split(/[^a-z0-9-]+/).includes(name)), name)
  }
  for (const area of ['server', 'index', 'testing', 'shipping']) {
    const name = 'atproto-app-' + area
    assert.ok(skills.includes(name), name)
    const body = read('skills/' + name + '/SKILL.md')
    assert.ok(body.startsWith('---\nname: ' + name + '\ndescription: Use when '))
    assert.ok(body.includes('**REQUIRED BACKGROUND:** atproto-start.'))
  }
})

test('wiki navigation points to finished guides for shipped commands', () => {
  for (const page of PAGES) assert.doesNotMatch(read(page), /Coming in this release|\*Coming\.\*/i, page)
})

test('the shareable tour and the standalone plugin skill give the same guidance', () => {
  const guide = read('ONBOARDING.md')
  const skill = read('skills/atproto-onboarding/SKILL.md')
  assert.match(skill, /^---\nname: atproto-onboarding\ndescription: Use when /)
  assert.equal(skill.slice(skill.indexOf('\n---\n') + 5).trim(), guide.trim())
  assert.ok(guide.includes('**REQUIRED BACKGROUND:** atproto-start.'))
  for (const name of ['identity', 'session', 'spaces', 'memory', 'app-design']) {
    assert.ok(guide.includes('atproto-' + name), name)
  }
  for (const file of ['README.md', 'AGENTS.md', 'docs/for-agents.md', 'docs/README.md']) {
    assert.ok(read(file).includes('ONBOARDING.md'), file)
  }
  assert.ok(read('GEMINI.md').includes('atproto-onboarding'))
  assert.ok(JSON.parse(read('package.json')).files.includes('ONBOARDING.md'))
})
