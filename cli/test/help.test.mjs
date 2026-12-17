import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { GENERAL, COMMANDS, TOPICS } from '../src/help.mjs'
import { loadCommands, generalSection, errorsSection } from '../src/commands.mjs'

// The commands kept in their own modules count as much as the built-in ones.
const modules = await loadCommands()
const moduleCommands = Object.fromEntries(modules.map((c) => [c.name, c.help]))
const moduleTopics = Object.assign({}, ...modules.map((c) => c.topics ?? {}))
const errorsPage = [TOPICS.errors, errorsSection(modules)].filter(Boolean).join('\n')
const generalPage = [GENERAL('0.0.0'), generalSection(modules)].filter(Boolean).join('\n')
const pages = { general: generalPage, ...COMMANDS, ...TOPICS, ...moduleCommands, ...moduleTopics, errors: errorsPage }

// Every error code the source can raise, read from the source itself.
const SRC = fileURLToPath(new URL('../src/', import.meta.url))
function raisedCodes() {
  const codes = new Set()
  const files = [
    ...readdirSync(SRC).filter((f) => f.endsWith('.mjs') && f !== 'help.mjs'),
    ...readdirSync(SRC + 'commands/').filter((f) => f.endsWith('.mjs')).map((f) => 'commands/' + f),
  ]
  for (const file of files) {
    for (const m of readFileSync(SRC + file, 'utf8').matchAll(/AtagentError\(\s*'([A-Za-z]+)'/g)) codes.add(m[1])
  }
  return [...codes].sort()
}
const listedCodes = () => [...errorsPage.matchAll(/^  ([A-Z][A-Za-z]+)\b/gm)].map((m) => m[1])

test('every help line fits a terminal 80 columns wide', () => {
  const long = Object.entries(pages).flatMap(([name, text]) => text.split('\n').filter((line) => line.length > 80).map((line) => `${name}: ${line}`))
  assert.deepEqual(long, [])
})

test('the list of commands names every command that has a help page', () => {
  for (const name of [...Object.keys(COMMANDS), ...Object.keys(moduleCommands)]) {
    if (name === 'resolve') continue
    assert.match(pages.general, new RegExp(`atagent ${name}\\b`), `"atagent ${name}" is missing from the general help`)
  }
})

test('there is a help page for Spaces, and the pages that take a Space say so', () => {
  assert.ok(COMMANDS.space, 'atagent help space')
  for (const name of ['ls', 'get', 'create', 'put', 'delete', 'scope', 'login', 'undo', 'log']) {
    assert.match(COMMANDS[name], /Space/, `help ${name} does not mention Spaces`)
  }
  assert.doesNotMatch(COMMANDS.app, /cannot read or write Spaces/)
})

test('the Spaces page says what private does and does not mean', () => {
  assert.match(COMMANDS.space, /not encryption/)
  assert.match(COMMANDS.space, /already read/)
})

test('the Spaces page covers the key: what it is, a sign-in for one new Space, and KeyNeeded', () => {
  assert.match(COMMANDS.space, /--key KEY\s+a short name/)
  assert.match(COMMANDS.space, /--space <type> --key <key> --manage create/)
  assert.match(COMMANDS.space, /KeyNeeded/)
})

test('the Spaces page says that a returning member brings their old records back', () => {
  assert.match(COMMANDS.space, /earlier records count again/)
})

test('the help for create says how to get the time for a timestamp', () => {
  assert.match(COMMANDS.create, /date -u/)
})

test('the Spaces page says a record there is undone like any other, and only changes to the Space are not', () => {
  assert.match(COMMANDS.space, /undoes a record write in a Space like any\s+other/)
  assert.match(COMMANDS.space, /date -u/)
})

test('the help says that undo, Space changes and raw calls count toward the write budget', () => {
  assert.match(TOPICS.errors, /WriteBudget[\s\S]{0,200}undo/)
  assert.match(COMMANDS.space, /counts\s+toward 100 changes in ten minutes \(WriteBudget\)/)
  assert.match(COMMANDS.call, /WriteBudget/)
  assert.match(COMMANDS.undo, /--bulk/)
})

test('the help for log and undo says how long old values are kept, how to see and drop them', () => {
  assert.match(COMMANDS.log, /14 days/)
  assert.match(COMMANDS.log, /--values/)
  assert.match(COMMANDS.log, /atagent log forget <log-id>/)
  assert.match(COMMANDS.log, /--older-than/)
  assert.match(COMMANDS.log, /--confirm/)
  assert.match(COMMANDS.undo, /14 days/)
  assert.match(COMMANDS.undo, /UndoExpired/)
  assert.match(TOPICS.errors, /^  UndoExpired /m)
})

test('help errors says NodeTooOld means installing Node 24 or newer', () => {
  assert.match(TOPICS.errors, /NodeTooOld\s+atagent needs Node 24 or newer/)
})

test('help errors explains every error code the tool can raise', () => {
  const listed = new Set(listedCodes())
  assert.deepEqual(raisedCodes().filter((code) => !listed.has(code)), [])
})

test('help errors lists no code the tool no longer raises', () => {
  const raised = new Set(raisedCodes())
  assert.deepEqual(listedCodes().filter((code) => !raised.has(code)), [])
})

test('help errors says what a code from a server or the system means', () => {
  assert.match(TOPICS.errors, /RateLimitExceeded/)
  assert.match(TOPICS.errors, /Http<status>/)
  assert.match(TOPICS.errors, /TypeError is a fault in this tool/)
})

test('the general help points at the error list', () => {
  assert.match(pages.general, /atagent help errors/)
})

test('help errors says an account nobody named is the person\'s choice, not the agent\'s', () => {
  const at = TOPICS.errors.indexOf('AccountAmbiguous')
  const entry = TOPICS.errors.slice(at, at + 400)
  assert.match(entry, /the person named/)
  assert.match(entry, /ask/)
  assert.doesNotMatch(entry, /tell the person which one you used/)
})
