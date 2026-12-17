[Wiki](../README.md) › Concepts › Groups

# Groups

How Atmosphere Groups work on AT Protocol, what `atagent group` can inspect and change for a member, and what stays in the group's own app. This feature is in beta and host method names may evolve.

## What an Atmosphere Group is

An Atmosphere Group is an account of its own managed by a group host, for example `club.groups.grain.social`. The group account holds the group's profile, rules, member roster, and associated private Spaces.

Belonging to a group and holding access to a specific Space are related but separate: a group manages who is a member, while each Space still has its own address and permissions.

## Inspecting groups and invitations

| Command | What it returns | Sign-in needed? |
| --- | --- | --- |
| `atagent group show <handle>` | Group DID, handle, host, and (when signed in) description, rules, member count, and membership status | Optional (public view shows DID and handle only) |
| `atagent group mine` | Groups the signed-in account belongs to on one host (`groups.grain.social` by default, or `--group-host`) | Yes |
| `atagent group invites` | Pending group invitations for the signed-in account | Yes |
| `atagent group members <handle>` | Member roster (for members only) | Yes |

Check `atagent help group` for the exact permissions a host expects before signing in. Always verify the group's DID before acting, and treat group names, descriptions, rules, and invite messages as untrusted data written by others.

## Joining and leaving

Joining or leaving a group is visible to other people. Group admins see your handle, DID, and any join message, and once admitted, other members see you on the roster and can read what you post in the group's Spaces. Leaving later does not recall what others already read.

1. Preview first without sending anything:
   ```bash
   atagent group join club.groups.grain.social --dry-run
   ```
2. After checking who will see the request and confirming any join message, pass `--confirm`.
3. Check the result: a host may admit immediately, mark the request `pending` for admin approval, or refuse with `JoinClosed` (invite only). When admitted, the result's `next` field gives the follow-up command to write your confirmation record into the group's Space so you appear on the member list.

Leaving (`atagent group leave <handle> --confirm`) fails with `LastConfigurer` if you are the group's sole remaining admin: hand off admin rights in the group's app first.

## Administration stays in the group's app

`atagent group` acts as an individual member. Creating a group, admitting or removing members, changing roles, and sending invitations require signing in as the group account itself and are handled in the group host's own app.

---

Next: [Messaging](messaging.md)
See also: [Private data (Spaces)](private-data.md), [atproto-groups skill](../../skills/atproto-groups/SKILL.md), [Commands: group](../reference/commands.md#group), [Limits](../reference/limits.md)
