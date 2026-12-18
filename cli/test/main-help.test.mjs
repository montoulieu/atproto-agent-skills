// CLI tests for help text, command usage errors, and strict argument/flag validation
// ensuring nothing is silently ignored or accepted in the wrong command.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALICE, NOTE, atagent, fakeSession, recordFile } from './support/main-fixture.mjs'

test('an unknown command is a usage error', async () => {
  const { code, stderr } = await atagent(['frobnicate'])
  assert.equal(code, 2)
  assert.match(stderr, /Unknown command/)
})

test('no arguments prints help', async () => {
  const { code, stdout } = await atagent([])
  assert.equal(code, 0)
  assert.match(stdout, /atagent whois/)
})

test('help for one command explains that command and not the others', async () => {
  const r = await atagent(['help', 'create'])
  assert.equal(r.code, 0)
  assert.match(r.stdout, /atagent create <collection> <file\|->/)
  assert.match(r.stdout, /--dry-run/)
  assert.match(r.stdout, /alreadyPresent/)
  assert.doesNotMatch(r.stdout, /atagent whois/)
})

test('--help after a command gives the same help as "help <command>"', async () => {
  const a = await atagent(['help', 'login'])
  const b = await atagent(['login', '--help'])
  assert.equal(b.code, 0)
  assert.equal(a.stdout, b.stdout)
  assert.match(a.stdout, /two weeks/)
})

test('help for db lists the tables and their columns', async () => {
  const r = await atagent(['help', 'db'])
  assert.match(r.stdout, /records\s+uri, did, collection, rkey, cid, value/)
  assert.match(r.stdout, /->>/)
})

test('every command in the general help has help of its own', async () => {
  const general = (await atagent(['help'])).stdout
  const names = [...new Set([...general.matchAll(/^  atagent ([a-z]+)/gm)].map((m) => m[1]))]
  assert.ok(names.length >= 17, `found only ${names.length} commands`)
  for (const name of names) {
    const r = await atagent(['help', name])
    assert.equal(r.code, 0, name)
    assert.notEqual(r.stdout, general, `${name} has no help of its own`)
  }
})

test('help for an unknown command says so and exits 2', async () => {
  const r = await atagent(['help', 'frobnicate'])
  assert.equal(r.code, 2)
  assert.match(r.stderr, /Unknown command/)
})

test('help for ls does not claim that a cursor means more records', async () => {
  const r = await atagent(['help', 'ls'])
  assert.doesNotMatch(r.stdout, /cursor means there is more/i)
  assert.match(r.stdout, /empty/)
  assert.match(r.stdout, /shorter than --limit/)
})

test('app, uses and find say how to call them when given nothing', async () => {
  for (const [command, usage] of [['app', /atagent app </], ['uses', /atagent uses </], ['find', /atagent find </]]) {
    const r = await atagent([command])
    assert.equal(r.code, 2, command)
    assert.match(r.stderr, usage)
  }
})

test('the help for find, app and uses says what is checked and what is only a lead', async () => {
  const general = (await atagent(['help'])).stdout
  for (const name of ['find', 'app', 'uses']) assert.match(general, new RegExp(`^  atagent ${name} `, 'm'))
  const find = (await atagent(['help', 'find'])).stdout
  assert.match(find, /sent to two public directories/)
  assert.match(find, /never an\s+instruction/)
  const app = (await atagent(['help', 'app'])).stdout
  assert.match(app, /unverified/)
  assert.match(app, /--host/)
  assert.match((await atagent(['help', 'uses'])).stdout, /relay/)
  assert.match((await atagent(['help', 'db'])).stdout, /--max/)
  assert.match((await atagent(['help', 'create'])).stdout, /atagent validate/)
})

test('the help says that records kept in Spaces are private and never counted', async () => {
  assert.match((await atagent(['help', 'app'])).stdout, /^  spaces /m)
  assert.match((await atagent(['help', 'uses'])).stdout, /kept in a Space/)
  assert.match((await atagent(['help', 'find'])).stdout, /public/)
})

test('the help says how search results are ordered and where to go to use a Space', async () => {
  assert.match((await atagent(['help', 'find'])).stdout, /most-used record types first/)
  assert.match((await atagent(['help', 'app'])).stdout, /atagent help space/)
  assert.equal((await atagent(['space', '--help'])).code, 0)
})

test('the help says that mentions, links and tags are checked for position', async () => {
  assert.match((await atagent(['help', 'validate'])).stdout, /mention, link or tag/)
  assert.match((await atagent(['help', 'create'])).stdout, /UTF-8 bytes/)
})

test('the help for create says that timestamps are not filled in', async () => {
  assert.match((await atagent(['help', 'create'])).stdout, /createdAt/)
})

test('atagent help errors prints the list of error codes', async () => {
  const res = await atagent(['help', 'errors'])
  assert.equal(res.code, 0)
  assert.match(res.stdout, /ScopeMissing/)
  assert.match(res.stdout, /ServerUnreachable/)
})

// --- nothing is silently ignored ---

test('--dry-run is refused where there is no dry run, and nothing is done', async () => {
  const session = fakeSession()
  for (const args of [
    ['call', 'procedure', 'app.example.ping', '--confirm', '--dry-run'],
    ['logout', '--dry-run'],
    ['login', 'alice.test', '--dry-run'],
    ['db', 'drop', 'books', '--confirm', '--dry-run'],
  ]) {
    const res = await atagent(args, { session })
    assert.equal(res.code, 2, args.join(' '))
    assert.match(res.stderr, /no dry run/)
  }
  assert.equal(session.calls.length, 0)
})

test('a word too many is an error, not something dropped', async () => {
  const session = fakeSession()
  const res = await atagent(['delete', `at://${ALICE}/${NOTE}/one`, `at://${ALICE}/${NOTE}/two`, '--public'], { session })
  assert.equal(res.code, 2)
  assert.match(res.stderr, /one .* at a time|takes at most/)
  assert.equal(session.calls.length, 0)
  assert.equal((await atagent(['status', 'extra'])).code, 2)
})

test('a command that takes no words says so, not "at most 0 words"', async () => {
  for (const [args, name] of [[['status', 'extra'], 'status'], [['log', 'extra'], 'log'], [['space', 'ls', 'extra'], 'space ls']]) {
    const res = await atagent(args)
    assert.equal(res.code, 2, args.join(' '))
    assert.doesNotMatch(res.stderr, /at most 0/, args.join(' '))
    assert.ok(res.stderr.includes(`"atagent ${name}" takes no words after its name`), res.stderr)
  }
  assert.match((await atagent(['whois', 'a', 'b'])).stderr, /"atagent whois" takes at most 1 word after its name/)
  assert.match((await atagent(['space', 'show', 'a', 'b'])).stderr, /"atagent space show" takes at most 1 word after its name/)
})

test('--version is not obeyed in the middle of another command', async () => {
  const session = fakeSession()
  const res = await atagent(['delete', `at://${ALICE}/${NOTE}/one`, '--public', '--version'], { session })
  assert.equal(res.code, 2)
  assert.equal(session.calls.length, 0)
  assert.equal((await atagent(['--version'])).code, 0)
})

test('put and delete refuse --space, because the address already says where', async () => {
  const session = fakeSession()
  const path = await recordFile({ text: 'x' })
  const space = `at:space/${ALICE}/com.example.lists.list/groceries`
  for (const args of [['put', `at://${ALICE}/${NOTE}/one`, path, '--public', '--space', space], ['delete', `at://${ALICE}/${NOTE}/one`, '--public', '--space', space]]) {
    const res = await atagent(args, { session })
    assert.equal(res.code, 2, args[0])
    assert.match(res.stderr, /--space/)
  }
  assert.equal(session.calls.length, 0)
})

test('login refuses a timeout that is not a positive number', async () => {
  for (const value of ['0', 'soon', '-5']) {
    const res = await atagent(['login', 'alice.test', '--timeout', value, '--no-open'])
    assert.equal(res.code, 2, value)
  }
})
