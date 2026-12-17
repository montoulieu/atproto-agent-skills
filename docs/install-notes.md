[Wiki](README.md) › Start here › Host checks

# Host checks

Which agent hosts and installation paths were verified, and what remains untested interactively. All checks ran from a clean checkout on macOS using temporary configuration directories and the bundled CLI (`cli/dist/atagent.mjs`) without `node_modules`.

## Shared setup on main

- Codex CLI and Gemini CLI discovered all 22 skills through the checkout's `.agents/skills` link.
- OpenCode listed 22 distinct skills and connected to MCP.
- In isolated profiles, the Codex and Claude Code marketplace installs resolved the bundled server.
- Gemini CLI and Antigravity passed validation, while Cursor and portable plugin coverage is limited to schema and configuration checks. The generated host manifests remain identical in contents.

## Zed on main

Zed 1.33.0 on macOS started the [dev extension](install.md#zed) and received all 35 tools in an isolated profile, including with a Node executable path containing spaces (observed both MCP initialization and tool-list responses). The extension asks Zed for its resolved Node path because Zed resolves a bare `node` relative to the extension's work directory, which caused timeouts in earlier builds.

A live model-driven tool call in Zed's Agent Panel remains unverified. The dev extension is installed from source and has not been submitted to the Zed marketplace.

## Version 0.2.1 and optional onboarding

The 0.2.1 release added `atproto-onboarding` (22 skills total) and verified packaging across hosts: OpenCode registered all 22 skills and returned the tour guide, Codex CLI cached 22 skills, Claude Code installed the plugin and connected to MCP, Gemini CLI and Antigravity passed validation with both `ONBOARDING.md` and `atproto-onboarding` packed, and Cursor plus the portable manifests passed schema checks.

See [conversation trials](development/trials.md#optional-onboarding) for how agents handled the tour. Live interactive conversations inside each editor remain untested.

## Host compatibility matrix (baseline from 0.2.0)

| Host | Checked | Known caveats |
| --- | --- | --- |
| OpenCode 2.2.7 | Project plugin in a checkout with spaces in its path, plus an unpacked package in a separate project; skills registered and MCP connected. | A first listing can return before startup finishes. |
| Claude Code | Local marketplace install, enabled plugin, MCP connected. | Validator flags missing author metadata and ignores root `CLAUDE.md` as plugin context. |
| Codex CLI | Local marketplace install, skill cache populated, MCP command resolved to installed bundle. | Desktop discovery and interactive tool calls in Codex still need separate checks. |
| Gemini CLI | Extension validation. | Live interactive session untested. |
| Antigravity | Validator found skills and the MCP server. | Root `AGENTS.md` and `GEMINI.md` are ignored; keep tool names within 31 characters after the host prefix. |
| Cursor | Plugin and marketplace schema checks. | Verify plugin discovery and MCP root variable expansion inside the editor. |
| VS Code and Copilot CLI | Portable manifests checked against the Agent Plugins schema. | Interactive install untested. |

## Debugging notes

- A direct stdio MCP handshake lists 35 tools.
- When debugging a cached plugin install, check the version reported by the installed copy's bundle rather than your working tree.
- If a host shows a different list of signed-in accounts than your terminal, check which state folder (`ATAGENT_HOME` / `XDG_STATE_HOME`) the host provides.

---

Next: [MCP server mode](mcp.md)
See also: [Install](install.md), [Testing](development/testing.md)
