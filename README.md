# atproto-agent-skills

A command-line tool and a set of skills for an AI agent that acts on atproto
(the AT Protocol) for a person, and can build apps there.

On atproto, an app's data is records in people's own repositories, described
by public schemas. An agent that knows the protocol can work with any app's
data: who an account is, how to sign in with the least permission, how to read
and write records safely, how to keep something private or share it with named
people, how to find the apps and record types that already exist, and how to
keep a local copy it can query.

This repo is that knowledge in two parts:

- **`atagent`**, a command-line tool that does the protocol work. It checks
  every write against its schema, logs it so it can be undone, and enforces
  the rules that must not be skipped.
- **Skills**, short documents that tell an agent when to use `atagent`, and
  the judgement calls the tool cannot make for it.

## Quick start for people

You need Node 22.13 or newer. There is no build step.

```bash
cd cli && npm ci --ignore-scripts
```

```bash
node bin/atagent.mjs whois atproto.com
```

```bash
node bin/atagent.mjs find "books I have read"
```

To type `atagent` instead of the path, run `npm link` in `cli/`. To load the
skills in Claude Code, add this folder as a plugin marketplace and install
the plugin. The plugin's `bin/` folder is meant to put `atagent` on the path
of Claude Code's shell; that has not been tried yet, so if the command is not
found, run it by path:

```bash
claude plugin marketplace add /path/to/atproto-agent-skills
```

```bash
claude plugin install atproto-agent-skills@atproto-agent-skills
```

Any agent that reads `SKILL.md` files can use the `skills/` folder directly.
[Getting started](docs/getting-started.md) goes on from here: signing in, a
first write and undo, a first private Space, and a local database.

## Quick start for agents

Point your agent at [AGENTS.md](AGENTS.md). It tells the agent to run these
first, then to read [skills/atproto-start/SKILL.md](skills/atproto-start/SKILL.md):

```bash
atagent --version
```

```bash
atagent help
```

```bash
atagent help limits
```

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

## Wiki

The [wiki home](docs/README.md) has one line per page.

- **Start here**: [Getting started](docs/getting-started.md) ·
  [For agents](docs/for-agents.md) ·
  [Install for your agent host](docs/install.md) (coming) ·
  [MCP server mode](docs/mcp.md) (coming)
- **Concepts**: [atproto basics](docs/concepts/atproto-basics.md) ·
  [Sign-in and permissions](docs/concepts/sign-in-and-permissions.md) ·
  [Public records](docs/concepts/public-records.md) ·
  [Private data (Spaces)](docs/concepts/private-data.md) ·
  [Identity and agents](docs/concepts/identity-and-agents.md) ·
  [Finding apps](docs/concepts/finding-apps.md) ·
  [Local data](docs/concepts/local-data.md)
- **Coming in this release**: [Reading Bluesky](docs/concepts/bluesky.md) ·
  [Watching for changes](docs/concepts/watching.md) ·
  [Labels and moderation](docs/concepts/labels-and-moderation.md) ·
  [Memory](docs/concepts/memory.md) · [Groups](docs/concepts/groups.md) ·
  [Messaging](docs/concepts/messaging.md) ·
  [Writing a schema](docs/concepts/schema-authoring.md) ·
  [Designing an app](docs/concepts/app-design.md) ·
  [Export](docs/concepts/export.md)
- **Guides**: [Look up an account](docs/guides/look-up-an-account.md) ·
  [Find an app](docs/guides/find-an-app.md) ·
  [Write and undo a record](docs/guides/write-and-undo-a-record.md) ·
  [Attach a file](docs/guides/attach-a-file.md) ·
  [Share a list in a Space](docs/guides/share-a-list-in-a-space.md) ·
  [Mirror and query records](docs/guides/mirror-and-query-records.md) ·
  [Call an app's API](docs/guides/call-an-app-api.md) ·
  [Link an agent to its owner](docs/guides/link-an-agent-to-its-owner.md)
- **Reference**: [Commands](docs/reference/commands.md) ·
  [Errors](docs/reference/errors.md) · [Limits](docs/reference/limits.md) ·
  [Skills](docs/reference/skills.md) ·
  [Configuration](docs/reference/configuration.md)
- **Safety**: [What the tool guarantees](docs/safety.md)
- **Development**: [Testing](docs/development/testing.md) ·
  [Contributing](docs/development/contributing.md) ·
  [Design decisions](docs/development/design-decisions.md) ·
  [Coverage](docs/development/coverage.md) ·
  [The audit](docs/development/audit.md) ·
  [How the skills were tried](docs/development/trials.md) ·
  [Roadmap](docs/development/roadmap.md) ·
  [Open decisions](docs/development/open-decisions.md)

## Status

Version 0.1.0, run from this repo. Unit-tested, checked by hand on a local test network and read-only on the live network; sign-in and writes have not yet run against a production server ([Testing](docs/development/testing.md), [Coverage](docs/development/coverage.md)).

## Licence

MIT OR Apache-2.0, at your option.
