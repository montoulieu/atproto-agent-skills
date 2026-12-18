// Command entry point and subcommand dispatcher for `atagent schema`
// (write, check, compare, inspect DNS, and publish Lexicon schemas).

import { UsageError } from '../errors.mjs'
import { USAGE, OWN_FLAGS, SUMMARY, OPTIONS, MAX_ARGS, ERRORS, HELP } from './schema/help.mjs'
import { defaultOut, checkFlags } from './schema/io.mjs'
import { newSchema, check, diff, dns } from './schema/ops.mjs'
import { publish } from './schema/publish.mjs'

/** Command definition exported to `src/commands.mjs` for `atagent schema`. */
export const command = {
  name: 'schema',
  group: 'Your own record types (schemas)',
  summary: SUMMARY,
  options: OPTIONS,
  maxArgs: MAX_ARGS,
  // Every local file a call reads or writes, for the MCP file sandbox: all
  // the files check, diff and publish are given, --against, and the file new
  // writes (its default when there is no --out).
  files([sub, ...rest], flags) {
    const given = (value) => (value === undefined || value === null ? [] : [String(value)])
    if (sub === 'new') return flags.out !== undefined && flags.out !== null ? [String(flags.out)] : rest.slice(0, 1).map(defaultOut)
    if (sub === 'dns') return []
    return [...rest, ...given(flags.against)]
  },
  dryRun: true,
  errors: ERRORS,
  help: HELP,
  async run(args, flags, ctx) {
    const [sub, ...rest] = args
    if (!OWN_FLAGS[sub]) throw new UsageError(USAGE)
    checkFlags(sub, flags)
    switch (sub) {
      case 'new':
        return newSchema(rest, flags, ctx)
      case 'check':
        return check(rest, flags, ctx)
      case 'diff':
        return diff(rest, flags, ctx)
      case 'dns':
        return dns(rest, flags, ctx)
      case 'publish':
        return publish(rest, flags, ctx)
    }
  },
}
