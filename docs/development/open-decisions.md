[Wiki](../README.md) › Development › Open decisions

# Open decisions

This register keeps decision numbers stable so links from other docs do not break. Items resolved in 0.2.1 are marked as such rather than deleted.

1. **Distribution** *(Open).* The GitHub repository ships a bundled CLI and host manifests. Standalone npm and Homebrew distribution remain open.
2. **A hosted sign-in client** *(Open)*, for sessions longer than two weeks.
3. **MCP** *(Resolved in 0.2.1).* Shipped as a [local stdio server](../mcp.md).
4. **The name** *(Open).* Before publishing broadly, check that `atagent` does not clash with similarly named atproto projects.
5. **One plugin or two** *(Open).* Claude Code's documentation says claude.ai and Cowork do not install a plugin that has a `bin/` folder. A command-line tool cannot run there anyway, but it means the skills cannot be installed there from this plugin. Splitting the tool and the skills would fix it.
6. **Permission sets** *(Partially resolved).* Supported for RPC via `include:` grants. Prefer requesting a single method when that is enough.
7. **Checking references** *(Open).* A reply names its parent and root as an address and a content ID. The tool does not yet check that the ID is the live one.
8. **Live updates for `atagent db`** *(Partially resolved).* Bounded `atagent watch --into <app>` applies public changes to a local database. Always-on live indexing remains out of scope for `atagent` and is left to app-level indexers (`atproto-app-index`).
9. **A timestamp check** *(Resolved).* A new record's `createdAt` must be within ten minutes of the clock, or carry `--as-dated`.
10. **Holding a sensitive write when the person said "no questions"** *(Open product decision).* The skill makes the agent wait until the person has heard what private means. In the pressure trial that leaves someone landing without the codes they asked to have saved. That seems right for a card PIN, and it is a product decision more than a technical one. See [the Spaces trials](trials.md#spaces).
11. **What `space add` gives by default** *(Resolved).* Read only by default; pass `--can-write` to allow writing.
12. **Spaces in the local database** *(Open).* `atagent db sync` mirrors public collections only; private Space mirroring needs retention and revocation rules first.
13. **Dependency advisory** *(Open to recheck).* The CLI overrides Zod to 4.6.7 for GHSA-mrhx-c7xc-m3w5. Recheck the lockfile with `npm audit` before removing the override.
14. **Whose name the agent writes under in a shared Space** *(Open product decision).* Today the agent signs in as the person, so what it adds to a shared list is the person's record and the other members cannot tell an agent wrote it. The alternative is the agent's own account, added as a member and linked to its owner, which needs somewhere to create agent accounts.
15. **Schema authority** *(Partially resolved).* A domain owner can publish schemas with `atagent schema publish`. Choosing a shared namespace for portable agent memory remains open.
16. **Checking public records against the account's signature** *(Partially resolved).* `atagent get`, `atagent agent` endorsements, and `atagent export` verify repository commit signatures and MST proofs against `#atproto` when the server supplies a proof (`RecordUnverified` / `ExportUnverified` on tampered proofs). Without a proof, `get` marks its result `"verified": false` with an `unverifiedReason` and a `note:`, and an endorsement is `unverified`, never `confirmed`; and `atagent labels` verifies signed labels against `#atproto_label`. Bulk listings (`ls`) and Jetstream `watch` events remain unverified.
17. **Author and licence** *(Resolved in 0.2.2).* The licence is MIT OR Apache-2.0. The plugin and package author is `montoulieu`; `plugin.json` is the source and `npm run manifests` copies it to the hosts that take one.

---

Next: [Wiki home](../README.md)
See also: [Roadmap](roadmap.md), [Coverage](coverage.md), [Design decisions](design-decisions.md)
