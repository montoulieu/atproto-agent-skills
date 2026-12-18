# `cli/src` Architecture

Every module in `cli/src/` is kept at or below 300 lines (enforced by
`cli/test/modularity.test.mjs`) and starts with a brief header comment
describing its role. Larger domains use a thin top-level facade (`<domain>.mjs`)
backed by focused submodules under `<domain>/`, preserving stable imports.

## Layout

| Entry point | Subfolder | Responsibility |
| --- | --- | --- |
| `main.mjs` | `main/` | CLI entry point, arg/flag parsing, runtime context, and built-in command handlers |
| `help.mjs` | `help/` | General help, built-in command pages, `errors`, and `limits` topics (80-column max) |
| `mcp.mjs` | `mcp/` | MCP JSON-RPC server, tool schemas, login wait flow, and file-path sandbox |
| `spaces.mjs` | `spaces/` | Private Spaces: policy/auth checks, discovery, verified sync, reads, and management |
| `records.mjs` | `records/` | Public & Space record places, preflight validation, CRUD writes, and undo |
| `lexcheck.mjs` | `lexcheck/` | Lexicon naming style, starter templates, validation, and evolution diffing |
| `appdb.mjs` | `appdb/` | Per-app SQLite mirror databases, collection sync, read-only SQL, and TTL cache |
| `scope.mjs` | `scope/` | Least-privilege OAuth scopes (repo, Space, RPC, include, blob) and validation |
| `car.mjs` | `car/` | CIDv1, canonical DAG-CBOR, and CAR v1 / MST parsing |
| `apps.mjs` | `apps/` | Lexicon publisher resolution, collection adoption counts, and app discovery |
| `oauth.mjs` | `oauth/` | Loopback OAuth callback server, browser launch, and session management |
| `commands.mjs` | `commands/` | Auto-loader for modular commands (`commands/*.mjs`) |

## Modular commands (`commands/`)

`commands.mjs` and `cli/build.mjs` auto-load every `*.mjs` file directly inside
`cli/src/commands/`. Command-specific helpers live in subdirectories
(`commands/<name>/`) so auto-discovery only sees top-level command entry points.
See [commands/README.md](commands/README.md) for the command contract.
