// Tests for two-step MCP OAuth sign-in via atagent_login and atagent_login_wait:
// approval URL delivery, polling, refusal handling, and concurrent accounts.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { connect, deferred } from './support/mcp-fixture.mjs'

const APPROVE = (url) => `Ask the person to approve the sign-in in their browser:\n${url}\nWaiting for approval...\n`
const ACCOUNT = { did: 'did:plc:alice111', handle: 'alice.test', name: null, scope: 'atproto repo:app.example.thing?action=create' }

// A fake "atagent login" that prints the address, then waits until the test
// says how the person answered.
function signIns() {
  const answers = new Map()
  const calls = []
  const runner = async (argv, io) => {
    calls.push({ argv, env: io.env })
    if (argv[0] !== 'login') {
      io.stdout('{}\n')
      return 0
    }
    const who = argv.at(-1)
    if (who === 'nobody.test') {
      io.stderr(JSON.stringify({ error: 'HandleNotFound', message: 'nobody.test is not a handle anyone has.' }) + '\n')
      return 1
    }
    const answer = deferred()
    answers.set(who, answer)
    io.stderr(APPROVE(`https://pds.test/oauth/authorize?request_uri=urn:${who}`))
    const { code, stdout = '', stderr = '' } = await answer.promise
    if (stderr) io.stderr(stderr)
    if (stdout) io.stdout(stdout)
    return code
  }
  return { runner, calls, answer: (who, outcome) => answers.get(who).resolve(outcome) }
}

test('atagent_login returns at once with the address and what to do, with no browser opened by the server', async () => {
  const fake = signIns()
  const client = connect({ runner: fake.runner })
  const { result } = await client.call('atagent_login', { args: ['alice.test'], flags: { create: ['app.example.thing'] } })
  assert.equal(result.isError, false)
  assert.equal(result.structuredContent.status, 'waiting')
  assert.equal(result.structuredContent.url, 'https://pds.test/oauth/authorize?request_uri=urn:alice.test')
  assert.match(result.content[0].text, /https:\/\/pds\.test\/oauth\/authorize\?request_uri=urn:alice\.test/)
  assert.match(result.content[0].text, /atagent_login_wait/)
  assert.match(result.content[0].text, /what they are approving/)
  assert.deepEqual(fake.calls[0].argv, ['login', '--create=app.example.thing', '--no-open', '--', 'alice.test'])
  assert.equal(fake.calls[0].env.ATAGENT_NO_BROWSER, '1')
  await client.close()
})

test('atagent_login_wait says it is still waiting, then returns the account once the person approves', async () => {
  const fake = signIns()
  const client = connect({ runner: fake.runner })
  await client.call('atagent_login', { args: ['alice.test'] })
  const still = await client.call('atagent_login_wait', {})
  assert.equal(still.result.isError, false)
  assert.equal(still.result.structuredContent.status, 'waiting')
  assert.match(still.result.content[0].text, /call atagent_login_wait again/i)
  fake.answer('alice.test', { code: 0, stdout: JSON.stringify(ACCOUNT, null, 2) + '\n' })
  const done = await client.call('atagent_login_wait', { account: 'alice.test' })
  assert.equal(done.result.isError, false)
  assert.deepEqual(done.result.structuredContent, ACCOUNT)
  // Once it has been handed back, nothing is waiting any more.
  const after = await client.call('atagent_login_wait', {})
  assert.equal(after.result.isError, true)
  assert.equal(after.result.structuredContent.error, 'NoLoginPending')
  await client.close()
})

test('atagent_login_wait returns the refusal when the person says no', async () => {
  const fake = signIns()
  const client = connect({ runner: fake.runner })
  await client.call('atagent_login', { args: ['alice.test'] })
  const denied = { error: 'SignInDenied', message: 'The sign-in was not approved: access_denied' }
  fake.answer('alice.test', { code: 1, stderr: JSON.stringify(denied) + '\n' })
  const { result } = await client.call('atagent_login_wait', {})
  assert.equal(result.isError, true)
  assert.deepEqual(result.structuredContent, denied)
  await client.close()
})

test('only one sign-in per account waits at a time; another account may wait alongside', async () => {
  const fake = signIns()
  const client = connect({ runner: fake.runner })
  await client.call('atagent_login', { args: ['alice.test'] })
  const again = await client.call('atagent_login', { args: ['@Alice.test'] })
  assert.equal(again.result.isError, true)
  assert.equal(again.result.structuredContent.error, 'LoginPending')
  assert.match(again.result.structuredContent.hint, /atagent_login_wait/)
  const bob = await client.call('atagent_login', { args: ['bob.test'] })
  assert.equal(bob.result.isError, false)
  // With two waiting, the wait has to be told which.
  const which = await client.call('atagent_login_wait', {})
  assert.equal(which.result.structuredContent.error, 'Usage')
  assert.match(which.result.content[0].text, /alice\.test/)
  assert.equal(fake.calls.filter((c) => c.argv[0] === 'login').length, 2)
  await client.close()
})

test('"atagent login" prints the approval address on a line of its own, which is how the server finds it', async () => {
  const source = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(source, /notify: \(url\) => stderr\(`[^`]*\\n\$\{url\}\\n/)
})

test('a sign-in that fails before any address appears returns its error at once', async () => {
  const fake = signIns()
  const client = connect({ runner: fake.runner })
  const { result } = await client.call('atagent_login', { args: ['nobody.test'] })
  assert.equal(result.isError, true)
  assert.equal(result.structuredContent.error, 'HandleNotFound')
  assert.equal((await client.call('atagent_login_wait', {})).result.structuredContent.error, 'NoLoginPending')
  await client.close()
})
