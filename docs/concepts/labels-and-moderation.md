[Wiki](../README.md) › Concepts › Labels and moderation

# Labels and moderation

How moderation labels work on AT Protocol, how `atagent labels` inspects them, how authors self-label sensitive posts, and what `atagent report` does (and refuses to do).

## What a label is

On AT Protocol, moderation is separated from hosting. Independent moderation services called **labelers** publish signed labels about accounts and records (such as `!hide`, `!warn`, `spam`, or `graphic-media`). Authors can also attach self-labels to their own posts when posting adult or graphic content.

A label is always a claim made by a specific service, not a universal fact. Two labelers can disagree about the same post, and apps decide how to act on the labelers a person subscribes to.

## Inspecting labels

Reading labels needs no sign-in:

```bash
atagent labels alice.example.com
atagent labels at://did:plc:alice/app.bsky.feed.post/3n46pzgssx225
```

- Pass a handle or DID to check an account and its profile, or an `at://` URI to check one record.
- Pass `--labeler <did>` to ask a specific labeler service instead of the default.
- Always read the issuing service (`src`), the subject, and the active labels together. If a lookup fails, the result is unknown rather than "no labels."
- Signed labels are verified against the labeler's `#atproto_label` key (`verified: true`). Labels with invalid signatures are dropped and counted in `unverified`; unsigned labels show what the service returned.

When reading through `atagent bsky`, `!hide` labels withhold the item (`hidden: true`, with `why` naming the service) and `!warn` / adult labels attach a `warning` list. An account with `!no-unauthenticated` has asked not to be shown to logged-out viewers.

## Self-labelling your own posts

When publishing a post that contains adult, nude, or graphic material, include a self-label in the record before calling `atagent create` so other apps show a warning:

```json
"labels": {
  "$type": "com.atproto.label.defs#selfLabels",
  "values": [{ "val": "graphic-media" }]
}
```

Standard self-label values for posts are `porn`, `sexual`, `nudity`, and `graphic-media`.

## Reporting an account or record

`atagent report` sends a moderation report to a labeler or moderation service as the signed-in person. Because a report goes to human moderators and **cannot be withdrawn** through this tool, it has strict guards:

- It requires a sign-in covering moderation reports for the target service.
- Use `--dry-run` to preview the exact target, reason (`spam`, `violation`, `misleading`, `sexual`, `rude`, or `other`), explanation (`--text`), and receiving service.
- Actually sending requires `--confirm` (without it, the tool refuses with `ConfirmNeeded`).
- If the service refuses a reason or subject type (`ReportNotAccepted`), do not switch to a different reason to force it through. If the connection drops after sending (`OutcomeUnknown`), do not resend blindly.

## What stays in the app

`atagent` does not block or mute accounts, change moderation settings, or manage labeler subscriptions. The person handles those directly in their Bluesky app.

---

Next: [Memory](memory.md)
See also: [Reading Bluesky](bluesky.md), [atproto-moderation skill](../../skills/atproto-moderation/SKILL.md), [Commands: labels](../reference/commands.md#labels), [Commands: report](../reference/commands.md#report)
