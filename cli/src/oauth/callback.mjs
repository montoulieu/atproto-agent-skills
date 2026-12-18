// Browser launch and local 127.0.0.1 loopback HTTP server for OAuth sign-in
// callbacks. Handles safe, shell-free URL opening across platforms, port
// validation (including ATAGENT_CALLBACK_PORT for SSH/containers), and
// awaiting the authorization redirect.

import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { AtagentError } from '../errors.mjs'

/**
 * Builds the platform-specific command to open `url` in the person's browser
 * without invoking a shell, or returns `null` if `url` is not a safe http(s)
 * address.
 *
 * The authorize address comes from the account's server, so it never goes
 * through a shell (cmd.exe would interpret `&` as a command separator). On
 * Windows, `rundll32` hands the address directly to ShellExecute's protocol
 * handler with `windowsVerbatimArguments`, and URL serialization guarantees
 * spaces and quotes are percent-encoded so it remains a single argument.
 *
 * @param {string} url Authorization URL to open.
 * @param {string} [platform=process.platform] Target OS platform identifier.
 * @returns {{ cmd: string, args: string[], options: object }|null} Spawn spec, or `null` if rejected.
 */
export function browserCommand(url, platform = process.platform) {
  let href
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    href = parsed.href
  } catch {
    return null
  }
  if (/[\s"]/.test(href)) return null
  const options = { stdio: 'ignore', detached: true, shell: false }
  if (platform === 'darwin') return { cmd: 'open', args: [href], options }
  if (platform === 'win32') {
    return { cmd: 'rundll32', args: ['url.dll,FileProtocolHandler', href], options: { ...options, windowsVerbatimArguments: true } }
  }
  return { cmd: 'xdg-open', args: [href], options }
}

/**
 * Best-effort launch of `url` in the person's default browser. Launch errors
 * are ignored because the caller prints the URL for manual opening.
 *
 * @param {string} url Authorization URL to open.
 */
export function openInBrowser(url) {
  const launch = browserCommand(url)
  if (!launch) return
  try {
    spawn(launch.cmd, launch.args, launch.options).on('error', () => {}).unref()
  } catch {
    // The address has been printed; the person can open it by hand.
  }
}

/**
 * Resolves the loopback callback port from `env.ATAGENT_CALLBACK_PORT`.
 * Returns `0` when unset so the OS picks an ephemeral port; otherwise validates
 * an integer port in 1024–65535 (useful for SSH port forwarding).
 *
 * @param {Record<string, string|undefined>} [env={}] Environment variables.
 * @returns {number} Port number (`0` for ephemeral, or 1024–65535).
 */
export function callbackPort(env = {}) {
  const raw = String(env.ATAGENT_CALLBACK_PORT ?? '').trim()
  if (raw === '') return 0
  const port = /^\d{1,5}$/.test(raw) ? Number(raw) : NaN
  if (!(port >= 1024 && port <= 65535)) {
    throw new AtagentError(
      'Usage',
      `ATAGENT_CALLBACK_PORT is not a usable port: "${env.ATAGENT_CALLBACK_PORT}"`,
      'Set it to a whole number from 1024 to 65535, such as 8765, or unset it to let the system pick a port.',
    )
  }
  return port
}

/**
 * Starts an HTTP server bound strictly to `127.0.0.1` to receive the OAuth
 * browser redirect. Throws `CallbackPortBusy` when a fixed port cannot be bound.
 *
 * @param {number} [port=0] Loopback port to listen on (`0` for OS-assigned).
 * @returns {Promise<import('node:http').Server>} Listening HTTP server.
 */
export async function openCallbackServer(port = 0) {
  const server = createServer()
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve))
  } catch (err) {
    server.close()
    if (port && (err?.code === 'EADDRINUSE' || err?.code === 'EACCES')) {
      throw new AtagentError(
        'CallbackPortBusy',
        `Cannot listen for the sign-in on 127.0.0.1:${port} (ATAGENT_CALLBACK_PORT): ${err.code === 'EADDRINUSE' ? 'another program is using that port' : 'not allowed'}.`,
        'Stop whatever uses the port (an earlier login still waiting, or an old ssh -L forward on this machine), or set ATAGENT_CALLBACK_PORT to another free port and forward that one instead.',
      )
    }
    throw err
  }
  return server
}

const PAGE = (title, body) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font:16px system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>${title}</h1><p>${body}</p></body>`

/**
 * Waits for a `/callback` request on `server`, responds with a minimal HTML
 * confirmation page, and resolves with the callback query parameters. Rejects
 * with `SignInTimedOut` if `timeoutMs` elapses first.
 *
 * @param {import('node:http').Server} server Listening callback server.
 * @param {number} timeoutMs Maximum time to wait in milliseconds.
 * @returns {Promise<URLSearchParams>} Callback query parameters.
 */
export function waitForCallback(server, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new AtagentError('SignInTimedOut', 'Nobody approved the sign-in in time.', 'Run the login command again when the person is ready.'))
    }, timeoutMs)
    server.on('request', (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      if (url.pathname !== '/callback') {
        res.writeHead(404).end()
        return
      }
      clearTimeout(timer)
      const failed = url.searchParams.has('error')
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(failed ? PAGE('Sign-in was not approved', 'You can close this tab.') : PAGE('Signed in', 'You can close this tab and go back to your agent.'))
      resolve(url.searchParams)
    })
  })
}
