---
name: atproto-lexicon-authoring
description: Use when a person wants a new record type, Space type or API call on atproto; when writing, changing, checking or publishing a Lexicon schema or choosing an NSID; when setting up a _lexicon DNS record; or when a command fails with SchemaNameStyle, SchemaInvalid, DnsNotSet or BreakingChange.
---

# Writing and publishing a Lexicon

A Lexicon is the public definition of a record type, a Space type or a call.
Once published, apps read records by it and the name is bound to its shape
for good: it can grow, never change. `atagent schema` writes, checks, compares
and publishes one. `atagent help schema` has the mechanics; this is the
judgement.

**REQUIRED BACKGROUND:** atproto-start. Look before inventing: atproto-apps.

## Is a new type needed?

Usually not. `atagent find "<the job in words>"`, then `atagent app` and
`atagent uses` on what it returns. Records in a type people already use show
up in their apps; a new type shows up nowhere until someone builds for it. A
new type is right when nothing in use means the same thing, or the person is
building an app with data of its own. Tell them what you found; the choice is
theirs. To add to a type someone else owns, use a sidecar: a record of your
own type with the same record key, never a near-copy of theirs.

## Prototype locally before publishing

While the person is still exploring an app idea, keep a draft schema file on
disk (`--schema <file>`) and validate against it locally. Do not ask them for
a domain name or DNS setup until the shape is settled and other apps or
accounts need to read records of that type.

## The name

- Under a domain the person controls, reversed: `com.example.book` for
  example.com. They will have to add a DNS record there.
- Group by feature: `com.example.shelf.book`. Each group needs its own DNS
  record, so do not nest deeper than the app needs.
- Records are singular nouns; calls are verb-noun (`getBook`, `listBooks`);
  lowerCamelCase. `atagent schema new` refuses names that break this.
- Still experimenting on the live network: put `.temp.` in the name.

## Fields that can grow

Apply these schema defaults yourself and describe the fields to the person in
plain words (what each field holds) rather than quizzing them on Lexicon
syntax. Every record written under one version must fit the next, and the
reverse.

- Optional unless a record is useless without it. Required is forever.
- A set of values is a string with `knownValues`, never `enum`. Unions open.
- Strings in records get `maxGraphemes` and `maxLength` (10 to 20 bytes per
  grapheme), unless they have a format.
- Accounts by DID, never handle. Another record: `com.atproto.repo.strongRef`.
- No floating-point numbers in records (AT Protocol forbids them); use integers
  (such as scaled ints) or decimal strings.
- Later, add optional fields freely. Never remove, rename, retype, or change
  a limit. A new shape gets a new name (`bookV2`): `atagent schema diff`.

## Steps

```bash
atagent schema new com.example.book --record
atagent schema check lexicons/com/example/book.json
atagent schema dns com.example.book --did <publishing account>
atagent schema publish lexicons/com/example/book.json --as <who> --dry-run
```

`new` leaves "TODO" text that `check` reports as errors until replaced. Fix
every error, and every warning you cannot justify: a published mistake stays.

## The person says yes, and does the DNS

Before `--confirm`, tell the person: the name, the fields (show them), that
anyone can read it, that apps may rely on it so it can only grow, and which
account publishes it. The sign-in needs `--create` and `--update` on
`com.atproto.lexicon.schema` (atproto-session).

The DNS record is theirs to add: only whoever controls the domain can. Give
them the exact name and value from `atagent schema dns`, and do not call it
done until `status` is `set`. `lookup-failed` is not `missing`: ask again.

| Refusal | Do |
| --- | --- |
| `SchemaNameStyle` | rename as the hint says |
| `SchemaInvalid` | `atagent schema check <file>`; fix each error |
| `DnsNotSet` | give the person the record in the hint; wait for them |
| `BreakingChange` | leave the published one; publish the new shape under the name in the hint, and tell the person apps must move to it |

## Next

Writing records of the type: atproto-records (until it is published, pass the
file with `--schema`). Private records of it: a Space type, atproto-spaces.
The rest of the app: atproto-app-design.
