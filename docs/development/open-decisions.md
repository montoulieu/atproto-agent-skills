[Wiki](../README.md) › Development › Open decisions

# Open decisions

This register keeps decision numbers stable for links. Resolved items
record the behavior in 0.2.1.

1. **Distribution.** The GitHub repository ships a bundled CLI and host
   manifests. Standalone npm and Homebrew distribution remain open.
2. **A hosted sign-in client**, for sessions longer than two weeks.
3. **MCP.** Shipped as a [local stdio server](../mcp.md).
4. **The name.** Before publishing, check that `atagent` does not read as a
   confusion with similarly named atproto projects.
5. **One plugin or two.** Claude Code's documentation says claude.ai and
   Cowork do not install a plugin that has a `bin/` folder. A command-line
   tool cannot run there anyway, but it means the skills cannot be installed
   there from this plugin. Splitting the tool and the skills would fix it.
6. **Permission sets.** Supported for RPC via `include:` grants. Prefer
   a single method when that is enough.
7. **Checking references.** A reply names its parent and root as an address
   and a content id. The tool does not yet check that the id is the live
   one.
8. **Whether `atagent db` should follow accounts live** (firehose or
   Jetstream, the network's live streams of changes) or stay a pull-only
   mirror and leave live data to `atproto-app-index`.
9. **A timestamp check.** Decided and built: a new record's `createdAt`
   must be within ten minutes of the clock, or carry `--as-dated`.
10. **Holding a sensitive write when the person said "no questions".** The
    skill makes the agent wait until the person has heard what private
    means. In the pressure trial that leaves someone landing without the
    codes they asked to have saved. That seems right for a card PIN, and it
    is a product decision more than a technical one. See
    [the Spaces trials](trials.md#spaces).
11. **What `space add` gives by default.** Decided and built: read only,
    and `--can-write` to allow writing.
12. **Spaces in the local database.** `atagent db sync` mirrors public
    collections only.
13. **Dependency advisory.** The CLI overrides Zod to 4.6.7 for
    GHSA-mrhx-c7xc-m3w5. Recheck the lockfile with `npm audit` before
    removing the override.
14. **Whose name the agent writes under in a shared Space.** Today the agent
    signs in as the person, so what it adds to a shared list is the
    person's record and the other members cannot tell an agent wrote it.
    The alternative is the agent's own account, added as a member and
    linked to its owner. That needs somewhere to make agent accounts, which
    this repo does not do. A product decision.
15. **Schema authority.** The domain owner can publish with `schema publish`.
    Choosing a namespace for shared memory remains open.
16. **Checking public records against the account's signature.** A record
    in a Space is verified against its author's key. A public record is
    read from the account's own server and trusted as that server's
    answer. Verifying it needs the repository proof for each read.
17. **Author and licence.** The licence is MIT OR Apache-2.0. The author is
    not set.

---

Next: [Wiki home](../README.md)
See also: [Roadmap](roadmap.md), [Coverage](coverage.md), [Design decisions](design-decisions.md)
