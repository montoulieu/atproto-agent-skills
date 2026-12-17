import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadCommands, formatSummary, errorsSection } from '../src/commands.mjs'
import { run } from '../src/main.mjs'
import { fakeNet } from './helpers.mjs'

// A command module, as a file in a folder of its own.
const ECHO = `
export const command = {
  name: 'echo',
  group: 'Testing',
  summary: { usage: 'atagent echo <word>', text: 'say a word back' },
  help: 'atagent echo <word> [--loud]\\n\\nSays the word back.',
  options: { loud: { type: 'boolean' } },
  maxArgs: 1,
  errors: { EchoEmpty: 'there was no word to say back. Give one.' },
  async run(args, flags, ctx) {
    if (!args[0]) throw new ctx.AtagentError('EchoEmpty', 'No word.', 'Give one.')
    ctx.print({ said: flags.loud ? args[0].toUpperCase() : args[0], version: ctx.VERSION })
    return 0
  },
}
`

async function folder(files) {
  const dir = await mkdtemp(join(tmpdir(), 'atagent-commands-'))
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text)
  return pathToFileURL(dir + '/')
}

async function atagent(argv, commands) {
  const out = []
  const err = []
  const home = join(await mkdtemp(join(tmpdir(), 'atagent-commands-home-')), 'state')
  await mkdir(home, { recursive: true })
  const code = await run(argv, { net: fakeNet(), env: { ATAGENT_HOME: home }, stdout: (s) => out.push(s), stderr: (s) => err.push(s), commands })
  const stdout = out.join('')
  let json
  try {
    json = JSON.parse(stdout)
  } catch {}
  return { code, stdout, stderr: err.join(''), json }
}

test('loadCommands loads every module in the folder, by name', async () => {
  const dir = await folder({ 'echo.mjs': ECHO, 'notes.txt': 'not a module' })
  const commands = await loadCommands(dir)
  assert.deepEqual(commands.map((c) => c.name), ['echo'])
})

// A bundle has no folder to read, so the build hands loadCommands the modules
// themselves, as [file name, module] pairs (build.mjs, src/bundled-commands.mjs).
test('loadCommands takes the modules as a list too, and checks them the same way', async () => {
  const dir = await folder({ 'echo.mjs': ECHO })
  const list = [['echo.mjs', await import(new URL('echo.mjs', dir))]]
  assert.deepEqual((await loadCommands(list)).map((c) => c.name), ['echo'])
  await assert.rejects(loadCommands([['bare.mjs', {}]]), /bare\.mjs exports no "command"/)
  await assert.rejects(loadCommands([...list, ...list]), /"echo" is already a command/)
})

test('a module that is missing a part is refused when loaded, naming the part', async () => {
  const dir = await folder({ 'bad.mjs': `export const command = { name: 'bad', group: 'X', summary: { usage: 'atagent bad', text: 'x' }, help: 'x' }` })
  await assert.rejects(loadCommands(dir), /bad\.mjs.*run/)
})

test('a module cannot take the name of a built-in command or of another module', async () => {
  const builtIn = await folder({ 'ls.mjs': ECHO.replace("name: 'echo'", "name: 'ls'") })
  await assert.rejects(loadCommands(builtIn), /"ls" is already a command/)
  const twice = await folder({ 'a.mjs': ECHO, 'b.mjs': ECHO })
  await assert.rejects(loadCommands(twice), /"echo" is already a command/)
})

test('a module cannot redefine a flag the tool already has as something else', async () => {
  const dir = await folder({ 'echo.mjs': ECHO.replace("loud: { type: 'boolean' }", "public: { type: 'string' }") })
  await assert.rejects(loadCommands(dir), /--public/)
})

test('a module command runs with its own flags, and its errors come out like any other', async () => {
  const commands = await loadCommands(await folder({ 'echo.mjs': ECHO }))
  const loud = await atagent(['echo', 'hi', '--loud'], commands)
  assert.equal(loud.code, 0, loud.stderr)
  assert.deepEqual(loud.json, { said: 'HI', version: loud.json.version })
  const empty = await atagent(['echo'], commands)
  assert.equal(empty.code, 1)
  assert.equal(JSON.parse(empty.stderr).error, 'EchoEmpty')
  const extra = await atagent(['echo', 'a', 'b'], commands)
  assert.equal(extra.code, 2)
})

test('help lists a module command under its group, prints its page, and explains its errors', async () => {
  const commands = await loadCommands(await folder({ 'echo.mjs': ECHO }))
  const general = await atagent(['help'], commands)
  assert.match(general.stdout, /Testing\n  atagent echo <word> +say a word back/)
  assert.match((await atagent(['help', 'echo'], commands)).stdout, /Says the word back/)
  assert.match((await atagent(['help', 'errors'], commands)).stdout, /EchoEmpty +there was no word/)
})

test('a summary longer than one line wraps, and no line passes 80 columns', () => {
  const lines = formatSummary({ usage: 'atagent something-long <with> <several> <words>', text: 'a description that is long enough that it has to go onto more than one line' }).split('\n')
  assert.ok(lines.length > 1)
  for (const line of lines) assert.ok(line.length <= 80, line)
  assert.match(errorsSection([{ errors: { SomeCode: 'a reason long enough to wrap around onto a second line of the errors page, at least' } }]), /^  SomeCode +a reason/m)
})

test('the commands that ship load cleanly', async () => {
  const commands = await loadCommands()
  for (const c of commands) assert.equal(typeof c.run, 'function', c.name)
})
