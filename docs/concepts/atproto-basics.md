[Wiki](../README.md) › Concepts › atproto basics

# atproto basics

The words the rest of this wiki uses: accounts, DIDs, handles, servers, repositories, records, record types and their addresses. Read this first if atproto is new to you.

## Accounts

atproto (the AT Protocol) is an open network of accounts and the data they publish. Bluesky is one app on it. An account can belong to a person, an app or an agent, and all of them work the same way.

An app on atproto keeps a person's data in the person's own repository, as records of a type the app has published. Any other app, and any agent, can read those records and work with them. That is why one tool, `atagent`, can act on many apps' data.

## DIDs: the permanent name

Every account has a DID (decentralized identifier). It does not change when the account moves to another server or changes its handle. Examples on this wiki shorten it, as in `did:plc:alice`.

| Kind | Example | Where its document is looked up |
| --- | --- | --- |
| `did:plc:` | `did:plc:alice` | a public DID directory |
| `did:web:` | `did:web:api.bsky.app` | the web domain it names |

`atagent` supports these two kinds only. Any other kind is refused with `UnsupportedDid`.

A DID leads to a DID document: the account's own statement of its handle, its server, and the services it names. A service is written `<did>#<id>`, such as `did:web:api.bsky.app#bsky_appview`. An agent's document can also name its owner ([Identity and agents](identity-and-agents.md)). **Store and compare DIDs, never handles.**

## Handles: the readable name

A handle is a domain name the account claims, such as `alice.example.com`. It counts only when it is confirmed both ways: the DID document claims the handle, and the domain points back at the DID. `atagent whois` reports that as `handleVerified`.

```bash
atagent whois alice.example.com
```

If `handleVerified` is false, do not present the handle as theirs: give the DID. A handle can change at any time; the DID stays.

## Servers

| Server | What it does |
| --- | --- |
| PDS (personal data server) | holds one account's repository and files. The person signs in on its page. `whois` prints it as `pds`. |
| relay | follows many PDSes. `atagent uses` asks one how many accounts hold a record type. |
| DID directory | publishes `did:plc` documents, so anyone can look a DID up |
| an app's own server | answers the app's own calls, such as a search of its catalogue (`atagent call`) |

An account can move to another PDS. Its DID stays the same, which is one more reason to keep the DID.

## Repositories, collections, records

- A **repository** is one account's store of public records, kept on its PDS.
- A **record** is one JSON object.
- A **collection** is all of one account's records of one type. It is named by the type.

`atagent describe alice.example.com` lists an account's collections. One record of type `com.example.lists.item` looks like this (`$type` names the type; `atagent create` adds it for you):

```json
{ "$type": "com.example.lists.item", "text": "eggs", "createdAt": "2026-12-17T09:30:00Z" }
```

A **record key** (rkey) is a record's name inside its collection. The type's schema says which kind it takes:

| Key kind | Meaning |
| --- | --- |
| `tid` | a time-based key. Leave `--rkey` out and the tool makes one. |
| `literal:self` | one record per account, at exactly that key |
| `nsid` | a name such as `com.example.thing` |
| `any` | any valid key, such as another account's DID |

A key is 1 to 512 ASCII characters (`A-Z`, `a-z`, `0-9`, `.`, `_`, `:`, `~`, `-`), never `.` or `..`, with no spaces or slashes.

## NSIDs and Lexicons: record types

A record type has an NSID (namespaced identifier): a domain name written backwards, then a name. `buzz.bookhive.book` and `app.bsky.feed.post` are NSIDs.

The domain part says who publishes the type. `buzz.bookhive.book` reverses to `bookhive.buzz`. A DNS record at `_lexicon.bookhive.buzz` names the publisher's DID, and that account's repository holds the type's schema.

The schema is a **Lexicon**: JSON that says which fields a record has, which ones are `required`, and what kind of key it takes.

```bash
atagent lex buzz.bookhive.book
```

It prints `{ nsid, publisher, uri, cid, schema }`. The fields are under `schema.defs.main.record`. A Lexicon can also describe a query (a read call an app answers), a procedure (a call that changes something), a Space type, or a permission set. [Finding apps](finding-apps.md) uses all of these.

## Addresses

A public record has an `at://` address, `at://<did or handle>/<collection>/<record key>`:

```bash
atagent get at://atproto.com/site.standard.document/3n3muqkl5d624
```

Private data lives in a Space, which has its own address forms. They take DIDs, never handles. The first line names a Space; the second names one record in it ([Private data (Spaces)](private-data.md)):

```text
at:space/did:plc:alice/com.example.lists.list/groceries
at:space/<owner DID>/<type>/<key>/<author DID>/<collection>/<record key>
```

## cid: the version of a record

Every read returns a `cid` (content identifier) beside the record. It is a fingerprint of the content, so it changes whenever the record changes. `atagent put --if-cid <cid>` changes a record only if it is still the version you read.

## Blobs: files

A file, such as an image or a video, is a blob. It is uploaded to the account's PDS, and a record refers to it by its cid. The server keeps a file only once a record refers to it. A file in a public record is public. See [Attach a file](../guides/attach-a-file.md).

## Public by default

Everything in a repository is public. Anyone can read it without signing in, and copies other services made can outlive a delete. What should not be public goes in a Space. See [Public records](public-records.md).

## Glossary

| Term | Meaning |
| --- | --- |
| account | one identity on atproto, with its own repository |
| DID | the account's permanent name: `did:plc:...` or `did:web:...` |
| DID document | the account's statement of its handle, server and services |
| handle | a domain name the account claims; trust it only when `handleVerified` is true |
| PDS | the server that holds an account's repository and files |
| relay | a service that follows many PDSes |
| repository | an account's store of public records |
| collection | an account's records of one type |
| record | one JSON object in a collection |
| record key (rkey) | a record's name in its collection |
| NSID | a record type's name, such as `buzz.bookhive.book` |
| Lexicon | the published schema for an NSID |
| `at://` address | where a public record is |
| `at:space/` address | a Space, or a record in one |
| cid | a fingerprint of a record's content; it changes when the record does |
| blob | a file a record refers to |
| Space | a container of records that only its owner and members can read |

---

Next: [Sign-in and permissions](sign-in-and-permissions.md)
See also: [Look up an account](../guides/look-up-an-account.md), [atproto-lookup skill](../../skills/atproto-lookup/SKILL.md), [Commands: whois](../reference/commands.md#whois), [Commands: lex](../reference/commands.md#lex)
