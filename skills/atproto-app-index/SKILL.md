---
name: atproto-app-index
description: Use when building or repairing an atproto app index, backfilling public repositories, consuming Jetstream or firehose events, or reconciling deletes, moves and stream gaps.
---

# Maintaining an app index

**REQUIRED BACKGROUND:** atproto-start.

For a single local query use atproto-app-data. For a short observation use
atproto-watch. A durable index needs a recovery path after its stream stops.
Start with the public collections and accounts the app actually serves.

## Backfill without losing changes

1. Start buffering events from a known cursor before paging the snapshot.
   Stage one DID and collection at a time. If a page fails, keep the last
   good snapshot and flag it as stale.
2. Key records by DID, collection and record key. Store CID and source
   revision where available. Keep handle and PDS as refreshable metadata.
   Only a complete snapshot can establish which records disappeared.
3. Reconcile buffered events with the snapshot. Events may be processed
   concurrently across accounts, but must be processed strictly sequentially
   per DID to preserve repository revision (`rev`) ordering. Ignore duplicate
   versions. When ordering is ambiguous, re-read the affected key from its
   source. An older update must never resurrect a deleted record.
4. Commit each change and its checkpoint together. Track the stream source
   and filter alongside the cursor. Resume with overlap and deduplicate.
   After a gap, expired cursor or filter change, reconcile from the source.
   Also reconcile periodically to catch missed deletes.

## Respect changes to identity and access

Handle Sync v1.1 `#sync`, `#identity` and `#account` events alongside
`#commit`: resync repository state on `#sync`, refresh verified handle and
service bindings on `#identity`, and suppress inactive accounts promptly on
`#account`, reconciling before restoring visibility. Keep private Space data
out of public indexes, logs and caches. Recheck membership when serving
private data and evict revoked access.

The CLI can apply a bounded public watch with `--into`. Use a supervised
consumer for continuous ingestion: Jetstream for lightweight JSON streams
(treated as hints, with Jetstream v2 snapshots for replay beyond the 36-hour
live window), Tap for self-healing backfill plus live sync, or the raw
firehose. For verified replication follow the
[sync specification](https://atproto.com/specs/sync).

Test a restart mid-page, a replayed create after delete, a PDS move and a
revocation. Compare final rows with a clean rebuild.
