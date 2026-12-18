// Public facade for OAuth sign-in, account selection, and authenticated sessions.
//
// atproto uses OAuth with PKCE and DPoP; this tool is a "localhost" public
// client: the person approves in their browser, on their own server's page,
// and the browser is sent back to a listener on 127.0.0.1.
//
// What is kept: the grant (refresh token and its DPoP key) in the owner-only
// database, plus a small account record with nothing secret in it. Servers are
// advised to end a public client's session after about two weeks, so the
// person will be asked to approve again from time to time.
//
// Implementation is organized under `./oauth/`:
//   - `callback.mjs` safe browser launch and local 127.0.0.1 callback server
//   - `session.mjs`  OAuth client, login, account lookup/naming, sessions, logout

/** Safe browser launch command, callback port parsing, and loopback HTTP listener. */
export { browserCommand, callbackPort, openCallbackServer } from './oauth/callback.mjs'

/** XRPC call timeout, interactive login, account selection/naming, restored sessions, and logout. */
export { CALL_TIMEOUT_MS, login, listAccounts, pickAccount, checkAccountName, openSession, logout } from './oauth/session.mjs'
