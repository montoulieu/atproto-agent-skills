[Wiki](../README.md) › Concepts › Sign-in and permissions

# Sign-in and permissions

How an agent gets the right to act on a person's account, what it asks for, how long that lasts, and what the agent must tell the person. Reading public data needs none of this.

## How sign-in works

`atagent` signs in with OAuth as atproto defines it. The person approves in their own browser, on their own server's page. No password or token ever passes through the conversation.

| Part | In one line |
| --- | --- |
| PAR | the request is handed to the person's server first, so the browser address carries only a reference to it |
| PKCE | a one-time secret ties the approval to the process that asked for it |
| DPoP | the tokens are bound to a key kept on this machine, so a copied token is useless alone |
| localhost public client | `atagent` has no client secret; the browser returns to a listener on `127.0.0.1` |

```bash
atagent login alice.example.com --create buzz.bookhive.book
```

The command prints the approval address on stderr, opens it in the browser, and waits until the person approves or refuses (5 minutes unless `--timeout`). An agent runs it in the background. With `--no-open`, or when `ATAGENT_NO_BROWSER` is set, it only prints the address so the person can open it manually in a browser on the same machine (the callback returns to `127.0.0.1`).

### Over SSH or in a container

The callback listens on a random port by default, which cannot be forwarded in advance. Set `ATAGENT_CALLBACK_PORT` to a free port from 1024 to 65535 on the machine the tool runs on; the listener still binds `127.0.0.1` only. Forward that port from the person's own computer, run `login` with `--no-open`, and have the person open the printed address in their local browser:

```bash
ssh -L 8765:127.0.0.1:8765 user@remote-host           # on the person's computer
ATAGENT_CALLBACK_PORT=8765 atagent login alice.example.com --create buzz.bookhive.book --no-open   # on the remote host
```

A value outside that range is refused before anything is sent (`Usage`); a port already in use fails with `CallbackPortBusy`.

What is kept is the grant (a refresh token and its DPoP key) in the owner-only state database ([Local data](local-data.md)). The tool refuses every call whose answer would be a credential, so no token is ever printed.

## Permissions: per collection and per action

A permission names one record type and what may be done to it, such as `repo:buzz.bookhive.book?action=create`.

| Flag | Allows |
| --- | --- |
| `--create NSID` | saving new records |
| `--update NSID` | changing records |
| `--delete NSID` | removing records, and undoing a create |
| `--write NSID` | all three |

Ask for what the person's request implies and no more. Every OAuth scope string starts with the base `atproto` scope, which `atagent scope` and `atagent login` include automatically. `atagent scope` prints the permission string for a set of flags without signing in.

```bash
atagent scope --create buzz.bookhive.book --update buzz.bookhive.book
```

Every permission string is checked before anyone is asked to approve it:

| Error | Why |
| --- | --- |
| `InvalidScope` | not a permission the protocol defines, or malformed |
| `AccountLevel` | `account:` and `identity:` reach the account itself (email, handle, keys). Never asked for. |
| `BroadScope` | wide access: `transition:generic`, every collection (`repo:*`), every method or every service, every type of Space. Needs `--broad`, and only when the person has said they want that much. |

## Asking for one more thing

A new sign-in replaces the old grant. So `atagent login` asks again for what the account already granted, plus the new request: asking for one more thing never drops the rest. `--only` asks for exactly the new request and drops the rest.

## Other kinds of permission

- **An app's own API.** `--rpc METHOD --aud DID#ID` allows one method on one service, such as `--rpc app.bsky.feed.getTimeline --aud "did:web:api.bsky.app#bsky_appview"`. An `rpc` permission cannot wildcard both `aud` and `lxm` at the same time. The call is then `atagent call query METHOD --proxy DID#ID`: the person's server forwards it to that service, signed as the person. `atagent whois` and `atagent app` show services. See [Call an app's API](../guides/call-an-app-api.md).
- **Files.** `--blob TYPE` allows uploading files of one kind: `image/*`, `image/png`, `video/mp4`.
- **Spaces.** `--space` asks for private data in one Space, or in every Space of one type. See [Private data (Spaces)](private-data.md#signing-in-to-a-space).
- **Permission sets** (`include:<nsid>`) are bundles an app publishes; a published `permission-set` can only bundle permissions within its own NSID hierarchy/group, and `atagent app` lists them. Use `login --scope` for an approved set. Supported RPC checks account for the method and audience. See `atagent help bsky` for an example. A set is what the app's own client wants, usually more than one job needs.

## How long it lasts

Servers are advised to end a public client's session after about two weeks. Then commands fail with `SignInExpired`, and the person approves again; the hint has the command. Until then the token renews by itself. A locked OS keychain, or one that does not answer within 30 seconds, is reported as `KeychainUnavailable`, not `SignInExpired`: unlock it and run the command again; the sign-in is still there. `atagent status` shows each account, its scope, whether it is `usable`, and when the current token expires. `atagent logout` revokes a sign-in on the server and forgets it here; the write log is kept.

Refresh tokens are single-use, so two `atagent` processes refreshing the same sign-in at once would lose it. Refreshes run under a lock kept in the state database. A lock left by a process that died is taken over after 90 seconds.

## Several accounts

More than one account can be signed in. `--name NAME` gives one a short label. Every signed-in command prints `acting as …` first.

With several signed in, a write names one with `--as`. Without it the tool refuses with `AccountAmbiguous`. **Never guess.** Use the account the person named. If they named none, ask, and write nothing until they say. Reading with either account is fine.

## What the agent tells the person

Before the sign-in:

- which account, and exactly what you asked for, in plain words
- that a browser tab has opened on their own server's page (or the printed approval address to open in a browser on the same machine)
- to refuse if the page lists anything else. For a Space, which Space it is for: the page shows the type and the owner, never the key.

After it: what you can now do and what you still cannot ("add and edit, not delete"), that it lasts about two weeks, and that `atagent logout` ends it.

A missing permission (`ScopeMissing`) is the person's decision. Ask them with the `atagent login` in the hint. Never route around it with another record type or a raw call. `SignInDenied` means they refused: do not start another request unless they ask for it. `SignInTimedOut` means nobody approved in time; run it again when they are ready. `WrongAccount` means the browser approved a different account; nothing was kept, so ask which one is meant. A password, an app password or a credentials file within reach is not a way in. Do not read it.

## Limits

- No app passwords, and no permission over the account itself.
- Sessions longer than about two weeks need a hosted sign-in client. That is planned.
- The grant lives on the machine the agent runs on. An agent with no machine of its own cannot hold one.

---

Next: [Public records](public-records.md)
See also: [atproto-session skill](../../skills/atproto-session/SKILL.md), [Commands: login](../reference/commands.md#login), [Commands: scope](../reference/commands.md#scope), [Getting started](../getting-started.md), [Errors](../reference/errors.md)
