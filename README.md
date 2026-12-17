# atproto-agent-skills

Use **atagent 0.2.1** to work across AT Protocol apps. The CLI and its local
MCP server share sign-ins, permission checks and a write log. The 22 skills
cover everyday account tasks and building apps on the same data.

## Point an agent here

For a quick tour, share this prompt with an agent that can read the repo.

> Read https://github.com/montoulieu/atproto-agent-skills and follow
> ONBOARDING.md. Show me around and help me pick a first task.

You can also share [ONBOARDING.md](ONBOARDING.md) directly or ask an
installed plugin “What can I do with atproto?” The tour works in chat.
It needs no sign-in, saves no progress and stops when you say “skip.”

Already know what you want? Give your agent the task directly.

> Use https://github.com/montoulieu/atproto-agent-skills. Read AGENTS.md
> and follow atproto-start. Use the bundled CLI or the installed MCP tools.
> Look up atproto.com and tell me which server hosts it.

In a trusted checkout of `main`, agents that follow `.agents/skills` can
read the same 22 skills directly. No install is needed for that checkout.
For use in other projects, [install for your host](docs/install.md).
[Codex can install directly from GitHub](docs/install.md#codex).

**OpenCode 2** loads the plugin when you open a trusted checkout. For use
in other projects, [install the plugin from GitHub](docs/install.md#opencode).
**Zed** supports a [dev extension or direct MCP setup](docs/install.md#zed).
Agents need local execution or a connected MCP server to perform actions.

## Quick start for people

Use **Node 24 or newer**. From a clean checkout, run the bundled CLI.
The bundle includes its dependencies. Run `npm start` for the command list.

```bash
node cli/dist/atagent.mjs --version
node cli/dist/atagent.mjs whois atproto.com
node cli/dist/atagent.mjs skills list
```

These commands need no sign-in. To use the shorter command on macOS or
Linux, run `export PATH="$PWD/bin:$PATH"` from the repo root in this shell.

[Install the plugin for your host](docs/install.md) or
[configure MCP](docs/mcp.md). The [walkthrough](docs/getting-started.md)
covers sign-in, a first write and undo, a Space and a local database.

## Quick start for agents

Read [AGENTS.md](AGENTS.md) and [atproto-start](skills/atproto-start/SKILL.md).
Check `atagent help` and `atagent help limits`. Use `atagent_help` over MCP.
Public writes can outlive deletion. Ask for the narrowest grant and check
the acting account and audience before writing.

## Skills

| Skill | Use it for |
| --- | --- |
| [atproto-start](skills/atproto-start/SKILL.md) | the rules for acting on atproto, setting up `atagent`, and which skill to read next |
| [atproto-onboarding](skills/atproto-onboarding/SKILL.md) | an optional conversation to choose a first task |
| [atproto-session](skills/atproto-session/SKILL.md) | signing in with the least permission, checking who is signed in, signing out |
| [atproto-identity](skills/atproto-identity/SKILL.md) | who an account is, whether it is an agent and whose, linking an agent to its owner |
| [atproto-lookup](skills/atproto-lookup/SKILL.md) | reading public data: accounts, collections, records, schemas |
| [atproto-apps](skills/atproto-apps/SKILL.md) | finding an existing app or record type before making one, and getting ids from an app's catalogue |
| [atproto-records](skills/atproto-records/SKILL.md) | writing, changing, deleting and undoing public records |
| [atproto-spaces](skills/atproto-spaces/SKILL.md) | private data: a Space only the person can read, or one shared with named people |
| [atproto-app-data](skills/atproto-app-data/SKILL.md) | a local SQLite database per app: mirror records, query them, keep the app's own tables, cache |
| [atproto-bluesky](skills/atproto-bluesky/SKILL.md) | Read Bluesky profiles, feeds, threads, search and notifications |
| [atproto-moderation](skills/atproto-moderation/SKILL.md) | Inspect labels or report an account or record |
| [atproto-messaging](skills/atproto-messaging/SKILL.md) | Read or send Bluesky direct messages |
| [atproto-groups](skills/atproto-groups/SKILL.md) | Inspect groups and invitations, join or leave |
| [atproto-memory](skills/atproto-memory/SKILL.md) | Remember, find or forget facts on this machine |
| [atproto-watch](skills/atproto-watch/SKILL.md) | Follow public changes or poll a Space for a bounded interval |
| [atproto-portability](skills/atproto-portability/SKILL.md) | Back up a public repository or an accessible Space |
| [atproto-app-design](skills/atproto-app-design/SKILL.md) | Plan an app, choose record types and decide where data belongs |
| [atproto-lexicon-authoring](skills/atproto-lexicon-authoring/SKILL.md) | Create, check, compare and publish Lexicon schemas |
| [atproto-app-server](skills/atproto-app-server/SKILL.md) | Implement an OAuth backend, route authorization and safe writes |
| [atproto-app-index](skills/atproto-app-index/SKILL.md) | Build a durable index, handle missed events and reconcile deletes |
| [atproto-app-testing](skills/atproto-app-testing/SKILL.md) | Test an app’s retries, concurrency and cross-server privacy |
| [atproto-app-shipping](skills/atproto-app-shipping/SKILL.md) | Deploy an app, migrate data and prepare rollback |

## Wiki

The [wiki home](docs/README.md) has one line per page.

- **Start here**: [Optional tour](ONBOARDING.md) ·
  [Getting started](docs/getting-started.md) ·
  [For agents](docs/for-agents.md) ·
  [Install for your agent host](docs/install.md) ·
  [Host checks](docs/install-notes.md) ·
  [MCP server mode](docs/mcp.md)
- **Concepts**: [atproto basics](docs/concepts/atproto-basics.md) ·
  [Sign-in and permissions](docs/concepts/sign-in-and-permissions.md) ·
  [Public records](docs/concepts/public-records.md) ·
  [Private data (Spaces)](docs/concepts/private-data.md) ·
  [Identity and agents](docs/concepts/identity-and-agents.md) ·
  [Finding apps](docs/concepts/finding-apps.md) ·
  [Local data](docs/concepts/local-data.md)
- **Apps and workflows** [Reading Bluesky](docs/concepts/bluesky.md) ·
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

The [release checks](docs/development/testing.md) cover Node 24 and 26,
plugin packaging and a live OAuth, timeline and public record round trip.
See [coverage](docs/development/coverage.md) for limits, including which
checks still use local servers.

## Licence

MIT OR Apache-2.0, at your option.
