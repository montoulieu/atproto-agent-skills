[Wiki](../README.md) › Development › Roadmap

# Roadmap

See [Coverage](coverage.md) for what ships in 0.2.2. These are remaining
questions and candidates for future work.

## Building apps

The [app design guide](../concepts/app-design.md) links the six skills
for design, schema authoring, servers, indexing, testing and shipping.
Two proposed follow-ups are `atproto-agent-identity-ui` for attribution and
`atproto-app-as-skill` for exposing an app's workflows to other agents.

## Data and identity

- Decide how an agent gets its own account and how a shared Space identifies
  which changes an agent made.
- Extend signature checks to bulk listings and streams. `atagent get`,
  `agent`, `export` and `labels` verify signatures; `ls` listings and
  Jetstream events from `watch` are still unverified. Check whether
  references remain current.
- Evaluate persistent indexing beyond bounded watches. Address recovery from
  stream gaps and deletion propagation before running an unattended service.
- Explore Space files, private mirrors and app-managed membership. Define
  revocation and local retention rules before copying private data.
- Decide whether local memory should be portable across devices and who
  would publish the corresponding schema.

## MCP and plugins

The [stdio server](../mcp.md) ships with the plugin. See [host checks](../install-notes.md) for outstanding interactive tests.
A hosted service would need its own identity, storage and consent model.

## Integration checks

The [production check](testing.md#production-check) covers browser sign-in,
a timeline query and public create and undo. Future checks should cover
cross-server Spaces, managed policies, production token rotation and
revocation while a client is running. Use dedicated accounts and explicit
consent for tests that affect other people.

---

Next: [Open decisions](open-decisions.md)
See also: [Coverage](coverage.md), [Design decisions](design-decisions.md), [Skills](../reference/skills.md)
