# atproto-agent-skills wiki

How `atagent` and its skills let an AI agent act on atproto for a person:
who an account is, signing in with the least permission, reading and writing
records safely, keeping things private or sharing them with named people,
finding the apps that already exist, and keeping a local copy to query.

New to atproto? Read [atproto basics](concepts/atproto-basics.md) first.
An agent? Start with [AGENTS.md](../AGENTS.md), then [For agents](for-agents.md).

## Start here

| Page | What it answers |
| --- | --- |
| [Optional tour](../ONBOARDING.md) | How can an agent help me choose a first task in chat? |
| [Getting started](getting-started.md) | How do I install the tool, look someone up, sign in, write and undo a record, make a Space and a local database? |
| [For agents](for-agents.md) | How should an agent approach an atproto task, and which skill and commands fit it? |
| [Install for your agent host](install.md) | How do I set it up in Claude Code, Codex, Cursor, VS Code, Gemini CLI or an MCP client? |
| [Host checks](install-notes.md) | Which hosts and install paths were tested? |
| [MCP server mode](mcp.md) | How do I use `atagent` as an MCP server? |

## Concepts

| Page | What it answers |
| --- | --- |
| [atproto basics](concepts/atproto-basics.md) | What are accounts, DIDs, handles, servers, repositories, records, record types (NSIDs), Lexicon schemas and `at://` addresses? |
| [Sign-in and permissions](concepts/sign-in-and-permissions.md) | How does an agent get permission to act, what does it ask for, and for how long? |
| [Public records](concepts/public-records.md) | What does "public" mean, and what does the tool check on every write? |
| [Private data (Spaces)](concepts/private-data.md) | What is a Space, who can read it, and what does "private" promise? |
| [Identity and agents](concepts/identity-and-agents.md) | Who is this account? Is it an agent, and whose? |
| [Finding apps](concepts/finding-apps.md) | Is there already an app or record type for this job, and does anyone use it? |
| [Local data](concepts/local-data.md) | What does the tool keep on this machine, and how do I use a per-app database? |
| [Reading Bluesky](concepts/bluesky.md) | How do I read Bluesky profiles, timelines, threads, search results and notifications? |
| [Watching for changes](concepts/watching.md) | How do I follow new public records or poll a Space for a bounded window? |
| [Labels and moderation](concepts/labels-and-moderation.md) | What are moderation labels, how do self-labels work, and what does reporting do? |
| [Memory](concepts/memory.md) | How does local agent memory work on this machine, and what stays out of it? |
| [Groups](concepts/groups.md) | What is an Atmosphere Group, and how do I inspect, join or leave one? |
| [Messaging](concepts/messaging.md) | How do Bluesky direct messages work, and how can agents coordinate today? |
| [Writing a schema](concepts/schema-authoring.md) | How do I design, check, diff and publish a new Lexicon schema? |
| [Designing an app](concepts/app-design.md) | Where should an atproto app's data live, and how do the six app-building skills fit together? |
| [Export](concepts/export.md) | How do I back up a public account or a Space, and how is integrity checked? |

## Guides

| Page | What it answers |
| --- | --- |
| [Look up an account](guides/look-up-an-account.md) | Who is this, what have they published, what does a record type mean? |
| [Find an app](guides/find-an-app.md) | Which app or record type should I save to, and where do its ids come from? |
| [Write and undo a record](guides/write-and-undo-a-record.md) | How do I save, change, delete and undo a public record? |
| [Attach a file](guides/attach-a-file.md) | How do I put a photo or another file in a record? |
| [Share a list in a Space](guides/share-a-list-in-a-space.md) | How do I make a private list and share it with named people? |
| [Mirror and query records](guides/mirror-and-query-records.md) | How do I copy records into a local database and search them? |
| [Call an app's API](guides/call-an-app-api.md) | How do I ask an app's own API something, as the person? |
| [Link an agent to its owner](guides/link-an-agent-to-its-owner.md) | How does an owner publicly confirm that an agent is theirs? |

## Reference

| Page | What it answers |
| --- | --- |
| [Commands](reference/commands.md) | Every command and option, as `atagent help` prints them (generated). |
| [Errors](reference/errors.md) | What every error code means and what to do next (generated). |
| [Limits](reference/limits.md) | What the tool does not do, and who does (generated). |
| [Skills](reference/skills.md) | What each skill is for, when it applies and what it hands off to. |
| [Configuration](reference/configuration.md) | Where the tool keeps its files, and which environment variables it reads. |

## Safety

| Page | What it answers |
| --- | --- |
| [What the tool guarantees](safety.md) | What is enforced on every run, what is refused, and who decides what. |

## Development

| Page | What it answers |
| --- | --- |
| [Testing](development/testing.md) | How is this tested: unit tests, the local test network, live checks, agent trials? |
| [Contributing](development/contributing.md) | How do I add a command or a skill, and what rules does a change keep? |
| [Design decisions](development/design-decisions.md) | Why is the tool shaped this way? |
| [Coverage](development/coverage.md) | What is built, refused on purpose, planned, or still to decide? |
| [The audit](development/audit.md) | What did three independent reviews find, and what changed? |
| [How the skills were tried](development/trials.md) | What did fresh agents do with and without the skills? |
| [Roadmap](development/roadmap.md) | What comes next? |
| [Open decisions](development/open-decisions.md) | Which questions are still open, and why? |

The generated pages come from the tool's own help: after changing help text,
run `cd cli && npm run docs`. The tool's `atagent help` is always current.

---

Next: [Getting started](getting-started.md)
See also: [README](../README.md), [AGENTS.md](../AGENTS.md)
