[Wiki](../README.md) › Development › Testing

# Testing

How `atagent` and the skills are tested, how to run each kind of test, and
what has and has not been run. There are four layers: unit tests, a local
test network, live checks with explicit approval, and trials with agents.

## Unit tests

The unit tests live in `cli/test/`. They use Node's own test runner and make
no network calls: a stand-in network answers DNS and HTTP requests
(`cli/test/helpers.mjs`), and a stand-in Space host built from the server
half of the official library checks the tool's requests the way a real
server does (`cli/test/spacehost.mjs`). Run them from the repo root:

```bash
cd cli && npm ci --ignore-scripts && npm test
```

Use Node 24 or newer. CI runs on Node 24 and 26. After source changes
run `npm run docs` and `npm run build` from `cli/` before the final test.

Three groups of tests guard the help, the docs, and code modularity, so they
cannot drift from the code:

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
- **Modularity** (`cli/test/modularity.test.mjs`). Every hand-authored script,
  module and test in the repo is at most 300 lines, and every module in
  `cli/src/` opens with a header comment and includes JSDoc on its exports.

Every fix is written test-first: a failing test before the code. See
[Contributing](contributing.md).

## Zed extension

Run from the checkout with Rust installed via rustup and Node 24 or newer.

```bash
cd zed
rustup target add wasm32-wasip2
cargo test --locked
cargo build --locked --release --target wasm32-wasip2
```

The native test resolves the executable relative to the extension work
directory as Zed does. It checks the MCP tour, the tool list and replacement
of stale files. CI also builds the WebAssembly module. For an editor check,
follow the [Zed installation steps](../install.md#zed) in a trusted project.
Confirm that the server stays connected for at least a minute and that
`atagent_help` appears in the server's tool list. A copy of the bundle in
the work directory alone does not establish that Zed launched it.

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

The local network covers token refresh, files, owner endorsement and
two-server Spaces. See [host checks](../install-notes.md) for plugin
verification. Cross-server Spaces, managed policies, group membership
changes, reports, direct message sends, schema publication and token
rotation still lack production verification in this release check.

## Production check

On 2026-12-17 the 0.2.0 bundle passed this manual check against a dedicated
account on a production PDS. No credentials, timeline contents or account
identifiers are needed in release evidence.

1. Verify the chosen handle in both directions and check account activity.
   Use an empty, private `ATAGENT_HOME` outside the repository.
2. Get permission for one temporary public post and its deletion. Copies can
   outlive deletion. Request only create and delete for `app.bsky.feed.post`
   and `app.bsky.feed.getTimeline` on the Bluesky app view. The operator
   approves browser OAuth. Check the resulting DID and grant with `status`.
3. Fetch one item with `bsky timeline --limit 1 --as <account>`. This
   exercised the signed-in app API through the PDS. Discard the body.
4. Validate the agreed content and a current timestamp with `create --dry-run`.
   Create once, require `validated` and `verified`, then compare the URI,
   CID and value returned by an independent `get`.
5. Undo that create using its log ID and the same account. Check the verified
   deletion and require `RecordNotFound` from a fresh read. On an ambiguous
   response reconcile the original URI before any further mutation.
6. Sign out, check that revocation succeeded and verify the test state has
   no signed-in accounts.

The test used the dedicated timeline command. The raw `call query` path
has separate unit coverage.

---

Next: [Contributing](contributing.md)
See also: [checks/README.md](../../checks/README.md), [How the skills were tried](trials.md), [Coverage](coverage.md)
