[Wiki](../README.md) › Guides › Link an agent to its owner

# Link an agent to its owner

How an agent account and its owner publish the two halves of the link that
says whose agent it is, and how to check and withdraw it.

**When to use it:** a person wants their agent's account linked to their
own, or asks whether an agent really belongs to someone. The link follows
the ident.link draft. A confirmed link says who an agent belongs to. It
grants the agent nothing: it is not a permission, and not proof that a
given record was written on the owner's instruction.

**What you need:** two public halves, each published by the side it belongs
to. The owner's half needs a sign-in as the owner with permission to create
(and, to withdraw it, delete) `link.ident.endorsement` records.

## Steps

1. **See where it stands.**
   ```bash
   atagent agent scout.example.com
   ```
   With no link yet, `isAgent` is false. A claimed owner shows as
   `unconfirmed` when only the agent's half exists.
2. **The agent's half.** The agent's DID document lists
   `https://ident.link/agent-of/<owner DID>`. This is an identity change,
   made with the tools of the server that hosts the agent's account, by
   whoever controls that account. `atagent` does not do it, and an agent
   should not hold permission to change its own identity.
   `atagent whois scout.example.com` shows the claim under `agentOf`.
3. **Get both DIDs.** `atagent whois` on each account gives its `did`. Below,
   `did:plc:AGENT` stands for the agent's DID.
4. **Sign in as the owner.** The owner approves in their own browser:
   ```bash
   atagent login alice.example.com --create link.ident.endorsement --delete link.ident.endorsement
   ```
5. **Publish the owner's half.** An endorsement record in the owner's
   repository, keyed by the agent's DID. The schema is not published on the
   network yet, so pass the copy from the ident.link draft that sits next to
   the identity skill (the path is from the repository root):
   ```bash
   echo '{"agent":"did:plc:AGENT"}' | atagent create link.ident.endorsement - --public --rkey did:plc:AGENT --schema skills/atproto-identity/link.ident.endorsement.json
   ```
   The record is public. The result lists the type under
   `unpublishedSchemas`, since it was checked against a local file.
6. **Check.** `atagent agent scout.example.com` now reports `isAgent: true`,
   with the owner `confirmed`.
7. **Withdraw it,** when the owner wants to: `atagent undo <logId> --public`,
   or `atagent delete <uri> --public` with the record's address. The owner
   then shows as `unconfirmed` again.

## What to tell the person

- That the endorsement is a public record in their repository, its
  address, and how to withdraw it.
- That the link says whose agent it is and grants nothing.
- When reporting on an agent: `confirmed` is "an agent of <owner>";
  `unconfirmed` is not linked, since anyone can claim any owner; `unknown`
  means the owner's server could not be reached, which is never a "no".

## What can go wrong

| Error or status | Fix |
| --- | --- |
| `ScopeMissing` | the sign-in does not cover the endorsement: ask the owner to sign in as in step 4 |
| `LexiconUnresolved` | pass `--schema` as in step 5 |
| `PublicNotAcknowledged` | the record is public: with the owner's yes, add `--public` |
| `RecordExists` | a different endorsement already has that key: `atagent get` it before changing anything |
| `unknown` | the owner's server did not answer: try again later |

This was run end to end on the local test network
([checks/README.md](../../checks/README.md), step 7).

---

Next: [Commands](../reference/commands.md)
See also: [Identity and agents](../concepts/identity-and-agents.md), [atproto-identity skill](../../skills/atproto-identity/SKILL.md), [agent](../reference/commands.md#agent), [create](../reference/commands.md#create)
