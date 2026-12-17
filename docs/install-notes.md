[Wiki](README.md) › Start here › Install notes

# Install notes (raw material for the install page)

Plain notes, not finished docs. Checked 2026-12-17 on macOS with the hosts
installed there, each in a throwaway config home (never a real one). The repo
has no public home yet, so `<owner>/<repo>` and `<git URL>` stand for it.

## Common to every host

- One plugin, `atproto-agent-skills` 0.2.0: eight skills in `skills/` and the
  `atagent` tool. Licence MIT OR Apache-2.0.
- No `npm install`. Hosts copy the repo and run nothing; every manifest starts
  `node <plugin root>/cli/dist/atagent.mjs mcp`, a single committed file with
  all dependencies inside. Needs Node 24 or newer on PATH as `node`.
- Verified: a fresh `git clone` of the branch (no `cli/node_modules`) runs
  `node cli/dist/atagent.mjs --version`, `bin/atagent --version`,
  `atagent skills path` and a live `atagent whois atproto.com`.
- The MCP server needs `cli/src/commands/mcp.mjs` (on `release-prep`, not on
  this branch). Until it is merged and the bundle rebuilt (`npm run build` in
  `cli/`), every host lists the `atagent` MCP server but it fails to start
  (`Unknown command: mcp`).
- Trial merge of `release-prep` into this branch (scratch clone only), rebuilt:
  `node cli/dist/atagent.mjs mcp` answers `initialize` and `tools/list` (26
  tools, longest name 18 characters) and a live `atagent_whois atproto.com`.
  Claude Code (`claude mcp list`) and Gemini CLI (`gemini mcp list`) both
  report the plugin's `atagent` server as Connected. Codex and Antigravity
  have no health check from the command line; Codex shows the expanded
  command, which is the one that answered the handshake.
- Skills tell the agent to run `atagent ...`. Only Claude Code puts the plugin's
  `bin/` on PATH. Elsewhere the agent runs the tool by path, or uses the MCP
  tools. Note for the skills owner: `skills/atproto-start/SKILL.md` still says
  `node "<that folder>/cli/bin/atagent.mjs"`, which needs `npm install`; the
  path that needs nothing is `cli/dist/atagent.mjs`.
- Which file each host reads:
  - `plugin.json` + `mcp.json` (Agent Plugins 1.0.0, `${PLUGIN_ROOT}`): Codex, VS
    Code, Copilot CLI, Antigravity with its Agent Plugins flag on.
  - `mcp_config.json` (`${PLUGIN_ROOT}`): Antigravity with that flag off (the
    default today).
  - `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.mcp.json`
    (`${CLAUDE_PLUGIN_ROOT}`), `bin/atagent`: Claude Code.
  - `.agents/plugins/marketplace.json`: Codex marketplace.
  - `.cursor-plugin/plugin.json` (server inline, `${CURSOR_PLUGIN_ROOT}`),
    `.cursor-plugin/marketplace.json`: Cursor.
  - `gemini-extension.json` (`${extensionPath}`), `GEMINI.md`: Gemini CLI.
- Schema checks: `npm run check:manifests` in `cli/` validates `plugin.json` and
  `mcp.json` against agent-plugins.org 1.0.0, and the `.cursor-plugin/` files
  against the schemas in github.com/cursor/plugins (`schemas/`, commit 5229aad,
  2026-09-10). All pass. `cli/test/manifests.test.mjs` keeps name, version,
  description and the MCP entries the same everywhere.

## Claude Code (2.1.293 checked)

Local folder:

    claude plugin marketplace add /path/to/atproto-agent-skills
    claude plugin install atproto-agent-skills@atproto-agent-skills

(in a session: `/plugin marketplace add /path/to/atproto-agent-skills`, then
`/plugin install atproto-agent-skills@atproto-agent-skills`; for one session
only: `claude --plugin-dir /path/to/atproto-agent-skills`)

Git:

    claude plugin marketplace add <owner>/<repo>      (GitHub)
    claude plugin marketplace add <git URL>
    claude plugin install atproto-agent-skills@atproto-agent-skills

Verified (throwaway `CLAUDE_CONFIG_DIR`):
- `claude plugin validate .`: passed with 1 warning, "No author information
  provided" (author is left out on purpose until there is a public home).
  `--strict` fails on that warning alone.
- marketplace add + install from the worktree and from a clean clone;
  `claude plugin list`: 0.2.0, enabled. `claude plugin details`: 8 skills,
  1 MCP server (`atagent`), about 680 tokens always on.
- A directory marketplace is read in place (no copy). `bin/atagent --version`
  works there with no `node_modules`.

- After the trial merge: `claude mcp list` shows
  `plugin:atproto-agent-skills:atagent: node <repo>/cli/dist/atagent.mjs mcp -
  ✔ Connected`.

Not verified: install from a git URL; `--plugin-dir`; a session using the
skills (that would start a model session).

Notes:
- `.mcp.json` at the repo root is also Claude Code's project-scope MCP file.
  Checked: run inside this repo, `claude mcp list` also shows a project server
  `atagent: node ${CLAUDE_PLUGIN_ROOT}/cli/dist/atagent.mjs mcp - Pending
  approval`, with the warning "Missing environment variables:
  CLAUDE_PLUGIN_ROOT". Contributors should decline it. Declaring the server in
  `.claude-plugin/plugin.json` (`mcpServers`) instead of `.mcp.json` removes
  it: checked, the plugin's server is then Connected inside and outside the
  repo, and no project server appears. `${CLAUDE_PLUGIN_ROOT:-.}` does not
  work: the plugin's server then becomes `node ./cli/dist/atagent.mjs` and
  fails outside the repo.
- After the merge, `claude plugin validate .` adds a warning that `CLAUDE.md`
  at the plugin root is not loaded as context (harmless; it is for
  contributors).
- claude.ai Chat and Cowork refuse a plugin with a top-level `bin/` (from the
  research notes, not checked here).

## Codex (CLI 0.169 checked; ChatGPT desktop not checked)

Local folder:

    codex plugin marketplace add /path/to/atproto-agent-skills
    codex plugin add atproto-agent-skills@atproto-agent-skills

(or `/plugins` inside the Codex TUI after adding the marketplace)

Git:

    codex plugin marketplace add <owner>/<repo>[@ref]
    codex plugin marketplace add https://<host>/<repo>.git --ref <ref>
    codex plugin add atproto-agent-skills@atproto-agent-skills

`file://` URLs are refused ("expected owner/repo, a git URL, or a local
marketplace path").

Verified (throwaway `CODEX_HOME`):
- marketplace add reads `.agents/plugins/marketplace.json`; `codex plugin list`
  then shows `installed, enabled, 0.2.0`.
- `codex mcp list` shows `atagent`: `node <CODEX_HOME>/plugins/cache/
  atproto-agent-skills/atproto-agent-skills/0.2.0/cli/dist/atagent.mjs mcp`,
  cwd the plugin root, `PLUGIN_ROOT` and `PLUGIN_DATA` set.
- `codex debug prompt-input` (run with no credentials at all) lists the eight
  skills as `atproto-agent-skills:<skill>`.
- Installed from a clean clone, the cached copy has no `node_modules` and its
  bundle runs.

Not verified: git install; the ChatGPT desktop app; the MCP server running.

Note: a local-folder install copies the folder as it is, `cli/node_modules`
included when it exists (50 MB instead of about 6 MB). Install from a clean
clone or from git.

## Gemini CLI (0.67 checked)

Local folder:

    gemini extensions install /path/to/atproto-agent-skills
    gemini extensions link /path/to/atproto-agent-skills     (follows the folder)

Git:

    gemini extensions install https://github.com/<owner>/<repo> [--ref <ref>]

Install asks two things: whether to trust the source folder, and consent to
third-party extensions (`--consent` answers only the second). Without a
terminal, the trust prompt waits for an answer.

Verified (throwaway `HOME`):
- `gemini extensions validate <clean clone>`: "successfully validated".
- install from a clean clone (trust answered yes), then
  `gemini extensions list`: `atproto-agent-skills (0.2.0)`, context file
  `GEMINI.md`, MCP server `atagent`, the eight agent skills with their
  descriptions. The installed copy's bundle runs.
- After the trial merge: `gemini mcp list` shows `atagent (from
  atproto-agent-skills): node <HOME>/.gemini/extensions/atproto-agent-skills/
  cli/dist/atagent.mjs mcp (stdio) - Connected`.

Not verified: `link`; install from git; a session.

Note: Gemini passes only safe variables (HOME, PATH, TMPDIR...) to MCP
servers. `ATAGENT_HOME` or `XDG_STATE_HOME` set in the shell do not reach the
MCP server, so it could keep its sign-ins in a different folder than the
`atagent` command does when those are set. Not checked.

## Antigravity (agy 1.5.25 checked)

Local folder:

    agy plugin install /path/to/atproto-agent-skills

Git:

    agy plugin install <git URL>

Verified (throwaway `HOME`):
- `agy plugin validate <clean clone>`: passed with 2 warnings; `--strict`
  fails on them.
  - "GEMINI.md: never loaded": expected, it is Gemini's file. Antigravity's
    docs say such files can stay.
  - "tools with names longer than 31 characters won't load": tool names get
    the prefix `mcp_atproto-agent-skills_atagent_` (33 characters) and the
    limit is 64. Keep every MCP tool name at 31 characters or fewer (today
    the longest is `atagent_login_wait`, 18).
  - Info lines: `mcp_config.json` is used while the `enable-agent-plugins-spec`
    flag is off, `mcp.json` while it is on; no logo.
- `agy plugin install <clean clone>`: 8 skills, 1 MCP server, installed to
  `~/.gemini/config/plugins/atproto-agent-skills`. `agy plugin list`:
  enabled, 0.2.0. The installed copy's bundle runs.

Not verified: install from git; the flag-on path; the MCP server running
inside Antigravity (`agy mcp list` shows only servers configured outside
plugins).

## VS Code with GitHub Copilot (1.143 installed; not checked)

There is no command-line install for agent plugins, so nothing was run.
From the VS Code docs:
- turn on the setting `chat.plugins.enabled`;
- Command Palette, "Chat: Install Plugin from Source", with a git URL or a
  local folder; or the setting
  `"chat.pluginLocations": { "/path/to/atproto-agent-skills": true }`; or a
  marketplace in `chat.plugins.marketplaces` (`"<owner>/<repo>"`).
It reads the root `plugin.json` and `mcp.json`, which pass the 1.0.0 schemas.
A skill whose `name` is not plain kebab-case is skipped silently; all eight are
kebab-case.

## GitHub Copilot CLI (not installed; not checked)

From the docs:

    copilot plugin marketplace add <owner>/<repo>     (or a path, or a git URL)
    copilot plugin install atproto-agent-skills@atproto-agent-skills
    copilot --plugin-dir /path/to/atproto-agent-skills    (one session)

It reads the root `plugin.json` and `mcp.json`, and finds the marketplace in
`.claude-plugin/marketplace.json`.

## Cursor (not installed; not checked)

From the docs:
- copy or clone the repo to `~/.cursor/plugins/local/atproto-agent-skills` and
  reload; or Customize, "From GitHub Repository"; or "Import from Disk".
Only checked against Cursor's published schemas. Unknown: which manifest wins
when the root `plugin.json` and `.cursor-plugin/plugin.json` are both there.
If Cursor takes the root one, it reads `mcp.json`, whose `${PLUGIN_ROOT}`
Cursor does not expand, so the MCP server would not start (skills would still
load).

## Agents without a plugin system

    node /path/to/atproto-agent-skills/cli/dist/atagent.mjs skills install --to ~/.agents/skills
    node /path/to/atproto-agent-skills/cli/dist/atagent.mjs skills install --to ~/.claude/skills

Links each skill folder into the target (or `--copy` to copy). Never replaces
anything there; installs nothing if a name is taken (`SkillExists`); running
it again over its own links changes nothing. `atagent skills list` shows the
skills, `atagent skills path` their folder. `~/.agents/skills` is read by
Codex, Gemini CLI, Antigravity, Copilot, Cursor and others; Claude Code reads
`~/.claude/skills`. Do not do this where the plugin is installed: the skills
would be there twice. Verified by `cli/test/skillscmd.test.mjs` (temp folders
only) and by hand into a temp folder.
