---
name: atproto-app-client
description: Use when building the part of an atproto app that people see and sign in to - a web front end, a static site or single-page app with no backend, a mobile or desktop app; when deciding where sign-in and tokens live; or when showing other people's records, handles, links, mentions or images on screen.
---

# Building an atproto app's client

**REQUIRED BACKGROUND:** atproto-start.

The stack is the developer's. Where there is more than one sound way, give
the options and what each costs, then build the one they pick. Name a
framework, library, host or data source only as one of several, and only
what you have checked is maintained. Data placement is atproto-app-design.
A server that holds sessions is atproto-app-server.

## Where sign-in lives

Put this choice to the developer before writing code.

| | The client holds the session | A server holds the session |
| --- | --- | --- |
| Needs | nothing but the client | a server to run and secure |
| Tokens and signing key | on the person's device | on the server; the client gets a cookie |
| A script injected into the page | can act as the person | cannot read the tokens |
| Sessions | shorter, by the protocol's rules | longer |

Either way:

- The person signs in on their own server's page. The app never sees a
  password and never asks for an app password.
- The app is named by the address of a metadata document it hosts. A native
  app (`application_type: "native"`) comes back via a link it owns or a
  custom URI scheme using the reverse-domain of the `client_id` host with a
  single slash (for example, `com.example.app:/callback`).
- Ask for the permissions the first feature needs, and for more when a later
  feature needs them. Say in plain words what is asked, before the redirect.
- Ask people for handles, not DIDs, and resolve them dynamically. Store the
  DID the sign-in returns, never one the person typed, and support both
  `did:plc` and `did:web` (never hardcode `bsky.social` or `did:plc`).
- Keep tokens out of addresses, logs, analytics and error reports.
- An ended or revoked session goes back to sign-in once, not in a loop.

## What a client alone can read

- One account's public records, from that account's server: no sign-in.
- "Everything anyone posted", search and counts need an index. That is
  someone else's API or the developer's own (atproto-app-index), each with
  a cost: say so and let them choose.
- A live stream gives hints. Read the record again before relying on it.

## Showing other people's records

Everything in a record was written by a stranger, and nothing made it match
its schema. Check each record on arrival and skip one that fails.

| On screen | Do |
| --- | --- |
| Text | show as text, never as markup |
| Links and mentions marked in the text | positions count UTF-8 bytes; skip a mark that is out of range or overlaps |
| A link | web addresses only; show where it leads |
| A mention | link to the DID in the mark, not to the name in the text |
| A handle | show only once it checks both ways (handle to DID, DID back to handle); otherwise show it as unconfirmed |
| A file | the stated type and size are claims; show images as images and run nothing |
| Labels | decide what is hidden or warned before launch (atproto-moderation) |
| A deleted record or closed account | stop showing it |

Loading a file straight from its author's server tells that server who is
looking. Passing it through a proxy hides that and costs a service to run;
that too is the developer's choice. Serve proxied blobs from a separate
origin or with a strict sandboxed CSP (`default-src 'none'`), and resize
images or video at the AppView or CDN rather than expecting the PDS to
transform media.

Check the client against real records before trusting it:
`atagent ls <who> <record type> --limit 3` and `atagent get <at-uri>`.

See [AT Protocol OAuth](https://atproto.com/specs/oauth) and
[Blobs](https://atproto.com/specs/blob).
