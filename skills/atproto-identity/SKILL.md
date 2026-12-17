---
name: atproto-identity
description: Use when asked who an atproto or Bluesky account is, whether a handle is genuine, whether an account is an AI agent or bot and who it acts for, to verify a claim that an agent belongs to someone, or to link an agent account to its owner (ident.link, agent-of, endorsement).
---

# Who is this, and whose agent is it

An account's permanent name is its DID. Its handle is a domain name it
claims. An agent is an account of its own that publicly names its owner, and
whose owner publicly names it back.

**REQUIRED BACKGROUND:** atproto-start.

## Check an account

```bash
atagent whois alice.example.com
```
```bash
atagent agent scout.example.com
```

| You see | It means | Say |
| --- | --- | --- |
| `handleVerified: true` | the domain points back at this DID | the handle is theirs |
| `handleVerified: false` | it does not | give the DID; do not present the handle as theirs |
| `isAgent: true`, owner `confirmed` | both sides published the link | "an agent of <owner>" |
| owner `unconfirmed` | only the agent claims it | not linked. Anyone can claim any owner |
| owner `unverified` | the owner's record was found, but its server gave no signed proof of it | not linked. Say the link could not be checked, and why (`reason`); never "an agent of <owner>" |
| owner `unknown` | the owner's server could not be reached | not known yet. Never report this as "no" |
| no owners listed | the account does not declare itself an agent | "does not declare itself an agent". This cannot show whether a program writes its records |

Keep the DID when you store or compare identities. Handles change.

## What the link does and does not mean

A confirmed link says who an agent belongs to. It grants nothing: it is not a
permission, and it is not proof that a given record was written on the
owner's instruction.

## Linking an agent to its owner

Two public halves, each published by the side it belongs to:

1. **The agent's half**: its DID document lists
   `https://ident.link/agent-of/<owner DID>`. This is an identity change, made
   with the tools of the server hosting the agent's account by whoever
   controls that account. `atagent` does not do it, and an agent should not hold
   permission to change its own identity.
2. **The owner's half**: an endorsement record in the owner's repository,
   keyed by the agent's DID. Signed in as the owner, with
   `--write link.ident.endorsement` (atproto-session):

```bash
echo '{"agent":"did:plc:AGENT"}' | atagent create link.ident.endorsement - --public --rkey did:plc:AGENT --schema link.ident.endorsement.json
```

The schema is not published on the network yet, so pass the copy that sits
next to this file (`link.ident.endorsement.json`, from the ident.link draft).
Then `atagent agent <agent>` must report `confirmed`. To withdraw the link, the owner deletes the
record (`atagent undo`, or `atagent delete`).
