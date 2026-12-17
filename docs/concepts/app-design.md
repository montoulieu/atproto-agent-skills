[Wiki](../README.md) › Concepts › Designing an app

# Designing an app

For a reading app, start by deciding who should see each field. A public
review can use a published record type. A household reading list belongs in
a shared Space. A search index can be rebuilt locally. Keep credentials
outside all three. Check existing apps and schemas before creating a type.

## From a design to a running app

1. [Check the schema](schema-authoring.md) and document the account and
   permission needed for each action.
2. [Build the server](../../skills/atproto-app-server/SKILL.md) to bind the
   actor to a verified login and reconcile writes.
3. [Build the index](../../skills/atproto-app-index/SKILL.md) with a path
   to recover from partial reads and missed deletes.
4. [Test](../../skills/atproto-app-testing/SKILL.md) concurrency, revocation
   and leakage across accounts.
5. [Ship](../../skills/atproto-app-shipping/SKILL.md) compatible readers
   first and rehearse rollback before migrating writers.

These are engineering guides. Deployment uses the app’s own tooling.

---

Next: [atproto-app-design skill](../../skills/atproto-app-design/SKILL.md)
See also: [Commands](../reference/commands.md), [Limits](../reference/limits.md)
