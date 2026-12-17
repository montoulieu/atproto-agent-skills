[Wiki](../README.md) › Development › Design decisions

# Design decisions

Why `atagent` and the skills are shaped the way they are, for whoever changes
them next. What is built and what is not is in [Coverage](coverage.md).

Written 2026-12-16, audited and extended 2026-12-17. If a term here is new
(DID, repository, record, Lexicon, NSID), see
[atproto basics](../concepts/atproto-basics.md).

## Who it is for

An agent that lives on atproto and can build apps there. It has an identity,
acts for a person, reads and writes that person's data, and when asked to
build something, builds on the same data.

The unit is the agent. It learns the protocol once and then works with any
app's data, because on atproto an app's data is records in people's own
repositories, described by public schemas (Lexicons).

## Principles

- **An agent has its own identity.** It is an account on the network, and
  anyone can ask whose agent it is. (Today it writes by signing in as the
  person; whose name it should write under is
  [open decision 14](open-decisions.md).)
- **The agent-to-owner link is public and two-sided.** The agent names its
  owner, and the owner names the agent. One half alone is `unconfirmed`.
- **Sign-in grants are stored owner-only.** They stay on the machine, in a
  file only its owner can read, outside any project.
- **Look for what exists before building.** An app, a record type, or
  people already using one, before anything new.
- **A skill is advice, so what must not go wrong is enforced by the tool.**
  New rules go in the tool first. A skill holds only the judgement the tool
  cannot make.

## The shape: one tool and the skills that teach it

```
cli/      atagent, a command-line tool. It does the protocol work.
bin/      a one-line wrapper, so the plugin puts atagent on the path.
skills/   short documents that tell an agent when to use atagent and how.
checks/   a throwaway local network for trying both end to end.
docs/     this wiki.
```

A skill is advice, and an agent under pressure skips advice. So everything
that must not go wrong is enforced by the tool, and the skills only have to
explain it:

| Rule | How the tool enforces it |
| --- | --- |
| A write says where it goes, and public needs the person's agreement | every write needs `--public` or `--space`; with neither, nothing is sent |
| Use the least permission | `atagent scope` builds the narrowest request; a write the grant does not cover fails before any network call |
| Records must fit their schema | every record is checked against its published Lexicon first; "could not check" is a failure, not a pass |
| Say who is acting | every signed-in command prints `acting as …` first |
| Never write twice by accident | the record key is chosen before sending, so a dropped connection can be looked up instead of retried blind |
| Be able to answer "what did you write?" | every write is logged locally with the previous value; `atagent undo` reverses one, and refuses if the record changed since |
| Marks in text must sit on the right words | a mention, link or tag whose byte range covers something else is refused; a schema cannot see this |
| Reuse before inventing | `atagent find`, `app` and `uses` answer "does this exist, who publishes it, does anyone use it" from the network itself |
| Raw calls are the exception | `atagent call procedure` needs `--confirm` and is logged with what was sent. It refuses to write records, change a Space, change the account or fetch a credential, whatever the spelling |
| What is read from a Space is what its author wrote | each member's records come from that member's own server and are checked against their key; a listing that is not complete names who is missing |
| Know whether a private write will be seen | a write into someone else's Space reports `seenByOthers`: yes, no, or could not check |
| Taking access away is deliberate | removing a member, turning sharing off or deleting a Space needs `--confirm`; every change to a Space is logged, and `undo` names the reversing command instead of guessing one |
| Giving access is narrow | a new member can read and nothing more unless `--can-write`; opening a Space to anyone needs `--public`, and so does every write into an open Space |
| Ask for little | a permission string is checked before it is sent: a wide one needs `--broad`, and one over the account itself is refused |
| No secret in the conversation | the calls that answer with a token are refused, as queries too |
| A loop stops | one record a command; after 100 changes in ten minutes nothing more is sent without `--bulk` |
| Time is read, not guessed | a `createdAt` more than ten minutes from the clock is refused, and the error prints the time to use |
| What is fetched is public | Public HTTPS checks with one checked storage redirect for blobs |
| An attempt is never lost | a write whose answer did not come back is logged as unknown; `undo` will not touch it |
| Which account acts is the person's choice | with several signed in, nothing runs without `--as`, and the refusal says to ask, not to pick |
| A misspelt field does not pass unnoticed | fields the schema does not define are named in the result of a check or a write |

### Output

Output is JSON on stdout. Notices and errors go to stderr. An error is one
JSON line with a stable `error` code, a `message` and usually a `hint` that
says what to do next. `atagent help <command>` is the full reference for each
command, including what to do about every error, so the skills stay short and
cannot drift from the tool. The same help is in
[Commands](../reference/commands.md) and [Errors](../reference/errors.md).

## State: SQLite

Node ships SQLite, so this costs no dependency.

- `atagent.db` holds the sign-in grants, the write log, watch cursors, and
  refresh locks. The folder is owner-only (0700) and the file is 0600,
  re-locked on every open. It lives in the user's state folder
  (`$ATAGENT_HOME`, else `$XDG_STATE_HOME/atagent`, else
  `~/.local/state/atagent`), never in a project.
- `memory.db` holds local agent memory ([Memory](../concepts/memory.md)).
- `apps/<name>.db` is one small database per app. See below.

Refresh tokens are single-use, so two `atagent` processes refreshing the same
sign-in at once would lose it. Refreshes run under a lock kept in
`atagent.db`. This was checked by forcing two refreshes at the same moment
against a real server.

More on both files: [Local data](../concepts/local-data.md).

## A database per app

On atproto, an app that wants to list, search or join records needs its own
copy of them, because the originals are spread across many servers. A hosted
app runs an indexing service for that. An agent can do the same job locally.

`atagent db create <app>` makes a database with three tables the tool
maintains:

| Table | Holds |
| --- | --- |
| `records` | one row per mirrored record: `uri, did, collection, rkey, cid, value` (JSON), `synced_at` |
| `mirrors` | which account and collection pairs are mirrored, and when each was last refreshed: `did, collection, handle, pds, records, synced_at` |
| `cache` | `key`, `value` (JSON), `expires_at` |

`atagent db sync <app> <who> <collection>` mirrors one collection;
`atagent db sync <app>` refreshes everything already mirrored. A sync fetches
everything first and applies it in one transaction, so a failure leaves the
old copy intact. Records deleted upstream are removed.

Anything else in the file is the app's own:

- `atagent db exec` for its own tables.
- `atagent db query` for read-only SQL. It cannot write, and cannot attach
  another database file, so it cannot reach the sign-in grants or another
  app's data.
- `atagent db cache` for a cache with expiry.
- `atagent db path` gives the file to an app that wants to open it directly.

Limits, on purpose:

- A sync re-lists the whole collection, so this is for collections in the
  thousands, not millions.
- Always-on ingestion across many accounts needs a dedicated streaming
  indexer (see `atproto-app-index` and [Designing an app](../concepts/app-design.md));
  for bounded updates, `atagent watch --into <app>` applies public changes
  to a local mirror.
- The mirror is a copy. Before acting on something where freshness matters,
  read the record again.

## Existing apps

On atproto an app describes itself on the network. Its record types, the
calls it answers and the permission bundles it defines are schema records in
the publisher's repository, and DNS says which account that is. So an agent
can learn an app without the app's help and without trusting a directory.

- `atagent app <type|namespace|domain>` reads those schema records and
  groups them: record types, space types, queries, procedures, permission
  sets, and the app's profile if it published one. A schema is listed only
  if its own DNS authority names the same publisher. The rest go under
  `unverified`.
- `atagent uses <record type>` asks a relay (a service that follows many
  servers) how many accounts hold one. A clean schema that nobody writes is
  not an app.
- `atagent find <words>` asks two directories: a schema search by meaning
  (Lexicon Garden) and a list of apps built for agents (agentapps.at). From
  the search it keeps only the names. Each name is re-read from its
  publisher, counted, and sorted by use.

The sorting matters. The search ranks by wording: for "books I have read",
the record type that more than 500 accounts use came back ninth, behind
types with two to seventeen accounts. Sorted by use it is first.

Limits, on purpose:

- The search words leave the machine, to both directories. The help says so
  and tells the agent to keep names and private details out of them.
- The protocol does not say where an app's API lives. The agent gives
  `atagent call query` a `--host`: the domain the namespace reverses to,
  then the profile's website.
- A record type kept in a private Space is shown as such, and nothing public
  can count its use. `atagent app` lists an app's space types; using one is
  the job of `atagent space` and the ordinary record commands (see
  [Private data](../concepts/private-data.md)).
- An id from an app's catalogue comes from the app's search query when it
  has one. When it has none, the catalogue is records in one account, which
  `atagent db sync` can mirror up to 20,000 records. Past that the sync
  refuses (`CollectionTooLarge`, mirroring nothing), because the alternative
  was a command that ran for minutes with no output. `--max N` changes the
  limit.

More: [Finding apps](../concepts/finding-apps.md).

## Sign-in

OAuth as atproto profiles it: PAR (the sign-in request is sent to the server
first), PKCE (a one-time proof that the same program finishes the sign-in)
and DPoP (tokens bound to a key the tool holds). The tool is a "localhost"
public client: the person approves in a browser on their own server's page,
and the browser returns to a listener on 127.0.0.1. No password or token ever
passes through the conversation.

- Permissions are asked per collection and per action
  (`repo:buzz.bookhive.book?action=create`).
- A new sign-in replaces the old grant. So `atagent login` asks again for
  what the account already granted, plus the new request; asking for one
  more thing never silently drops the rest. `--only` asks for exactly the
  request.
- Servers are advised to cap a public client's session at about two weeks,
  so the person re-approves from time to time. A hosted client with its own
  key would get longer sessions; that is future work, not needed to start
  ([open decision 2](open-decisions.md)).
- An app can publish permission sets (`include:<nsid>`), bundles that the
  person's server expands at sign-in. `atagent app` shows them.
  The CLI recognizes supported RPC grants from `include:` sets. Prefer
  requesting a single method for a single job.
- An agent that has no machine of its own (a chat agent in a browser tab)
  cannot hold a grant. It needs a tool that runs on a server, such as an
  MCP server.

More: [Sign-in and permissions](../concepts/sign-in-and-permissions.md).

## Private data: Spaces

Spaces went to beta on atproto on 2026-12-01 (proposal 0016). A Space is
named by its owner, a type and a key: `at:space/<owner DID>/<type>/<key>`.
Each member keeps their own records for it on their own server, and the
owner's server says who may read. It is access control, not encryption.

What the tool does, and why:

- **Records use the ordinary verbs.** `create … --space`, and `ls`, `get`,
  `put`, `delete` and `undo` with a Space address. An agent that knows
  public records already knows most of it. A small `atagent space` group
  covers the Space itself: `ls`, `show`, `create`, `add`, `remove`,
  `policy`, `delete`.
- **Reading other members is verified.** The tool gets a credential from the
  owner's server, fetches each writer's records from that writer's server,
  and checks them against the writer's key. A member it could not fetch or
  verify is listed under `incomplete`, never dropped silently.
- **A write into someone else's Space is not proof of membership.** A server
  stores it even for an account the owner never added; the others simply
  never see it. So the result carries `seenByOthers`, and a member who has
  been removed is refused before anything is sent.
- **Sign-in is per Space or per type.** `--space <address>` for a Space that
  exists; `--space <type> --key <key> --manage create` for one new Space;
  the type alone for every Space of that type the person owns. The approval
  page shows the type's title and the owner, never the key, so the agent has
  to say which Space a request is for. A server lists Spaces only for a
  grant that covers every key, so `space ls` asks grant by grant and marks a
  Space it knows only from the sign-in with `from: "sign-in"`.
- **A shared Space shows its members to its members.** `--members` publishes
  the policy and the member list inside the Space, so a member's agent can
  answer "who else can see this?". `--hide-members` turns that off.
- **Changes to a Space are logged, not undone.** They change who can read
  what, and the right reversal depends on what the person wants. `undo`
  refuses and names the command. A record written in a Space is undone like
  any other record.

What the local network showed that the documents did not spell out:

- Removing a member stops their records counting in the Space at once. Their
  records stay on their own server. If they are added back, or the Space is
  deleted and made again with the same key, their earlier records count
  again as soon as they next write.
- Turning a shared Space personal drops its member list.
- A sign-in that names one key can make that Space, and only that one.

Built on `@atproto/space` 0.1.1, against PDS 0.7.1. A Space anyone may read
was added after the audit: opening one and creating or replacing records in it require
`--public`. Not built: Spaces whose members an app manages (`space show`
reports one, `space create` does not make one), files in a Space, mirroring a
Space with `atagent db sync`. Group membership has a [separate command](../concepts/groups.md).

More: [Private data (Spaces)](../concepts/private-data.md).

## Agent identity

The agent-to-owner link follows the ident.link draft: the agent's DID
document names its owner, and the owner publishes a `link.ident.endorsement`
record naming the agent. Both halves are needed; one alone is `unconfirmed`,
and an unreachable server is `unknown`, never a "no". The link says who an
agent belongs to. It does not grant the agent anything.

More: [Identity and agents](../concepts/identity-and-agents.md).

## Specifications followed

- The atproto OAuth profile (PAR, PKCE, DPoP), followed as a "localhost"
  public client.
- The atproto Lexicon specification: the schemas every record is checked
  against, and the schema records `atagent app` reads.
- The atproto permission specification: the permission strings a sign-in
  asks for, such as `repo:buzz.bookhive.book?action=create`, and permission
  sets (`include:`).
- The Spaces proposal (0016): private and shared data, in beta since
  2026-12-01.
- The ident.link draft: the two-sided link between an agent and its owner.

---

Next: [Coverage](coverage.md)
See also: [Safety](../safety.md), [The audit](audit.md), [Open decisions](open-decisions.md)
