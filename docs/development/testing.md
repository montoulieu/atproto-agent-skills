[Wiki](../README.md) › Development › Testing

# Testing

How `atagent` and the skills are tested, how to run each kind of test, and
what has and has not been run. There are four layers: unit tests, a local
test network, read-only checks on the live network, and trials with agents.

## Unit tests

The unit tests live in `cli/test/`. They use Node's own test runner and make
no network calls: a stand-in network answers DNS and HTTP requests
(`cli/test/helpers.mjs`), and a stand-in Space host built from the server
half of the official library checks the tool's requests the way a real
server does (`cli/test/spacehost.mjs`). Run them from the repo root:

```bash
cd cli && npm ci --ignore-scripts && npm test
```

They pass on Node 24 and Node 26. The tool needs Node 22.13 or newer; 22.13
was not available to try.

Two groups of tests guard the help and the docs, so they cannot drift from
the code:

- **Help** (`cli/test/help.test.mjs`). Every help line fits in 80 columns.
  Every error code the source raises is listed in `atagent help errors`, and
  that page lists no code the tool no longer raises. Some pages must keep
  sentences that the trials showed agents need, for example that a Space is
  not encryption, and how to read the clock for a `createdAt`.
- **Docs** (`cli/test/docs.test.mjs`). It fails when
  `docs/reference/commands.md`, `errors.md` or `limits.md` no longer match
  the help. The fix is to regenerate them:

  ```bash
  cd cli && npm run docs
  ```

  It also checks that every relative link in `README.md`, `AGENTS.md` and
  `docs/` points at a file that exists.

Every fix is written test-first: a failing test before the code. See
[Contributing](contributing.md).

## The local test network

The unit tests cannot cover a real sign-in, real writes, the agent-to-owner
link, or private data shared between two servers. For those, `checks/` runs a
throwaway atproto network on your own machine: an identity directory (where
DIDs are looked up) and two servers.

| Account | Server | What it is |
| --- | --- | --- |
| `alice.test` | first | a person |
| `scout.test` | first | an agent whose DID document names `alice.test` as its owner |
| `bob.test2` | second | another person, so sharing can be tried across servers |

The network also makes a schema publisher account and publishes every
schema in `checks/lexicons/` from it: a Space type, `com.example.lists.list`,
and the record type kept in it, `com.example.lists.item`. Both servers read
schemas from that account, because the test network has no DNS. Passwords
are in `checks/accounts.json` and are regenerated on every start.

Start it:

```bash
cd checks && npm install && npm run network
```

npm 12 blocks install scripts unless a package is listed under
`allowScripts` in `checks/package.json`. One is: `better-sqlite3`, which the
test server needs to build. If it did not build, run
`npm rebuild better-sqlite3`. The network prints what it made and keeps
running until Ctrl-C.

Use the tool against it through `checks/atagent-local`. That is `atagent`
pointed at this network, with its own state folder (`checks/.state`), so it
never touches a real sign-in. Every run prints this first:

```
note: test settings in use (...): this is not the real network.
```

That line means the tool's safety checks on addresses are relaxed for this
network. It never appears in ordinary use. Handles ending in `.test` cannot
be looked up through DNS, so use the DIDs the network printed.

### What the walkthrough covers

The steps, with the exact commands and what each should print, are in
[checks/README.md](../../checks/README.md).

| Steps | Part | Covers |
| --- | --- | --- |
| 1 to 10 | Sign-in and public records | a narrow sign-in; a write needs `--public`; a record that does not fit its schema is refused; a collection outside the grant is refused before any call; a good write is checked, read back and logged; undo needs the right permission; the agent-to-owner link needs both halves; asking for more keeps what was granted; a refused sign-in stores nothing; sign-out |
| 11 to 22 | Private data (Spaces), across two servers | sign-in for a type of Space; personal and shared Spaces; a private write checked like a public one; a member on the other server reads and writes; each member changes only their own records; a write by a non-member is flagged; removing a member; turning sharing off; deleting a Space; Space changes logged, not undone; a sign-in for one new Space; a returning member's records |
| 23 to 33 | The guards added by the [audit](audit.md) | a Space anyone may read needs `--public`; a read-only member; only writers are read; a guessed timestamp is refused; raw calls cannot go around the guards; a permission string is checked before it is sent; files; `whois` in full; no guess between accounts; a field the schema does not define; `--if-cid` and an undo dry run |

Steps 1 to 10 were run by hand on 2026-12-16, and steps 11 to 33 on
2026-12-17, with `@atproto/dev-env` 0.9.1 (PDS 0.7.1) and Node 26. They are
run by hand, not automated, because signing in needs a browser.

What the network cannot cover:

- It has no app server, so a signed-in call to an app's own API
  (`login --rpc … --aud …`, `call … --proxy …`) is not run here.
- The rate-limit hint and the stop after 100 changes in ten minutes are
  covered by unit tests only.

## Live read-only checks

Public reads, the per-app database, and `find`, `app` and `uses` were run
against the live network. The rich-text check (a mention, link or tag must
sit on the right words) was run over 888 real public posts that have
mentions, links or tags. It objected to none.

## Agent trials

Each skill was tried by a fresh agent on a real task, first without the
skills and then with only the skills to go on. After the audit, fresh agents
were given harder cases: an instruction planted in a shared list, two
accounts signed in with none named, a photo, a timeline. What they did, and
what it changed in the tool and the skills, is in
[How the skills were tried](trials.md).

## What has and has not been run

Version 0.1.0, local only.

- `cd cli && npm test` runs the unit tests with no network. They pass on
  Node 24 and Node 26. Node 22 was not available to try.
- Public reads, the per-app database and the existing-app commands (`find`,
  `app`, `uses`) were run against the live network.
- The rich-text check was run over 888 real public posts that have mentions,
  links or tags. It objected to none.
- Sign-in, writes, undo, token refresh, a file upload and download, and the
  agent-to-owner link were run by hand against a local test server. So were
  the Space commands, between two local servers: making and sharing a
  Space, a member on the other server reading and writing, opening a Space
  to anyone and closing it, removing a member, deleting.
- The tool was reviewed by three independent readers: for scope, against
  the protocol, and as an attacker (see [The audit](audit.md)).
- Each skill was tried by fresh agents, without and with the skills (see
  [How the skills were tried](trials.md)).
- Not yet run against a production server: sign-in and writes.
- Not run at all, only unit-tested: a signed-in call to an app's own API
  (`--rpc`, `--proxy`). The local test network has no app server.
- Not yet tried: the plugin installed in Claude Code, where `bin/` is meant
  to make `atagent` a bare command.
- Spaces are in beta on atproto (since 2026-12-01). The Space commands were
  written against `@atproto/space` 0.1.1 and PDS 0.7.1, and have not run
  against a production server.
- Not tried: a Space whose members an app decides (managed).
  `atagent space show` reports one; `atagent space create` does not make
  one.
- Not supported yet: ATmosphere groups, a new type of Space or record,
  files inside a Space, mirroring a Space into a local database
  (`atagent db sync`), and watching for changes. `atagent help limits` is
  the list the tool itself gives an agent ([Limits](../reference/limits.md)).

---

Next: [Contributing](contributing.md)
See also: [checks/README.md](../../checks/README.md), [How the skills were tried](trials.md), [Coverage](coverage.md)
