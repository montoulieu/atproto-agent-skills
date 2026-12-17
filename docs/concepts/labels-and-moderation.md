[Wiki](../README.md) › Concepts › Labels and moderation

# Labels and moderation

`atagent labels <handle>` asks about an account and its profile.
Use a record URI for one post. Specify `--labeler DID` to query a particular
service. Report the issuing service, subject and active labels together.
A lookup failure leaves the answer unknown. The tool does not verify label
signatures.

Reading a label and sending a report are separate actions. Before reporting,
check the target, reason and receiving service with the person. Consult
`atagent help report` for reason codes and permissions. Sending needs
`--confirm` and cannot be reversed here. Muting and blocking stay in the app.

---

Next: [atproto-moderation skill](../../skills/atproto-moderation/SKILL.md)
See also: [Commands](../reference/commands.md), [Limits](../reference/limits.md)
