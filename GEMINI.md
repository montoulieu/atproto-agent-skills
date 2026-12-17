# atproto agent skills

This extension installs the atagent skills: atproto-start, atproto-lookup,
atproto-identity, atproto-session, atproto-records, atproto-spaces,
atproto-apps and atproto-app-data.

- Before any atproto task (a handle, a DID, an at:// address, a Bluesky
  account, a Lexicon, records, Spaces), read the `atproto-start` skill.
- If `atagent_*` MCP tools are present, use them. They take the same words as
  the `atagent` command the skills show.
- Otherwise run the command by path: `atagent` is not on PATH here. It is
  `node "<this extension's folder>/cli/dist/atagent.mjs"`, usually
  `~/.gemini/extensions/atproto-agent-skills/cli/dist/atagent.mjs`. It needs
  Node and nothing else installed.
