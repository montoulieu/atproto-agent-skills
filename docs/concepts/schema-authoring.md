[Wiki](../README.md) › Concepts › Writing a schema

# Writing a schema

How to design, validate, diff, and publish a new Lexicon schema with `atagent schema`, and why publishing a schema is a long-term commitment.

## Look before inventing

Most tasks do not need a new record type. Run `atagent find`, `atagent app`, and `atagent uses` first ([Finding apps](finding-apps.md)). Records saved in a type people already use show up in existing apps immediately; a brand-new type shows up nowhere until an app is built for it.

Author a new schema when no existing type matches what you need, or when you are building a new app with its own data model. If you only want to attach extra fields to another app's records, publish a small sidecar record type that shares the same record key rather than cloning their schema.

## Naming and DNS authority

Every Lexicon has an NSID (namespaced identifier) under a domain you control, written backwards, such as `com.example.books.rating` for `example.com`:

- Group related schemas by feature (each namespace group needs its own `_lexicon.<domain>` DNS TXT record pointing to the publishing account's DID, so avoid unnecessary nesting).
- Record types use singular nouns (`rating`, `book`); queries and procedures use `verbNoun` (`getBook`, `listBooks`), in `lowerCamelCase`. `atagent schema new` enforces this (`SchemaNameStyle`).
- For live experiments you are not ready to commit to, include `.temp.` in the namespace.

## Designing schemas that can evolve

Once a Lexicon is published, other apps can read and write records against it. A published schema can grow, but it cannot make breaking changes:

- Leave fields optional unless a record is meaningless without them (`required` cannot be added or removed later).
- Use `knownValues` instead of closed `enum`, and keep unions open.
- Give record strings `maxGraphemes` and `maxLength` (typically 10 to 20 bytes per grapheme) unless they use a built-in format.
- Reference accounts by DID (never handle) and other records with `com.atproto.repo.strongRef`.
- Use integers (such as scaled ints) or decimal strings instead of floating-point numbers — AT Protocol's data model forbids floats in records so DAG-CBOR signing and hashing stay deterministic.
- Later, add optional fields freely. Never remove, rename, retype, or change limits (neither tighten nor widen) on existing fields. Breaking changes belong under a new NSID (such as `ratingV2`).

## Workflow

```bash
atagent schema new com.example.books.rating --record --out rating.json
```

Edit the generated file to replace every `TODO` placeholder with real descriptions and fields, then validate, compare against any published version, and verify DNS authority:

```bash
atagent schema check rating.json
atagent schema diff rating.json --against previous.json
atagent schema dns com.example.books.rating --did <publishing-account-did>
```

Omit `schema diff` for a brand-new type. Before publishing, sign in with `--create` and `--update` on `com.atproto.lexicon.schema`, add the TXT record shown by `schema dns` at your DNS provider, and rehearse with `--dry-run`:

```bash
atagent schema publish rating.json --dry-run
```

Publishing requires `--confirm` and writes a public `com.atproto.lexicon.schema` record to the publisher's repository. If DNS is not configured yet (`DnsNotSet`) or a change breaks the live schema (`BreakingChange`), `atagent` refuses before sending anything. Until a schema is published, you can test writes locally by passing `--schema rating.json` to `atagent validate` or `atagent create`.

---

Next: [Designing an app](app-design.md)
See also: [Finding apps](finding-apps.md), [atproto-lexicon-authoring skill](../../skills/atproto-lexicon-authoring/SKILL.md), [Commands: schema](../reference/commands.md#schema)
