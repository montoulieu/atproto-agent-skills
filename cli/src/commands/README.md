# Commands in their own files

Each `.mjs` file in this folder is one `atagent` command. The tool loads
every file here when it starts, so adding a command means adding one file:
nothing else has to change. `src/commands.mjs` describes the object a file
exports and the `ctx` it receives; `test/commands.test.mjs` has a small
working example.

Rules every command keeps, the same as the built-in ones:

- Results are JSON on stdout (`ctx.print`). Notes go to stderr, one line
  each, starting with `note: `.
- A failure is an `AtagentError(code, message, hint)`. The hint says what
  to do next. Every code is listed in the file's `errors`, so
  `atagent help errors` explains it.
- A write goes through `ctx.withinBudget(session)` first, says who acts
  (`ctx.getSession` does), and is logged with `ctx.log`.
- Every help line fits in 80 columns.
- Keep each file at most 300 lines (enforced by `test/modularity.test.mjs`).
  Put command-specific helpers in a subfolder (`commands/<name>/`), not
  directly in `commands/`, so the auto-loader only sees top-level command files.

Plugin installs run the bundle, `cli/dist/atagent.mjs`, not these files. After
adding or changing a command, run `npm run build` in `cli/` and commit the
bundle; the build picks up every file here by itself, and the tests fail
until the bundle is current.
