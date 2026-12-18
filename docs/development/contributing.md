[Wiki](../README.md) › Development › Contributing

# Contributing

How to change this repo, whether you are a person or an agent: where things
live, the test-first rule, and the steps for adding a command, a skill or a
docs page.

## Layout

| Path | What it holds |
| --- | --- |
| `cli/bin/` | `atagent.mjs`, the tool's entry point |
| `cli/src/` | the tool's code, modularized by area ([cli/src/README.md](../../cli/src/README.md)) |
| `cli/src/commands/` | commands kept in their own files: one `.mjs` file per command, loaded when the tool starts; command helpers live in `commands/<name>/` |
| `cli/test/` | the unit tests (`node --test`), no network |
| `cli/scripts/` | generators for plugin manifests, the onboarding skill and the reference pages |
| `bin/atagent` | wrapper for the committed bundle |
| `cli/dist/atagent.mjs` | generated with `npm run build` in `cli/` |
| `opencode.mjs`, `opencode.json`, `package.json` | OpenCode plugin, project configuration and Git package |
| `skills/` | the skills, one folder each with a `SKILL.md` |
| `checks/` | the local test network and its walkthrough ([checks/README.md](../../checks/README.md)) |
| `docs/` | this wiki. `docs/reference/commands.md`, `errors.md` and `limits.md` are generated |
| `plugin.json`, `mcp.json` | shared plugin metadata and MCP launch settings |

## Test first

Every fix is written test-first: a failing test before the code. Run the
tests before you start and before you finish:

```bash
cd cli && npm ci --ignore-scripts && npm run verify
```

`npm run verify` checks the plugin manifests, regenerates the docs, rebuilds
the bundle, and runs every unit test. How the tests are set up, and what else
is checked by hand, is in [Testing](testing.md).

## Plugin manifests

Edit `plugin.json` for shared plugin metadata and `mcp.json` for the
server command. Run `npm run manifests` in `cli/` and commit the results.
The generator writes the Codex catalog in `.agents/plugins/`, the Claude
and Cursor files in `.claude-plugin/` and `.cursor-plugin/`, the Gemini
extension manifest and Antigravity's `mcp_config.json`. The tests check
for drift. Hosts can install directly without a generation step.

Keep host-specific variables in `cli/scripts/manifests.mjs`. OpenCode and
Zed have their own executable entry points. The relative link at
`.agents/skills` always points to `skills/` and needs no regeneration
when you add a skill.

## Adding a command

A command is one `.mjs` file in `cli/src/commands/`. The tool loads every
file there when it starts, so nothing else has to change. The file exports
`command`, an object with these parts (described in full at the top of
`cli/src/commands.mjs`):

| Part | Required | What it is |
| --- | --- | --- |
| `name` | yes | the word after `atagent` |
| `group` | yes | the heading `atagent help` lists it under |
| `summary` | yes | `{ usage, text }`: its entry in that list |
| `help` | yes | the page `atagent help <name>` prints |
| `run` | yes | `async (args, flags, ctx) => exit code` (0 ok, 1 failed) |
| `options` | no | its own flags, in `node:util` `parseArgs` form |
| `maxArgs` | no | the most words after its name: a number, or `{ <sub>: n }` for a command with subcommands |
| `dryRun` | no | `true` when it honours `--dry-run` |
| `errors` | no | `{ Code: 'what it means and what to do' }`, for `atagent help errors` |
| `topics` | no | `{ name: page }`, more pages for `atagent help <name>` |

A file may not take the name of a built-in command or of another file's
command, and may not redefine a flag the tool already has as a flag of
another kind. A file that breaks one of these, or is missing a required
part, fails to load with an error that names the file.

Every command keeps the same rules as the built-in ones
([cli/src/commands/README.md](../../cli/src/commands/README.md)):

- Results are JSON on stdout (`ctx.print`). Notes go to stderr, one line
  each, starting with `note: `.
- A failure is an `AtagentError(code, message, hint)`. The hint says what
  to do next. Every code is listed in the file's `errors`, so
  `atagent help errors` explains it.
- A write goes through `ctx.withinBudget(session)` first, says who acts
  (`ctx.getSession` does), and is logged with `ctx.log`.
- Every help line fits in 80 columns.
- Every file is at most 300 lines, with a top-of-file header comment and JSDoc
  on exported symbols in `cli/src/` (put command helpers in
  `cli/src/commands/<name>/`).

The help tests check the last two kinds of rule: a help line longer than 80
columns, or a code raised in the source and missing from `atagent help
errors`, fails `npm test`.

`ctx` gives a command what the built-in commands use: `print`, `stderr`,
`net`, `env`, `flags`, `getStore`, `getSession`, `log`, `withinBudget`,
`writeDeps`, `actor`, `didOf`, `readJsonInput`, `parseDuration`,
`parseSince`, `parseFields`, `scopeFromFlags`, `AtagentError`, `UsageError`
and `VERSION`.

`cli/test/commands.test.mjs` has a small working example, a command called
`echo`, and the tests that load it. Its shape:

```js
export const command = {
  name: 'echo',
  group: 'Testing',
  summary: { usage: 'atagent echo <word>', text: 'say a word back' },
  help: 'atagent echo <word> [--loud]\n\nSays the word back.',
  options: { loud: { type: 'boolean' } },
  maxArgs: 1,
  errors: { EchoEmpty: 'there was no word to say back. Give one.' },
  async run(args, flags, ctx) {
    if (!args[0]) throw new ctx.AtagentError('EchoEmpty', 'No word.', 'Give one.')
    ctx.print({ said: flags.loud ? args[0].toUpperCase() : args[0], version: ctx.VERSION })
    return 0
  },
}
```

When the command works, regenerate the reference pages and run the tests:

```bash
cd cli && npm run docs
```

```bash
cd cli && npm ci --ignore-scripts && npm run docs && npm run build && npm test
```

## Adding a skill

A skill is a folder `skills/<name>/` with a `SKILL.md`. Start with front
matter that names it and says when to use it. The `description` starts
"Use when ..." and names the triggers: the words, tasks and error codes that
should bring an agent to it.

```
---
name: atproto-example
description: Use when ... (the tasks, words and error codes that should bring an agent here)
---
```

Below the title, add the background line every skill carries:

```
**REQUIRED BACKGROUND:** atproto-start.
```

Then:

1. **Keep it short.** A skill is the judgement the tool cannot make (what
   to tell the person, what a result means, which skill comes next), not a
   rulebook. A skill that only repeats what the tool enforces is not worth
   its words.
2. **Put new rules in the tool first.** A skill is advice, and an agent
   under pressure skips advice. What must not go wrong belongs in the tool,
   with a test.
3. **Try it.** Give a fresh agent a real task without the skill and watch
   what goes wrong. Write the skill for that. Then give a fresh agent only
   the skill and check that it does the task and reports it. See
   [How the skills were tried](trials.md).
4. **List it** in three places: the table in
   [skills/atproto-start/SKILL.md](../../skills/atproto-start/SKILL.md), the
   skill table in `README.md`, and [Skills](../reference/skills.md).

Skills are trial-tested. Change one only with a trial behind the change.

## Changing the docs

- The three generated pages (`docs/reference/commands.md`, `errors.md`,
  `limits.md`) come from the help. Do not edit them by hand: change the help
  in `cli/src/`, then run `cd cli && npm run docs`. The docs test fails if
  they are out of date.
- Every page starts with a breadcrumb line, such as
  `[Wiki](../README.md) › Development › Contributing`, and ends with a rule,
  a `Next:` link and a `See also:` line.
- Links are relative. The docs test checks that every relative link in
  `README.md`, `AGENTS.md` and `docs/` resolves.

## Commits

Write plain commit messages: a sentence that says what changed, such as
"Load commands from their own files under cli/src/commands".

---

Next: [Design decisions](design-decisions.md)
See also: [Testing](testing.md), [How the skills were tried](trials.md), [cli/src/commands/README.md](../../cli/src/commands/README.md)
