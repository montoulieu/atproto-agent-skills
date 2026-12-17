[Wiki](../README.md) › Concepts › Watching for changes

# Watching for changes

List records first for a snapshot. A watch returns changes during a bounded
run. Narrow the source and give the cursor a distinct name for each filter.

```bash
atagent watch --collection app.bsky.feed.post --did atproto.com --for 30s --max 5 --resume posts
```

Each event is one JSON line. Read the closing note on stderr and run again
with the same filters and resume name. Public Jetstream events are unverified.
Re-read a record before acting. For a local public mirror use `--into APP`.
Reconcile a missed interval with a fresh sync.

`atagent watch space <address>` polls a readable Space. The first pass
establishes a baseline. Missing writers make the result incomplete. Avoid
forwarding private changes into public logs or indexes. For continuous
ingestion see [app indexing](../../skills/atproto-app-index/SKILL.md).

---

Next: [atproto-watch skill](../../skills/atproto-watch/SKILL.md)
See also: [Commands](../reference/commands.md), [Limits](../reference/limits.md)
