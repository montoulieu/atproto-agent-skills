# atproto agent skills

This extension includes the skills listed by `atagent skills list`.
Start with the routing table in `atproto-start`. For an optional tour use
`atproto-onboarding`. Skip the tour for a specific request.

- Before any atproto task (a handle, a DID, an at:// address, a Bluesky
  account, a Lexicon, records, Spaces), read the `atproto-start` skill.
- If `atagent_*` MCP tools are present, use them. They take the same words as
  the `atagent` command the skills show.
- Otherwise run the command by path: `atagent` is not on PATH here. It is
  `node "<this extension's folder>/cli/dist/atagent.mjs"`, usually
  `~/.gemini/extensions/atproto-agent-skills/cli/dist/atagent.mjs`. It needs
  Node 24 or newer.
