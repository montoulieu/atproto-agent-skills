// Command entry point and target dispatcher for `atagent export` (public
// account repositories and private Spaces).

import { stat } from 'node:fs/promises'
import { isSpaceUri } from '../aturi.mjs'
import { SUMMARY, OPTIONS, MAX_ARGS, ERRORS, HELP } from './export/help.mjs'
import { exportRepository } from './export/repo.mjs'
import { exportSpace } from './export/space.mjs'

/** Command definition exported to `src/commands.mjs` for `atagent export`. */
export const command = {
  name: 'export',
  group: 'Watch and back up',
  summary: SUMMARY,
  help: HELP,
  options: OPTIONS,
  maxArgs: MAX_ARGS,
  errors: ERRORS,
  async run(args, flags, ctx) {
    const [target] = args
    const usage = 'Usage: atagent export <handle|did> --out <dir>   or   atagent export <space> --out <dir>'
    if (!target) throw new ctx.UsageError(usage)
    if (flags.out !== undefined && flags.resume !== undefined && flags.out !== flags.resume) throw new ctx.UsageError(`--out and --resume name different folders. To go on with an export: --resume <dir> alone.`)
    const dir = flags.resume ?? flags.out
    if (!dir) throw new ctx.UsageError(`${usage}\n--out says which folder to save into.`)
    if (isSpaceUri(target)) {
      if (flags.resume !== undefined) throw new ctx.UsageError('A Space is always exported whole, into a new or empty folder: use --out.')
      return exportSpace(target, dir, ctx)
    }
    if (flags.as !== undefined) throw new ctx.UsageError('An account\'s public data needs no sign-in, so --as does not apply.')
    const before = await stat(dir).catch(() => null)
    if (flags.resume !== undefined && !before) ctx.stderr(`note: ${dir} does not exist yet, so this is a new export.\n`)
    return exportRepository(target, dir, flags.resume !== undefined, ctx)
  },
}
