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
| `atagent.db` | sign-in grants, the write log, and locks | 0600 |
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
| `.claude-plugin/plugin.json` | the plugin: name `atproto-agent-skills`, version 0.1.0, description, keywords |
| `.claude-plugin/marketplace.json` | a marketplace of the same name that lists this one plugin, from this folder |
| `bin/atagent` | a small Node script that runs `cli/bin/atagent.mjs`. Claude Code puts an enabled plugin's `bin/` on its shell's path |

`cli/package.json` names the same command for `npm link` and asks for Node
22.13 or newer.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | it worked |
| 1 | an error: one JSON line on stderr with `error`, `message` and `hint`. Also `validate` when the record is not valid |
| 2 | a wrong command line: plain text on stderr |

---

Next: [Testing](../development/testing.md)
See also: [Getting started](../getting-started.md), [Testing](../development/testing.md), [Local data](../concepts/local-data.md)
