import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openStore } from '../src/store.mjs'
import { encryptValue, decryptValue, isEncryptedEnvelope, osKeychain } from '../src/secrets.mjs'

const tempDir = () => mkdtemp(join(tmpdir(), 'atagent-secrets-'))

function memoryKeychain() {
  let saved = null
  return {
    get calls() {
      return saved ? 1 : 0
    },
    get: () => saved,
    set: (key) => {
      saved = Buffer.from(key)
    },
  }
}

test('encryptValue and decryptValue round-trip JSON and bind AAD to group and key', () => {
  const key = Buffer.alloc(32, 7)
  const secret = { tokenSet: { refresh_token: 'super-secret-refresh' }, dpopJwk: { d: 'priv' } }
  const env = encryptValue(secret, key, 'sessions:did:plc:alice')
  assert.equal(isEncryptedEnvelope(env), true)
  assert.equal(env.$enc, 'aes-256-gcm')
  assert.ok(!JSON.stringify(env).includes('super-secret-refresh'))
  assert.deepEqual(decryptValue(env, key, 'sessions:did:plc:alice'), secret)
  // Wrong AAD (e.g. row moved to another DID) must fail authentication.
  assert.throws(() => decryptValue(env, key, 'sessions:did:plc:bob'), { code: 'KeychainUnavailable' })
  // Tampered ciphertext must fail authentication.
  const tampered = { ...env, data: Buffer.from('tampered').toString('base64') }
  assert.throws(() => decryptValue(tampered, key, 'sessions:did:plc:alice'), { code: 'KeychainUnavailable' })
})

test('openStore encrypts sessions and oauth-state on disk while keeping accounts readable', async () => {
  const dir = await tempDir()
  const keychain = memoryKeychain()
  const store = await openStore(dir, { keychain })
  store.write('sessions', 'did:plc:alice', { refresh_token: 'tok-xyz-123' })
  store.write('oauth-state', 'state-1', { verifier: 'pkce-secret-999' })
  store.write('accounts', 'did:plc:alice', { did: 'did:plc:alice', handle: 'alice.test' })
  assert.deepEqual(store.read('sessions', 'did:plc:alice'), { refresh_token: 'tok-xyz-123' })
  assert.deepEqual(store.read('oauth-state', 'state-1'), { verifier: 'pkce-secret-999' })
  store.close()

  // Raw SQLite file must not contain the plaintext refresh token or PKCE verifier.
  const raw = await readFile(join(dir, 'atagent.db'))
  assert.equal(raw.includes(Buffer.from('tok-xyz-123')), false)
  assert.equal(raw.includes(Buffer.from('pkce-secret-999')), false)

  // Reopening with the same keychain decrypts cleanly.
  const second = await openStore(dir, { keychain })
  assert.deepEqual(second.read('sessions', 'did:plc:alice'), { refresh_token: 'tok-xyz-123' })
  assert.equal(second.sessionEncrypted('did:plc:alice'), true)
  second.close()
})

test('openStore reads legacy plaintext sessions and encrypts them on next write', async () => {
  const dir = await tempDir()
  const legacy = await openStore(dir, { keychain: false })
  legacy.write('sessions', 'did:plc:alice', { refresh_token: 'legacy-tok' })
  assert.equal(legacy.sessionEncrypted('did:plc:alice'), false)
  legacy.close()

  const keychain = memoryKeychain()
  const upgraded = await openStore(dir, { keychain })
  assert.deepEqual(upgraded.read('sessions', 'did:plc:alice'), { refresh_token: 'legacy-tok' })
  upgraded.write('sessions', 'did:plc:alice', { refresh_token: 'rotated-tok' })
  assert.equal(upgraded.sessionEncrypted('did:plc:alice'), true)
  upgraded.close()

  const db = new DatabaseSync(join(dir, 'atagent.db'))
  const row = db.prepare("SELECT value FROM kv WHERE grp = 'sessions' AND key = 'did:plc:alice'").get()
  db.close()
  assert.equal(JSON.parse(row.value).$enc, 'aes-256-gcm')
})

test('openStore fails loudly when encrypted sessions exist but the keychain key is missing', async () => {
  const dir = await tempDir()
  const first = await openStore(dir, { keychain: memoryKeychain() })
  first.write('sessions', 'did:plc:alice', { refresh_token: 'locked-tok' })
  first.close()

  const second = await openStore(dir, { keychain: { get: () => null, set: () => {} } })
  assert.throws(() => second.read('sessions', 'did:plc:alice'), { code: 'KeychainUnavailable' })
  second.close()
})

test('openStore falls back with a note when OS keychain is unavailable unless ATAGENT_KEYCHAIN=required', async () => {
  const dir = await tempDir()
  const broken = {
    get() {
      throw new Error('no dbus')
    },
    set() {
      throw new Error('no dbus')
    },
  }
  const notes = []
  const store = await openStore(dir, { keychain: broken, onNote: (n) => notes.push(n) })
  store.write('sessions', 'did:plc:alice', { refresh_token: 'fallback-tok' })
  assert.deepEqual(store.read('sessions', 'did:plc:alice'), { refresh_token: 'fallback-tok' })
  assert.equal(notes.length, 1)
  assert.match(notes[0], /keychain/i)
  store.close()

  const strict = await openStore(await tempDir(), { keychain: broken, env: { ATAGENT_KEYCHAIN: 'required' } })
  assert.throws(() => strict.write('sessions', 'did:plc:alice', { refresh_token: 'nope' }), { code: 'KeychainUnavailable' })
  strict.close()
})

test('osKeychain invokes macOS security via stdin so the key never appears in process args', () => {
  const calls = []
  const stored = new Map()
  const exec = (cmd, args, opts) => {
    calls.push({ cmd, args, opts })
    if (args[0] === 'find-generic-password') {
      const account = args[args.indexOf('-a') + 1]
      if (!stored.has(account)) {
        const err = new Error('not found')
        err.status = 44
        throw err
      }
      return stored.get(account) + '\n'
    }
    if (args[0] === '-i') {
      const m = /add-generic-password -U -s atagent -a (\S+) -w ([0-9a-f]+)/.exec(opts.input)
      assert.ok(m, `unexpected security -i command: ${opts.input}`)
      stored.set(m[1], m[2])
      return ''
    }
    throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`)
  }
  const kc = osKeychain('/tmp/example-state', { platform: 'darwin', exec })
  assert.equal(kc.get(), null)
  const key = Buffer.alloc(32, 0xab)
  kc.set(key)
  assert.ok(!calls[1].args.join(' ').includes(key.toString('hex')))
  assert.deepEqual(kc.get(), key)
})

test('osKeychain invokes Linux secret-tool via stdin', () => {
  const stored = new Map()
  const exec = (cmd, args, opts) => {
    assert.equal(cmd, 'secret-tool')
    if (args[0] === 'lookup') {
      const account = args[args.indexOf('account') + 1]
      if (!stored.has(account)) {
        const err = new Error('not found')
        err.status = 1
        err.stderr = ''
        throw err
      }
      return stored.get(account)
    }
    if (args[0] === 'store') {
      const account = args[args.indexOf('account') + 1]
      stored.set(account, opts.input)
      return ''
    }
    throw new Error(`unexpected secret-tool args: ${args.join(' ')}`)
  }
  const kc = osKeychain('/tmp/example-state', { platform: 'linux', exec })
  assert.equal(kc.get(), null)
  const key = Buffer.alloc(32, 0xcd)
  kc.set(key)
  assert.deepEqual(kc.get(), key)
})

import { execFileSync } from 'node:child_process'
import { KEYCHAIN_TIMEOUT_MS } from '../src/secrets.mjs'

test('every keychain call has a time limit', () => {
  assert.ok(KEYCHAIN_TIMEOUT_MS >= 5_000 && KEYCHAIN_TIMEOUT_MS <= 30_000)
  for (const platform of ['darwin', 'linux']) {
    const seen = []
    const exec = (cmd, args, opts) => {
      seen.push(opts)
      return 'ab'.repeat(32)
    }
    const kc = osKeychain('/tmp/example-state', { platform, exec })
    kc.get()
    kc.set(Buffer.alloc(32, 1))
    assert.equal(seen.length, 2)
    for (const opts of seen) assert.equal(opts.timeout, KEYCHAIN_TIMEOUT_MS, platform)
  }
})

// A keychain helper that never answers, as a locked keychain waiting on an
// unlock prompt does.
const hangingExec = (cmd, args, opts) => execFileSync(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { ...opts, input: undefined, stdio: ['ignore', 'pipe', 'pipe'] })

test('a keychain that does not answer in time is given up on, not waited for', () => {
  for (const platform of ['darwin', 'linux']) {
    const kc = osKeychain('/tmp/example-state', { platform, exec: hangingExec, timeoutMs: 300 })
    const started = Date.now()
    assert.throws(() => kc.get(), /did not answer within/)
    assert.throws(() => kc.set(Buffer.alloc(32, 1)), /did not answer within/)
    assert.ok(Date.now() - started < 5_000)
  }
})

test('a keychain timeout falls back like an unavailable keychain, unless ATAGENT_KEYCHAIN=required', async () => {
  const kc = () => osKeychain('/tmp/example-state', { platform: 'linux', exec: hangingExec, timeoutMs: 300 })
  const notes = []
  const store = await openStore(await tempDir(), { keychain: kc(), onNote: (n) => notes.push(n) })
  store.write('sessions', 'did:plc:alice', { refresh_token: 'fallback-tok' })
  assert.deepEqual(store.read('sessions', 'did:plc:alice'), { refresh_token: 'fallback-tok' })
  assert.match(notes.join(''), /did not answer within/)
  store.close()

  const strict = await openStore(await tempDir(), { keychain: kc(), env: { ATAGENT_KEYCHAIN: 'required' } })
  assert.throws(() => strict.write('sessions', 'did:plc:alice', { refresh_token: 'nope' }), (err) => {
    assert.equal(err.code, 'KeychainUnavailable')
    assert.match(err.message, /did not answer within/)
    assert.match(err.hint, /[Uu]nlock/)
    return true
  })
  strict.close()
})
