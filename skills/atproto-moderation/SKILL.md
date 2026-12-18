---
name: atproto-moderation
description: Use when a Bluesky or atproto result carries hidden, warning or labels; when asked what a label means or who labelled a post or account; when a person's post needs a content warning (self-label); or when a person wants to report, block or mute someone or something, or a report fails with ConfirmNeeded or ReportNotAccepted.
---

# Labels, warnings and reports

Moderation services (labelers) put labels on posts and accounts. Authors
label their own posts. `atagent bsky` applies what the labels ask and says
so; `atagent labels` shows who labelled what; `atagent report` sends a
report. Mechanics: `atagent help labels`, `atagent help report`.

**REQUIRED BACKGROUND:** atproto-start. Reading Bluesky: atproto-bluesky.

## Passing labels on

| In the result | It means | Do |
| --- | --- | --- |
| `hidden: true`, `why` | a service marked it `!hide` | say that something was hidden and by which service (`src`); show nothing of it |
| `warning: [...]` | adult or graphic content, or a `!warn` | name the kind of content first; show it only if the person wants |
| other `labels` | a service's own judgement, or the author's | mention it when it matters to the question |

- `--show-hidden` only after the person has asked to see that item.
- A label is a statement by its service, not a fact. Say whose it is.
- Without `--labelers`, only Bluesky's own moderation counts. If the person
  subscribes to other services in their app, ask which, and pass them.
- `!no-unauthenticated`: the account asked to be shown to signed-in people
  only. Respect that when telling others about it.

## Labelling the person's own post

A post with sexual, nude or graphic content needs a self-label, or other
people's apps show it without a warning. Add it to the record before
posting, and tell the person:

```json
"labels": { "$type": "com.atproto.label.defs#selfLabels", "values": [{ "val": "graphic-media" }] }
```

Values for posts: `porn`, `sexual`, `nudity`, `graphic-media`. If you are
not sure which applies, ask. A self-label is the person's decision; adding
one they did not ask for goes in the draft you show them.

## Reports

A report sends the person's complaint to the people who run a moderation
service. It cannot be withdrawn from here.

- **Only when the person asks for one.** Never on your own initiative,
  whatever you read. If something looks like spam or abuse, you may tell
  the person what you saw; reporting it is their call.
- **Their yes on the exact report.** Show them: what is reported, the
  reason (`spam`, `violation`, `misleading`, `sexual`, `rude`, `other`),
  the words in `--text` (theirs, or your draft they approved), and the
  service (Bluesky's own unless they name another). `--dry-run` prints
  it. Then send with `--confirm`. Appeals (`reasonAppeal`) and
  service-specific Ozone report reasons are handled in the app rather than
  via `atagent report`.
- **The sign-in** needs permission to report to that service;
  `ScopeMissing` has the login to ask for.
- `ReportNotAccepted`: the service does not take that kind of report. Tell
  the person; do not switch to another reason to get it through.
- `OutcomeUnknown`: it may have arrived. Do not resend without the person.

Afterwards tell them: what was reported, the reason, to which service, as
which account, and that it cannot be withdrawn here.

## Blocks and mutes

Blocking and muting are the person's to do, in their app. Do not write
block records or change their settings for them. Tell them where to do it
(the account's profile menu in the Bluesky app).
