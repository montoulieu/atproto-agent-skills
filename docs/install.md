[Wiki](README.md) › Start here › Install for your agent host

# Install for your agent host

Install Node 24 or newer where the host runs its tools. The plugin contains
a bundled CLI, a local MCP server and the [skills](reference/skills.md).
Choose one installation method to avoid duplicate tools.

The [optional tour](../ONBOARDING.md) works in chat from the guide alone.
Once installed, ask “What can I do with atproto?” to try it in your host.

## Get a clean copy

```bash
git clone --branch v0.2.1 https://github.com/montoulieu/atproto-agent-skills.git
cd atproto-agent-skills
node cli/dist/atagent.mjs --version
node cli/dist/atagent.mjs skills list
```

Expect `0.2.1` and 22 skills for this release. Leave out development dependencies
and local test state when copying a checkout into a plugin cache.

## OpenCode

With OpenCode 2, open the trusted checkout in `opencode`. The root
`opencode.json` selects the current directory as a plugin. It registers
the bundled skills and a local `atagent` MCP server without changing your
global settings. Existing skill IDs and an existing server named `atagent`
take precedence, including a disabled server.

For use in other projects, choose **one** of these options.

- Install the tagged version globally using OpenCode's GitHub support.

  ```bash
  opencode plugin add 'github:montoulieu/atproto-agent-skills#v0.2.1'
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

```bash
codex plugin marketplace add "$PWD"
codex plugin add atproto-agent-skills@atproto-agent-skills
codex mcp list
```

Check that the server points to the installed bundle. A cached install can
differ from your working tree. Verify the installed version after updating.

## Other hosts

| Host | From a clean local checkout |
| --- | --- |
| Gemini CLI | Run `gemini extensions install "$PWD"`, review trust and confirm with `gemini extensions list`. |
| Antigravity | Run `agy plugin install "$PWD"`, then `agy plugin list`. |
| Cursor | Import the repository as a local plugin. Check the MCP command resolves to the installed bundle. |
| VS Code with Copilot | Use the command palette’s plugin installation from source and select the checkout. |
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

This links the skills by default and refuses conflicting names. Preserve any
existing skills. Keep the checkout and add its `bin` directory to PATH so
the links and commands keep working. Use `--copy` for independent copies
of the skill documents. The CLI still needs to be available separately.

## Verify

Ask the agent to list the skills, then resolve `atproto.com` with
`atagent whois` or `atagent_whois`. Neither action needs an account.
See [host checks](install-notes.md) for the extent of validation.

---

Next: [MCP server mode](mcp.md)
See also: [Getting started](getting-started.md), [Configuration](reference/configuration.md)
