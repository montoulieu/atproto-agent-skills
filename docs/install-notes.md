[Wiki](README.md) › Start here › Host checks

# Host checks

## Shared setup on main

Codex CLI and Gemini CLI discovered all 22 skills through the checkout’s
`.agents/skills` link. OpenCode listed 22 distinct skills and connected
to MCP. In isolated profiles, the Codex and Claude Code marketplace
installs resolved the bundled server. Gemini and Antigravity passed
validation. Cursor and portable plugin coverage is limited to schema
and configuration checks. The host manifests still have the same contents.

## Zed on main

Zed 1.33.0 on macOS started the extension and received all 35 tools in
an isolated profile. The test used a Node executable path containing a
space and observed the MCP initialization and tool list responses.
The extension asks Zed for its Node path because Zed resolves a bare
`node` relative to the extension’s work directory. Earlier builds could
time out during initialization.

A live model-driven tool call in the Agent Panel remains unverified.
The [dev extension](install.md#zed) is available from source and has
not been submitted to the marketplace.

## Version 0.2.1 and optional onboarding

In a clean checkout, OpenCode registered all 22 skills and returned the
guide text for `atproto-onboarding`. Codex CLI cached 22 skills. Claude
Code installed the plugin and connected to MCP. Gemini and Antigravity
passed validation, and the packed plugin included both the guide and skill.
Cursor and the portable manifests passed schema checks. See the
[conversation trials](development/trials.md#optional-onboarding) for how
agents handled the tour. Live conversations in each editor remain untested.

## Version 0.2.0

These checks used a clean copy on macOS and temporary configuration
directories. The CLI ran from the bundled file without node_modules.

| Host | Checked | Remaining limits |
| --- | --- | --- |
| OpenCode 2.2.7 | Project plugin in a checkout with spaces in its path and an unpacked package in a separate project. 21 skills registered and MCP connected. | A first listing can return before startup finishes. |
| Claude Code | Local marketplace install, enabled plugin, MCP connected | Validator flags missing author information and ignores root CLAUDE.md as plugin context. |
| Codex CLI | Local marketplace install, 21 skill files in cache, MCP command resolved to installed bundle | Desktop discovery and an interactive tool call in Codex still need separate checks. |
| Gemini CLI | Extension validation | Live session untested for this build. |
| Antigravity | Validator found 21 skills and one server | Root AGENTS.md and GEMINI.md are ignored. The host warns about long tool names. Keep names within 31 characters after its prefix. |
| Cursor | Plugin and marketplace schema checks | Check plugin discovery and MCP root substitution in the editor. |
| VS Code and Copilot CLI | Portable manifests checked against the Agent Plugins schema | Interactive install untested. |

The CLI and MCP server both report 0.2.0. A direct stdio handshake lists 35
tools. Use the bundle from the installed copy when debugging a cached plugin.
If a different account list appears, check which state folder the host uses.

---

Next: [MCP server mode](mcp.md)
See also: [Install](install.md), [Testing](development/testing.md)
