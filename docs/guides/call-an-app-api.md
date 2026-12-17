[Wiki](../README.md) › Guides › Call an app's API

# Call an app's API

How to call an app's own API: a public query on the app's server, a call
made as the person through their server, and the rare call that changes
something.

**When to use it:** the job needs something no other command covers, such
as an app's catalogue search, a timeline, notifications, a search that needs
a sign-in, or a private setting. An XRPC call is a named method
(`app.bsky.feed.getTimeline`): a query reads, a procedure changes
something.

**What you need:** nothing for a public query. For a call as the person, a
sign-in for that one method on that one service (`--rpc`, `--aud`).

For Bluesky, start with [the dedicated commands](../concepts/bluesky.md).
The [live check](../development/testing.md#production-check) exercised the
timeline RPC via `bsky timeline`. The raw `call` interface has unit tests.

## A public query on the app's server

1. `atagent app <record type, namespace or domain>` lists the app's
   `queries`. `atagent lex <query nsid>` shows its parameters and output.
2. Call it with `--host`. No sign-in is used.
   ```bash
   atagent call query <query nsid> q=dune --host https://bookhive.buzz
   ```
   `key=value` sends a string; `key:=json` sends any JSON value. The
   protocol does not say where an app's API lives: try the domain its
   namespace reverses to, then the profile's website.

## A call as the person

1. **Find the service.** `atagent whois <did>` lists the services a DID
   document names, each as `<did>#<id>`: the form `--aud` and `--proxy`
   take.
   ```bash
   atagent whois did:web:api.bsky.app
   ```
2. **Sign in for that method on that service:**
   ```bash
   atagent login alice.example.com --rpc app.bsky.feed.getTimeline --aud "did:web:api.bsky.app#bsky_appview"
   ```
3. **Call it.** The person's server forwards the call to the service,
   signed as the person.
   ```bash
   atagent call query app.bsky.feed.getTimeline --proxy "did:web:api.bsky.app#bsky_appview" limit=3
   ```
   Without `--proxy` the call goes to the person's own server, and a method
   the sign-in does not cover fails with a scope error from that server. An
   answer that is not JSON is not printed: the result gives its type and
   size. To save a published file, use `atagent blob get`.

## A call that changes something

`atagent call procedure <nsid> …` needs `--confirm`, because the tool cannot
check it or undo it. Get the person's yes first. It is logged with the
fields that were sent (`op: "call"`); if no answer comes back it is logged
as unknown. `undo` cannot reverse it.

## What a raw call never does

| Refused | Use instead |
| --- | --- |
| `UseGuardedWrite`: writing, importing or clearing records, uploading a file | `create`, `put`, `delete`, `blob upload` |
| `UseSpaceCommand`: making, changing or deleting a Space or its members | `atagent space` |
| `SecretRefused`: a method whose answer is a credential | nothing: the tool never prints one |
| `AccountLevel`: handle, email, password, keys, deactivating or deleting | the person, in their app or with their host |

## What to tell the person

Which account made the call, which method on which service, and for a
procedure what was sent and that the tool cannot undo it.

## What can go wrong

| Error | Fix |
| --- | --- |
| `ScopeMissing` | the sign-in does not cover that method on that service: the hint has the `atagent login` to ask for |
| `ConfirmNeeded` | a procedure: make sure the person wants it, then add `--confirm` |
| `OutcomeUnknown` | it may have happened: find out before sending it again |
| `RateLimitExceeded` | wait as long as the hint says; do not retry in a loop |
| `InvalidToken`, `ExpiredToken` | sign in again |

---

Next: [Link an agent to its owner](link-an-agent-to-its-owner.md)
See also: [Sign-in and permissions](../concepts/sign-in-and-permissions.md), [Finding apps](../concepts/finding-apps.md), [atproto-session skill](../../skills/atproto-session/SKILL.md), [call](../reference/commands.md#call), [login](../reference/commands.md#login)
