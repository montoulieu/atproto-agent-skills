// atagent: the command-line tool an agent uses to act on atproto.
//
// Entry point and command dispatcher. Results go to stdout as JSON. Notices
// ("acting as ...") and errors go to stderr; an error is one JSON line:
// { error, message, hint }. Exit codes: 0 ok, 1 failed, 2 called wrongly.

import { parseArgs } from 'node:util'
import { XrpcError } from './xrpc.mjs'
import { AtagentError, UsageError } from './errors.mjs'
import { loadCommands, optionsWith, generalSection, errorsSection } from './commands.mjs'
import { OPTIONS } from './options.mjs'
import { GENERAL, COMMANDS, TOPICS } from './help.mjs'
import { checkShape, connectionFailure, parseDuration } from './main/parse.mjs'
import { createRuntime } from './main/context.mjs'
import { READ_COMMANDS } from './main/read-commands.mjs'
import { AUTH_COMMANDS } from './main/auth-commands.mjs'
import { WRITE_COMMANDS } from './main/write-commands.mjs'
import { SPACE_COMMANDS } from './main/space-commands.mjs'
import { BLOB_COMMANDS } from './main/blob-commands.mjs'
import { EXTRA_COMMANDS } from './main/extra-commands.mjs'

/** Current atagent CLI version string. */
export const VERSION = '0.2.2'

export { parseDuration }

// What a server's refusal means, for the codes worth explaining.
const SERVER_HINTS = {
  RepoTakendown: 'This account has been taken down by its host. Its records are not available, and copies of them should not be used.',
  RepoSuspended: 'This account is suspended by its host. Its records are not available for now.',
  RepoDeactivated: 'This account was deactivated by its owner. Its records are not available unless they turn it back on.',
  InvalidToken: 'The sign-in is no longer accepted. Ask the person to sign in again: atagent login <who>',
  ExpiredToken: 'The sign-in has run out. Ask the person to sign in again: atagent login <who>',
  ScopeMissingError: 'The server says the sign-in does not cover this call; its message names the missing permission. That is the person\'s decision. Ask the person, then sign in again with it added: atagent login <who> --rpc METHOD --aud DID#ID (atagent help scope). Do not look for another route.',
}

const BUILTINS = {
  ...READ_COMMANDS,
  ...AUTH_COMMANDS,
  ...WRITE_COMMANDS,
  ...SPACE_COMMANDS,
  ...BLOB_COMMANDS,
  ...EXTRA_COMMANDS,
}

/**
 * Execute an atagent CLI invocation and return its process exit code.
 *
 * @param {string[]} argv - Command-line arguments (excluding node and script path).
 * @param {object} [io={}] - Optional I/O, network, clock, and test overrides.
 * @returns {Promise<number>} Exit code (0 ok, 1 command failed, 2 usage error).
 */
export async function run(argv, io = {}) {
  const rt = createRuntime(io, VERSION)
  const { net, stdout, stderr } = rt
  rt.loginOptions = {
    notify: (url) => stderr(`Ask the person to approve the sign-in in their browser:\n${url}\nWaiting for approval...\n`),
  }

  try {
    const commands = io.commands ?? (await loadCommands(undefined, OPTIONS))
    let parsed
    try {
      parsed = parseArgs({ args: argv, options: optionsWith(OPTIONS, commands), allowPositionals: true, strict: true })
    } catch (err) {
      throw new UsageError(err.message)
    }
    const flags = parsed.values
    rt.setFlags(flags)
    const [command, ...args] = parsed.positionals

    if (flags.version && argv.length === 1) return stdout(`${VERSION}\n`), 0
    const general = () => [GENERAL(VERSION), generalSection(commands)].filter(Boolean).join('\n')
    if (!command && !flags.version) return stdout(general()), 0
    if (command === 'help' || flags.help) {
      const topic = command === 'help' ? args[0] : command
      if (!topic) return stdout(general()), 0
      const mod = commands.find((c) => c.name === topic)
      const page =
        topic === 'errors'
          ? [TOPICS.errors, errorsSection(commands)].filter(Boolean).join('\n\n')
          : (COMMANDS[topic] ?? TOPICS[topic] ?? mod?.help ?? commands.find((c) => c.topics?.[topic])?.topics[topic])
      if (!page) throw new UsageError(`Unknown command: ${topic}`)
      return stdout(page.replace(/\n*$/, '\n')), 0
    }
    const mod = commands.find((c) => c.name === command)
    checkShape(command, args, flags, mod)
    if (net.testSettings?.length) stderr(`note: test settings in use (${net.testSettings.join(', ')}): this is not the real network.\n`)

    if (Object.hasOwn(BUILTINS, command)) return await BUILTINS[command](args, flags, rt)
    if (mod) return await mod.run(args, flags, rt.contextFor())
    throw new UsageError(`Unknown command: ${command}`)
  } catch (err) {
    if (err instanceof UsageError) {
      stderr(`${err.message}\nRun "atagent help" for the list of commands.\n`)
      return 2
    }
    const unreachable = connectionFailure(err)
    if (unreachable) {
      const hint = 'This is a connection failure, not an answer. Try again. If it keeps failing, tell the person which server could not be reached.'
      stderr(JSON.stringify({ error: 'ServerUnreachable', message: unreachable, hint }) + '\n')
      return 1
    }
    const error = err instanceof AtagentError ? err.code : err instanceof XrpcError ? (err.error ?? `Http${err.status}`) : (err.code ?? err.name ?? 'Error')
    let hint = err.hint
    if (err instanceof XrpcError && !hint) {
      hint =
        error === 'RateLimitExceeded'
          ? `The server is limiting this account. ${err.retryAfter ? `Wait ${err.retryAfter} seconds` : 'Wait a few minutes'} before any other call to it. Do not retry in a loop: every attempt counts against the limit. Tell the person if the job cannot wait.`
          : SERVER_HINTS[error]
    }
    stderr(JSON.stringify({ error, message: err.message, ...(hint ? { hint } : {}) }) + '\n')
    return 1
  } finally {
    rt.close()
  }
}
