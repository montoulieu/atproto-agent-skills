// Builds dist/atagent.mjs: the whole tool and every package it uses, in one
// file that runs on Node with nothing installed. Plugin hosts copy the repo and
// run no npm install, so the plugin manifests and bin/atagent start this file.
//
//   npm run build        (in cli/), then commit dist/atagent.mjs
//
// test/bundle.test.mjs fails when the committed file is not what a fresh build
// of the current sources gives.

import { build } from 'esbuild'
import { readdir, readFile, writeFile, chmod, mkdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const CLI = dirname(fileURLToPath(import.meta.url))
const STUB = join(CLI, 'src', 'bundled-commands.mjs')
export const OUTFILE = join(CLI, 'dist', 'atagent.mjs')

// Some bundled packages are CommonJS and call require() for Node's own
// modules; an ES module has no require until it makes one.
const BANNER = `#!/usr/bin/env node
// atagent, built by cli/build.mjs from cli/src and its dependencies. Do not edit:
// change the sources and run "npm run build" in cli/.
import { createRequire as __atagentCreateRequire } from 'node:module'
const require = __atagentCreateRequire(import.meta.url)`

// The source of the module that stands in for src/bundled-commands.mjs: it
// imports every .mjs file in the commands folder, so adding a command there
// needs no change here.
export async function commandsModule(dir) {
  let files
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.mjs')).sort()
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
    files = []
  }
  const imports = files.map((f, i) => `import * as command${i} from ${JSON.stringify(join(dir, f))}`)
  const list = files.map((f, i) => `[${JSON.stringify(f)}, command${i}]`).join(', ')
  return [...imports, `export const BUNDLED_COMMANDS = [${list}]`, ''].join('\n')
}

function commandsPlugin(dir) {
  return {
    name: 'atagent-commands',
    setup(esbuild) {
      esbuild.onLoad({ filter: /bundled-commands\.mjs$/ }, async (args) => {
        if (args.path !== STUB) return undefined
        return { contents: await commandsModule(dir), loader: 'js', resolveDir: dirname(STUB), watchDirs: [dir] }
      })
    },
  }
}

// The licences of the packages built in, for the end of the file: their
// copyright notices have to travel with their code.
async function notices(metafile) {
  const dirs = new Set()
  for (const input of Object.keys(metafile.inputs)) {
    const found = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)
    if (found) dirs.add(found[1])
  }
  const packages = []
  for (const dir of dirs) {
    const pkg = JSON.parse(await readFile(join(CLI, dir, 'package.json'), 'utf8'))
    const names = (await readdir(join(CLI, dir), { withFileTypes: true }))
      .filter((e) => e.isFile() && /^(licen[cs]e|copying|notice)/i.test(e.name))
      .map((e) => e.name)
      .sort()
    const texts = await Promise.all(names.map((name) => readFile(join(CLI, dir, name), 'utf8')))
    const text = texts.join('\n').replace(/\r\n?/g, '\n').trim()
    packages.push({ id: `${pkg.name}@${pkg.version}`, license: pkg.license ?? 'unstated', text })
  }
  packages.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  const byText = new Map()
  for (const p of packages) byText.set(p.text, [...(byText.get(p.text) ?? []), p.id])
  const comment = (text) => text.split('\n').map((line) => `// ${line}`.trimEnd()).join('\n')
  const parts = [
    'Third-party software in this file',
    '',
    'These packages are built into this file, under the licences their',
    'package.json files name. Each licence text follows once, after the',
    'packages it covers.',
    '',
    ...packages.map((p) => `${p.id} ${p.license}`),
  ]
  for (const [text, ids] of byText) {
    parts.push('', `---- ${ids.join(', ')}`, '')
    parts.push(text || 'This package ships no licence text; its package.json names the licence above.')
  }
  return `\n${comment(parts.join('\n'))}\n`
}

export async function bundle({ outfile = OUTFILE, commandsDir = join(CLI, 'src', 'commands') } = {}) {
  const result = await build({
    absWorkingDir: CLI,
    entryPoints: [join(CLI, 'bin', 'atagent.mjs')],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    banner: { js: BANNER },
    legalComments: 'eof',
    metafile: true,
    write: false,
    logLevel: 'warning',
    plugins: [commandsPlugin(commandsDir)],
  })
  // esbuild keeps the entry file's own #! line above the banner's; one is enough.
  const code = result.outputFiles[0].text.replace(/^#!.*\n(?=#!)/, '')
  const text = code + (await notices(result.metafile))
  await mkdir(dirname(outfile), { recursive: true })
  await writeFile(outfile, text)
  await chmod(outfile, 0o755)
  return { outfile, bytes: Buffer.byteLength(text) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { outfile, bytes } = await bundle()
  process.stdout.write(`${outfile}: ${(bytes / 1024 / 1024).toFixed(2)} MB\n`)
}
