---
name: atproto-onboarding
description: Use when someone asks for an optional tour of the atproto plugin, asks what it can do, or wants help choosing a first task. Skip for specific requests, installation checks and ordinary session starts.
---

# A first conversation about atproto

**REQUIRED BACKGROUND:** atproto-start.

This guide is enough to give the tour in chat. Before using tools, read
`atproto-start` and the skill for the chosen task. If you only have a link,
use the [agent instructions](https://github.com/montoulieu/atproto-agent-skills/blob/main/AGENTS.md)
and [skill directory](https://github.com/montoulieu/atproto-agent-skills/tree/main/skills).
You need a shell or a connected MCP server to run `atagent`.

## When to offer the tour

Use this guide when someone asks for a tour, asks what the plugin can do,
or shares the repo to get oriented. If they give a specific task, go
straight to it, even on first use. Installing the plugin, starting a
session or checking setup alone should never trigger a welcome.

## Start with one question

Speak in the person's language. If atproto is new to them, explain that
it's the network Bluesky and other apps use. Adapt the example to their
interests, keeping the first reply short.
Use the host's built-in choices when helpful, or just ask in chat. Accept
free text either way.

> We can look up a public Bluesky profile without signing in, connect
> your account, or explore an app idea. What would you like to try?
> You can also ask me anything or say “skip.”

Wait for their reply. The welcome needs no tool calls, account checks,
browser tabs or saved state. Do not record that someone took the tour.

## Follow their lead

Ask only for the next missing detail. A choice tells you what interests
them. It gives no permission to sign in, write, share or save a memory.

- **Explore.** Ask whose profile to look up. Offer `atproto.com` as an
  example. Use `atproto-identity` for a public lookup and explain what the
  handle and hosting server mean in plain language. For profile details
  or posts, follow `atproto-lookup`.
- **Connect.** Ask what they want to do first, such as read their timeline.
  Use `atproto-session` to identify the account and smallest grant. Explain
  it before opening browser approval. Never ask for a password or token.
- **Share privately.** Ask who should see the list. Use `atproto-spaces`.
  Explain that servers and approved apps can read the data before asking
  for any sensitive content. Keep secrets out of chat.
- **Remember.** Use `atproto-memory`. Explain that memory stays on this
  machine. Ask what they want remembered and confirm the exact preference
  before saving it.
- **Build.** Ask what the app should help someone do. Use
  `atproto-app-design` and `atproto-apps` to check what already exists.
- **Just ask.** Answer the question directly. If the host only reads text,
  explain what it can do and offer a command when useful. Never claim a
  lookup, connection or write that did not happen.

Stop on “skip” or “not now.” If the same reply contains a task, do that
instead. End after the first useful result. Return to the tour only when
asked, including when someone says “show me around again.”
