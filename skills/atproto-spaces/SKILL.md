---
name: atproto-spaces
description: Use when a person wants something on atproto kept private, "just for me", or shared with named people only; when asked to save anything sensitive to an account (a password, a PIN or door code, an ID or card number, health or money details); when a task mentions a Space, permissioned data, an at:space/ address, members, or --space; or when a command fails with SpaceUnreachable, SpaceNotFound, NotSpaceOwner, NotShared, KeyNeeded or ConfirmNeeded.
---

# Private data on atproto: Spaces

A Space holds records that only its owner, or the members the owner lists,
can read. `atagent` makes, shares, reads and writes Spaces. The commands, the
sign-in and every error are in `atagent help space`: read it before your
first Space command. This skill is the judgement the tool cannot make.

**REQUIRED BACKGROUND:** atproto-start. Signing in: atproto-session.

## Private is not secret

A Space is access control, not encryption. The servers that hold its records
can read them. So can every app approved for that type of Space, and the app
that defines the type shows them as its own data: a note saved as a list item
appears in the lists app.

**Tell first, write after.** When what is being saved is sensitive, or the
person asks for more than a Space gives ("only I can ever see it", "secure",
"safe", "secret"), nothing is written until they have heard the paragraph
above from you, in plain words, and said yes to that.

Sensitive means it would harm the person if a server operator or an approved
app read it: ID and account numbers, health, money, where someone is. If it
opens something by itself (a password, a PIN, an alarm or door code, a
recovery phrase, a card number), say also that a Space is the wrong place for
it and a password manager is the right one.

If you cannot reach the person, the write waits. Report what you would do
and what you need from them. Keep the value out of files you leave behind.

| Thought | Reality |
| --- | --- |
| "They asked for exactly this" | They asked believing private means only them. Correct that first; then it is their choice. |
| "I can't ask them right now" | Then it waits. A late answer costs little; a secret on a server cannot be taken back. |
| "It's a personal Space, nobody else is in it" | The server and every approved app still read it. |
| "I'll put the warning in my report" | A warning after the write is a notice, not a choice. |
| "I can delete it if they object" | Deleting does not un-read it. |

An ordinary private thing (a to-do, a gift list) needs no question. Write it.

## Use a type for what it is for

A Space's type belongs to an app, and that app shows what is in it. Putting
something there that the app's records are not for (a note kept as a list
item) is the person's choice, not yours: say what it will look like before
you write. Do not invent a type (atproto-apps).

## Tell the person

After a private write or a change to a Space, your report has:

- the Space address, and who can read it now (`whoCanRead`)
- that private means access control, not encryption
- which account acted, and how to reverse it
- after `space add`: the new member was not told. Give the person the
  address to pass on; the member's own agent needs its own sign-in
- first, when it applies: `seenByOthers` is not `true` (others may not see
  what you wrote), or a listing has `incomplete` (you have not seen it all)

A refusal (`ConfirmNeeded`, `NotSpaceOwner`, `SpaceUnreachable`,
`ScopeMissing`) is a decision for the person or the Space's owner. The hint
says what to ask them.
