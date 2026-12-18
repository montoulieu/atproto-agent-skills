[Wiki](../README.md) › Reference › Configuration

# Configuration

Where `atagent` keeps its files, the environment variables it reads, the
plugin files, and its exit codes. There is no configuration file: with no
variables set, the tool works against the real network.

## Files

Everything the tool keeps is in one state folder, outside any project:

1. `$ATAGENT_HOME`, if set;
2. else `$XDG_STATE_HOME/atagent`;
3. else `~/.local/state/atagent`.

| Path in the state folder | What it holds | Mode |
| --- | --- | --- |
| the folder itself | everything below | 0700 (owner only) |
| `atagent.db` | sign-in grants, the write log, watch cursors and locks | 0600 |
| `memory.db` | local agent memory | 0600 |
| `apps/` | the per-app databases | 0700 |
| `apps/<name>.db` | one app's database: mirrored records, its own tables, a cache | 0600 |

The folder and `atagent.db` are made owner-only before first use and locked
again on every open. The databases are SQLite, which Node ships. The locks
let several `atagent` processes share one sign-in: a token refresh runs
under a lock, so two processes never spend the same single-use refresh
token. `atagent logout` forgets a sign-in and keeps the write log.
`atagent db path <app>` prints an app database's file. See
[Local data](../concepts/local-data.md).

## Environment variables

### Everyday

| Variable | Default | What it does |
| --- | --- | --- |
| `ATAGENT_HOME` | unset | the state folder. Use a separate one to keep test sign-ins apart from real ones |
| `XDG_STATE_HOME` | `~/.local/state` | the folder the state folder `atagent` is made in, when `ATAGENT_HOME` is unset |
| `ATAGENT_NO_BROWSER` | unset | when set to any value, `login` prints the approval address and does not open a browser: the same as `--no-open` |
| `ATAGENT_CALLBACK_PORT` | unset (random port) | a fixed port from 1024 to 65535 for the `login` callback listener, which stays on `127.0.0.1`. For SSH or containers: forward it with `ssh -L PORT:127.0.0.1:PORT host` and open the printed address in the local browser. Any other value is refused before anything is sent (`Usage`); a port in use fails with `CallbackPortBusy` |
| `ATAGENT_KEYCHAIN` | auto (OS keychain) | controls at-rest AES-256-GCM encryption of OAuth sessions in `atagent.db`: `required` refuses to store unencrypted grants if the OS keychain is unavailable; `off` disables keychain encryption. A keychain call that does not answer within 30 seconds (locked, or waiting on an unlock prompt) counts as unavailable |
| `ATAGENT_MCP_ALLOWED_DIRS` | unset (no files) | path-delimiter-separated directories that `atagent mcp` is allowed to read or write (checked past symlinks). When unset, MCP refuses all local file paths (`PathRefused`) |
| `ATAGENT_MCP_REQUIRE_ELICITATION` | unset | when set to `1`, `atagent mcp` refuses `--public`, `--confirm`, `--broad`, and `--bulk` calls unless the MCP client supports interactive `elicitation/create` confirmation |

### Network endpoints and test switches

| Variable | Default | What it does |
| --- | --- | --- |
| `ATAGENT_PLC_URL` | `https://plc.directory` | the DID directory, for lookups and sign-in |
| `ATAGENT_RELAY_URL` | `https://bsky.network` | the relay `uses` asks |
| `ATAGENT_SCHEMA_SEARCH_URL` | `https://lexicon.garden` | the schema search `find` asks |
| `ATAGENT_APPS_URL` | `https://agentapps.at` | the apps directory `find` asks |
| `ATAGENT_ALLOW_HTTP` | unset | when set to any value, turns off the checks that the tool fetches only public https addresses. For the local test network only |
| `ATAGENT_LEXICON_AUTHORITY` | unset | a DID that every schema is read from, in place of each namespace's DNS record. For a test network with no DNS |

Setting any of these six makes every command (other than `help` and
`--version`) print a line on stderr first, naming the ones in use:

```text
note: test settings in use (ATAGENT_PLC_URL, ATAGENT_ALLOW_HTTP): this is not the real network.
```

That line never appears in ordinary use.

### The local test network

| Variable or file | Default | What it does |
| --- | --- | --- |
| `PLC_PORT` | 2582 | the DID directory's port, for `checks/start-network.mjs` |
| `PDS_PORT` | 2583 | the first server's port, for `checks/start-network.mjs` |
| `checks/atagent-local` | | runs `atagent` with `ATAGENT_HOME=checks/.state`, `ATAGENT_PLC_URL=http://localhost:2582`, `ATAGENT_ALLOW_HTTP=1`, and `ATAGENT_LEXICON_AUTHORITY` set to the schema publisher's DID from `checks/network.json` |

`checks/atagent-local` keeps any `ATAGENT_HOME`, `ATAGENT_PLC_URL` or
`ATAGENT_LEXICON_AUTHORITY` you set yourself. The walkthrough is in
[checks/README.md](../../checks/README.md).

## Plugin files

| File | What it is |
| --- | --- |
| `opencode.json`, `opencode.mjs`, `package.json` | [OpenCode 2](../install.md#opencode) project configuration and Git plugin |
| `plugin.json`, `mcp.json` | Portable manifest and stdio command |
| `.agents/plugins/marketplace.json` | Codex marketplace |
| `.claude-plugin/`, `.cursor-plugin/` | Host manifests and marketplaces |
| `gemini-extension.json`, `GEMINI.md` | Gemini extension and context |
| `mcp_config.json` | Antigravity compatibility configuration |
| `bin/atagent` | Wrapper for `cli/dist/atagent.mjs` with a source fallback |

Use Node 24 or newer. See [Install](../install.md) for setup.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | it worked |
| 1 | an error: one JSON line on stderr with `error`, `message` and `hint`. Also `validate` when the record is not valid |
| 2 | a wrong command line: plain text on stderr |

---

Next: [Testing](../development/testing.md)
See also: [Getting started](../getting-started.md), [Testing](../development/testing.md), [Local data](../concepts/local-data.md)
