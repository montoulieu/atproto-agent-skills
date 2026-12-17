[Wiki](../README.md) › Guides › Share a list in a Space

# Share a list in a Space

How an owner makes a private list, adds items and shares it with named
people, and how a member reads it and adds to it.

**When to use it:** something should be seen only by the person, or by
people they name. A Space is access control, not encryption: its servers,
and every app approved for its type, can read it. If it is sensitive, the
person hears that and says yes before you write
([Private data](../concepts/private-data.md)).

**What you need:** a sign-in for the Space (below). The example type
`com.example.lists.list` holds `com.example.lists.item` records and is
published on the local test network ([checks/README.md](../../checks/README.md));
on the real network, use a Space type an app publishes (`atagent app`
lists them under `spaces`). Addresses take DIDs, never handles:
`did:plc:alice` stands for Alice's real DID.

## Owner: make and share it

1. **Sign in for one new Space.** The approval page names the type and the
   owner, never the key, so tell the person which Space this is for.
   ```bash
   atagent login alice.example.com --space com.example.lists.list --key groceries --manage create --manage update --write com.example.lists.item --read
   ```
2. **Make it with a member list.** The result has `space` (the address),
   `kind: "members"` and `whoCanRead`. Without `--members` it is personal.
   ```bash
   atagent space create com.example.lists.list --key groceries --members
   ```
3. **Add items,** with `createdAt` from `date -u +%Y-%m-%dT%H:%M:%SZ`.
   `--space` says where it goes, so no `--public`.
   ```bash
   atagent create com.example.lists.item item.json --space at:space/did:plc:alice/com.example.lists.list/groceries
   ```
4. **Add a member, then give them the address**: adding someone does not
   tell them. A new member can only read; add `--can-write` if the person
   wants them to add items too (run it again to change what a member has).
   ```bash
   atagent space add at:space/did:plc:alice/com.example.lists.list/groceries bob.example.com --can-write
   ```
   `atagent space show <space>` reports `kind`, `whoCanRead`, `members` and
   `writers`.

## Member: read and add

1. **Sign in for that one Space:**
   ```bash
   atagent login bob.example.com --space at:space/did:plc:alice/com.example.lists.list/groceries --read --write com.example.lists.item
   ```
2. **Read it.** `atagent ls <space>` lists every writer's records, each
   fetched from that member's own server and checked against their key.
   `incomplete` names anyone who could not be read.
3. **Add an item:** `atagent create com.example.lists.item item.json --space <space>`.
   Look at `seenByOthers`: `true` means the Space counts you as a writer;
   `false` means it is saved on your server but nobody else will see it
   until the owner gives you write access; `"unchecked"` means the sign-in
   could not tell.

**Removing a member:** tell the person who loses access first, then run
`atagent space remove <space> bob.example.com --confirm`. It stops them
reading from then on; it does not take back what they already read.

## What to tell people

- First, when it applies: `seenByOthers` is not `true`, or a listing has
  `incomplete`.
- The Space address, who can read it now (`whoCanRead`), and that private
  means access control, not encryption.
- Which account acted, and how to reverse it: `atagent undo <logId>` for an
  item; a change to the Space itself is logged, and `undo` names the
  command that reverses it.
- After `space add`: the member was not told; pass on the address.

## What can go wrong

| Error | Fix |
| --- | --- |
| `KeyNeeded` | the sign-in covers one key: pass the `--key` from the hint |
| `ScopeMissing` | ask the person; the hint has the `atagent login` |
| `SpaceUnreachable` | no such Space, or this account may not read it: check the address with whoever shared it |
| `NotSpaceOwner` | only the owner changes members or policy: ask the owner |
| `NotShared` | a personal Space: `space policy <space> --members` if the person wants to share it |
| `ConfirmNeeded` | tell the person what is lost; with their yes, add `--confirm` |
| `SpaceIsOpen` | anyone can read it: tell the person; with their yes, add `--public` |
| `HandleUnverified` | use the DID the person confirms |
| `AccountAmbiguous` | use the account the person named (`--as`), or ask |

---

Next: [Mirror and query records](mirror-and-query-records.md)
See also: [Private data](../concepts/private-data.md), [atproto-spaces skill](../../skills/atproto-spaces/SKILL.md), [space](../reference/commands.md#space), [create](../reference/commands.md#create)
