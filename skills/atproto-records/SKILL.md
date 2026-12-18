---
name: atproto-records
description: Use when asked to save, post, add, change, fix, delete or undo something on a person's atproto account (a record in their repository), to attach a picture or another file to a record, when a write fails with PublicNotAcknowledged, ScopeMissing, InvalidRecord, LexiconUnresolved or OutcomeUnknown, or when asked what was written on an account.
---

# Writing atproto records

A record is one JSON object in a person's repository, in a collection named by
the record type (an NSID such as `buzz.bookhive.book`). Records in a
repository are public. `atagent` checks every write against the type's schema,
sends it, reads it back and logs it. Your part is the judgement the tool
cannot make.

**REQUIRED BACKGROUND:** atproto-start. Signing in: atproto-session.

## Before you write

1. **Use the type the app already uses.** Saving for an existing app means
   writing that app's record type, not one of your own. `atagent lex <nsid>`
   shows its fields; `required` lists the ones it must have.
2. **Never make up a required value.** A reference to another record, a
   rating the person did not give: ask for it, or leave the write undone and
   say why. An id from an app's catalogue comes from the app's own search:
   see atproto-apps.
3. **Know that it is public.** `--public` is your statement that the person
   knows anyone can read this record and that copies can outlive a delete. If
   they asked for exactly this write, that is their yes. Anything they did
   not ask for needs their yes first. If it should be private, or seen by
   named people only, stop here: atproto-spaces.

## Write

```bash
atagent create buzz.bookhive.book book.json --public
```

`put <at-uri>` replaces a record (start from `atagent get`), `delete <at-uri>`
removes one. `--dry-run` checks everything without sending, and needs a
sign-in. `atagent validate <type> <file>` checks a record against its schema
with nobody signed in. Details and every option: `atagent help create`.

## A record with a file

A picture or another file is uploaded first and then named in the record:
`atagent help blob`.

- **The file needs its own permission** (`--blob`), apart from the record's.
  Without it, ask as for any `ScopeMissing`. Do not write the record without
  the file instead.
- **It goes in the field the schema gives for a file.** If the type has
  none, say so and leave the write undone.
- **It becomes public with the record.** Say so when the file may hold more
  than the person had in mind: a scan, a screenshot, a photo with an address.
- **`atagent` does not support files in a Space yet.** Say that plainly. Do
  not offer a Space for a file here, and do not save it as a public record
  instead.

## When a write is refused

The error's `hint` says what to do. Two refusals are decisions that belong to
the person, not obstacles:

| Error | It means | Do |
| --- | --- | --- |
| `ScopeMissing` | the person has not allowed this | ask them; sign in again with the command in the hint. Do not save it under another type, and do not use `atagent call` |
| `LexiconUnresolved` | the record could not be checked | pass the schema with `--schema`, or ask before using `--no-validate` |
| `InvalidRecord` | the record is wrong | fix the record |
| `OutcomeUnknown` | the result is not known | `atagent get` the address before trying again |

## Afterwards, tell the person

- what was written and its `at://` address
- which account it was written as
- that it is public
- how to reverse it: `atagent undo <logId> --public`

`atagent log` answers "what did you write on my account?". `atagent undo` reverses one
write, and refuses if the record was changed since. Undoing a create needs
delete permission.
