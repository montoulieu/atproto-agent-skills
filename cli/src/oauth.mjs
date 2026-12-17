// Signing in. atproto uses OAuth with PKCE and DPoP; this tool is a "localhost"
// public client: the person approves in their browser, on their own server's
// page, and the browser is sent back to a listener on 127.0.0.1.
//
// What is kept: the grant (refresh token and its DPoP key) in the owner-only
// database, plus a small account record with nothing secret in it. Servers are
// advised to end a public client's session after about two weeks, so the
// person will be asked to approve again from time to time.

import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import {
  NodeOAuthClient,
  atprotoLoopbackClientMetadata,
  buildAtprotoLoopbackClientMetadata,
} from '@atproto/oauth-client-node'
import { describeIdentity } from './identity.mjs'
import { readXrpcResponse, xrpcUrl } from './xrpc.mjs'
import { AtagentError } from './errors.mjs'
import { mergeScopes } from './scope.mjs'

function kv(store, group) {
  return {
    get: async (key) => store.read(group, key),
    set: async (key, value) => store.write(group, key, value),
    del: async (key) => store.remove(group, key),
  }
}

function oauthClient({ store, clientId, env }) {
  return new NodeOAuthClient({
    clientMetadata: atprotoLoopbackClientMetadata(clientId),
    stateStore: kv(store, 'oauth-state'),
    sessionStore: kv(store, 'sessions'),
    requestLock: (name, fn) => store.withLock(name, fn),
    ...(env.ATAGENT_PLC_URL ? { plcDirectoryUrl: env.ATAGENT_PLC_URL } : {}),
    ...(env.ATAGENT_ALLOW_HTTP ? { allowHttp: true } : {}),
  })
}

function openInBrowser(url) {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : ['xdg-open', [url]]
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
  } catch {
    // The address has been printed; the person can open it by hand.
  }
}

const PAGE = (title, body) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font:16px system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>${title}</h1><p>${body}</p></body>`

function waitForCallback(server, timeoutMs) {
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

// Sign in as `input` (a handle or DID) asking for exactly `scope`.
// `notify` receives the address the person must open.
export async function login({ input, scope: requested, only = false, name, open = true, timeoutMs = 300_000 }, { store, net, env, notify }) {
  const who = await describeIdentity(input, net)
  checkAccountName(store, who.did, name)

  // A new sign-in replaces the old grant. Unless told otherwise, ask again for
  // what this account already granted, so asking for one more thing never
  // silently drops the rest.
  const previous = store.read('accounts', who.did)
  const scope = only ? requested : mergeScopes(previous?.scope, requested)

  const server = createServer()
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  try {
    const redirectUri = `http://127.0.0.1:${server.address().port}/callback`
    const metadata = buildAtprotoLoopbackClientMetadata({ scope, redirect_uris: [redirectUri] })
    const client = oauthClient({ store, clientId: metadata.client_id, env })

    // Asking by DID pins the request to this exact account.
    const url = await client.authorize(who.did, { scope })
    notify(String(url))
    if (open) openInBrowser(String(url))

    const params = await waitForCallback(server, timeoutMs)
    if (params.has('error')) {
      throw new AtagentError('SignInDenied', `The sign-in was not approved: ${params.get('error_description') ?? params.get('error')}`)
    }
    const { session } = await client.callback(params)
    if (session.did !== who.did) {
      await session.signOut().catch(() => {})
      throw new AtagentError('WrongAccount', `Signed in as ${session.did}, but ${who.did} was asked for. The grant was discarded.`)
    }

    const info = await session.getTokenInfo()
    const account = {
      did: who.did,
      handle: who.handleVerified ? who.handle : null,
      name: name ?? previous?.name ?? null,
      clientId: metadata.client_id,
      scope: info.scope,
      requestedScope: scope,
      pds: info.aud,
      issuer: info.iss,
      signedInAt: new Date().toISOString(),
    }
    store.write('accounts', account.did, account)
    return account
  } finally {
    server.closeAllConnections?.()
    server.close()
  }
}

// No signed-in call waits longer than this for an answer.
export const CALL_TIMEOUT_MS = 30_000
const UPLOAD_TIMEOUT_MS = 5 * 60_000

export function listAccounts(store) {
  return store.keys('accounts').map((did) => store.read('accounts', did))
}

// `as` may be a name given at login, a handle, or a DID. With one account
// signed in it may be left out.
export function pickAccount(store, as) {
  const accounts = listAccounts(store)
  if (accounts.length === 0) {
    throw new AtagentError('NotSignedIn', 'Nobody is signed in.', 'Sign in first: atagent login <handle> --create <collection>')
  }
  if (!as) {
    if (accounts.length === 1) return accounts[0]
    const names = accounts.map((a) => a.name ?? a.handle ?? a.did).join(', ')
    throw new AtagentError(
      'AccountAmbiguous',
      `More than one account is signed in (${names}).`,
      'Use the account the person named: --as <name|handle|did>. If they named none, do not pick one for them: whatever is written goes out under that account. Ask them which, and write nothing until they say. Looking things up with either account is fine.',
    )
  }
  // A DID or a handle is taken at its word first. A label is whatever was
  // typed at sign-in, so it never outranks them.
  const wanted = String(as).replace(/^@/, '').toLowerCase()
  const by = (field) => accounts.filter((a) => a[field] && a[field].toLowerCase() === wanted)
  const match = [by('did'), by('handle'), by('name')].find((found) => found.length > 0)
  if (!match) throw new AtagentError('NotSignedIn', `No signed-in account matches "${as}".`, 'See who is signed in: atagent status')
  if (match.length > 1) {
    throw new AtagentError('AccountAmbiguous', `More than one signed-in account is called "${as}" (${match.map((a) => a.did).join(', ')}).`, 'Say which one by its DID: --as <did>')
  }
  return match[0]
}

// A label for --as, given with "login --name". It must not be mistakable for
// a handle or a DID, and one label means one account.
export function checkAccountName(store, did, name) {
  if (name === undefined || name === null) return undefined
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(name)) {
    throw new AtagentError('Usage', `Not a usable --name: "${name}"`, 'A name is a short label of letters, digits, "-" and "_", such as "work". It cannot look like a handle or a DID.')
  }
  const taken = listAccounts(store).find((a) => a.did !== did && a.name && a.name.toLowerCase() === name.toLowerCase())
  if (taken) throw new AtagentError('Usage', `The name "${name}" is already used for ${taken.handle ?? taken.did}.`, 'Pick another --name, or leave it out and use the handle.')
  return name
}

// A signed-in account ready to make calls. Tokens are refreshed as needed.
export async function openSession(account, { store, env }) {
  const client = oauthClient({ store, clientId: account.clientId, env })
  let session
  let info
  try {
    session = await client.restore(account.did)
    info = await session.getTokenInfo()
  } catch (err) {
    throw new AtagentError(
      'SignInExpired',
      `The sign-in for ${account.handle ?? account.did} is no longer usable: ${err.message}`,
      `Ask the person to approve again: atagent login ${account.handle ?? account.did} --scope "${account.requestedScope ?? account.scope}"`,
    )
  }
  return {
    did: account.did,
    handle: account.handle,
    name: account.name,
    scope: info.scope,
    pds: info.aud,
    issuer: info.iss,
    expiresAt: info.expiresAt,
    async call(kind, nsid, { params, body, headers } = {}) {
      const url = new URL(xrpcUrl('http://placeholder', nsid, params))
      const init =
        kind === 'query'
          ? { method: 'GET', headers }
          : { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body ?? {}) }
      const res = await session.fetchHandler(url.pathname + url.search, { ...init, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) })
      return readXrpcResponse(res, { nsid, host: info.aud })
    },
    // Send a file as it is. The server answers with the reference to put in a record.
    async upload(nsid, bytes, mime) {
      const res = await session.fetchHandler(`/xrpc/${nsid}`, { method: 'POST', headers: { 'content-type': mime }, body: bytes, signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) })
      return readXrpcResponse(res, { nsid, host: info.aud })
    },
    signOut: () => session.signOut(),
  }
}

export async function logout(account, { store, env }) {
  let revoked = true
  try {
    await oauthClient({ store, clientId: account.clientId, env }).revoke(account.did)
  } catch {
    revoked = false
  }
  store.remove('sessions', account.did)
  store.remove('accounts', account.did)
  return { did: account.did, revoked }
}
