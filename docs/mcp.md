[Wiki](README.md) › Start here › MCP server mode

# MCP server mode

Ask “What can I do with atproto?” for an optional tour. The server
includes brief guidance in its instructions for clients without skills.
You can also share [ONBOARDING.md](../ONBOARDING.md) directly. The
welcome needs no tool calls.

The plugin starts the local server over standard input and output. For
manual setup, replace the absolute path below and ensure the host can find
Node 24 or newer. Use the host’s own server settings if its JSON wrapper
differs.

```json
{
  "mcpServers": {
    "atagent": {
      "command": "node",
      "args": ["/absolute/path/to/atproto-agent-skills/cli/dist/atagent.mjs", "mcp"]
    }
  }
}
```

## Check the connection

The server writes protocol messages to stdout and diagnostics to stderr.
A process waiting for input is normal. Look for `atagent_help` in the
client’s tool list. Try these read-only calls before granting access.

| Tool | Arguments |
| --- | --- |
| `atagent_help` | `{"topic":"ls"}` |
| `atagent_whois` | `{"args":["atproto.com"]}` |
| `atagent_ls` | `{"args":["atproto.com","site.standard.document"],"flags":{"limit":"1"}}` |

Pass positional words in `args`, switches as booleans in `flags` without
leading dashes and repeatable flags as lists. For stdin use `-` as the
argument and supply the record in `input`. Paths refer to the server’s
machine. Check `isError` and read the returned error, message and hint.

## Sign in

Use `atagent_login` with the chosen account and narrow permissions. Have
the person open the returned address on the same machine as the server.
The browser returns to a loopback listener. Call `atagent_login_wait`
again if the result says `waiting`. Confirm the account with `atagent_status`.

The server and CLI share grants and logs if they use the same state folder.
A host can supply a different home or filter environment variables. Check
[configuration](reference/configuration.md) before signing in twice.
Only connect trusted local clients. The CLI's audience, confirmation and
write limits also apply over MCP. A file path or account grant can expose
private data to the connected client.

---

Next: [For agents](for-agents.md)
See also: [Install](install.md), [Command reference](reference/commands.md#mcp), [Safety](safety.md)
