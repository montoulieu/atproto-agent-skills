// atagent mcp: the same commands, served to an app that speaks the Model
// Context Protocol. The server itself is src/mcp.mjs.

const HELP = `atagent mcp

Serve atagent to an agent whose app speaks the Model Context Protocol (MCP)
but gives it no shell: a chat app, an IDE agent. The app starts the server
and talks to it over standard input and output, one JSON-RPC message per
line. Standard output carries those messages and nothing else; notes go to
stderr. It speaks MCP 2026-07-28, and the versions before it that begin
with "initialize" (2025-11-25 back to 2024-11-05).

Starting it. The app runs
  node /path/to/atproto-agent-skills/cli/dist/atagent.mjs mcp
or "atagent mcp" when atagent is on the PATH. In the app's MCP settings:
  {
    "mcpServers": {
      "atagent": {
        "command": "node",
        "args": ["/path/to/atproto-agent-skills/cli/dist/atagent.mjs", "mcp"]
      }
    }
  }
The sign-ins and the write log are the ones the command line uses on this
computer (ATAGENT_HOME, when set, says where they are kept).

Tools. Every command is a tool named atagent_<command>: atagent_whois,
atagent_ls, atagent_create, atagent_space and the rest. Each one takes
  args    the words after the command name, a list of strings
  flags   the flags by name, without dashes: {"public": true,
          "as": "alice.example.com"}. A switch is true; a flag that can
          repeat takes a list: {"schema": ["a.json", "b.json"]}
  input   what the command reads from standard input where an argument
          is "-": a record as JSON
So "atagent ls alice.example.com app.bsky.feed.post --limit 5" is
  atagent_ls {"args": ["alice.example.com", "app.bsky.feed.post"],
              "flags": {"limit": "5"}}
atagent_help {"topic": ...} prints any help page, "errors" and "limits"
included. atagent_clock gives the time, where a page says to run "date -u".
A file path is a path on the computer the server runs on.

Results are the same as on the command line: the JSON the command prints
(also as structured content), with any notes as a second text. A failure
is marked isError and carries the error JSON { error, message, hint }. A
wrong call (an unknown flag, a word too many) is error "Usage", with the
command's usage.

Signing in takes two calls, because a tool cannot wait for minutes:
  atagent_login       starts the sign-in and returns at once with the
                      address the person must open. The server opens no
                      browser. Give them the address and say what they
                      are approving: which account, which permissions.
  atagent_login_wait  waits up to 45 seconds. It returns the account once
                      they approve, the error if they refuse
                      (SignInDenied), or "waiting": then call it again.
The approval page ends by sending the browser back to this computer
(127.0.0.1), so the person opens the address on the computer the server
runs on. One sign-in per account waits at a time.

Guardrails are the commands' own and work the same here: --public,
--confirm, the permission checks, the write limit (WriteBudget) and the
log. Local file paths are refused by default (PathRefused): pass JSON
inline with "-" and "input", or set ATAGENT_MCP_ALLOWED_DIRS to allow
specific folders. When the MCP client supports elicitation, --public,
--confirm, --broad and --bulk calls also ask the host UI to confirm
before running (set ATAGENT_MCP_REQUIRE_ELICITATION=1 to require it).
The tools also carry hints an app can act on: the ones that only read
are marked read-only; create, blob and login add; put, delete, undo,
space, call, db and logout may replace or delete.

Optional notifications. A host operator can set
ATAGENT_MCP_NOTIFICATION_SOURCE to an absolute path to a trusted local
push adapter module. A client must subscribe to atagent://notifications
to receive resource update hints. See the wiki Watching for changes.

Errors
  LoginPending           a sign-in for that account is already waiting.
                         Call atagent_login_wait.
  NoLoginPending         no sign-in is waiting. Start one with atagent_login.
  PathRefused            local file access is refused outside
                         ATAGENT_MCP_ALLOWED_DIRS (unset refuses all files).
  ConfirmationDeclined   the person declined the host confirmation prompt.
  ConfirmationRequired   ATAGENT_MCP_REQUIRE_ELICITATION=1 is set and the MCP
                         client does not support elicitation.`

/** Command definition exported to `src/commands.mjs` for `atagent mcp`. */
export const command = {
  name: 'mcp',
  group: 'For agents without a shell',
  summary: { usage: 'atagent mcp', text: 'serve these commands to an app or IDE that speaks MCP, over stdio' },
  help: HELP,
  maxArgs: 0,
  errors: {
    LoginPending: 'atagent mcp: a sign-in for that account is already waiting for the person. Call atagent_login_wait.',
    NoLoginPending: 'atagent mcp: no sign-in is waiting. Start one with atagent_login.',
    PathRefused: 'atagent mcp: local file paths are refused unless inside ATAGENT_MCP_ALLOWED_DIRS. Use "-" with "input" for JSON, or set ATAGENT_MCP_ALLOWED_DIRS.',
    ConfirmationDeclined: 'atagent mcp: the person declined the confirmation prompt. Nothing was sent.',
    ConfirmationRequired: 'atagent mcp: ATAGENT_MCP_REQUIRE_ELICITATION=1 requires an MCP client that supports elicitation.',
  },
  async run(args, flags, ctx) {
    const { serve, serveStdio } = await import('../mcp.mjs')
    const { stdin, stdout, stderr, commands, ...io } = ctx.io
    if (stdin && stdout) {
      // Streams were handed in (a test, or another program running atagent
      // in-process): serve on those, and leave the process alone.
      await serve({ input: stdin, output: { write: stdout }, stderr: ctx.stderr, env: ctx.env, runIo: io, commands })
      return 0
    }
    return serveStdio({ env: ctx.env })
  },
}
