[Wiki](README.md) › Start here › Install for your agent host

# Install for your agent host

Requires **Node 24 or newer** where your agent host runs its tools. The plugin
packages the bundled `atagent` CLI, its local MCP server, and all 23
[skills](reference/skills.md). Pick one installation method below so your host
does not register duplicate tools.

## Choose a setup

- **Give an agent a link.** Share the [repo prompt](../README.md#or-share-a-prompt-in-chat).
- **Work inside this checkout.** Open a trusted clone of `main`. Codex,
  Gemini CLI and OpenCode can follow `.agents/skills` to the shared
  `skills/` directory. Use the bundled CLI for actions. The link alone
  does not register an MCP server.
- **Use the tools across projects.** Install your host's plugin below.
  Skip a second skills install. Inside the source checkout, Codex may
  list both the installed and project skills.
- **Use a host without plugins.** Choose [skills only](#skills-only)
  or [direct MCP](mcp.md).

## Get a clean copy

```bash
git clone https://github.com/montoulieu/atproto-agent-skills.git
cd atproto-agent-skills
node cli/dist/atagent.mjs --version
node cli/dist/atagent.mjs skills list
```

Expect `0.2.2` and 23 skills. Use Git with symlinks enabled for checkout
discovery. ZIP downloads and some Windows checkouts store the link as
text. The plugin and CLI still use `skills/` directly. Leave out local
test state and development dependencies when copying into a plugin cache.

## OpenCode

With OpenCode 2, open the trusted checkout in `opencode`. The root
`opencode.json` selects the current directory as a plugin. It registers
the bundled skills and a local `atagent` MCP server without changing your
global settings. Existing skill IDs and an existing server named `atagent`
take precedence, including a disabled server.

For use in other projects, choose **one** of these options.

- Install the tagged version globally using OpenCode's GitHub support.

  ```bash
  opencode plugin add 'github:montoulieu/atproto-agent-skills#v0.2.2'
  ```

- Or add an absolute path to the checkout directory to the existing
  `plugins` array in the other project's `opencode.json`.

  ```json
  { "plugins": ["/absolute/path/to/atproto-agent-skills"] }
  ```

Start a fresh session. Once startup finishes, use `opencode plugin list`
and `opencode mcp list` to check the plugin and connection. Ask the agent
to use `atproto-start` and look up `atproto.com`. If a name collides,
inspect the existing skill or server before changing it. For clients without
the v2 plugin API, use [MCP](mcp.md) or the bundled CLI directly.

See [OpenCode plugins](https://opencode.ai/docs/plugins/) for installation
scope and updating pinned versions.

## Claude Code

Run in the repository root, then start a new session.

```bash
claude plugin marketplace add "$PWD"
claude plugin install atproto-agent-skills@atproto-agent-skills
claude plugin list
```

## Codex

Run from any project. Codex fetches a clean copy from GitHub.

```bash
codex plugin marketplace add https://github.com/montoulieu/atproto-agent-skills.git --ref main
codex plugin add atproto-agent-skills@atproto-agent-skills
codex mcp list
```

Start a new chat and ask "What can I do with atproto?" For a local
development install, use `codex plugin marketplace add "$PWD"` from a
clean checkout as the first command. Check that `atagent` points to the
installed bundle. Cached installs can differ from your working tree.

## Zed

Use a checkout of [main](https://github.com/montoulieu/atproto-agent-skills/tree/main)
for the [Zed extension](../zed/extension.toml), or the v0.2.2 tag or
later. Choose one server setup below. Both require Node 24 or newer
and use the same local account state as the CLI.

**Install the dev extension**

1. Install [Rust via rustup](https://rustup.rs/) for the extension build.
2. In Zed's Extensions view, click **Install Dev Extension** and select the
   checkout's `zed/` directory. Keep it next to `cli/` when building.
3. Open **Settings → AI → MCP Servers**. Look for a green indicator
   next to `atagent`. The extension adds tools to the existing Agent
   Panel and has no separate view.
4. In the Agent Panel, ask "What can I do with atproto?" for the optional
   tour or try "Use atagent_help to explain whois." Neither needs sign-in.

If the server times out after installing an older build, update the checkout
and rebuild the dev extension in Zed. The extension uses Zed's Node
executable. If needed, set `node.path` in Zed settings to the absolute
path printed by `node -p process.execPath` with Node 24 or newer.

Zed compiles the bundled CLI into the extension. It copies the server
into Zed's extension work directory and starts it with Node. Rebuild the
extension after updating the checkout. See [Zed's dev extension guide](https://zed.dev/docs/extensions/developing-extensions).

**Direct MCP setup**

[Zed plans to deprecate MCP extensions](https://zed.dev/docs/extensions/mcp-extensions).
You can also use [Zed's local MCP configuration](https://zed.dev/docs/ai/mcp)
without Rust. This also works with v0.2.1. Merge the following
into your user settings, replacing the path and preserving existing servers.

```json
{
  "context_servers": {
    "atagent": {
      "command": "node",
      "args": ["/absolute/path/to/atproto-agent-skills/cli/dist/atagent.mjs", "mcp"]
    }
  }
}
```

**Optional skills**

For all 23 [Zed Agent skills](https://zed.dev/docs/ai/skills), run the
[skills install command](#skills-only) below. Use `~/.agents/skills`
for all projects or another project's `.agents/skills` directory for
just that project. The extension leaves these directories alone. The MCP server
includes brief tour instructions even without the skill files.

## Other hosts

| Host | From a clean local checkout |
| --- | --- |
| Gemini CLI | Run `gemini extensions install "$PWD"`, review trust and confirm with `gemini extensions list`. |
| Antigravity | Run `agy plugin install "$PWD"`, then `agy plugin list`. |
| Cursor | Import the repository as a local plugin. Check the MCP command resolves to the installed bundle. |
| VS Code with Copilot | Use the command palette's plugin installation from source and select the checkout. |
| GitHub Copilot CLI | Try one session with `copilot --plugin-dir "$PWD"`. |
| Other MCP clients | Use the [stdio configuration](mcp.md) with an absolute path. |

If a host leaves a plugin root variable unexpanded, use an explicit local
path in its MCP settings. Only enable one copy of the server.

## Skills only

For an agent that reads skills from a directory, inspect the target for
conflicting names first. Run the following from the checkout if the host
uses `~/.agents/skills`.

```bash
node cli/dist/atagent.mjs skills install --to "$HOME/.agents/skills"
```

This checkout's own `.agents/skills` is a link to the shipped directory.
Put unrelated skills in your user directory or another project.

The command links the skills by default and refuses conflicting names. Preserve any
existing skills. Keep the checkout and add its `bin` directory to PATH so
the links and commands keep working. Use `--copy` for independent copies
of the skill documents. The CLI still needs to be available separately.

## Upgrade

The CLI and the skills are one repository, so there is one thing to
update. Which command does it depends on how the copy got there.

**A checkout** (run by path, linked skills, or a plugin installed from a
local folder). From anywhere:

```bash
node /absolute/path/to/atproto-agent-skills/cli/dist/atagent.mjs update
```

It fetches and moves the checkout forward, and does nothing else: a
checkout with changed files, commits of its own or a pinned tag is left
alone, with the reason. Add `--dry-run` to see what would come first. The
bundle is committed, so there is no build step. Skills linked with
`skills install` follow the checkout. Copies made with `--copy` do not:
the result lists them under `skills`, and you replace them yourself.

**A plugin your host fetched.** The host owns that copy and `atagent
update` refuses it (`NotACheckout`). Use the host's command:

| Host | Update |
| --- | --- |
| Claude Code | `claude plugin marketplace update`, then `claude plugin update atproto-agent-skills@atproto-agent-skills` |
| Codex | `codex plugin marketplace upgrade` |
| OpenCode | `opencode plugin update`; a pinned tag such as `#v0.2.2` needs the new tag |
| Gemini CLI | `gemini extensions update atproto-agent-skills` |
| Zed | update the checkout, then rebuild the dev extension |

A host that installed from a local folder reads that folder: update the
checkout first, then run the host's command.

Afterwards start a new session, since an agent reads its skills when a
session starts, and restart any MCP server that runs this copy. Check with
`atagent --version` and `atagent skills list`. Your sign-ins, the write
log and local databases are kept in the state folder, not in the checkout,
and are not touched. These commands come from each host's own help; an
end-to-end upgrade was only run for a checkout.

## Verify

Ask the agent to list the skills, then resolve `atproto.com` with
`atagent whois` or `atagent_whois`. Neither action needs an account.
See [host checks](install-notes.md) for the extent of validation.

---

Next: [MCP server mode](mcp.md)
See also: [Getting started](getting-started.md), [Configuration](reference/configuration.md)
