# atproto-agent-skills

Skills for an agent that lives on atproto and can build apps there.

On atproto, an app's data is records in people's own repositories, described
by public schemas. So an agent does not need a separate integration for every
app. It needs to know the protocol once: who an account is, how to sign in
with the least permission, how to read and write records safely, how to keep
something private or share it with named people, how to find the apps and
record types that already exist, and how to keep a local copy it can query.

This repo is that knowledge in two parts:

- **`atagent`**, a command-line tool that does the protocol work and enforces the
  rules that must not be skipped.
- **Skills**, short documents that tell an agent when to use `atagent` and how.

## Skills

| Skill | Use it for |
| --- | --- |
| [atproto-start](skills/atproto-start/SKILL.md) | the rules for acting on atproto, setting up `atagent`, and which skill to read next |
| [atproto-session](skills/atproto-session/SKILL.md) | signing in with the least permission, checking who is signed in, signing out |
| [atproto-identity](skills/atproto-identity/SKILL.md) | who an account is, whether it is an agent and whose, linking an agent to its owner |
| [atproto-lookup](skills/atproto-lookup/SKILL.md) | reading public data: accounts, collections, records, schemas |
| [atproto-apps](skills/atproto-apps/SKILL.md) | finding an existing app or record type before making one, and getting ids from an app's catalogue |
| [atproto-records](skills/atproto-records/SKILL.md) | writing, changing, deleting and undoing public records |
| [atproto-spaces](skills/atproto-spaces/SKILL.md) | private data: a Space only the person can read, or one shared with named people |
| [atproto-app-data](skills/atproto-app-data/SKILL.md) | a local SQLite database per app: mirror records, query them, keep the app's own tables, cache |

More are planned: the rest of private data (groups, memory, watching for
changes), reading the Bluesky app, and building apps. The list and the order
are in [docs/design.md](docs/design.md).

## Install

The tool is written for Node 22.13 or newer and has been run on Node 24
and 26. It has five dependencies, all `@atproto` packages, and no build
step.

```bash
cd cli && npm install --ignore-scripts
```

To load the skills in Claude Code, add this folder as a plugin marketplace and
install the plugin from it:

```bash
claude plugin marketplace add /path/to/atproto-agent-skills
```

```bash
claude plugin install atproto-agent-skills@atproto-agent-skills
```

Claude Code puts an enabled plugin's `bin/` folder on the path of its shell,
so `atagent` should then work there as a bare command. If the plugin's copy
has no dependencies yet, the first run prints the one install command to use.

Anywhere else, call the tool by path (`node cli/bin/atagent.mjs help`) or put
`atagent` on your PATH:

```bash
cd cli && npm link
```

Any agent that reads `SKILL.md` files can use the `skills/` folder directly.

## The tool in one minute

```bash
atagent whois atproto.com
```

```bash
atagent ls atproto.com site.standard.document --limit 3
```

```bash
atagent lex buzz.bookhive.book
```

Before saving to a new record type or building an app, see what exists:

```bash
atagent find "books I have read"
```

```bash
atagent app buzz.bookhive.book
```

```bash
atagent uses buzz.bookhive.book
```

Signing in opens the person's browser. Ask only for what the job needs:

```bash
atagent login alice.example.com --create buzz.bookhive.book
```

A write is checked against its schema, sent, read back and logged. It needs
`--public`, which means the person knows the record is public:

```bash
atagent create buzz.bookhive.book book.json --public
```

```bash
atagent log --since 7d
```

Private data lives in a Space: a container only its owner, or the members
the owner lists, can read. The person approves one Space, or one type:

```bash
atagent login alice.example.com --space com.example.lists.list --key groceries --manage create --manage update --write com.example.lists.item --read
```

```bash
atagent space create com.example.lists.list --key groceries --members
```

```bash
atagent create com.example.lists.item item.json --space at:space/did:plc:alice/com.example.lists.list/groceries
```

A new member can read. Add `--can-write` if they should add things too:

```bash
atagent space add at:space/did:plc:alice/com.example.lists.list/groceries bob.example.com --can-write
```

```bash
atagent ls at:space/did:plc:alice/com.example.lists.list/groceries
```

A database per app, for listing and searching:

```bash
atagent db create reading
```

```bash
atagent db sync reading alice.example.com buzz.bookhive.book
```

```bash
atagent db query reading "SELECT value ->> '$.title' AS title FROM records"
```

A file (an image for a post, an avatar) is uploaded first, then put in a
record:

```bash
atagent login alice.example.com --blob "image/*"
```

```bash
atagent blob upload cover.png
```

An app's own API is called as the person, through their server, with a
permission for that one method:

```bash
atagent login alice.example.com --rpc app.bsky.feed.getTimeline --aud "did:web:api.bsky.app#bsky_appview"
```

```bash
atagent call query app.bsky.feed.getTimeline --proxy "did:web:api.bsky.app#bsky_appview" limit=3
```

`atagent help` lists everything, and `atagent help <command>` explains one
command in full. `atagent help errors` says what every error code means, and
`atagent help limits` says what the tool does not do and who does.

## What the tool guarantees

Writes

- Every write says where it goes: `--public` or `--space`. Nothing public is
  written without `--public`, and that includes a write into a Space that
  anyone may read.
- A write the sign-in does not cover fails before any network call, and the
  error says which permission to ask the person for.
- A record that does not fit its published schema is refused. A schema that
  cannot be found is a failure, not a pass, and a local schema file never
  overrides a published one.
- A record key that is not valid, or not the kind its schema asks for, is
  refused. So is a `createdAt` more than ten minutes from the clock, unless
  the record is marked as an import.
- A mention, link or tag that sits on the wrong words is refused. A schema
  cannot see that; the tool looks at what each range really covers.
- A field the schema does not define is named in the result, so a misspelt
  field name does not pass unnoticed.
- With several accounts signed in, nothing is done until one is named, and
  the refusal says that the choice is the person's.
- Every write is logged with the previous value. `atagent undo` reverses
  one, and refuses if the record changed in the meantime. An attempt whose
  answer never came back is logged as unknown, and is never undone blind.
- One record a command. After 100 changes in ten minutes the tool stops
  until the person says to go on.

Private data

- A record read from another member of a Space is fetched from that member's
  own server and checked against their key. Only accounts the Space counts
  as writers are read. A listing that could not be fetched or verified in
  full names who is missing.
- A write into someone else's Space reports whether the other members will
  see it. A server accepts such a write even from an account the owner never
  added.
- A new member can read and nothing more, unless told otherwise. Taking
  access away, opening a Space to anyone, or deleting one needs an explicit
  flag. Every change to a Space is logged.

Sign-in and secrets

- Sign-in grants live in an owner-only SQLite file outside any project.
  Passwords and tokens never pass through the conversation, and the tool
  refuses the calls that would print one.
- The tool asks for the narrowest permission. A wide one needs `--broad`,
  and a permission over the account itself (email, handle, keys) is never
  asked for.
- A raw call cannot write records, change a Space, change the account or
  fetch a credential. Any other raw change needs `--confirm` and is logged
  with what was sent.

What it reads

- Every record type that `atagent find` and `atagent app` print is re-read
  from its publisher, whose identity comes from DNS. A directory's own
  listings of apps are passed on as leads: self-described, not checked, and
  the help says so.
- It fetches only public https addresses and never follows a redirect, so a
  record or a profile cannot point it at a private machine.
- A rate limit says how long to wait. An account that was taken down or
  deactivated is reported as that, and `atagent db sync` drops its mirrored
  records.

## Status

Version 0.1.0, local only. What is built, what is refused on purpose, what
is planned and what is still to decide are listed area by area in
[docs/design.md](docs/design.md#coverage).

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
  to anyone and closing it, removing a member, deleting. The steps are in
  [checks/README.md](checks/README.md).
- The tool was reviewed by three independent readers: against the
  agent-app-kit, against the protocol, and as an attacker. What they found
  and what was done about it is in [docs/design.md](docs/design.md#the-audit).
- Each skill was tried by a fresh agent on a real task, first without the
  skills and then with only the skills to go on. After the audit, nine more
  agents were given harder cases: an instruction planted in a shared list,
  two accounts signed in with none named, a photo, a timeline. What that
  showed, and what it changed, is in [docs/design.md](docs/design.md).
- Not yet run against a production server: sign-in and writes.
- Not run at all, only unit-tested: a signed-in call to an app's own API
  (`--rpc`, `--proxy`). The local test network has no app server.
- Not yet tried: the plugin installed in Claude Code, where `bin/` is meant
  to make `atagent` a bare command.
- Spaces are in beta on atproto (since 2026-12-01). The Space commands were
  written against `@atproto/space` 0.1.1 and PDS 0.7.1, and have not run
  against a production server.
- Not tried: a Space whose members an app decides (managed). `atagent space
  show` reports one; `atagent space create` does not make one.
- Not supported yet: ATmosphere groups, a new type of Space or record,
  files inside a Space, mirroring a Space into a local database
  (`atagent db sync`), and watching for changes. `atagent help limits` is
  the list the tool itself gives an agent.
