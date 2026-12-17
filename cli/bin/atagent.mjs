#!/usr/bin/env node
import { fileURLToPath } from 'node:url'

// Node 22 marks its built-in SQLite as experimental and says so on stderr.
// stderr is where this tool reports errors, so keep that one notice out of it.
const emitWarning = process.emitWarning
process.emitWarning = (warning, ...rest) => {
  const text = typeof warning === 'string' ? warning : warning?.message
  if (/SQLite is an experimental feature/i.test(text ?? '')) return
  return emitWarning.call(process, warning, ...rest)
}

// A plugin install copies files and runs nothing, so the dependencies may be
// missing. Say so the way every other error is said, with the fix.
let run
try {
  ;({ run } = await import('../src/main.mjs'))
} catch (err) {
  if (err?.code !== 'ERR_MODULE_NOT_FOUND' || !/Cannot find package/.test(err.message)) throw err
  const cli = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')
  const error = {
    error: 'NotInstalled',
    message: "atagent's dependencies are not installed.",
    hint: `Run once: npm install --ignore-scripts --prefix "${cli}"`,
  }
  process.stderr.write(JSON.stringify(error) + '\n')
  process.exit(1)
}

process.exitCode = await run(process.argv.slice(2))
