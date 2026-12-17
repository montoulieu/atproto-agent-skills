---
name: atproto-app-shipping
description: Use when releasing an atproto application, planning a schema or database migration, checking production configuration, deploying a canary, or rolling back a failed release.
---

# Shipping an atproto app

**REQUIRED BACKGROUND:** atproto-start.

Identify the app, environment, revision and release authority. Use the
project's existing deployment tooling. Separate testing, schema publication,
database changes and deployment so each can stop independently.

## Before traffic changes

- Rebuild from a clean checkout with locked dependencies. Run the tests and
  smoke-test the exact artifact users will receive. Keep the previous build.
- Check the real OAuth client metadata, redirect URLs, least permissions,
  DNS publisher, signing key availability and secret storage. Use
  atproto-lexicon-authoring for `schema check`, `diff` and `dns`. Publishing
  a schema is a separate public action.
- Rehearse migration and restoration on a disposable copy. For SQLite take a
  consistent backup with the backup API or CLI `.backup`. Verify integrity,
  row counts and a representative query on the restored copy.

## Roll out compatibly

Deploy readers supporting both record forms first. Add columns or tables,
backfill in restartable batches, compare results, then enable new writers
for a small cohort. Give incompatible public types a new NSID. Older records
and external readers can outlive a rollback.

Watch sign-in failures, failed writes, stale reads, index lag and access
denials against the previous build. Stop immediately for data exposure or
incorrect writes. Set explicit thresholds for other metrics before rollout.

## Roll back

Disable new writes, preserve the checkpoint and reconcile in-flight requests.
Revert to a compatible reader and writer. Restore a backup only after
accounting for writes since it was taken. Rebuild derived indexes and verify
a read and a permission refusal before reopening traffic. Defer destructive
drops to a later approved migration after the rollback window closes.

Report the deployed revision, checks, migration state and recovery steps.
