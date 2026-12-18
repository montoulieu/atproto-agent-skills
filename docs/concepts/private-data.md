[Wiki](../README.md) › Concepts › Private data (Spaces)

# Private data (Spaces)

What a Space is, who can read it, how members share one, and what "private" does and does not promise. Spaces follow the atproto Spaces proposal (0016) and are in beta on atproto; see [Coverage](../development/coverage.md) for current server verification status.

## What a Space is

A Space holds records that only its owner, or the members the owner lists, can read. It is named by three things:

| Part | Example | Meaning |
| --- | --- | --- |
| owner | `did:plc:alice` | the account that made it. Always a DID, never a handle. |
| type | `com.example.lists.list` | what kind of thing it is. An app defines the type and the record types kept in it (here `com.example.lists.item`). |
| key | `groceries` | tells one owner's Spaces of that type apart |

```text
at:space/did:plc:alice/com.example.lists.list/groceries
at:space/<owner DID>/<type>/<key>/<author DID>/<collection>/<record key>
```

The first names the Space, the second one record in it. A Space type declares its key kind (`skey`) using the same rules as record keys (`tid`, `nsid`, `literal:<value>`, or `any`, 1–512 ASCII characters); for `any` keys, a short slug of letters, digits and hyphens is a clean convention the person will recognise. Everyone given the address sees it. Without `--key` the Space gets a random key. A Space has no title of its own; if an app keeps one, it is a record.

## Kinds

| Kind | Who can read | Made by `space create` |
| --- | --- | --- |
| personal | the owner only | yes, the default |
| members | the owner and a member list | yes, with `--members` |
| open to anyone | every account. Nothing in it is private. | yes, with `--members --anyone-can-read --public`, or later with `space policy` |
| managed | an app decides who is in | no. `space show` reports one. |

`space show` prints `kind` and `whoCanRead`. Both can be `unknown`: only the owner sees the policy unless it is published. A write into an open Space needs `--public` as well as `--space` (`SpaceIsOpen`), the same yes as for a public record. A write into a Space whose readers the tool cannot see is refused too (`SpaceVisibilityUnknown`): follow the hint to find out, or tell the person it may be readable by anyone and, with their yes, add `--public`.

## Where the records live

Each member keeps their own records for the Space on their own server. The owner's server says who may read. A member can change or delete only their own records.

**Reading is verified.** `atagent ls <space>` gets a pass from the owner's server, fetches each writer's records from that writer's server, and checks them against the writer's key. Another member's record comes back with `verified: true`.

| In a listing | Means | Say |
| --- | --- | --- |
| `incomplete` | some member's records could not be fetched or did not verify | who is missing. Never present the listing as complete. |
| `withoutRecords` | writers whose server holds nothing for the Space now | say so if the person asks after that member |

Only the Space's writers are read. A record address that names any other account is refused (`NotAWriter`) before anything is fetched. Data that does not match its author's key is `SpaceDataUnverified`: do not use it.

**A write is not proof of membership.** A server stores a record even from an account the owner never added; the others never see it. So a write into someone else's Space reports `seenByOthers`: `true`, `false` (saved, but no other member will see it until the owner adds this account with write access), or `"unchecked"` (this sign-in cannot read the whole Space). A member who was removed is refused before anything is sent.

## Private is not secret

A Space is access control, not encryption. The servers that hold its records can read them. So can every app a member approves for the Space, and the app that defines the type shows them as its own data: a note saved as a list item appears in the lists app.

**Tell first, write after.** When what is being saved is sensitive, or the person asks for more than a Space gives ("only I can ever see it", "secure", "secret"), nothing is written until they have heard that from you and said yes. Sensitive means it would harm them if a server operator or an approved app read it: ID and account numbers, health, money, where someone is. If it opens something by itself (a password, a PIN, an alarm or door code, a recovery phrase, a card number), say also that a Space is the wrong place and a password manager is the right one. If you cannot reach the person, the write waits.

An ordinary private thing, such as a to-do or a gift list, needs no question.

## Signing in to a Space

The person approves one Space, or every Space of a type. Ask for one Space when the job is one Space.

| Job | Sign-in |
| --- | --- |
| one Space that exists | `--space <address> --read --write <collection>` |
| make one new Space | `--space <type> --key <key> --manage create --write <collection>` |
| every Space of a type the person owns | `--space <type> --manage create --write <collection>`, only when they asked for that |

`--read` reads every member's records; without it the sign-in reads only this account's own (`ls <space> --mine`). `--manage create|update|delete` is for the owner. A sign-in that names one key can make that Space and no other. A command that leaves the key out is refused with `KeyNeeded`, and the hint has the command with the key. The approval page shows the type's title and the owner, never the key, so tell the person which Space the request is for. `atagent space ls` marks a Space it knows only from the sign-in with `from: "sign-in"`.

## Sharing, and taking access away

- `atagent space add <space> bob.example.com` lets Bob read. `--can-write` lets him add records too; run it again to change what he has. A handle the account does not claim is refused (`HandleUnverified`).
- Adding someone does not tell them. Give them the address; their own agent needs its own sign-in.
- With `--members`, members can see the policy and the member list. `--hide-members` turns that off.
- `space remove --confirm`: the member gets no new pass, and their records stop counting. An app that already holds a pass can read until it runs out, a short time. What they read stays read.
- `space policy --personal` drops the whole member list. `--members-only` closes an open Space.
- `space delete --confirm` deletes the owner's records in it. Other members keep their own records on their own servers. If a removed member is added back, or the Space is made again with the same type and key, their earlier records count again as soon as they next write.

Everything that takes access away needs `--confirm` (`ConfirmNeeded`). Tell the person who loses what, first. Only the owner changes members or policy, or deletes (`NotSpaceOwner`).

**Undo.** A record in a Space is undone like any other. A change to the Space itself (create, add, remove, policy, delete) is logged with op `space` but not undone: it changes who can read what, so `undo` refuses with `CannotUndo` and names the command that reverses it.

## What the agent tells the person

- the Space address, and who can read it now (`whoCanRead`)
- that private means access control, not encryption
- which account acted, and how to reverse it
- after `space add`: the new member was not told; here is the address to pass on
- first, when it applies: `seenByOthers` is not `true`, or a listing has `incomplete`

## Limits and what is not built

See [Groups](groups.md) and [schema authoring](schema-authoring.md) for related operations. The following operations remain unavailable.

- files inside a Space (the Spaces protocol supports Space-scoped blobs, but `atagent` has not built them yet)
- mirroring a Space into a local database (`atagent db sync` mirrors public collections only)
- managed Spaces, beyond reading what one says about itself

A Space has no change-only-if-unchanged request. `put` and `delete` with `--if-cid` check the version just before the write, which is all a Space allows, so two writers can still cross.

---

Next: [Identity and agents](identity-and-agents.md)
See also: [Share a list in a Space](../guides/share-a-list-in-a-space.md), [atproto-spaces skill](../../skills/atproto-spaces/SKILL.md), [Commands: space](../reference/commands.md#space), [Safety](../safety.md)
