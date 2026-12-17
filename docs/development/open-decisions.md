[Wiki](../README.md) › Development › Open decisions

# Open decisions

Questions the tool cannot settle by itself, as of version 0.1.0. They are
numbered so other pages can cite them; 9 and 11 are decided and built, and
stay here so the numbers do not move.

1. **Where the tool is published.** Today it is run from this repo. An npm
   package would make `npx atagent` work anywhere. The name `atagent` was
   free on npm and Homebrew when checked on 2026-12-16; nothing has claimed
   it.
2. **A hosted sign-in client**, for sessions longer than two weeks.
3. **An MCP surface** (`atagent mcp`), offering the same guarded commands as
   MCP tools. See the [Roadmap](roadmap.md#an-mcp-mode).
4. **The name.** Before publishing, check that `atagent` does not read as a
   confusion with similarly named atproto projects.
5. **One plugin or two.** Claude Code's documentation says claude.ai and
   Cowork do not install a plugin that has a `bin/` folder. A command-line
   tool cannot run there anyway, but it means the skills cannot be installed
   there from this plugin. Splitting the tool and the skills would fix it.
6. **Signing in with a permission set** (`include:`), once it can be checked.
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
13. **A dependency advisory.** `npm audit` reports a zod advisory
    (GHSA-mrhx-c7xc-m3w5, memory use on oversized input, zod below 4.6.6)
    through `@atproto/lexicon` and `@atproto/oauth-client-node`, with no
    fixed release of those packages on 2026-12-17. The tool validates
    records the agent wrote and servers it chose to call, so the exposure
    is small, but it should be re-checked before publishing.
14. **Whose name the agent writes under in a shared Space.** Today the agent
    signs in as the person, so what it adds to a shared list is the
    person's record and the other members cannot tell an agent wrote it.
    The alternative is the agent's own account, added as a member and
    linked to its owner. That needs somewhere to make agent accounts, which
    this repo does not do. A product decision.
15. **A domain to publish schemas under.** Private data in production needs
    a published Space type, and memory needs a published record type. Both
    are records under a domain someone controls. The tool cannot choose
    that domain, so it does not publish schemas yet.
16. **Checking public records against the account's signature.** A record
    in a Space is verified against its author's key. A public record is
    read from the account's own server and trusted as that server's
    answer. Verifying it needs the repository proof for each read.
17. **Author and licence.** The licence is MIT OR Apache-2.0. The author is
    not set.

---

Next: [Wiki home](../README.md)
See also: [Roadmap](roadmap.md), [Coverage](coverage.md), [Design decisions](design-decisions.md)
