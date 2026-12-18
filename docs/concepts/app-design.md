[Wiki](../README.md) › Concepts › Designing an app

# Designing an app

How AT Protocol changes application architecture, what decisions to settle before writing code, and how the seven app-building skills fit together.

## Data belongs to the account, not the app

On AT Protocol, an application does not own its users' data in a central silo. Each person's records live in their own repository on their PDS, shaped by public Lexicon schemas, and any other app can read public records. Designing an app therefore starts with deciding where each piece of data belongs and who is allowed to see it.

| Storage layer | Use it for | Trade-offs |
| --- | --- | --- |
| **Public repository** | Posts, reviews, public lists, and anything the person expects anyone to read | Open to all apps; copies can outlive a delete ([Public records](public-records.md)) |
| **Private Space** | Personal notes or lists shared with named members | Access control, not encryption: servers and approved apps can read it ([Private data (Spaces)](private-data.md)) |
| **App's local store or index** | Search indexes, rankings, caches, and derived views | Rebuilt from network records; not portable on its own ([Local data](local-data.md)) |
| **None of the above** | Passwords, API keys, PINs, signing secrets | Keep secrets out of records, Spaces, and logs |

Data a person would expect to carry to another app belongs in their repository or a Space, not locked inside your app's own database.

## Seven decisions to settle up front

1. **Reuse existing record types first.** Check with `atagent find`, `atagent app`, and `atagent uses` before inventing a type ([Finding apps](finding-apps.md)). Using an established type lets your app interoperate from day one.
2. **Place each field in the right audience.** Separate public records, private Spaces, and derived app state before writing schemas.
3. **Request narrow permissions.** Ask per collection and action, per Space type, or per RPC method, and request grants when a feature needs them rather than all at once. If your app spans several types, publish a permission set (`auth...`) so users approve one clear bundle ([Sign-in and permissions](sign-in-and-permissions.md)).
4. **Key everything by DID.** Handles change; DIDs do not. Treat handles as display labels verified in both directions ([Identity and agents](identity-and-agents.md)).
5. **Plan schemas for growth.** Publish new Lexicons under a domain you control and evolve them without breaking existing readers ([Writing a schema](schema-authoring.md)).
6. **Choose how to read at scale.** Direct reads (`ls`, `get`) suit a few accounts; a local SQLite mirror suits thousands of records; a streaming consumer suits continuous network-wide indexing.
7. **Account for moderation and untrusted input.** Decide how your app handles moderation labels and self-labels ([Labels and moderation](labels-and-moderation.md)), and treat every field written by users as untrusted data.

## From design to production

The seven app-building skills guide each phase of implementation in your own codebase (using your project's own server, test runner, and deployment tooling):

1. **Design** ([atproto-app-design](../../skills/atproto-app-design/SKILL.md)): settle record reuse, data placement, permissions, and identity.
2. **Schemas** ([Writing a schema](schema-authoring.md) / [atproto-lexicon-authoring](../../skills/atproto-lexicon-authoring/SKILL.md)): author, check, diff, and publish Lexicons.
3. **Client** ([atproto-app-client](../../skills/atproto-app-client/SKILL.md)): where sign-in and tokens live, what a client can read with no server, and showing other people's records safely.
4. **Backend** ([atproto-app-server](../../skills/atproto-app-server/SKILL.md)): OAuth login and serialized refresh, session-bound routes, idempotent writes, and optimistic concurrency.
5. **Indexing** ([atproto-app-index](../../skills/atproto-app-index/SKILL.md)): staging backfills, consuming Jetstream or firehose streams, reconciling deletes, and handling account moves.
6. **Testing** ([atproto-app-testing](../../skills/atproto-app-testing/SKILL.md)): exercising retries, concurrent edits, cross-server Spaces, and privacy boundaries.
7. **Shipping** ([atproto-app-shipping](../../skills/atproto-app-shipping/SKILL.md)): rolling out compatible readers before writers, rehearsing database migrations, and preparing rollback.

---

Next: [Export](export.md)
See also: [Writing a schema](schema-authoring.md), [Finding apps](finding-apps.md), [atproto-app-design skill](../../skills/atproto-app-design/SKILL.md)
