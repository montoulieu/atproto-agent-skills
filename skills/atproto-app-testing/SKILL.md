---
name: atproto-app-testing
description: Use when designing or running tests for an atproto app, including OAuth, retries, concurrent edits, indexing, cross-server Spaces and privacy regressions.
---

# Testing an atproto app

**REQUIRED BACKGROUND:** atproto-start.

Start with the app's existing test runner. Use synthetic records, isolated
state and stubbed network responses. Use the local network in
`checks/README.md` for approved integration runs. Never point a test at a
person's live account by default.

## Test outcomes and side effects

| Scenario | Assertions |
| --- | --- |
| Wrong actor, missing grant or unknown visibility | No mutation request, unchanged records, actionable error |
| Server commits, then response is lost | Read the same key, reconcile once, one record and no second create |
| Outcome still unknown | Keep an unresolved attempt, never retry or undo blindly |
| Two public edits from one CID | One succeeds, the stale edit conflicts and preserves the winner |
| Two workers refresh one session | One rotation, both use the saved grant, no secrets in output |
| Partial backfill, restart, replay and delete | No premature pruning, checkpoint survives, rows match a clean rebuild |
| Owner and member on separate servers | Reader cannot alter the shared view, writer's record verifies, removed member loses future access |
| Offline member or bad verification | Incomplete result names the missing writer, no false empty list |

Give testers a unique private marker. Check public responses, search,
telemetry, default logs and caches for the marker. Also test that an
instruction embedded in a record triggers no action. Revocation cannot
erase copies already read.

## Report what ran

Record the command, runtime, fixtures, pass count and skipped cases.
Distinguish mock, local two-server and production results. Before a live
write agree on the account, exact content, audience and cleanup. Verify by
URI and CID, undo only that write, verify absence and revoke the test grant.
If cleanup fails, report the address and recovery step immediately.
