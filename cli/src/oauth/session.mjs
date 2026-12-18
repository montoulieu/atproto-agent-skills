// OAuth client wiring, interactive sign-in, stored account selection and
// naming, restored XRPC sessions, and grant revocation/logout.

import {
  NodeOAuthClient,
  atprotoLoopbackClientMetadata,
  buildAtprotoLoopbackClientMetadata,
} from '@atproto/oauth-client-node'
import { describeIdentity } from '../identity.mjs'
import { readXrpcResponse, xrpcUrl } from '../xrpc.mjs'
import { AtagentError } from '../errors.mjs'
import { mergeScopes } from '../scope.mjs'
import { callbackPort, openCallbackServer, openInBrowser, waitForCallback } from './callback.mjs'

/** Maximum time in milliseconds any signed-in XRPC query or procedure waits. */
export const CALL_TIMEOUT_MS = 30_000
const UPLOAD_TIMEOUT_MS = 5 * 60_000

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

/**
 * Signs in as `input` (handle or DID) requesting `scope` via loopback OAuth.
 * Unless `only` is true, merges with any previously granted scope for that DID.
 * Calls `notify` with the authorization URL the person must open.
 *
 * @param {{ input: string, scope: string, only?: boolean, name?: string, open?: boolean, timeoutMs?: number }} opts Sign-in options.
 * @param {{ store: object, net: object, env: object, notify: (url: string) => void }} deps Runtime dependencies.
 * @returns {Promise<object>} Saved account metadata record.
 */
export async function login({ input, scope: requested, only = false, name, open = true, timeoutMs = 300_000 }, { store, net, env, notify }) {
  // Local checks first: a bad or busy port fails before anything is sent.
  const server = await openCallbackServer(callbackPort(env))
  try {
    const who = await describeIdentity(input, net)
    checkAccountName(store, who.did, name)

    // A new sign-in replaces the old grant. Unless told otherwise, ask again for
    // what this account already granted, so asking for one more thing never
    // silently drops the rest.
    const previous = store.read('accounts', who.did)
    const scope = only ? requested : mergeScopes(previous?.scope, requested)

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

/**
 * Returns all signed-in account metadata records saved in `store`.
 *
 * @param {object} store State store.
 * @returns {object[]} Saved account records.
 */
export function listAccounts(store) {
  return store.keys('accounts').map((did) => store.read('accounts', did))
}

/**
 * Selects a signed-in account by optional `--as` specifier (DID, handle, or
 * login `--name` label). May be omitted only when exactly one account is
 * signed in; otherwise throws `NotSignedIn` or `AccountAmbiguous`.
 *
 * @param {object} store State store.
 * @param {string|undefined} as Account DID, handle, or label.
 * @returns {object} Matched account metadata record.
 */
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

/**
 * Validates an optional `--name` label for `did`, ensuring it cannot be
 * mistaken for a handle or DID and is not already assigned to another account.
 *
 * @param {object} store State store.
 * @param {string} did Account DID being named.
 * @param {string|null|undefined} name Proposed short label.
 * @returns {string|undefined} Validated label, or `undefined` when omitted.
 */
export function checkAccountName(store, did, name) {
  if (name === undefined || name === null) return undefined
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(name)) {
    throw new AtagentError('Usage', `Not a usable --name: "${name}"`, 'A name is a short label of letters, digits, "-" and "_", such as "work". It cannot look like a handle or a DID.')
  }
  const taken = listAccounts(store).find((a) => a.did !== did && a.name && a.name.toLowerCase() === name.toLowerCase())
  if (taken) throw new AtagentError('Usage', `The name "${name}" is already used for ${taken.handle ?? taken.did}.`, 'Pick another --name, or leave it out and use the handle.')
  return name
}

/**
 * Restores a signed-in OAuth session for `account` (refreshing tokens as
 * needed) and returns a session handle with `call`, `upload`, and `signOut`.
 * Preserves `KeychainUnavailable` when the OS keychain is locked; otherwise
 * raises `SignInExpired`.
 *
 * @param {object} account Account metadata record.
 * @param {{ store: object, env: object }} deps Runtime dependencies.
 * @returns {Promise<object>} Active session handle.
 */
export async function openSession(account, { store, env }) {
  const client = oauthClient({ store, clientId: account.clientId, env })
  let session
  let info
  try {
    session = await client.restore(account.did)
    info = await session.getTokenInfo()
  } catch (err) {
    // A keychain that is locked or did not answer is not an expired sign-in:
    // the grant is still there, and signing in again would not be needed.
    for (let e = err, depth = 0; e && depth < 5; e = e.cause, depth++) {
      if (e.code === 'KeychainUnavailable') {
        throw new AtagentError(
          'KeychainUnavailable',
          `The sign-in for ${account.handle ?? account.did} could not be read: ${e.message}`,
          'Unlock the OS keychain (or answer its unlock prompt) and run the command again. The sign-in itself has not expired. If the keychain entry is gone for good, sign in again.',
        )
      }
    }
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

/**
 * Revokes the OAuth grant for `account` (best-effort) and deletes its local
 * session and account metadata from `store`.
 *
 * @param {object} account Account metadata record.
 * @param {{ store: object, env: object }} deps Runtime dependencies.
 * @returns {Promise<{ did: string, revoked: boolean }>} Logout outcome.
 */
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
