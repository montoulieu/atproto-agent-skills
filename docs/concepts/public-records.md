[Wiki](../README.md) › Concepts › Public records

# Public records

What happens when an agent writes, changes or deletes a public record, what the tool checks on the way, and what the person must know before and after.

## What public means

A record in a repository can be read by anyone, with no sign-in. Other services can copy it, and those copies can outlive a delete.

Use `--public` for the public repository and `--space` for a Space.
Creating or updating a record in an open Space also needs `--public`.
Treat unknown visibility as potentially public and check with the owner.

`--public` is the agent's statement that the person knows the record is public and wants it. If they asked for exactly this write, that is their yes. Anything they did not ask for needs their yes first. Without the flag the tool sends nothing and answers `PublicNotAcknowledged`. `put`, `delete` and `undo` on a public record need it too. If the thing should be private, or seen by named people only, it belongs in a Space: [Private data (Spaces)](private-data.md).

## What happens on a write

```bash
atagent create buzz.bookhive.book book.json --public
```

1. **Permission.** A write the sign-in does not cover fails before any network call (`ScopeMissing`). The hint has the `atagent login` to ask the person for.
2. **Schema.** The record is checked against the type's published Lexicon. A schema that cannot be found is a failure, not a pass (`LexiconUnresolved`). A lookup that failed is `LexiconLookupFailed`: try again; a file does not stand in for a schema that could not be reached. A `--schema FILE` is used only when no schema is published, and the result then lists it under `unpublishedSchemas`.
3. **Record key.** A key that is not valid, or not the kind the schema asks for, is refused (`InvalidRecordKey`).
4. **Time.** A `createdAt` more than ten minutes from the clock is refused (`TimestampOff`), and the error gives the time to use. Read the clock, never guess it: `date -u +%Y-%m-%dT%H:%M:%SZ`. `--as-dated` keeps an old time, only for a record really made then, such as an import.
5. **Rich text.** A mention, link or tag marks a range of text by position, counted in UTF-8 bytes. A schema cannot see whether the range sits on the right words, so the tool looks at what each range really covers and refuses one on the wrong words (`InvalidRecord`). Accents and emoji shift the count.
6. **Fields the schema does not define.** A schema lets them through, unchecked, and an app that goes by the schema ignores them. The result names them under `undeclaredFields`, so a misspelt field name does not pass unnoticed.
7. **Send, read back, log.** The record key is chosen before sending, so a dropped connection can be looked up instead of retried blind. The record is read back (`verified`) and logged with the previous value.

The result is `{ uri, cid, as, verified, validated, logId }`. `alreadyPresent` means a record with this key and content was already there, and nothing was written.

## Checking without writing

| Command | Needs a sign-in | Does |
| --- | --- | --- |
| `atagent validate <type> <file>` | no | the schema, rich text and undeclared-field checks |
| `atagent create ... --dry-run` | yes | every check, then prints the request without sending it |

`--no-validate` skips the schema check. Use it only if the person accepts an unchecked write.

## Changing, deleting, undoing

- `atagent put <at-uri> <file> --public` replaces the whole record. Start from `atagent get`. `--if-cid <cid>` changes it only if it is still the version you read; otherwise `ChangedSince`, and nothing is sent.
- `atagent delete <at-uri> --public` removes it. It does not recall copies others already made.
- `atagent log --since 7d` answers "what did you write on my account?". It lists only writes made with this tool on this machine.
- `atagent undo <logId> --public` reverses one write: a create is deleted, an update gets its old value back, a delete is re-created. It refuses if the record changed since (`ChangedSince`), so it never overwrites someone else's edit. Undoing a create needs delete permission.

Updates and deletes retain the previous value for a 14-day undo window.
`atagent log forget` can end it earlier. A create needs no previous value.

## One at a time

One record a command. There is no batch write and no "delete everything", so each write is checked, logged and undoable on its own. After 100 changes in ten minutes on one account the tool stops (`WriteBudget`). Stop and tell the person what was written; `--bulk` goes on only if they want the rest done.

## When the connection drops

| Error | Means | Do |
| --- | --- | --- |
| `WriteNotApplied` | the connection failed before the write; nothing changed | run it again |
| `OutcomeUnknown` | the connection failed and the result could not be read back | `atagent get` the address before retrying. The log marks it unknown, and `undo` will not touch it. |

## Use the app's type, and never invent values

A record saved in an app's own type shows up in that app and in every app that reads it. A type you invent shows up nowhere. So save to the type the app already uses ([Finding apps](finding-apps.md)), and read its fields with `atagent lex`.

Never make up a required value: a reference to another record, a rating the person did not give, an id from an app's catalogue. Ask the person, or leave the write undone and say why. Fill the other fields the way real records do.

## What the agent tells the person

- what was written, and its `at://` address
- which account wrote it
- that it is public
- how to reverse it: `atagent undo <logId> --public`

## Limits

- `atagent get` verifies a public record's MST proof and commit signature against the account's `#atproto` key when the server supports `com.atproto.sync.getRecord` (`verified: true`, or `RecordUnverified` on tampered proofs). Listings (`ls`) and `watch` events are not verified against a signature; re-read with `atagent get` before acting.
- A reference to another record is not yet checked against that record's live version.

---

Next: [Private data (Spaces)](private-data.md)
See also: [Write and undo a record](../guides/write-and-undo-a-record.md), [Attach a file](../guides/attach-a-file.md), [atproto-records skill](../../skills/atproto-records/SKILL.md), [Commands: create](../reference/commands.md#create), [Commands: undo](../reference/commands.md#undo)
