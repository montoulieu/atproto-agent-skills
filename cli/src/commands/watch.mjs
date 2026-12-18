// Command entry point and subcommand dispatcher for `atagent watch` (bounded
// event watching on the public network via Jetstream or in a Space via polling).

import { USAGE, SUMMARY, HELP, OPTIONS, MAX_ARGS, ERRORS } from './watch/help.mjs'
import { watchNetwork } from './watch/network.mjs'
import { watchSpace } from './watch/space.mjs'

/** Command definition exported to `src/commands.mjs` for `atagent watch`. */
export const command = {
  name: 'watch',
  group: 'Watch and back up',
  summary: SUMMARY,
  help: HELP,
  options: OPTIONS,
  maxArgs: MAX_ARGS,
  errors: ERRORS,
  async run(args, flags, ctx) {
    if (args[0] === 'space') return watchSpace(args[1], flags, ctx)
    if (args.length) throw new ctx.UsageError(USAGE)
    return watchNetwork(flags, ctx)
  },
}
