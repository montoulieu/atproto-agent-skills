// Argument and flag shape validation, input parsing, scope building, and
// network error classification for the atagent CLI.

import { readFile } from 'node:fs/promises'
import { isSpaceUri, parseSpaceUri } from '../aturi.mjs'
import { isDid, isNsid } from '../syntax.mjs'
import { XrpcError } from '../xrpc.mjs'
import { scopeFor, spaceScopes, checkScopes, rpcScopes, blobScopes } from '../scope.mjs'
import { AtagentError, UsageError } from '../errors.mjs'

// The most words each command takes after its name, so a stray one is an
// error and not something silently dropped.
const MAX_ARGS = {
  whois: 1, resolve: 1, agent: 1, describe: 1, ls: 2, get: 1, lex: 1, validate: 2,
  scope: 0, login: 1, status: 0, logout: 0, create: 2, put: 2, delete: 1, log: 0,
  undo: 1, app: 1, uses: 1,
}
const SPACE_MAX_ARGS = { ls: 0, show: 1, create: 1, add: 2, remove: 2, policy: 1, delete: 1 }
const HAS_DRY_RUN = ['create', 'put', 'delete', 'undo']
const NETWORK_CODES = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT',
  'ETIMEOUT', 'ESERVFAIL', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE',
])
const SPACE_ONLY_FLAGS = ['read', 'read-own', 'manage', 'authority', 'key']
const SCOPE_FLAGS = ['create', 'update', 'delete', 'write', 'space', 'rpc', 'aud', 'blob', ...SPACE_ONLY_FLAGS]

/**
 * Validate command positional count and flag combinations before dispatch.
 *
 * @param {string} command - Command name.
 * @param {string[]} args - Positional arguments after the command name.
 * @param {Record<string, any>} flags - Parsed CLI flags.
 * @param {object} [mod] - Optional dynamically loaded command module.
 */
export function checkShape(command, args, flags, mod) {
  if (flags.version) throw new UsageError('--version goes alone: atagent --version')
  if (flags['dry-run'] && !HAS_DRY_RUN.includes(command) && !mod?.dryRun) {
    throw new UsageError(`"atagent ${command}" has no dry run, so nothing was done. --dry-run is only for create, put, delete and undo.`)
  }
  const max =
    command === 'space' ? 1 + (SPACE_MAX_ARGS[args[0]] ?? Infinity)
    : command === 'log' && args[0] === 'forget' ? 2
    : mod ? moduleMax(mod, args) : MAX_ARGS[command]
  if (max !== undefined && args.length > max) {
    const extra = args.slice(max).join(' ')
    // A limit set per subcommand counts the words after the subcommand.
    const bySub = command === 'space' || (command === 'log' && args[0] === 'forget') || typeof mod?.maxArgs === 'object'
    const [name, words] = bySub ? [`${command} ${args[0]}`, max - 1] : [command, max]
    const takes = words === 0 ? 'takes no words' : `takes at most ${words} ${words === 1 ? 'word' : 'words'}`
    throw new UsageError(`"atagent ${name}" ${takes} after its name, so it does one thing at a time. Left over: ${extra}`)
  }
  if (flags.timeout !== undefined && !(Number(flags.timeout) > 0)) throw new UsageError(`--timeout takes a number of seconds above zero, not: ${flags.timeout}`)
  if ((command === 'put' || command === 'delete') && flags.space !== undefined) {
    throw new UsageError(`The record address already says where the record is. --space is only for "atagent create".`)
  }
}

/**
 * Resolve the positional argument limit declared by a command module.
 *
 * @param {object} mod - Loaded command module.
 * @param {string[]} args - Positional arguments after the command name.
 * @returns {number | undefined} Maximum allowed positional count, or undefined.
 */
function moduleMax(mod, args) {
  if (mod.maxArgs === undefined) return undefined
  if (typeof mod.maxArgs === 'number') return mod.maxArgs
  const sub = mod.maxArgs[args[0]]
  return sub === undefined ? undefined : 1 + sub
}

/**
 * Classify transport/DNS/timeout errors as a readable connection failure string.
 * Returns null for protocol, application, or non-network errors.
 *
 * @param {unknown} err - Thrown error value.
 * @returns {string | null} Human-readable message if unreachable, else null.
 */
export function connectionFailure(err) {
  if (!err || err instanceof AtagentError || err instanceof XrpcError) return null
  const cause = err.cause
  const timedOut = err.name === 'TimeoutError'
  const failed = err instanceof TypeError && err.message === 'fetch failed'
  const code = [cause?.code, err.code].find((c) => NETWORK_CODES.has(c))
  if (!timedOut && !failed && !code) return null
  const host = err.host ?? cause?.hostname ?? err.hostname ?? 'the server'
  return `Could not reach ${host}: ${timedOut ? 'no answer in time' : (code ?? cause?.message ?? err.message)}`
}

/**
 * Parse a relative duration string like "10m", "12h", "7d", or "2w" into milliseconds.
 *
 * @param {string} text - Duration string to parse.
 * @returns {number | null} Duration in milliseconds, or null if invalid.
 */
export function parseDuration(text) {
  const match = /^(\d+)\s*(m|h|d|w)$/.exec(String(text).trim())
  if (!match) return null
  return Number(match[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[match[2]]
}

/**
 * Parse a "--since" value as either a relative duration or a date string.
 *
 * @param {string} text - Span ("7d", "12h") or date string.
 * @returns {Date} Resulting timestamp.
 */
export function parseSince(text) {
  const ms = parseDuration(text)
  if (ms !== null) return new Date(Date.now() - ms)
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) throw new UsageError(`--since takes a span like 7d or 12h, or a date: ${text}`)
  return date
}

/**
 * Parse key=value (string) and key:=json (JSON value) field pairs into an object.
 *
 * @param {string[]} pairs - Raw CLI field arguments.
 * @returns {Record<string, any>} Parsed field map.
 */
export function parseFields(pairs) {
  const out = {}
  for (const pair of pairs) {
    const typed = /^([^=:]+):=(.*)$/s.exec(pair)
    const plain = /^([^=]+)=(.*)$/s.exec(pair)
    if (typed) {
      try {
        out[typed[1]] = JSON.parse(typed[2])
      } catch {
        throw new UsageError(`Not valid JSON after ":=" in ${pair}`)
      }
    } else if (plain) {
      out[plain[1]] = plain[2]
    } else {
      throw new UsageError(`Expected key=value or key:=json, got: ${pair}`)
    }
  }
  return out
}

/**
 * Build a validated OAuth scope string from CLI flags.
 *
 * @param {Record<string, any>} flags - Parsed CLI flags.
 * @returns {string} Space-separated OAuth scope string.
 */
export function scopeFromFlags(flags) {
  if (flags.scope) {
    const mixed = SCOPE_FLAGS.find((name) => flags[name] !== undefined)
    if (mixed) throw new UsageError(`--scope is the whole permission string, so --${mixed} cannot go with it. Use the flags, or put everything in --scope.`)
    return checkScopes(flags.scope, { broad: flags.broad })
  }
  if (flags.aud && !flags.rpc) throw new UsageError('--aud goes with --rpc <method>.')
  if (flags.rpc && !flags.aud) throw new UsageError('--rpc needs --aud <did#service id>: the one service the method may be sent to. "atagent whois <did>" lists an account\'s services.')
  const extra = [...(flags.rpc ? rpcScopes({ methods: flags.rpc, aud: flags.aud }) : []), ...blobScopes(flags.blob ?? [])]
  return [buildScope(flags, extra.length > 0), ...extra].join(' ')
}

/**
 * Build the repository or Space portion of an OAuth scope string from CLI flags.
 *
 * @param {Record<string, any>} flags - Parsed CLI flags.
 * @param {boolean} hasOther - Whether additional rpc/blob scopes are also present.
 * @returns {string} Base OAuth scope string.
 */
function buildScope(flags, hasOther) {
  const byCollection = new Map()
  const add = (nsids, actions) => {
    for (const nsid of nsids ?? []) {
      if (!isNsid(nsid)) throw new UsageError(`Not a collection NSID: ${nsid}`)
      byCollection.set(nsid, [...new Set([...(byCollection.get(nsid) ?? []), ...actions])])
    }
  }
  add(flags.create, ['create'])
  add(flags.update, ['update'])
  add(flags.delete, ['delete'])
  add(flags.write, ['create', 'update', 'delete'])
  const write = [...byCollection].map(([collection, actions]) => ({ collection, actions }))

  // Without --space the flags are about the public repository.
  if (!flags.space) {
    const stray = SPACE_ONLY_FLAGS.find((name) => flags[name] !== undefined)
    if (stray) throw new UsageError(`--${stray} goes with --space <Space address or Space type>.`)
    return scopeFor({ write })
  }

  let target
  if (isSpaceUri(flags.space)) {
    if (flags.authority || flags.key) throw new UsageError('A Space address already says whose Space it is and its key. Use --authority and --key only with a Space type.')
    const { type, authority, skey } = parseSpaceUri(flags.space)
    target = { type, authority, skey }
  } else if (isNsid(flags.space)) {
    if (flags.authority && flags.authority !== '*' && !isDid(flags.authority)) {
      throw new UsageError('--authority takes a DID, or "*" for Spaces owned by anyone. Look a DID up with: atagent whois <handle>')
    }
    target = { type: flags.space, authority: flags.authority, skey: flags.key }
  } else {
    throw new UsageError(`--space takes a Space address (at:space/...) or a Space type such as com.example.lists.list, not: ${flags.space}`)
  }
  const manage = flags.manage ?? []
  const unknown = manage.find((op) => !['create', 'update', 'delete'].includes(op))
  if (unknown) throw new UsageError(`--manage takes create, update or delete, not: ${unknown}`)
  const scopes = spaceScopes({ ...target, read: flags.read ? 'all' : flags['read-own'] ? 'own' : undefined, write, manage })
  if (scopes.length === 0 && !hasOther) {
    throw new UsageError('Say what to allow in the Space: --read, --read-own, --create/--update/--delete/--write <collection>, or --manage create|update|delete.')
  }
  return ['atproto', ...scopes].join(' ')
}

/**
 * Read and parse a JSON record from a file path or standard input ("-").
 *
 * @param {string} source - File path or "-".
 * @param {{ stdin?: AsyncIterable<Buffer | string> }} io - I/O overrides.
 * @returns {Promise<any>} Parsed JSON value.
 */
export async function readJsonInput(source, io) {
  if (!source) throw new UsageError('Give the record as a file path, or "-" to read it from standard input.')
  let text
  if (source === '-') {
    const chunks = []
    for await (const chunk of io.stdin ?? process.stdin) chunks.push(chunk)
    text = Buffer.concat(chunks.map((c) => (typeof c === 'string' ? Buffer.from(c) : c))).toString('utf8')
  } else {
    text = await readFile(source, 'utf8').catch((err) => {
      if (err.code !== 'ENOENT') throw err
      throw new AtagentError('FileNotFound', `There is no file at ${source}.`, 'Give a path that exists, or "-" to read the record from standard input.')
    })
  }
  try {
    return JSON.parse(text)
  } catch (err) {
    throw new AtagentError('InvalidJson', `The record is not valid JSON: ${err.message}`)
  }
}

/**
 * Read and parse local Lexicon schema JSON files from disk.
 *
 * @param {string[]} [paths=[]] - Paths to Lexicon JSON files.
 * @returns {Promise<object[]>} Parsed schema objects.
 */
export async function loadSchemas(paths = []) {
  return Promise.all(paths.map(async (path) => JSON.parse(await readFile(path, 'utf8'))))
}
