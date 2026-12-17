[Wiki](README.md) › Start here › Getting started

# Getting started

This page installs `atagent` and walks you through a first look-up, a
sign-in, a public write and its undo, a private Space and a local database.
Each step says what you will see.

New to atproto? [atproto basics](concepts/atproto-basics.md) explains
handles, DIDs, records, collections and Lexicons in one page.

## What you need

- Node 22.13 or newer. The tool has been run on Node 24 and 26.
- This repository. The tool has five dependencies, all `@atproto`
  packages, and no build step.
- For the steps from "Sign in" on: an atproto account (a Bluesky account is
  one) and a browser where you can sign in to it.

## Install

From the repository root:

```bash
cd cli && npm ci --ignore-scripts
```

`npm install --ignore-scripts` works too. Then, from the repository root,
run the tool by its path:

```bash
node cli/bin/atagent.mjs help
```

Or make `atagent` a bare command on your PATH, again from the root:

```bash
cd cli && npm link
```

The rest of this wiki writes `atagent`. If you did not link it, write
`node cli/bin/atagent.mjs` in its place. Check that it runs:

```bash
atagent --version
```

It prints `0.1.0`.

### As a Claude Code plugin

Add this folder as a plugin marketplace, then install the plugin from it:

```bash
claude plugin marketplace add /path/to/atproto-agent-skills
```

```bash
claude plugin install atproto-agent-skills@atproto-agent-skills
```

This loads the eight skills. Claude Code puts an enabled plugin's `bin/`
folder on the path of its shell, so `atagent` should work there as a bare
command. That has not been tried yet in an installed plugin: if `atagent` is
not found, run it by path.

A plugin install copies files and runs nothing, so the first run may answer
with one JSON line on stderr: `"error": "NotInstalled"`, and a `hint` that
reads `Run once: npm install --ignore-scripts --prefix "<the plugin's cli folder>"`.
Run that one command, once.

### Other agent hosts

See [Install](install.md), which is being written for this release. Any
agent that reads `SKILL.md` files can use the `skills/` folder directly.

## 1. Look something up

Reading public data needs no sign-in.

```bash
atagent whois atproto.com
```

You see JSON with `did` (the account's permanent id: keep this, not the
handle), `handle`, `handleVerified` (true only if the handle's domain points
back at the DID), `pds` (the server that holds the account's data), `active`
and `services`.

```bash
atagent ls atproto.com site.standard.document --limit 3
```

The three newest records in that collection (a collection is one record
type in an account's repository): `{ records: [{ uri, cid, value }], cursor }`.
`uri` is the record's `at://` address and `value` is the record itself.

```bash
atagent lex buzz.bookhive.book
```

The published schema (Lexicon) for BookHive's book record:
`{ nsid, publisher, uri, cid, schema }`. The fields are under
`schema.defs.main.record`, and `required` lists the ones a record must have.

## 2. Look before you invent

Before saving to a new record type or building an app, see what exists:

```bash
atagent find "books I have read"
```

You see `recordTypes` (each re-read from its publisher, with how many
accounts use it, most-used first), `apps` (directory listings, described by
their makers and not checked), `unconfirmed` and `unavailable`. The words go
to two public directories, so leave names and private details out of them.

```bash
atagent app buzz.bookhive.book
```

What BookHive publishes about itself: `publisher` (checked through DNS),
`profile`, `records`, `spaces`, `queries`, `procedures` and
`permissionSets`.

```bash
atagent uses buzz.bookhive.book
```

`{ collection, accounts, more, sample }`: how many accounts hold a book
record, as a relay sees it, and up to five of their DIDs.

## 3. Sign in

Signing in opens the account's own server in your browser. You approve
there; no password or token passes through the tool or an agent. Ask for
only what the job needs, here permission to create book records:

```bash
atagent login alice.example.com --create buzz.bookhive.book
```

On stderr you see `Ask the person to approve the sign-in in their browser:`,
the approval address, and `Waiting for approval...`. A browser tab opens on
that address and lists what is asked for. Approve, and the command prints the
account and the permission (scope) it was granted. It waits 5 minutes unless
you pass `--timeout`. To approve on another device, add `--no-open` and open
the printed address there.

```bash
atagent status
```

Each signed-in account with `name`, `handle`, `did`, `scope`, `usable` and
`tokenExpiresAt`. A sign-in lasts about two weeks; then you approve again.

## 4. A first write, and its undo

Records in a repository are public: anyone can read them, and copies can
outlive a delete. Every public write needs `--public`, which says you know.

Write `book.json` with the fields that `atagent lex buzz.bookhive.book`
lists under `required`. One is `hiveId`, BookHive's id for the book: get it
from BookHive's own catalogue ([Find an app](guides/find-an-app.md) shows
how), never make it up. Set any timestamp, such as `createdAt`, from the
clock:

```bash
date -u +%Y-%m-%dT%H:%M:%SZ
```

```bash
atagent create buzz.bookhive.book book.json --public
```

stderr says `acting as alice.example.com (did:plc:…)`. stdout has
`{ uri, cid, as, verified, validated, logId }`. `verified: true` means the
record was read back and matches. Keep the `logId`. Without `--public` the
write fails with `PublicNotAcknowledged` and nothing is sent.

```bash
atagent log --since 7d
```

Every write this tool made on this machine in the last seven days, oldest
first, each with `id`, `at`, `op`, `as`, `uri`, `cid` and `prev` (the value
before).

Undoing a create deletes the record, so it needs delete permission. For this
exercise, ask for it as well. Signing in again keeps what was granted
(`--write` asks for create, update and delete together):

```bash
atagent login alice.example.com --delete buzz.bookhive.book
```

```bash
atagent undo <logId> --public --dry-run
```

This prints `wouldUndo` and changes nothing. Run it again without
`--dry-run` and the result has `undid`. If the record changed after your
write, undo refuses with `ChangedSince`.

## 5. A first Space

A Space holds records that only its owner, or the members the owner lists,
can read. It is access control, not encryption: the servers that hold it can
read it. Its address is `at:space/<owner DID>/<type>/<key>`.

The examples use `com.example.lists.list`, a list Space holding
`com.example.lists.item` records. That type is published on the local test
network ([checks/README.md](../checks/README.md)). On the real network use a
Space type an app publishes: `atagent app` lists them under `spaces`.

Sign in for one new Space, with the key (short name) it will have:

```bash
atagent login alice.example.com --space com.example.lists.list --key groceries --manage create --manage update --write com.example.lists.item --read
```

The approval page names the type of Space and its owner, not the key. Then
make the Space with a member list:

```bash
atagent space create com.example.lists.list --key groceries --members
```

You see `{ space, kind, as, whoCanRead, logId }` with `kind: "members"`.
`space` is the address, here written
`at:space/did:plc:alice/com.example.lists.list/groceries`; use the real one
from the result. Add an item, with the time from the clock:

```bash
echo "{\"text\":\"eggs\",\"createdAt\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"}" > item.json
```

```bash
atagent create com.example.lists.item item.json --space at:space/did:plc:alice/com.example.lists.list/groceries
```

The same result as a public write, plus `space`. Now let Bob read and add
items (without `--can-write` he could only read):

```bash
atagent space add at:space/did:plc:alice/com.example.lists.list/groceries bob.example.com --can-write
```

Bob is not told. Give him the address; his own agent needs its own sign-in
for that Space.

```bash
atagent ls at:space/did:plc:alice/com.example.lists.list/groceries
```

`{ space, writers, records }`, each record with `uri`, `author`,
`collection`, `rkey`, `cid` and `value`. Each member's records come from that
member's own server and are checked against their key. If some could not be,
`incomplete` says whose.

## 6. A first local database

A small SQLite database per app lets you list and search records without
asking servers every time. No sign-in is needed.

```bash
atagent db create reading
```

```bash
atagent db sync reading alice.example.com buzz.bookhive.book
```

You see `records`, `added`, `changed`, `unchanged`, `removed` and
`syncedAt`.

```bash
atagent db query reading "SELECT value ->> '$.title' AS title FROM records"
```

The rows, as JSON. `value` is each record as JSON, and `->>` reaches into it.

## Where to go next

- Concepts: [Sign-in and permissions](concepts/sign-in-and-permissions.md),
  [Public records](concepts/public-records.md),
  [Private data (Spaces)](concepts/private-data.md),
  [Local data](concepts/local-data.md).
- Guides: [Look up an account](guides/look-up-an-account.md),
  [Write and undo a record](guides/write-and-undo-a-record.md),
  [Share a list in a Space](guides/share-a-list-in-a-space.md),
  [Mirror and query records](guides/mirror-and-query-records.md).
- Reference: [Commands](reference/commands.md),
  [Errors](reference/errors.md), [Limits](reference/limits.md),
  [Configuration](reference/configuration.md).
- If you are an agent: [For agents](for-agents.md).

The [wiki home](README.md) lists every page.

---

Next: [For agents](for-agents.md)
See also: [atproto basics](concepts/atproto-basics.md), [Commands](reference/commands.md), [Safety](safety.md)
