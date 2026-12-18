// Authentication, OAuth scope preview, account status, and logout command
// handlers for the atagent CLI.

import { scopeDiffNote } from '../scope.mjs'
import { UsageError } from '../errors.mjs'
import * as oauth from '../oauth.mjs'
import { scopeFromFlags } from './parse.mjs'

/**
 * Print the OAuth scope string that corresponds to the supplied flags.
 *
 * @param {string[]} _args - Command arguments.
 * @param {Record<string, any>} flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleScope(_args, flags, rt) {
  rt.stdout(scopeFromFlags(flags) + '\n')
  return 0
}

/**
 * Start a browser-approved OAuth sign-in flow and store the resulting session.
 *
 * @param {string[]} args - Command arguments.
 * @param {Record<string, any>} flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleLogin(args, flags, rt) {
  if (!args[0]) throw new UsageError('Usage: atagent login <handle|did> [--create NSID] [--write NSID] [--scope "..."]')
  const timeoutMs = flags.timeout ? Number(flags.timeout) * 1000 : undefined
  const account = await oauth.login(
    { input: args[0], scope: scopeFromFlags(flags), only: flags.only, name: flags.name, open: !flags['no-open'] && !rt.env.ATAGENT_NO_BROWSER, timeoutMs },
    {
      store: await rt.getStore(),
      net: rt.net,
      env: rt.env,
      notify: rt.loginOptions.notify,
    },
  )
  const { clientId, ...shown } = account
  const diff = scopeDiffNote(shown.scope, shown.requestedScope)
  rt.print(diff ? { ...shown, scopeNote: diff } : shown)
  return 0
}

/**
 * Report signed-in accounts, their usability, scopes, and token expiration.
 *
 * @param {string[]} _args - Command arguments.
 * @param {Record<string, any>} flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleStatus(_args, flags, rt) {
  const accounts = []
  for (const account of oauth.listAccounts(await rt.getStore())) {
    if (flags.as && ![account.name, account.handle, account.did].includes(flags.as)) continue
    const base = { name: account.name, handle: account.handle, did: account.did, signedInAt: account.signedInAt }
    try {
      const s = await rt.getStore()
      const session = await oauth.openSession(account, { store: s, env: rt.env })
      const diff = scopeDiffNote(session.scope, account.requestedScope)
      accounts.push({
        ...base,
        usable: true,
        encrypted: s.sessionEncrypted(account.did),
        server: session.pds,
        issuer: session.issuer,
        scope: session.scope,
        ...(diff ? { requestedScope: account.requestedScope, scopeNote: diff } : {}),
        tokenExpiresAt: session.expiresAt ?? null,
      })
    } catch (err) {
      accounts.push({ ...base, usable: false, problem: err.message, hint: err.hint })
    }
  }
  rt.print({ accounts })
  return 0
}

/**
 * Sign out a stored account session.
 *
 * @param {string[]} _args - Command arguments.
 * @param {Record<string, any>} flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleLogout(_args, flags, rt) {
  const s = await rt.getStore()
  rt.print(await oauth.logout(oauth.pickAccount(s, flags.as), { store: s, env: rt.env }))
  return 0
}

/** Dispatch map of authentication and scope commands. */
export const AUTH_COMMANDS = {
  scope: handleScope,
  login: handleLogin,
  status: handleStatus,
  logout: handleLogout,
}
