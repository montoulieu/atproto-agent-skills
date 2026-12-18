// Tool description digesting and JSON Schema generation for atagent's MCP
// tools, derived directly from the CLI's command registry and help pages.

import { BUILT_IN, optionsWith } from '../commands.mjs'
import { OPTIONS } from '../options.mjs'
import { COMMANDS, TOPICS } from '../help.mjs'
import { CHANGES, EFFECTS, LEFT_OUT, LOGIN_NOTE, NOT_PASSED } from './meta.mjs'

const WORD_BUDGET = 200
const words = (text) => text.split(/\s+/).filter(Boolean).length
const toolName = (command) => `atagent_${command.replace(/[^A-Za-z0-9_.-]/g, '_')}`

/**
 * Extracts a help page's usage block (its first paragraph).
 * @param {string} page
 * @returns {string}
 */
export const usageOf = (page) => page.trim().split(/\n[ \t]*\n/)[0]

/**
 * Returns the start of a help page: its usage and first paragraph, followed by
 * additional whole paragraphs while the total word count fits within `budget`.
 * @param {string} page
 * @param {number} [budget]
 * @returns {string}
 */
function digest(page, budget = WORD_BUDGET) {
  const blocks = page.trim().split(/\n[ \t]*\n/)
  const kept = blocks.slice(0, 2)
  let count = words(kept.join(' '))
  for (const block of blocks.slice(2)) {
    if (count + words(block) > budget) break
    kept.push(block)
    count += words(block)
  }
  return kept.join('\n\n')
}

const callNote = (command) =>
  `Called with {"args": [the words after "atagent ${command}"], "flags": {name without dashes: value}, "input": what "-" reads}. The whole page: atagent_help {"topic": "${command}"}.`

/**
 * Builds the JSON Schema property definition for a single CLI flag spec.
 * @param {{ type?: string, multiple?: boolean }} spec
 * @returns {Record<string, unknown>}
 */
function flagSchema(spec) {
  if (spec.type === 'boolean') return { type: 'boolean' }
  return spec.multiple ? { type: 'array', items: { type: 'string' } } : { type: 'string' }
}

/**
 * Collects the flag names appearing in a help page's usage lines
 * (`atagent <command> ...` and continuation lines).
 * @param {string} command
 * @param {string} page
 * @returns {string[]}
 */
function usageFlags(command, page) {
  const found = []
  const opens = new RegExp(`^\\s*atagent ${command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`)
  let inUsage = false
  for (const line of page.split('\n')) {
    if (opens.test(line)) inUsage = true
    else if (!(inUsage && /^\s+[[-]/.test(line))) inUsage = false
    if (inUsage) found.push(...[...line.matchAll(/--([a-z][a-z-]*)/g)].map((m) => m[1]))
  }
  return found
}

/**
 * Builds the MCP `inputSchema` for a CLI command tool.
 * Lists usage and command-owned flags with their types while permitting any
 * other known flag at runtime, matching the command line.
 * @param {string} command
 * @param {string} page
 * @param {Record<string, { type?: string, multiple?: boolean }>} options
 * @param {Record<string, unknown>} [own]
 * @returns {Record<string, unknown>}
 */
function commandSchema(command, page, options, own = {}) {
  const named = [...new Set([...usageFlags(command, page), ...Object.keys(own)])].filter((flag) => options[flag] && !NOT_PASSED.includes(flag))
  return {
    type: 'object',
    properties: {
      args: { type: 'array', items: { type: 'string' }, description: `The words after "atagent ${command}", in order.` },
      flags: {
        type: 'object',
        description: 'The flags by name, without dashes: {"public": true, "as": "alice.example.com"}. A switch is true; a flag that can repeat takes a list.',
        properties: Object.fromEntries(named.map((flag) => [flag, flagSchema(options[flag])])),
      },
      input: { type: 'string', description: 'What the command reads from standard input where an argument is "-": a record as JSON, for example.' },
    },
    additionalProperties: false,
  }
}

const loginDescription = (page) => `${usageOf(page)}\n\n${LOGIN_NOTE}`

/**
 * Builds the complete list of MCP tool definitions from built-in and loaded
 * module commands.
 * @param {Array<{ name: string, help?: string, options?: Record<string, unknown>, topics?: Record<string, string> }>} [commands]
 * @returns {Array<{ name: string, command: string, description: string, inputSchema: Record<string, unknown>, annotations: Record<string, boolean> }>}
 */
export function buildTools(commands = []) {
  const options = optionsWith(OPTIONS, commands)
  const modules = new Map(commands.map((c) => [c.name, c]))
  const names = [...BUILT_IN, ...commands.map((c) => c.name)].filter((name) => !LEFT_OUT[name])
  const topics = ['errors', 'limits', ...Object.keys(TOPICS).filter((t) => !['errors', 'limits'].includes(t)), ...names, 'mcp', ...commands.flatMap((c) => Object.keys(c.topics ?? {}))]
  const tools = [
    {
      name: 'atagent_help',
      command: 'help',
      description:
        `atagent's help pages. With no topic: the list of commands. With a command's name: its page (what it prints, its flags, its errors). "errors": what every error code means and what to do next. "limits": what atagent does not do, and who does. Topics: ${[...new Set(topics)].join(', ')}.\n\n` +
        'Every command is a tool here, atagent_<command>, called with {"args": [...], "flags": {...}, "input": "..."}: "atagent ls alice.example.com app.bsky.feed.post --limit 5" in a page or a hint is atagent_ls {"args": ["alice.example.com", "app.bsky.feed.post"], "flags": {"limit": "5"}}. "atagent login" is atagent_login, then atagent_login_wait.',
      inputSchema: {
        type: 'object',
        properties: { topic: { type: 'string', description: 'A command name, "errors" or "limits". Leave it out for the list of commands.' } },
        additionalProperties: false,
      },
      annotations: EFFECTS.help,
    },
    {
      name: 'atagent_clock',
      command: 'clock',
      description:
        'The time now, in UTC, from this computer\'s clock: { "now": "2026-01-02T03:04:05Z" }, the form "date -u +%Y-%m-%dT%H:%M:%SZ" prints. Use it where a help page says to read the clock, such as for a record\'s createdAt. Never guess the time.',
      inputSchema: { type: 'object', additionalProperties: false },
      annotations: EFFECTS.clock,
    },
  ]
  for (const name of names) {
    const page = COMMANDS[name] ?? modules.get(name)?.help ?? `atagent ${name}`
    const description = name === 'login' ? loginDescription(page) : digest(page)
    tools.push({
      name: toolName(name),
      command: name,
      description: `${description}\n\n${callNote(name)}`,
      inputSchema: commandSchema(name, page, options, modules.get(name)?.options),
      annotations: EFFECTS[name] ?? CHANGES,
    })
    if (name === 'login') {
      tools.push({
        name: 'atagent_login_wait',
        command: 'login_wait',
        description:
          'Wait for the sign-in atagent_login started, up to 45 seconds. Returns the account and what it may do once the person approves; the error if they refused (SignInDenied) or nobody approved in time (SignInTimedOut); or status "waiting", and then you call it again. "account" says which sign-in, when more than one is waiting. Nothing waiting is NoLoginPending.',
        inputSchema: {
          type: 'object',
          properties: { account: { type: 'string', description: 'The handle or DID given to atagent_login. Needed only when more than one sign-in is waiting.' } },
          additionalProperties: false,
        },
        annotations: EFFECTS.login_wait,
      })
    }
  }
  return tools
}
