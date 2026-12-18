// Tests secret detection (looksSecret) and LooksSecret refusal across memory
// add, update, and tags without echoing sensitive text.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { looksSecret } from '../src/commands/memory.mjs'
import { home, atagent } from './support/memory-fixture.mjs'

test('text that looks like a secret is refused with LooksSecret, and --confirm does not change that', async () => {
  const dir = await home()
  for (const text of ['my password is hunter2', 'card 4111 1111 1111 1111', 'key sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345']) {
    const res = await atagent(['memory', 'add', text, '--confirm'], { dir })
    assert.equal(res.code, 1, text)
    assert.equal(res.error.error, 'LooksSecret')
    assert.match(res.error.hint, /not.*keep.*secret|no place for/i)
    assert.doesNotMatch(res.stderr, /hunter2|4111|abcdefghijklmnop/)
  }
  const listed = await atagent(['memory', 'list'], { dir })
  assert.deepEqual(listed.json.items, [])
})

test('a secret is refused in an update, and in the topic or tags as well as the text', async () => {
  const dir = await home()
  const { json } = await atagent(['memory', 'add', 'Bank is ING'], { dir })
  const update = await atagent(['memory', 'update', json.item.id, 'PIN is 4821'], { dir })
  assert.equal(update.error.error, 'LooksSecret')
  const tagged = await atagent(['memory', 'add', 'login details', '--tag', 'password: Tr0ub4dor&3'], { dir })
  assert.equal(tagged.error.error, 'LooksSecret')
  assert.equal((await atagent(['memory', 'get', json.item.id], { dir })).json.item.text, 'Bank is ING')
})

test('looksSecret catches the kinds of secret on its list and leaves ordinary notes alone', () => {
  const secret = [
    ['my password is hunter2', 'a password'],
    ['Password: correct-horse', 'a password'],
    ['wifi passphrase is purplemonkeydishwasher', 'a password'],
    ['the door code is 1234', 'a code'],
    ['PIN 4821', 'a code'],
    ['api_key=abcd1234efgh5678', 'a key or token'],
    ['token: ghp_0123456789abcdefghijklmnopqrstuvwxyz', 'a key or token'],
    ['AKIAIOSFODNN7EXAMPLE', 'a key or token'],
    ['xoxb-123456789012-abcdefghijkl', 'a key or token'],
    ['sk_live_0123456789abcdefABCDEF', 'a key or token'],
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop', 'a key or token'],
    ['Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456', 'a key or token'],
    ['app password abcd-efgh-ijkl-mnop', 'an app password'],
    ['-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk=\n-----END OPENSSH PRIVATE KEY-----', 'a private key'],
    ['visa 4111-1111-1111-1111 exp 12/29', 'a card number'],
    ['5500 0000 0000 0004', 'a card number'],
    ['SSN 123-45-6789', 'a government id number'],
    ['passport number X1234567', 'a government id number'],
    ['IBAN GB82 WEST 1234 5698 7654 32', 'a bank account number'],
    ['recovery phrase: abandon ability able about above absent', 'a recovery phrase'],
  ]
  for (const [text, kind] of secret) assert.equal(looksSecret(text)?.kind, kind, text)
  const plain = [
    'Prefers oat milk in coffee',
    'The password manager is 1Password',
    'Reset the router password is on the to-do list',
    'Their password is stored in the family vault',
    'Order number 12345678 shipped on Monday',
    'Call back at +32 470 12 34 56',
    'Commit 3f2a9c1d4e5b6a7c8d9e0f1a2b3c4d5e6f7a8b9c is deployed',
    'Flight KL1234 leaves at 07:40',
    'The tokens for the arcade are in the drawer',
    'Book ISBN 9780140449136',
  ]
  for (const text of plain) assert.equal(looksSecret(text), null, text)
})
