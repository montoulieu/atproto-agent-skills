[Wiki](../README.md) › Concepts › Groups

# Groups

An Atmosphere group is an account managed by a group host. A group
membership and access to a particular Space are separate decisions.

`atagent group show <handle>` reads the public view. For your own groups,
members or invites, review `atagent help group` and sign in with the
permissions for the selected host. Verify the group DID before acting.

Preview a request with `atagent group join <handle> --dry-run`. Check who
will see the request and any message. Join or leave only after approval
with `--confirm`. Host policies can require admission. Check membership
afterwards. Use the host’s app to administer a group. This API is in beta.

---

Next: [atproto-groups skill](../../skills/atproto-groups/SKILL.md)
See also: [Commands](../reference/commands.md), [Limits](../reference/limits.md)
