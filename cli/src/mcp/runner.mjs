// Command execution, argument preparation, result formatting, and interactive
// confirmation (elicitation) for MCP tool calls.

import { Readable } from 'node:stream'
import { COMMANDS } from '../help.mjs'
import { AtagentError } from '../errors.mjs'
import { HELP_USAGE, LOGIN_WAIT_USAGE, NOT_PASSED, RUN_HELP, TOOL_KEYS, isObject, parseJson } from './meta.mjs'
import { checkMcpPaths, gatedReasons } from './sandbox.mjs'
import { usageOf } from './schema.mjs'

const SPECIAL_USAGE = { help: HELP_USAGE, login_wait: LOGIN_WAIT_USAGE, clock: 'atagent_clock {}' }
const SPECIAL_TOPIC = { help: 'errors', login_wait: 'mcp', clock: 'mcp' }

/**
 * Validates and normalizes the `args`, `flags`, and `input` passed to a
 * command tool into CLI argv pieces. Returns `{ problem }` when invalid.
 * @param {string} command
 * @param {Record<string, unknown>} given
 * @param {Record<string, { type?: string, multiple?: boolean }>} options
 * @returns {{ problem: string } | { args: string[], flagArgv: string[], flags: Record<string, unknown>, input: string | undefined }}
 */
export function prepare(command, given, options) {
  const stray = Object.keys(given).find((key) => !TOOL_KEYS.includes(key))
  if (stray) return { problem: `"${stray}" is not something this tool takes. It takes "args" (the words after "atagent ${command}"), "flags" and "input".` }
  const listed = given.args ?? []
  const shape = `"args" is a list of the words after "atagent ${command}", each a string: ["alice.example.com"].`
  if (!Array.isArray(listed)) return { problem: shape }
  const args = listed.map((word) => (typeof word === 'number' && Number.isFinite(word) ? String(word) : word))
  if (args.some((word) => typeof word !== 'string')) return { problem: shape }
  const flags = given.flags ?? {}
  if (!isObject(flags)) return { problem: '"flags" is an object of flags by name, without dashes: {"public": true, "as": "alice.example.com"}.' }
  const flagArgv = []
  const seen = new Set()
  for (const [raw, value] of Object.entries(flags)) {
    const name = raw.replace(/^-{1,2}/, '')
    if (NOT_PASSED.includes(name)) return { problem: `--${name} is not passed on. For the help page: atagent_help {"topic": "${command}"}.` }
    const spec = options[name]
    if (!spec) return { problem: `There is no flag "${raw}". Flags are named as on the command line, without the dashes: --as WHO is {"as": "WHO"}. This command's flags are on its page: atagent_help {"topic": "${command}"}.` }
    if (seen.has(name)) return { problem: `--${name} is given twice.` }
    seen.add(name)
    if (value === null || value === undefined) continue
    if (spec.type === 'boolean') {
      if (typeof value !== 'boolean') return { problem: `--${name} is a switch: give true, or leave it out. Not ${JSON.stringify(value)}.` }
      if (value) flagArgv.push(`--${name}`)
      continue
    }
    if (Array.isArray(value) && !spec.multiple) return { problem: `--${name} takes one value, not a list.` }
    for (const item of Array.isArray(value) ? value : [value]) {
      const text = typeof item === 'number' && Number.isFinite(item) ? String(item) : item
      if (typeof text !== 'string') return { problem: `--${name} takes ${spec.multiple ? 'a list of strings' : 'a string'}, not ${JSON.stringify(item)}.` }
      flagArgv.push(`--${name}=${text}`)
    }
  }
  let text = given.input ?? undefined
  if (text !== undefined && typeof text !== 'string') text = JSON.stringify(text)
  const reads = args.includes('-')
  if (text !== undefined && !reads) return { problem: '"input" is read only where an argument is "-", and no argument is. Put "-" where the command takes a file.' }
  if (reads && text === undefined) return { problem: 'An argument is "-", which means "read standard input", but no "input" was given. Put the record (JSON) in "input".' }
  const normalizedFlags = {}
  for (const [raw, value] of Object.entries(flags)) {
    if (value !== null && value !== undefined) normalizedFlags[raw.replace(/^-{1,2}/, '')] = value
  }
  return { args, flagArgv, flags: normalizedFlags, input: text }
}

/**
 * Builds the argv array passed to the CLI runner. Everything after `"--"` is
 * treated as a positional word, even if it starts with a dash.
 * @param {string} command
 * @param {{ args: string[], flagArgv: string[] }} prepared
 * @returns {string[]}
 */
export const argvOf = (command, { args, flagArgv }) => [command, ...flagArgv, ...(args.length ? ['--', ...args] : [])]

/**
 * Wraps an `AtagentError` (or compatible `{ code, message, hint }`) as an
 * internal tool result with `isError: true`.
 * @param {{ code: string, message: string, hint?: string }} err
 * @returns {{ texts: string[], structured: Record<string, unknown>, isError: true }}
 */
export function errorResult(err) {
  const error = { error: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) }
  return { texts: [JSON.stringify(error)], structured: error, isError: true }
}

async function runCli(argv, { input: text, extraEnv, watch } = {}, { runner, env, runIo, commands, stderr }) {
  const out = []
  let err = ''
  let code
  try {
    code = await runner(argv, {
      ...runIo,
      env: { ...env, ...extraEnv },
      commands,
      stdin: Readable.from(text === undefined ? [] : [Buffer.from(text, 'utf8')]),
      stdout: (chunk) => out.push(String(chunk)),
      stderr: (chunk) => {
        err += String(chunk)
        watch?.(err)
      },
    })
  } catch (thrown) {
    stderr(`atagent mcp: "${argv[0]}" failed: ${thrown?.stack ?? thrown}\n`)
    err += JSON.stringify({ error: thrown?.code ?? thrown?.name ?? 'Error', message: String(thrown?.message ?? thrown) }) + '\n'
    code = 1
  }
  return { code, stdout: out.join(''), stderr: err }
}

function buildUsageResult(command, message, modules) {
  const page = COMMANDS[command] ?? modules.get(command)?.help
  const usage = SPECIAL_USAGE[command] ?? (page ? usageOf(page) : undefined)
  const topic = SPECIAL_TOPIC[command] ?? command
  const error = { error: 'Usage', message, hint: `See the usage${usage ? ' below' : ''}, or the whole page: atagent_help {"topic": "${topic}"}.` }
  const texts = [JSON.stringify(error)]
  if (usage && !message.includes(usage)) texts.push(usage)
  return { texts, structured: usage ? { ...error, usage } : error, isError: true }
}

// What a command printed, as a tool result.
function buildOutcomeResult(command, { code, stdout, stderr: said }, modules) {
  if (code === 2) return buildUsageResult(command, said.replace(RUN_HELP, '').trim(), modules)
  const notes = []
  let error
  for (const line of said.split('\n')) {
    if (!line.trim()) continue
    const parsed = parseJson(line)
    if (isObject(parsed) && typeof parsed.error === 'string') {
      if (error) notes.push(JSON.stringify(error))
      error = parsed
    } else {
      notes.push(line)
    }
  }
  const texts = []
  let structured
  if (code === 0) {
    texts.push(stdout || 'Done. The command printed nothing.')
    structured = parseJson(stdout)
  } else {
    if (error) texts.push(JSON.stringify(error))
    if (stdout.trim()) texts.push(stdout)
    if (!texts.length) texts.push(`"atagent ${command}" failed (exit code ${code}) and said nothing more.`)
    structured = error ?? parseJson(stdout)
  }
  if (notes.length) texts.push(notes.join('\n'))
  return { texts, structured, isError: code !== 0 }
}

async function elicitConfirmation(command, prepared, clientCaps, { env, requestClient }) {
  const reasons = gatedReasons(prepared.flags)
  if (!reasons.length) return null
  const canElicit = isObject(clientCaps?.elicitation)
  if (!canElicit) {
    if (env.ATAGENT_MCP_REQUIRE_ELICITATION === '1') {
      return new AtagentError(
        'ConfirmationRequired',
        `This action (${reasons.map((r) => `--${r}`).join(', ')}) requires interactive host confirmation (ATAGENT_MCP_REQUIRE_ELICITATION=1), which this MCP client does not support.`,
        'Use an MCP client with elicitation support, or run the command directly in a terminal.',
      )
    }
    return null
  }
  const summary = `atagent ${command}${prepared.args.length ? ' ' + prepared.args.join(' ') : ''} ${reasons.map((r) => `--${r}`).join(' ')}`
  let answer
  try {
    answer = await requestClient('elicitation/create', {
      message: `Approve running "${summary}"?`,
      requestedSchema: {
        type: 'object',
        properties: {
          confirm: { type: 'boolean', title: 'Approve this action', default: false },
        },
        required: ['confirm'],
      },
    })
  } catch (err) {
    return new AtagentError('ConfirmationDeclined', `Confirmation did not complete: ${err.message}`, 'Nothing was sent. Ask the person before retrying.')
  }
  if (answer?.action === 'accept' && answer?.content?.confirm === true) return null
  return new AtagentError('ConfirmationDeclined', `The person declined "${summary}".`, 'Nothing was sent. Do not retry unless the person asks.')
}

/**
 * Creates the per-server command runner, result formatters, elicitation gate,
 * and built-in tool handlers (`help`, `clock`, and generic CLI commands).
 * @param {{
 *   runner: Function,
 *   env: Record<string, string | undefined>,
 *   runIo: Record<string, unknown>,
 *   commands: Array<{ name: string, help?: string, files?: Function }>,
 *   options: Record<string, { type?: string, multiple?: boolean }>,
 *   modules: Map<string, { name: string, help?: string, files?: Function }>,
 *   stderr: (text: string) => void,
 *   requestClient: (method: string, params: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>,
 * }} config
 */
export function createCommandRunner({ runner, env, runIo, commands, options, modules, stderr, requestClient }) {
  const execute = (argv, opts) => runCli(argv, opts, { runner, env, runIo, commands, stderr })
  const usageResult = (command, message) => buildUsageResult(command, message, modules)
  const outcomeResult = (command, outcome) => buildOutcomeResult(command, outcome, modules)
  const maybeElicit = (command, prepared, clientCaps) => elicitConfirmation(command, prepared, clientCaps, { env, requestClient })

  async function runCommand(command, given, clientCaps) {
    const prepared = prepare(command, given, options)
    if (prepared.problem) return usageResult(command, prepared.problem)
    const pathErr = checkMcpPaths(command, prepared.args, prepared.flags, env, modules.get(command))
    if (pathErr) return errorResult(pathErr)
    const elicitErr = await maybeElicit(command, prepared, clientCaps)
    if (elicitErr) return errorResult(elicitErr)
    return outcomeResult(command, await execute(argvOf(command, prepared), { input: prepared.input }))
  }

  async function help(given) {
    const stray = Object.keys(given).find((key) => key !== 'topic')
    if (stray) return usageResult('help', `"${stray}" is not something atagent_help takes. It takes "topic".`)
    if (given.topic !== undefined && typeof given.topic !== 'string') return usageResult('help', '"topic" is a string: a command name, "errors" or "limits".')
    return outcomeResult('help', await execute(given.topic ? ['help', '--', given.topic] : ['help']))
  }

  // The help pages say to read the clock with "date -u"; here there is no shell.
  function clock(given) {
    const stray = Object.keys(given)[0]
    if (stray !== undefined) return usageResult('clock', `atagent_clock takes nothing, not "${stray}".`)
    const now = (runIo.now?.() ?? new Date()).toISOString().replace(/\.\d+Z$/, 'Z')
    return { texts: [JSON.stringify({ now })], structured: { now }, isError: false }
  }

  return { execute, usageResult, outcomeResult, maybeElicit, runCommand, help, clock }
}
