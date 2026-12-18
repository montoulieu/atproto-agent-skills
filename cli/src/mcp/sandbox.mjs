// Local filesystem sandbox and confirmation-gating checks for the MCP server.
// Resolves symlinked paths, inspects declared command file access against
// ATAGENT_MCP_ALLOWED_DIRS, blocks access to atagent's own state folder, and
// identifies flags requiring interactive elicitation.

import { realpathSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { AtagentError } from '../errors.mjs'
import { defaultStateDir } from '../store.mjs'

/**
 * Resolves a path by following symlinks on its deepest existing ancestor so a
 * symlinked parent directory or file cannot escape ATAGENT_MCP_ALLOWED_DIRS.
 * @param {string} target
 * @returns {string}
 */
function resolveReal(target) {
  const abs = resolve(target)
  const tail = []
  let cur = abs
  for (;;) {
    try {
      const real = realpathSync(cur)
      return tail.length ? join(real, ...tail.reverse()) : real
    } catch {
      const parent = dirname(cur)
      if (parent === cur) return abs
      tail.push(cur.slice(parent.length).replace(/^[/\\]+/, ''))
      cur = parent
    }
  }
}

/**
 * Returns true when `candidate` resolves inside at least one directory in `roots`.
 * @param {string} candidate
 * @param {string[]} roots - Pre-resolved real directory paths.
 * @returns {boolean}
 */
function insideAny(candidate, roots) {
  const real = resolveReal(candidate)
  return roots.some((root) => {
    const rel = relative(root, real)
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  })
}

// The local files each command would read or write, from its words and
// flags: every file word (all of them, not only the first), every path flag,
// and the default a command writes to when no path is given. A module
// command may say this itself with files(args, flags); one that says nothing
// here or there is refused over MCP, so a new command cannot slip past the
// sandbox. The tool's own state (sign-ins, memory, app databases, --resume
// and --into names) is reached by name, never by a path the caller gives.
const NONE = () => []
const listOf = (value) => (value === undefined || value === null ? [] : [value].flat().map(String))
// create, put and validate read the record from a file, or "-" for "input".
const recordFile = (args) => (args[1] !== undefined && args[1] !== '-' ? [args[1]] : [])

/**
 * Map of built-in command names to functions returning the local file paths
 * they read or write from `(args, flags)`.
 */
export const FILES = {
  whois: NONE,
  agent: NONE,
  describe: NONE,
  ls: NONE,
  get: NONE,
  lex: NONE,
  app: NONE,
  uses: NONE,
  find: NONE,
  status: NONE,
  scope: NONE,
  log: NONE,
  login: NONE,
  logout: NONE,
  delete: NONE,
  undo: NONE,
  space: NONE,
  call: NONE,
  // App databases are named, and live in the state folder.
  db: NONE,
  bsky: NONE,
  labels: NONE,
  report: NONE,
  dm: NONE,
  group: NONE,
  // --resume and --into are names kept in the state folder.
  watch: NONE,
  create: recordFile,
  put: recordFile,
  validate: recordFile,
  blob: (args) => (args[0] === 'upload' ? args.slice(1) : []),
  memory: (args) => (args[0] === 'import' ? args.slice(1) : []),
  export: (args, flags) => listOf(flags.resume),
}

// Flags that name a local file for every command that takes them.
const PATH_FLAGS = ['out', 'schema']

/**
 * Collects all local file paths a command invocation will touch, or returns
 * `null` if the command has not declared its file access.
 * @param {string} command
 * @param {string[]} args
 * @param {Record<string, unknown>} flags
 * @param {{ files?: (args: string[], flags: Record<string, unknown>) => string[] } | undefined} module
 * @returns {string[] | null}
 */
function filePathsOf(command, args, flags, module) {
  const declared = typeof module?.files === 'function' ? module.files : FILES[command]
  if (!declared) return null
  return [...declared(args, flags), ...PATH_FLAGS.flatMap((name) => listOf(flags[name]))]
}

/**
 * Validates that every local file path a command would touch is permitted by
 * `ATAGENT_MCP_ALLOWED_DIRS` and lies outside atagent's own state folder.
 * Returns an `AtagentError` on refusal or `null` if allowed.
 * @param {string} command
 * @param {string[]} args
 * @param {Record<string, unknown>} flags
 * @param {Record<string, string | undefined>} env
 * @param {{ files?: (args: string[], flags: Record<string, unknown>) => string[] } | undefined} module
 * @returns {AtagentError | null}
 */
export function checkMcpPaths(command, args, flags, env, module) {
  const paths = filePathsOf(command, args, flags, module)
  if (!paths) {
    return new AtagentError(
      'PathRefused',
      `MCP refused "atagent ${command}": it does not say which local files it reads or writes, so the file sandbox cannot check it.`,
      'Run it in a terminal instead. A command module says which files it touches with files(args, flags).',
    )
  }
  if (!paths.length) return null
  const raw = String(env.ATAGENT_MCP_ALLOWED_DIRS ?? '')
    .split(delimiter)
    .map((s) => s.trim())
    .filter(Boolean)
  if (!raw.length) {
    return new AtagentError(
      'PathRefused',
      `MCP refused local file access for "${paths[0]}": no directories are allowed (ATAGENT_MCP_ALLOWED_DIRS is unset).`,
      'Use "-" with "input" for JSON records, or set ATAGENT_MCP_ALLOWED_DIRS in the MCP server environment to the directory(s) it may access.',
    )
  }
  // The state folder holds sign-ins and memory: never a file to name here,
  // even when an allowed folder contains it.
  const state = [resolveReal(defaultStateDir(env))]
  const own = paths.find((p) => insideAny(p, state))
  if (own) {
    return new AtagentError(
      'PathRefused',
      `MCP refused local file access for "${own}": it is in atagent's own state folder, which holds sign-ins and memory.`,
      'Use a path inside ATAGENT_MCP_ALLOWED_DIRS and outside the state folder.',
    )
  }
  const roots = raw.map(resolveReal)
  const blocked = paths.find((p) => !insideAny(p, roots))
  if (blocked) {
    return new AtagentError(
      'PathRefused',
      `MCP refused local file access for "${blocked}": it is outside ATAGENT_MCP_ALLOWED_DIRS.`,
      'Use a path inside ATAGENT_MCP_ALLOWED_DIRS, or pass JSON inline with "-" and "input".',
    )
  }
  return null
}

const GATED_FLAGS = ['public', 'confirm', 'broad', 'bulk']

/**
 * Returns the subset of gated confirmation flags set on `flags`, or an empty
 * array when `--dry-run` is active.
 * @param {Record<string, unknown>} flags
 * @returns {string[]}
 */
export function gatedReasons(flags) {
  if (flags['dry-run'] === true) return []
  return GATED_FLAGS.filter((name) => flags[name] === true)
}
