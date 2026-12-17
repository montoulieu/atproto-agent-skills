import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/store.mjs'
import { pickAccount, checkAccountName, CALL_TIMEOUT_MS } from '../src/oauth.mjs'

async function storeWith(accounts) {
  const store = await openStore(join(await mkdtemp(join(tmpdir(), 'atagent-oauth-')), 'state'))
  for (const account of accounts) store.write('accounts', account.did, account)
  return store
}

const ALICE = { did: 'did:plc:alice111', handle: 'alice.test', name: 'work' }
const MALLORY = { did: 'did:plc:mallory999', handle: 'mallory.test', name: 'alice.test' }

test('--as takes a DID or a handle at its word before any label given at sign-in', async () => {
  const store = await storeWith([MALLORY, ALICE])
  assert.equal(pickAccount(store, 'alice.test').did, ALICE.did)
  assert.equal(pickAccount(store, '@alice.test').did, ALICE.did)
  assert.equal(pickAccount(store, ALICE.did).did, ALICE.did)
  assert.equal(pickAccount(store, 'work').did, ALICE.did)
  store.close()
})

test('--as refuses a label that two accounts share', async () => {
  const store = await storeWith([{ ...ALICE, name: 'main' }, { ...MALLORY, name: 'main' }])
  assert.throws(() => pickAccount(store, 'main'), { code: 'AccountAmbiguous' })
  store.close()
})

test('a sign-in label cannot look like a handle or a DID, or belong to another account', async () => {
  const store = await storeWith([ALICE])
  for (const name of ['bob.test', 'did:plc:bob', '@bob', 'two words', '']) {
    assert.throws(() => checkAccountName(store, 'did:plc:new', name), { code: 'Usage' }, name)
  }
  assert.throws(() => checkAccountName(store, 'did:plc:new', 'work'), { code: 'Usage' })
  assert.equal(checkAccountName(store, ALICE.did, 'work'), 'work')
  assert.equal(checkAccountName(store, 'did:plc:new', 'side-project'), 'side-project')
  assert.equal(checkAccountName(store, 'did:plc:new', undefined), undefined)
  store.close()
})

test('a signed-in call has a time limit', () => {
  assert.ok(CALL_TIMEOUT_MS > 0 && CALL_TIMEOUT_MS <= 60_000)
})

test('with several accounts signed in and none named, the refusal says the choice is the person\'s', async () => {
  const store = await storeWith([
    { did: 'did:plc:one', name: 'work' },
    { did: 'did:plc:two', name: 'home' },
  ])
  assert.throws(
    () => pickAccount(store, undefined),
    (err) => {
      assert.equal(err.code, 'AccountAmbiguous')
      assert.match(err.hint, /the person named/)
      assert.match(err.hint, /ask them/i)
      assert.match(err.hint, /do not pick/i)
      return true
    },
  )
  store.close()
})
