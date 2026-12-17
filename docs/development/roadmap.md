[Wiki](../README.md) › Development › Roadmap

# Roadmap

What is planned for `atagent` and the skills after version 0.1.0, and what
waits on a decision. What is built today is in [Coverage](coverage.md).

Other work is landing in this release; this page will be updated with it.

## Skills, in order

The eight built skills are listed in [Skills](../reference/skills.md). These
are planned, in this order:

| Group | Skills | Needs |
| --- | --- | --- |
| Private data, the rest | `atproto-groups`, `atproto-memory`, `atproto-watch` | Spaces are done. Groups need the ATmosphere group host, which the test network does not have; memory needs a published schema to write to |
| Bluesky | `atproto-bluesky`: reading the social app (timeline, threads, search, notifications) | The tool part is built: `rpc:` permissions and calls through the person's server (`--rpc`, `--aud`, `--proxy`). It has not run against a real app server. No rulebook for posting: see [the trials](trials.md#the-existing-apps-group) |
| Building | `atproto-app-design`, `atproto-lexicon-authoring`, `atproto-app-server`, `atproto-app-index`, `atproto-agent-identity-ui`, `atproto-app-testing`, `atproto-app-shipping`, `atproto-app-as-skill` | the groups above |

## Planned in the tool, or to decide

From [Coverage](coverage.md). A number is an
[open decision](open-decisions.md).

- Make an account for an agent: to decide, which host makes agent accounts
  (14).
- Sign in with a permission set an app publishes (`include:`): planned (6).
- Sign-ins longer than about two weeks: planned, needs a hosted sign-in
  client (2).
- Check a public record against its account's signature: planned (16).
- Check that a reference points at the live version: planned (7).
- A Space whose members an app decides: `space show` reports one; making one
  is planned.
- A new type of Space or record: to decide, needs a domain to publish under
  (15).
- Groups: planned, needs the group host.
- Memory for the agent itself: planned, needs a published record type (15).
- A local mirror of a Space: planned (12).
- A skill for reading the Bluesky app: planned.
- Follow accounts live: planned (8).
- Tell other members that an agent wrote something: to decide (14).
- Moderation labels on what is read: planned, with the Bluesky skill.

## Building apps

Not built. Eight skills are planned, one for each part of making an app:

| Skill | Part |
| --- | --- |
| `atproto-app-design` | design |
| `atproto-lexicon-authoring` | schemas |
| `atproto-app-server` | server |
| `atproto-app-index` | index |
| `atproto-agent-identity-ui` | agent identity in an interface |
| `atproto-app-testing` | testing |
| `atproto-app-shipping` | shipping |
| `atproto-app-as-skill` | an app as a skill |

The tool already gives them what they stand on: identity, sign-in, checked
writes, Spaces, and a local database. They come after the private-data and
Bluesky groups.

## An MCP mode

The plan is an `atagent mcp` mode that offers the same guarded commands as
MCP tools, for agents that reach tools over MCP (the Model Context Protocol)
rather than a shell. The guardrails hold on both surfaces: the same checks,
the same log, the same refusals. It signs in the same way `atagent login`
does, as a public client with a loopback redirect (the browser returns to a
listener on 127.0.0.1).

With Spaces in the tool, this is the next step for the tool itself. It is
still [open decision 3](open-decisions.md). Setup will be on
[MCP server mode](../mcp.md).

---

Next: [Open decisions](open-decisions.md)
See also: [Coverage](coverage.md), [Design decisions](design-decisions.md), [Skills](../reference/skills.md)
