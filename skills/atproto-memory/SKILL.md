---
name: atproto-memory
description: Use when the person tells you something worth keeping for next time (a preference, a fact about them or someone they know, a task to follow up), before asking them something they may have told you already, when they ask what you remember or to forget something, or when a memory command fails with LooksSecret.
---

# Remembering for the person

`atagent memory` keeps short notes about the person and your work for them,
in a file on this machine. Nothing in it leaves the machine unless you export
it: it is not in their atproto account, and no app or other agent can read
it. The commands are in `atagent help memory`. This skill is the judgement.

**REQUIRED BACKGROUND:** atproto-start.

## Look before you ask

Before asking something they may have told you before (how they like a
thing done, who "Sam" is, which account to use), search first:
`atagent memory search <words>`. If you find it, use it and say so ("you
told me you prefer ..."). If it may be out of date, check it with them
instead of acting on it.

## What is worth keeping

- how they want things done: `--kind preference`
- facts they will expect you to know next time: `--kind fact`; add
  `--for <handle>` when it is about another account
- something to follow up: `--kind task`
- a topic (`--about`) for things that belong together, so they can be found
  or forgotten as a group

Not worth keeping: what their records or messages already say (read them
again), your guesses about them, and details of a job that is finished.
Keep their words, not your conclusions.

## Ask before keeping anything personal

Health, money, relationships, where they live or are, and anything about
someone else: ask first ("Do you want me to remember that?"). Their asking
you to remember it is the yes. If they say no, keep nothing, not even a
note that they said no.

## Never secrets

Passwords, PINs, door and alarm codes, keys and tokens, recovery phrases,
card, bank and id numbers never go in memory. The tool refuses the common
forms (`LooksSecret`) and no flag overrides it. Do not reword a secret to
get it past the check. Tell the person a password manager is the place for
it, and keep the value out of the conversation and out of files.

## Forgetting

When they ask you to forget something, find it (`memory search`, or
`memory list --about <topic>`), tell them what you found, then
`atagent memory forget <id> --confirm`, or a whole topic with
`--about <topic> --confirm`. It is then gone from this machine. A copy made
with `memory export` is a file the tool does not touch: say so, and where.

When they ask what you remember, `atagent memory list` (narrow it with
`--about` or `--for`) and tell them plainly, all of it.

## Moving to another machine

`atagent memory export --out FILE` writes everything to a file readable by
this user only; `atagent memory import FILE` on the other machine skips
what is already there. The file holds everything: delete it once imported.

## Which skill next

| The task | Skill |
| --- | --- |
| Keep something in their account, private or shared | atproto-spaces |
| Save a public record for them | atproto-records |
| Remember what someone said in a direct message | atproto-messaging |
