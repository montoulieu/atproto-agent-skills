import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GENERAL, COMMANDS, TOPICS } from '../src/help.mjs'
import { loadCommands, generalSection, errorsSection } from '../src/commands.mjs'

// The commands kept in their own modules count as much as the built-in ones.
const modules = await loadCommands()
const moduleCommands = Object.fromEntries(modules.map((c) => [c.name, c.help]))
const moduleTopics = Object.assign({}, ...modules.map((c) => c.topics ?? {}))
const errorsPage = [TOPICS.errors, errorsSection(modules)].filter(Boolean).join('\n\n')
const generalPage = [GENERAL('0.0.0'), generalSection(modules)].filter(Boolean).join('\n')
const pages = { general: generalPage, ...COMMANDS, ...TOPICS, ...moduleCommands, ...moduleTopics, errors: errorsPage }

// Every error code the source can raise, read from the source itself.
const SRC = fileURLToPath(new URL('../src/', import.meta.url))
function sourceFiles(dir = SRC, prefix = '') {
  const found = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const rel = prefix ? `${prefix}/${name}` : name
    if (statSync(full).isDirectory()) {
      if (rel === 'help') continue
      found.push(...sourceFiles(full, rel))
    } else if (name.endsWith('.mjs') && rel !== 'help.mjs') {
      found.push(rel)
    }
  }
  return found
}
function raisedCodes() {
  const codes = new Set()
  for (const file of sourceFiles()) {
    for (const m of readFileSync(join(SRC, file), 'utf8').matchAll(/AtagentError\(\s*'([A-Za-z]+)'/g)) codes.add(m[1])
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

// --- after the newer commands: what the pages say has to stay true ---

test('help limits says what the newer commands do, and no longer that they are missing', () => {
  const limits = TOPICS.limits
  for (const gone of [/No groups/, /No stream of new records/, /cannot make a new type/, /No files inside a Space\.$/m]) assert.doesNotMatch(limits, gone)
  const said = {
    moderation: /atagent labels[\s\S]*atagent report[\s\S]*cannot be withdrawn[\s\S]*does not block,\s+mute/,
    memory: /"atagent memory" keeps what the agent learns on this machine only[\s\S]*LooksSecret/,
    groups: /Groups \(beta\)\. "atagent group"[\s\S]*sign-in as the group itself/,
    dm: /"atagent dm" reads and sends one-to-one[\s\S]*cannot be unsent/,
    together: /Agents working together\. There is no agreed standard/,
    live: /"atagent watch" follows new records for a bounded run[\s\S]*public HTTPS server/,
    account: /\(AccountLevel, UseGuardedWrite\)[\s\S]*import a repository[\s\S]*"atagent export"/,
    private: /No files inside a Space, and none in an export of one\./,
    unchecked: /watch event or "ls" listing is not checked[\s\S]*A label's signature is checked/,
    types: /schema the person publishes\s+under a\s+domain they control \(atagent schema\)[\s\S]*DNS provider/,
  }
  for (const [what, pattern] of Object.entries(said)) assert.match(limits, pattern, what)
  assert.match(limits, /No Space whose members an app decides/)
})

test('help login says the person approves in a browser on the computer the tool runs on', () => {
  assert.doesNotMatch(COMMANDS.login, /another device/)
  assert.match(COMMANDS.login, /http:\/\/127\.0\.0\.1:<port>/)
  assert.match(COMMANDS.login, /same computer/)
})

test('help errors names the flag and the commands each code is about as they are', () => {
  assert.doesNotMatch(TOPICS.errors, /--max-records/)
  assert.match(TOPICS.errors, /CollectionTooLarge[^]*?raise --max\b/)
  const at = TOPICS.errors.indexOf('  FileExists')
  const entry = TOPICS.errors.slice(at, TOPICS.errors.indexOf('\n  InvalidRecord ', at))
  for (const cmd of ['"blob get --out"', '"schema new"', '"memory export"']) assert.ok(entry.includes(cmd), `${cmd} in: ${entry}`)
})

test('help scope sends you to whois for a service, which shows them, and not to app', () => {
  assert.doesNotMatch(COMMANDS.scope, /app <name>"? and/)
  assert.match(COMMANDS.scope, /"atagent whois <did>" shows/)
})

test('help errors says a redirect is followed one step only for a file checked against its CID', () => {
  const at = TOPICS.errors.indexOf('  RedirectRefused')
  const entry = TOPICS.errors.slice(at, at + 400)
  assert.match(entry, /one step/)
  assert.match(entry, /CID/)
})

test('the login help lists --key and --authority for a Space sign-in', () => {
  assert.match(COMMANDS.login, /--key KEY/)
  assert.match(COMMANDS.login, /--authority DID/)
})

test('the login help says how to sign in over SSH with ATAGENT_CALLBACK_PORT', () => {
  assert.match(COMMANDS.login, /ATAGENT_CALLBACK_PORT/)
  assert.match(COMMANDS.login, /ssh -L (\S+):127\.0\.0\.1:\1/)
})

test('the errors page lists CallbackPortBusy', () => {
  assert.match(errorsPage, /^  CallbackPortBusy\b/m)
})
