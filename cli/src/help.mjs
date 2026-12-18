// Barrel re-exporting all built-in help pages (`GENERAL`, `COMMANDS`, `TOPICS`)
// assembled from modular files under `./help/`.

import { GENERAL } from './help/general.mjs'
import { READ_COMMANDS } from './help/commands-read.mjs'
import { AUTH_COMMANDS } from './help/commands-auth.mjs'
import { WRITE_COMMANDS } from './help/commands-write.mjs'
import { SPACE_COMMANDS } from './help/commands-space.mjs'
import { MISC_COMMANDS } from './help/commands-misc.mjs'
import { ERRORS_TOPIC } from './help/errors.mjs'
import { LIMITS_TOPIC } from './help/limits.mjs'

/**
 * Formats the top-level `atagent help` overview page for a given CLI version.
 *
 * @param {string} version CLI version string.
 * @returns {string} General help text.
 */
export { GENERAL }

/**
 * Built-in per-command help pages keyed by command name (including the
 * `resolve` alias for `whois`).
 *
 * @type {Record<string, string>}
 */
export const COMMANDS = {
  ...READ_COMMANDS,
  ...AUTH_COMMANDS,
  ...WRITE_COMMANDS,
  ...SPACE_COMMANDS,
  ...MISC_COMMANDS,
  resolve: READ_COMMANDS.whois,
}

/**
 * Built-in non-command help topic pages (`errors`, `limits`).
 *
 * @type {{ errors: string, limits: string }}
 */
export const TOPICS = {
  errors: ERRORS_TOPIC,
  limits: LIMITS_TOPIC,
}
