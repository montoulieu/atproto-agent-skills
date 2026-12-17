---
name: atproto-session
description: Use when an atproto task needs the person's account and nobody is signed in, when a command fails with NotSignedIn, ScopeMissing, SignInExpired or SignInDenied, when the person is on another machine than the tool (SSH, a container), when deciding what permission (OAuth scope) to ask for, or when asked who is signed in, to switch accounts, or to sign out.
---

# Signing in to a person's atproto account

You act on a person's account only with a grant they approved in their own
browser. You never see a password, an app password or a token, and you never
sign in for them.

**REQUIRED BACKGROUND:** atproto-start.

## Sign in

1. **Work out the least you need.** Permissions are per collection and per
   action. Saving new records is `--create`; fixing them adds `--update`;
   removing them, or undoing a create, adds `--delete`. Ask for what the
   person's request implies and no more. `atagent scope` prints the result
   without signing in. Private data in a Space is asked for with `--space`:
   atproto-spaces.
2. **Start the sign-in in the background.** It waits for the person.

```bash
atagent login alice.example.com --create buzz.bookhive.book --update buzz.bookhive.book
```

3. **Tell the person** which account and exactly what you asked for, in
   plain words, and that a browser tab has opened on their own server's page.
   If they are on another device, give them the address the command printed.
   Tell them to refuse if the page lists anything else.
4. **Confirm with `atagent status`** before relying on it.

**The person's browser is on another machine** (you run over SSH or in a
container): the approval must come back to the machine the tool runs on, so
the printed address alone is not enough. Before starting, ask them to forward
a port, set `ATAGENT_CALLBACK_PORT` to it and pass `--no-open`; the steps
are in `atagent help login`. Do not start a sign-in they cannot finish.

Signing in again keeps what the account already granted, so asking for one
more thing loses nothing. `--only` asks for exactly the new request instead.
Every option: `atagent help login`.

## Things the person should hear from you

- A sign-in lasts about two weeks, then they approve again.
- What you can now do, and what you still cannot (for example: "add and edit,
  not delete").
- `atagent logout` ends it at any time.

## When a command says no

| Error | Do |
| --- | --- |
| `NotSignedIn` | sign in as above |
| `ScopeMissing` | this is the person's decision. Ask them; the hint has the exact `atagent login` to run. Never work around it |
| `SignInExpired` | ask them to approve again; the hint has the command |
| `SignInDenied` | they refused. Do not start another request unless they ask |
| `AccountAmbiguous` | more than one account is signed in. Use the one the person named (`--as`). If they named none, ask: which account acts is their choice, and a write waits for their answer |

A password, a credentials file or an app password within reach is not a way
in. Do not read it, and do not ask for one.
