// Public facade for the atagent Model Context Protocol (MCP) server.
//
// Every CLI command is exposed as a tool (`atagent_<command>`) that runs the
// command line in-process with identical results, errors, and guardrails.
// Implementation is organized under `./mcp/`:
//   - `meta.mjs`    protocol versions, JSON-RPC constants, tool annotations
//   - `sandbox.mjs` filesystem sandbox and confirmation-gating rules
//   - `schema.mjs`  help-page digests and tool JSON Schema generation
//   - `runner.mjs`  argument preparation, execution, result formatting, elicitation
//   - `login.mjs`   two-step OAuth sign-in (`atagent_login` / `atagent_login_wait`)
//   - `server.mjs`  JSON-RPC server loop and stdio transport

/** Supported MCP protocol versions, command effect annotations, and excluded commands. */
export { PROTOCOL_VERSIONS, EFFECTS, LEFT_OUT } from './mcp/meta.mjs'

/** Declared local file access extractors per built-in command for the MCP sandbox. */
export { FILES } from './mcp/sandbox.mjs'

/** Builds the MCP tool definitions from built-in and module commands. */
export { buildTools } from './mcp/schema.mjs'

/** Runs the MCP JSON-RPC server on arbitrary streams or process stdio. */
export { serve, serveStdio } from './mcp/server.mjs'
