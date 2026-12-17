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

// --- Opening the browser: the address never passes through a shell. ---
import { createServer } from 'node:http'
import { browserCommand, callbackPort, openCallbackServer, login, openSession } from '../src/oauth.mjs'
import { AtagentError } from '../src/errors.mjs'

const NASTY = 'https://pds.example.com/oauth/authorize?client_id=a b&request_uri=x%41&q=^caret&"quoted"=1&then=calc.exe'

test('the browser command for each platform passes the address as one argument, without a shell', () => {
  for (const platform of ['darwin', 'win32', 'linux', 'freebsd']) {
    const launch = browserCommand(NASTY, platform)
    assert.ok(launch, platform)
    assert.notEqual(launch.options.shell, true, `${platform} must not use a shell`)
    assert.doesNotMatch(launch.cmd, /^(cmd|cmd\.exe|powershell|sh|bash)$/i, `${platform} must not launch a shell`)
    const href = launch.args[launch.args.length - 1]
    // The whole address, every & and ^ included, is in the last argument.
    assert.equal(href, new URL(NASTY).href)
    assert.match(href, /&then=calc\.exe$/)
    assert.match(href, /\^caret/)
    // Nothing that would end or split an argument: no spaces, no quotes.
    assert.doesNotMatch(href, /[\s"]/)
  }
  assert.equal(browserCommand(NASTY, 'darwin').cmd, 'open')
  assert.equal(browserCommand(NASTY, 'linux').cmd, 'xdg-open')
  const win = browserCommand(NASTY, 'win32')
  assert.equal(win.cmd, 'rundll32')
  assert.deepEqual(win.args.slice(0, -1), ['url.dll,FileProtocolHandler'])
  assert.equal(win.options.windowsVerbatimArguments, true)
})

test('only http and https addresses are ever opened', () => {
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'ms-settings:', 'calc.exe', '', 'not a url', 'smb://host/share']) {
    for (const platform of ['darwin', 'win32', 'linux']) assert.equal(browserCommand(url, platform), null, `${platform}: ${url}`)
  }
  assert.ok(browserCommand('http://127.0.0.1:2583/oauth/authorize?x=1', 'linux'))
})

// --- A fixed port for the sign-in callback, for SSH and containers. ---
test('ATAGENT_CALLBACK_PORT is unset by default and must be a port from 1024 to 65535', () => {
  assert.equal(callbackPort({}), 0)
  assert.equal(callbackPort({ ATAGENT_CALLBACK_PORT: '' }), 0)
  assert.equal(callbackPort({ ATAGENT_CALLBACK_PORT: '8765' }), 8765)
  assert.equal(callbackPort({ ATAGENT_CALLBACK_PORT: ' 1024 ' }), 1024)
  assert.equal(callbackPort({ ATAGENT_CALLBACK_PORT: '65535' }), 65535)
  for (const bad of ['0', '80', '1023', '65536', '-1', '8765.5', '0x2000', 'abc', '87 65', '1e4']) {
    assert.throws(() => callbackPort({ ATAGENT_CALLBACK_PORT: bad }), (err) => {
      assert.equal(err.code, 'Usage', bad)
      assert.match(err.message, /ATAGENT_CALLBACK_PORT/)
      assert.match(err.hint, /1024/)
      return true
    })
  }
})

const untouchedNet = () => {
  const touched = []
  const net = new Proxy({}, { get: (_, name) => (...a) => { touched.push(name); throw new Error('network used') } })
  return { net, touched }
}

test('a bad ATAGENT_CALLBACK_PORT stops login before any network call', async () => {
  const store = await storeWith([])
  const { net, touched } = untouchedNet()
  await assert.rejects(
    login({ input: 'alice.test', scope: 'atproto', open: false }, { store, net, env: { ATAGENT_CALLBACK_PORT: '80' }, notify: () => {} }),
    { code: 'Usage' },
  )
  assert.deepEqual(touched, [])
  store.close()
})

test('the callback listens on the fixed port, on 127.0.0.1 only', async () => {
  const probe = await openCallbackServer(0)
  const port = probe.address().port
  await new Promise((r) => probe.close(r))
  const server = await openCallbackServer(port)
  try {
    assert.equal(server.address().port, port)
    assert.equal(server.address().address, '127.0.0.1')
  } finally {
    await new Promise((r) => server.close(r))
  }
})

test('a busy ATAGENT_CALLBACK_PORT fails clearly, before any network call', async () => {
  const taken = createServer()
  await new Promise((r) => taken.listen(0, '127.0.0.1', r))
  const port = taken.address().port
  const store = await storeWith([])
  const { net, touched } = untouchedNet()
  try {
    await assert.rejects(
      login({ input: 'alice.test', scope: 'atproto', open: false }, { store, net, env: { ATAGENT_CALLBACK_PORT: String(port) }, notify: () => {} }),
      (err) => {
        assert.equal(err.code, 'CallbackPortBusy')
        assert.match(err.message, new RegExp(String(port)))
        assert.match(err.hint, /ATAGENT_CALLBACK_PORT/)
        return true
      },
    )
    assert.deepEqual(touched, [])
  } finally {
    store.close()
    await new Promise((r) => taken.close(r))
  }
})

// --- A locked keychain is not an expired sign-in. ---
test('a keychain that cannot be read says so, instead of asking for a new sign-in', async () => {
  const store = await storeWith([])
  const locked = {
    ...store,
    read(group, key) {
      if (group === 'sessions') throw new AtagentError('KeychainUnavailable', 'Cannot decrypt stored sign-in grants: the encryption key is missing from the OS keychain.', 'Unlock it.')
      return store.read(group, key)
    },
    write: store.write,
    remove: store.remove,
    withLock: store.withLock,
  }
  const account = { did: 'did:plc:abcdefghijklmnopqrstuvwx', handle: 'alice.test', clientId: 'http://localhost?scope=atproto', scope: 'atproto' }
  await assert.rejects(openSession(account, { store: locked, env: {} }), (err) => {
    assert.equal(err.code, 'KeychainUnavailable')
    assert.match(err.message, /alice\.test/)
    assert.match(err.hint, /[Uu]nlock/)
    assert.doesNotMatch(err.hint, /approve again/)
    return true
  })
  store.close()
})
