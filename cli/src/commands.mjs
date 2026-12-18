// Commands kept in files of their own under src/commands/. Adding a command
// means adding one file there; nothing else in the tool has to change.
//
// Each file exports `command`, an object with:
//   name      the word after "atagent"
//   group     the heading "atagent help" lists it under
//   summary   { usage, text }: one entry in that list
//   help      the page "atagent help <name>" prints
//   run       async (args, flags, ctx) => exit code (0 ok, 1 failed)
// and, when it needs them:
//   options   its own flags, in node:util parseArgs form
//   maxArgs   the most words after its name; a number, or { <sub>: n } for
//             a command with subcommands (the subcommand counts as one)
//   dryRun    true when it honours --dry-run
//   errors    { Code: 'what it means and what to do' }, for "atagent help errors"
//   topics    { name: page }, more pages for "atagent help <name>"
//   files     (args, flags) => every local path it reads or writes, for the
//             MCP file sandbox; a command without it is refused over MCP
//
// ctx is what the built-in commands use (see contextFor in main.mjs): print,
// stderr, net, env, flags, getStore, getSession, log, withinBudget, writeDeps,
// actor, didOf, readJsonInput, parseDuration, parseSince, parseFields,
// scopeFromFlags, AtagentError, UsageError, VERSION.

import { readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { OPTIONS } from './options.mjs'
import { BUNDLED_COMMANDS } from './bundled-commands.mjs'

const HERE = new URL('./commands/', import.meta.url)
const REQUIRED = ['name', 'group', 'summary', 'help', 'run']

/** Built-in command names that external command modules may not override. */
export const BUILT_IN = [
  'help', 'whois', 'resolve', 'agent', 'describe', 'ls', 'get', 'lex', 'validate', 'scope', 'login', 'status', 'logout',
  'create', 'put', 'delete', 'log', 'undo', 'app', 'uses', 'find', 'db', 'call', 'space', 'blob',
]

// The modules in a folder, as [file name, module] pairs, in file-name order.
async function modulesIn(dir) {
  let files
  try {
    files = (await readdir(fileURLToPath(dir))).filter((f) => f.endsWith('.mjs')).sort()
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
  const modules = []
  for (const file of files) modules.push([file, await import(new URL(file, dir))])
  return modules
}

/** Load and validate command modules from a directory URL or `[fileName, module]` pairs. */
export async function loadCommands(from = BUNDLED_COMMANDS ?? HERE, builtInOptions = OPTIONS) {
  const modules = Array.isArray(from) ? from : await modulesIn(from)
  const taken = new Set(BUILT_IN)
  const options = { ...builtInOptions }
  const loaded = []
  for (const [file, { command }] of modules) {
    if (!command) throw new Error(`${file} exports no "command".`)
    const missing = REQUIRED.filter((part) => command[part] === undefined)
    if (missing.length) throw new Error(`${file} is missing: ${missing.join(', ')}.`)
    if (typeof command.run !== 'function') throw new Error(`${file}: run must be a function.`)
    if (taken.has(command.name)) throw new Error(`${file}: "${command.name}" is already a command.`)
    taken.add(command.name)
    for (const [flag, spec] of Object.entries(command.options ?? {})) {
      const had = options[flag]
      if (had && (had.type !== spec.type || Boolean(had.multiple) !== Boolean(spec.multiple))) {
        throw new Error(`${file}: --${flag} is already a flag of another kind.`)
      }
      options[flag] = spec
    }
    loaded.push(command)
  }
  return loaded
}

/** Merge built-in CLI flag specs with every loaded command module's `options`. */
export function optionsWith(builtIn, commands) {
  return Object.assign({}, builtIn, ...commands.map((c) => c.options ?? {}))
}

const COLUMN = 41
const WIDTH = 80

function wrap(text, width) {
  const lines = []
  let line = ''
  for (const word of text.split(/\s+/)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line)
      line = word
    } else {
      line = line ? `${line} ${word}` : word
    }
  }
  if (line) lines.push(line)
  return lines
}

/** Format one general-help command summary wrapped to 80 columns. */
export function formatSummary({ usage, text }) {
  const head = `  ${usage}`
  const body = wrap(text, WIDTH - COLUMN)
  const pad = ' '.repeat(COLUMN)
  if (head.length < COLUMN - 1) {
    return [head.padEnd(COLUMN) + body[0], ...body.slice(1).map((l) => pad + l)].join('\n')
  }
  return [head, ...body.map((l) => pad + l)].join('\n')
}

/** Format loaded command modules grouped under their headings for general help output. */
export function generalSection(commands) {
  if (!commands.length) return ''
  const groups = new Map()
  for (const c of commands) groups.set(c.group, [...(groups.get(c.group) ?? []), c])
  return [...groups].map(([group, list]) => `${group}\n${list.map((c) => formatSummary(c.summary)).join('\n')}\n`).join('\n')
}

const CODE_COLUMN = 25

/** Format loaded command modules' error codes in the layout of `atagent help errors`. */
export function errorsSection(commands) {
  const rows = commands.flatMap((c) => Object.entries(c.errors ?? {}))
  if (!rows.length) return ''
  const pad = ' '.repeat(CODE_COLUMN)
  const entries = rows.map(([code, text]) => {
    const body = wrap(text, WIDTH - CODE_COLUMN)
    const head = `  ${code}`
    if (head.length < CODE_COLUMN) return [head.padEnd(CODE_COLUMN) + body[0], ...body.slice(1).map((l) => pad + l)].join('\n')
    return [head, ...body.map((l) => pad + l)].join('\n')
  })
  return `From the other commands\n${entries.join('\n')}\n`
}
