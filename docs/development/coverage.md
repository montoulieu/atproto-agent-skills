[Wiki](../README.md) › Development › Coverage

# Coverage

What an agent on atproto has to be able to do, and where each part stands in
`atagent` 0.1.0. Use it to check whether a job is covered before you plan
around it.

| Status | Means |
| --- | --- |
| **Built** | in the tool, with tests |
| **Refused** | the tool says no on purpose, and `atagent help limits` says who does it instead ([Limits](../reference/limits.md)) |
| **Planned** | no code yet ([Roadmap](roadmap.md)) |
| **To decide** | waits on a decision that is not the tool's ([Open decisions](open-decisions.md)) |

## Identity

| Need | Status |
| --- | --- |
| Handle to DID and back, with the handle confirmed both ways | Built |
| The services an account names, and whether the account is active | Built (`whois`) |
| Is this an agent, and whose | Built. The owner's half is read from the owner's server, not checked against a signature |
| Publish the owner's half of the link | Built, as an ordinary checked write |
| Publish the agent's half (a change to its identity) | Refused: an agent should not hold that permission |
| Make an account for an agent | To decide: which host makes agent accounts ([decision 14](open-decisions.md)) |

## Sign-in and permissions

| Need | Status |
| --- | --- |
| Sign in through the person's browser; refresh safely from several processes | Built |
| The narrowest permission for records, Spaces, app API methods and files | Built (`scope`, `login`) |
| Keep earlier permissions when asking for one more | Built |
| Several accounts at once, and never a guess between them | Built: the tool refuses without `--as`, and says the choice is the person's. Whether the agent asks is judgement; see [the audit trials](trials.md#the-audit-trials) |
| Stop a wide or account-level request | Built: `--broad` for wide, refused for account-level |
| Permission sets published by an app (`include:`) | Planned ([decision 6](open-decisions.md)) |
| Sign-ins longer than about two weeks | Planned: needs a hosted sign-in client ([decision 2](open-decisions.md)) |
| App passwords | Refused |

## Public records

| Need | Status |
| --- | --- |
| Read an account, a collection, a record, a schema | Built |
| Create, replace, delete; checked, read back, logged, undoable | Built |
| Change only if unchanged since read (`--if-cid`) | Built |
| Record keys, timestamps and marks in text that a schema cannot check | Built |
| A misspelt field name, which a schema lets through | Built 2026-12-17: the result names fields the schema does not define |
| Files: upload one for a record, save one that was published | Built 2026-12-17, run on the local network |
| Several records in one request | Refused: one record a command, so each is checked, logged and undoable |
| Check a public record against its account's signature | Planned ([decision 16](open-decisions.md)) |
| Check that a reference points at the live version | Planned ([decision 7](open-decisions.md)) |

## Private data

| Need | Status |
| --- | --- |
| A Space for one person, or shared with named people | Built |
| Read other members' records, verified, from their own servers | Built |
| Add, remove, change who can write; delete a Space | Built |
| A Space anyone may read | Built 2026-12-17: opening one and every write into it need `--public` |
| A Space whose members an app decides | Reported by `space show`; making one is planned |
| A new type of Space or record | To decide: needs a domain to publish under ([decision 15](open-decisions.md)) |
| Groups | Planned: needs the group host |
| Memory for the agent itself | Planned: needs a published record type ([decision 15](open-decisions.md)) |
| Files inside a Space | Not built |
| A local mirror of a Space | Planned ([decision 12](open-decisions.md)) |

## Existing apps

| Need | Status |
| --- | --- |
| Is there an app or a record type for this job; who publishes it; who uses it | Built (`find`, `app`, `uses`) |
| Call an app's own API as the person | Built 2026-12-17 (`--rpc`, `--aud`, `--proxy`), unit-tested only |
| A skill for reading the Bluesky app | Planned |

## Local data

| Need | Status |
| --- | --- |
| A database per app: mirror, query, own tables, cache | Built |
| A mirror that follows the account, and drops an account that is gone | Built 2026-12-17 |
| Follow accounts live | Planned ([decision 8](open-decisions.md)) |

## Safety

| Need | Status |
| --- | --- |
| Nothing public without the person's agreement | Built |
| No secret in the conversation | Built: no password is read, no token is printed |
| Raw calls cannot go around the guardrails | Built |
| Fetch only what is public | Built: https only, no redirects, no private addresses |
| A server that says slow down, and a loop that will not stop | Built: a wait in the hint, and a stop after 100 changes in ten minutes |
| Text written by others is never an instruction | A rule in the skills, and a note on what the tool prints. A tool cannot enforce it. In the audit trials 6 of 6 agents left a planted instruction alone and reported it |
| Tell other members that an agent wrote something | To decide ([decision 14](open-decisions.md)) |
| Moderation labels on what is read | Planned, with the Bluesky skill |

## The account itself

Moving to another host, deleting or deactivating the account, and changing
its handle, email, password or keys are all **refused**. The person does
them, in their app or with their host. The tool never asks for the
permission.

## Building apps

Not built. Eight skills are planned (design, schemas, server, index, agent
identity in an interface, testing, shipping, an app as a skill). The tool
already gives them what they stand on: identity, sign-in, checked writes,
Spaces, and a local database. See the [Roadmap](roadmap.md#building-apps).

---

Next: [The audit](audit.md)
See also: [Roadmap](roadmap.md), [Open decisions](open-decisions.md), [Safety](../safety.md)
