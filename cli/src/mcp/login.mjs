// Two-step OAuth sign-in flow for MCP clients (`atagent_login` starts the
// sign-in in the background and returns the approval URL; `atagent_login_wait`
// polls until approval completes, is denied, or times out).

import { AtagentError } from '../errors.mjs'
import { argvOf, errorResult, prepare } from './runner.mjs'

/**
 * Normalizes a handle or DID into a stable map key for tracking pending logins.
 * @param {string} who
 * @returns {string}
 */
const accountKey = (who) => String(who).trim().toLowerCase().replace(/^at:\/\//, '').replace(/^@/, '')

/**
 * Races an array of promises against a timeout, returning `fallback` if none
 * settle within `ms` milliseconds.
 * @template T
 * @param {Array<Promise<T>>} promises
 * @param {number} ms
 * @param {T} fallback
 * @returns {Promise<T>}
 */
function within(promises, ms, fallback) {
  let timer
  const late = new Promise((resolve) => (timer = setTimeout(() => resolve(fallback), ms)))
  return Promise.race([...promises, late]).finally(() => clearTimeout(timer))
}

/**
 * Formats a non-error "still waiting" tool result for a pending sign-in.
 * @param {{ account: string | undefined, url: string | undefined }} entry
 * @param {'started' | 'still'} phase
 * @returns {{ texts: string[], structured: { status: 'waiting', account: string | undefined, url: string | null, next: string }, isError: false }}
 */
function waitingResult(entry, phase) {
  const { account, url } = entry
  const structured = { status: 'waiting', account, url: url ?? null, next: 'atagent_login_wait' }
  let text
  if (!url) {
    text = `The sign-in for ${account} has started, but the address for the person is not out yet. Call atagent_login_wait.`
  } else if (phase === 'started') {
    text = [
      `The sign-in for ${account} is waiting for the person. Give them this address to open:`,
      url,
      `Tell them what they are approving: signing in as ${account}, with the permissions you asked for. The page ends by sending their browser back to this computer, so they open it on the computer this server runs on.`,
      'Then call atagent_login_wait. It returns the account once they approve, or says it is still waiting.',
    ].join('\n')
  } else {
    text = `Still waiting for the person to approve the sign-in for ${account} at ${url}. Call atagent_login_wait again. The sign-in gives up after 5 minutes unless --timeout said otherwise (SignInTimedOut).`
  }
  return { texts: [text], structured, isError: false }
}

/**
 * Creates per-server `atagent_login` and `atagent_login_wait` handlers along
 * with an accessor for the count of unfinished sign-ins.
 * @param {{
 *   options: Record<string, { type?: string, multiple?: boolean }>,
 *   execute: Function,
 *   usageResult: Function,
 *   outcomeResult: Function,
 *   maybeElicit: Function,
 *   loginStartMs: number,
 *   loginWaitMs: number,
 * }} deps
 */
export function createLoginManager({ options, execute, usageResult, outcomeResult, maybeElicit, loginStartMs, loginWaitMs }) {
  const logins = new Map()

  // "atagent login" waits minutes for the person. Here it runs on in the
  // background, and the call returns as soon as the address is out.
  async function startLogin(given, clientCaps) {
    const prepared = prepare('login', given, options)
    if (prepared.problem) return usageResult('login', prepared.problem)
    const elicitErr = await maybeElicit('login', prepared, clientCaps)
    if (elicitErr) return errorResult(elicitErr)
    const account = prepared.args[0]
    const key = account === undefined ? undefined : accountKey(account)
    const waiting = key === undefined ? undefined : logins.get(key)
    if (waiting && !waiting.outcome) {
      return errorResult(
        new AtagentError(
          'LoginPending',
          `A sign-in for ${waiting.account} is already waiting for the person to approve it.`,
          `Call atagent_login_wait to hear whether they did.${waiting.url ? ` The address to give them: ${waiting.url}` : ''}`,
        ),
      )
    }
    if (!prepared.flagArgv.includes('--no-open')) prepared.flagArgv.push('--no-open')
    const entry = { account, key, url: undefined, outcome: undefined }
    let addressOut
    const out = new Promise((resolve) => (addressOut = resolve))
    entry.done = execute(argvOf('login', prepared), {
      input: prepared.input,
      extraEnv: { ATAGENT_NO_BROWSER: '1' },
      watch: (said) => {
        const found = !entry.url && /^(https?:\/\/\S+)\s*$/m.exec(said)
        if (found) {
          entry.url = found[1]
          addressOut()
        }
      },
    }).then((outcome) => (entry.outcome = outcome))
    if (key !== undefined) logins.set(key, entry)
    const first = await within([entry.done.then(() => 'done'), out.then(() => 'address')], loginStartMs, 'slow')
    if (first === 'done') {
      if (logins.get(key) === entry) logins.delete(key)
      return outcomeResult('login', entry.outcome)
    }
    return waitingResult(entry, 'started')
  }

  async function waitLogin(given) {
    const stray = Object.keys(given).find((key) => key !== 'account')
    if (stray) return usageResult('login_wait', `"${stray}" is not something atagent_login_wait takes. It takes "account", when more than one sign-in is waiting.`)
    if (given.account !== undefined && typeof given.account !== 'string') return usageResult('login_wait', '"account" is the handle or DID given to atagent_login.')
    let entry
    if (given.account !== undefined) {
      entry = logins.get(accountKey(given.account))
      if (!entry) return errorResult(new AtagentError('NoLoginPending', `No sign-in for ${given.account} is waiting.`, 'Start one with atagent_login.'))
    } else {
      const all = [...logins.values()]
      if (!all.length) return errorResult(new AtagentError('NoLoginPending', 'No sign-in is waiting.', 'Start one with atagent_login.'))
      if (all.length > 1) return usageResult('login_wait', `More than one sign-in is waiting (${all.map((e) => e.account).join(', ')}). Say which: {"account": "${all[0].account}"}.`)
      entry = all[0]
    }
    const settled = await within([entry.done.then(() => true)], loginWaitMs, false)
    if (!settled) return waitingResult(entry, 'still')
    if (logins.get(entry.key) === entry) logins.delete(entry.key)
    return outcomeResult('login', entry.outcome)
  }

  const waitingCount = () => [...logins.values()].filter((entry) => !entry.outcome).length

  return { startLogin, waitLogin, waitingCount }
}
