[Wiki](../README.md) › Guides › Find an app

# Find an app

How to find out whether an app or record type already exists for a job, who
publishes it, whether anyone uses it, and how to get an id from its
catalogue.

**When to use it:** before saving to a new record type or building
anything; when choosing which app's type to save to; when a record needs an
id the app assigns (a book, a game).

**What you need:** no sign-in. `find` sends its words to two public
directories, so leave names and private details out of them.

## Steps

1. **Search.**
   ```bash
   atagent find "books I have read"
   ```
   `recordTypes` are re-read from their publishers and sorted most-used
   first, with `accounts` (`more: true` means more than were counted).
   `apps` are directory listings: described by their makers, not checked.
   `unconfirmed` names were not backed up by the network; `unavailable`
   names a directory that did not answer. These are leads. An empty result
   does not prove nothing exists: try other words.
2. **Read the app.**
   ```bash
   atagent app buzz.bookhive.book
   ```
   It also takes a namespace (`buzz.bookhive`) or a domain (`bookhive.buzz`).
   `publisher` comes from DNS, so it is verified. Then `records` (one with
   `space` set is kept in a private Space), `spaces`, `queries`,
   `procedures` and `permissionSets`. Never use a name under `unverified`.
3. **Check that it is used.**
   ```bash
   atagent uses buzz.bookhive.book
   ```
   `accounts` (`more: true` means over 500) and up to five `sample` DIDs.
   Zero means unused, however good the schema looks, unless the type is
   kept in a Space, where no relay can count it.
4. **Look at real records** with a DID from `sample`:
   `atagent ls <did> buzz.bookhive.book --limit 3`. Fill your record the
   way these are filled: the same status values, the same form of
   reference.
5. **Read the fields** with `atagent lex buzz.bookhive.book`. The same
   command shows a query's parameters and output.
6. **Get an id from the catalogue.** If the app lists a search under
   `queries`, call it on the app's own server:
   ```bash
   atagent call query <query nsid> q=dune --host https://bookhive.buzz
   ```
   The parameter names come from `atagent lex <query nsid>`. The protocol
   does not say where an app's API lives: try the domain its namespace
   reverses to (`buzz.bookhive` gives `bookhive.buzz`), then the profile's
   website. If the app has no search, its catalogue is records in one
   account; a reference inside a real record shows which. Mirror that
   ([Mirror and query records](mirror-and-query-records.md)) and search the
   copy.

**Choosing:** prefer a record type that is in use, means the same thing as
what the person asked for (read the schema and two real records), and has
the right audience: under `records` is public, with `space` set is private.
When several catalogue entries match (editions, sequels), show the person
the candidates. Never make up an id. If nothing fits, say so: a new record
type is the person's decision.

## What to tell the person

- Which app and record type, who publishes it, and how many accounts use it.
- Whether what you save would be public or private.
- What you could not check, such as whether the app shows records it did
  not write itself.
- An `mcp` address in a listing is the app's own server for agents: a
  separate connection the person sets up, not needed by `atagent`.

## What can go wrong

| Error | Fix |
| --- | --- |
| `InvalidQuery` | `find` takes 2 to 256 characters |
| `AppNotFound` | no DNS record names a publisher: give a full record type, or `find` |
| `LexiconNotFound` | no published schema for that type |
| `CollectionTooLarge` | the catalogue is too big to mirror: use the app's search |

---

Next: [Write and undo a record](write-and-undo-a-record.md)
See also: [Finding apps](../concepts/finding-apps.md), [atproto-apps skill](../../skills/atproto-apps/SKILL.md), [find](../reference/commands.md#find), [app](../reference/commands.md#app), [uses](../reference/commands.md#uses), [call](../reference/commands.md#call)
