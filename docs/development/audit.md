[Wiki](../README.md) › Development › The audit

# The audit

What three independent reviews of the repo found on 2026-12-17, what was built
because of them, and what was left open on purpose.

## Three readers, three questions

Three readers went through the repo, each with one question. Their reports
were treated as claims to check, not as facts, and each fix below was written
test-first.

**What does an agent that builds and runs apps need that is not covered?**
The server side of an app (by design: that is the building group of skills,
see the [Roadmap](roadmap.md#building-apps)), making a new record or Space
type, making an agent account, groups, and a set of operating habits: rate
limits, a guard on loops, fetching safely.

**What does the protocol offer that an agent needs, and is missing?** Files,
calls to an app's own API, several writes at once, a plain list of what the
tool cannot do, and account status on a read.

**As an attacker, what can be made to go wrong?** Seventeen findings. The
ones that mattered:

| Finding | What was done |
| --- | --- |
| The raw-call guard matched exact spelling, so another spelling of a method got through | Matching ignores case, and the list now covers account changes and calls that return a credential |
| A record in a Space was accepted from an account the Space does not count as a writer, and its server was sent a pass | Only writers are read; anyone else is refused before a request is made |
| A local schema file could stand in for a published schema and the write still said "validated" | The published schema wins on a write; a local file is used only when there is none, and the result says so |
| Removing a member, and taking a Space back from an app, needed no confirmation | Both need `--confirm` |
| Redirects were followed and private addresses were fetched | Neither is, outside the local test network |
| A write whose answer was lost left no trace | It is logged as unknown, and `undo` refuses it |
| A handle that the account does not claim was acted on silently | It is refused where it matters (`space add`) and flagged on a read |
| `--dry-run` was accepted and ignored by commands that have no dry run | Those commands refuse it |
| A second statement in `db query` was dropped silently | One statement a call, or a refusal |

## Built as a result

- the open-Space rules (a Space anyone may read needs `--public`, and so does
  every write into it)
- read-only `space add` (a new member can read and nothing more unless
  `--can-write`)
- permission checks (`--broad`)
- permissions for app API methods and files
- file upload and download (`atagent blob`)
- `--if-cid` (change only if unchanged since read)
- the timestamp and record-key checks
- rate-limit hints
- the write budget (a stop after 100 changes in ten minutes)
- account status in `whois`
- mirrors that follow the account
- `atagent help errors` and `atagent help limits`

The guards it added were then walked through by hand on the local test
network, steps 23 to 33 of the [walkthrough](../../checks/README.md), and
tried with fresh agents ([the audit trials](trials.md#the-audit-trials)).

## Left open at the time of the audit, and why

Items marked below as shipped later were added after the initial 2026-12-17
audit; see [Coverage](coverage.md) for current status.

- **Several records in one request.** Left out on purpose. It would be one
  log entry and one undo for many changes, and the checks are per record.
- **New record and Space types** *(later shipped as `atagent schema`)*.
  Publishing a schema needs a domain that someone controls
  ([decision 15](open-decisions.md)).
- **A live stream of changes** *(bounded watches later shipped as `atagent watch`)*.
  An always-on stream is a different kind of program from a command that
  runs and exits ([decision 8](open-decisions.md)).
- **Verifying public records.** [Decision 16](open-decisions.md).
- **The permission parser is looser than the server's.** It errs toward
  asking the person again, and the server has the last word.
- **`put` and `delete` in a Space read, then write.** A Space has no
  change-only-if-unchanged request, so two writers can still cross.
- **The identity skill asks for a little more than it needs.** It signs the
  owner in with `--write link.ident.endorsement` (create, update, delete)
  where create and delete are enough. The
  [walkthrough](../../checks/README.md) uses the narrower form. The skill was
  left alone because no trial has covered that change.
- **A default account.** With several accounts signed in, a person could
  mark one as theirs once, so the agent never has to ask. Not built.

---

Next: [How the skills were tried](trials.md)
See also: [Coverage](coverage.md), [Safety](../safety.md), [Testing](testing.md)
