[Wiki](../README.md) › Guides › Write and undo a record

# Write and undo a record

How to save a public record on a person's account, check it, change or
delete it, and reverse any of those writes.

**When to use it:** the person asks you to save, post, add, change, fix,
delete or undo something on their account, or asks what you wrote.

**What you need:** a sign-in that covers the collection. `create` for new
records, `update` for `put`, `delete` for `delete` and for undoing a create.
The record type an app already uses ([Find an app](find-an-app.md)).

## Steps

1. **Sign in narrowly.** `atagent scope --create buzz.bookhive.book` prints
   the permission without signing in. Run the sign-in in the background,
   tell the person what they are approving, then check `atagent status`:
   ```bash
   atagent login alice.example.com --create buzz.bookhive.book
   ```
2. **Write the JSON.** Take the fields from `atagent lex buzz.bookhive.book`.
   Values come from the person or the app's catalogue, never from a guess.
   `$type` is added for you; nothing else is. Set a timestamp such as
   `createdAt` from the clock: `date -u +%Y-%m-%dT%H:%M:%SZ`.
3. **Check it, with nobody signed in if need be.**
   ```bash
   atagent validate buzz.bookhive.book book.json
   ```
   `{ valid, error?, resolved }`; exit 0 if valid, 1 if not. `undeclared`
   lists fields the schema does not define, usually a misspelt name.
4. **Rehearse.** Adding `--dry-run` to the `create` below checks everything
   and prints the request without sending it. It needs a sign-in.
5. **Write.** `--public` means the person knows anyone can read the record
   and copies can outlive a delete. If they asked for exactly this write,
   that is their yes.
   ```bash
   atagent create buzz.bookhive.book book.json --public
   ```
   Read `uri`, `as` (the account), `verified` (read back and matches) and
   `logId`. Also look for `alreadyPresent` (nothing written),
   `undeclaredFields` and `unpublishedSchemas`.
6. **See what was written.** `atagent log --since 7d` lists this machine's
   writes, oldest first, with `id`, `op`, `as`, `uri` and `prev`.
7. **Change it.** Start from `atagent get <uri>`, edit the whole record, and
   pass the `cid` you read so nobody else's edit is overwritten:
   ```bash
   atagent put <uri> book.json --public --if-cid <cid>
   ```
8. **Delete it.** `atagent delete <uri> --public`. Deleting does not recall
   copies other services already made.
9. **Undo a write.** Look first, then undo:
   ```bash
   atagent undo <logId> --public --dry-run
   ```
   `wouldUndo` shows what would happen. Without `--dry-run` the result has
   `undid`: a create is deleted, an update gets its old value back, a
   delete is re-created.

## What to tell the person

What was written and its `at://` address, which account wrote it, that it
is public, and how to reverse it: `atagent undo <logId> --public`.

## What can go wrong

| Error | Fix |
| --- | --- |
| `PublicNotAcknowledged` | tell the person it is public; with their yes, add `--public` |
| `ScopeMissing` | ask the person; the hint has the `atagent login`. Never switch type or use `call` |
| `InvalidRecord` | fix the record; the message names the field |
| `LexiconUnresolved` | pass `--schema FILE`, or `--no-validate` only if the person accepts an unchecked write |
| `LexiconLookupFailed` | the lookup failed: try again |
| `TimestampOff` | use the time in the hint; `--as-dated` only for a record really made then |
| `InvalidRecordKey` | the hint says which kind of key to use |
| `RecordExists` | a different record has that key: use `put` |
| `WriteNotApplied` | nothing changed: safe to run again |
| `OutcomeUnknown` | `atagent get` the address before trying again |
| `ChangedSince` | read the record again before changing or undoing |
| `CannotUndo` | a raw call or a change to a Space: the hint names the reversing command when there is one |
| `NotYourRepo` | the record belongs to another account |
| `WriteBudget` | stop and tell the person; `--bulk` only if they want the rest done |

---

Next: [Attach a file](attach-a-file.md)
See also: [Public records](../concepts/public-records.md), [Sign-in and permissions](../concepts/sign-in-and-permissions.md), [atproto-records skill](../../skills/atproto-records/SKILL.md), [create](../reference/commands.md#create), [undo](../reference/commands.md#undo)
