// At-rest encryption for sign-in grants stored in atagent.db.
//
// Each state directory gets a random 32-byte AES-256-GCM master key kept in
// the OS keychain (macOS Keychain, Linux Secret Service via secret-tool, or
// Windows DPAPI CurrentUser). Session tokens and OAuth state rows are stored
// encrypted in SQLite with AAD bound to "<group>:<key>", so plaintext tokens
// never sit in atagent.db when an OS keychain is available.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, chmodSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { AtagentError } from './errors.mjs'

/** Store groups whose values are encrypted at rest when a keychain key is available. */
export const ENCRYPTED_GROUPS = new Set(['sessions', 'oauth-state'])

const SERVICE = 'atagent'
const ALGO = 'aes-256-gcm'
const KEY_BYTES = 32
const IV_BYTES = 12

/** Derive the per-directory keychain account identifier for a state directory. */
export function accountFor(dir) {
  return `master-key:${createHash('sha256').update(resolve(dir)).digest('hex').slice(0, 16)}`
}

/** Return true if a parsed JSON value is an AES-256-GCM encrypted envelope produced by `encryptValue`. */
export function isEncryptedEnvelope(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && value.$enc === ALGO && typeof value.iv === 'string' && typeof value.tag === 'string' && typeof value.data === 'string')
}

/** Encrypt a JSON-serializable value with AES-256-GCM and optional associated data (`aad`). */
export function encryptValue(value, key, aad) {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(ALGO, key, iv)
  if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'))
  const plain = Buffer.from(JSON.stringify(value), 'utf8')
  const data = Buffer.concat([cipher.update(plain), cipher.final()])
  return {
    $enc: ALGO,
    v: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  }
}

/** Decrypt an encrypted envelope with the 32-byte master key and matching `aad`, or throw `KeychainUnavailable`. */
export function decryptValue(envelope, key, aad) {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
    throw new AtagentError(
      'KeychainUnavailable',
      'Cannot decrypt stored sign-in grants: the encryption key is missing from the OS keychain.',
      'Unlock the OS keychain for this user, or sign out and sign in again.',
    )
  }
  try {
    const decipher = createDecipheriv(ALGO, key, Buffer.from(envelope.iv, 'base64'))
    if (aad) decipher.setAAD(Buffer.from(aad, 'utf8'))
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'))
    const plain = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()])
    return JSON.parse(plain.toString('utf8'))
  } catch {
    throw new AtagentError(
      'KeychainUnavailable',
      'Could not decrypt stored sign-in grants: the keychain key did not match or the stored entry was modified.',
      'Check that the OS keychain is unlocked for this state directory, or sign out and sign in again.',
    )
  }
}

function parseHexKey(text) {
  const hex = String(text ?? '').trim()
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null
  return Buffer.from(hex, 'hex')
}

/** Maximum milliseconds to wait for an OS keychain helper before failing. */
export const KEYCHAIN_TIMEOUT_MS = 30_000

// Run a keychain helper with a time limit. A helper that does not answer in
// time is reported as an unavailable keychain, which the store handles like
// any other (a fallback with a note, or a refusal with ATAGENT_KEYCHAIN=required).
function bounded(exec, timeoutMs) {
  return (cmd, args, opts) => {
    try {
      return exec(cmd, args, { ...opts, timeout: timeoutMs, killSignal: 'SIGKILL' })
    } catch (err) {
      if (err?.code === 'ETIMEDOUT' || (err?.signal === 'SIGKILL' && err?.status == null)) {
        const seconds = Math.round(timeoutMs / 100) / 10
        throw new Error(`the OS keychain did not answer within ${seconds} s; it may be locked or waiting for an unlock prompt`, { cause: err })
      }
      throw err
    }
  }
}

const DPAPI_PROTECT =
  'Add-Type -AssemblyName System.Security; ' +
  '$s = [Console]::In.ReadToEnd().Trim(); ' +
  '$b = [System.Text.Encoding]::UTF8.GetBytes($s); ' +
  '$p = [System.Security.Cryptography.ProtectedData]::Protect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); ' +
  '[Console]::Out.Write([Convert]::ToBase64String($p))'

const DPAPI_UNPROTECT =
  'Add-Type -AssemblyName System.Security; ' +
  '$p = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); ' +
  '$b = [System.Security.Cryptography.ProtectedData]::Unprotect($p, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); ' +
  '[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($b))'

function darwinKeychain(account, exec) {
  return {
    get() {
      try {
        const out = exec('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', account, '-w'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        return parseHexKey(out)
      } catch (err) {
        // macOS security exits 44 (errSecItemNotFound) when the entry does not exist yet.
        if (err?.status === 44) return null
        throw err
      }
    },
    set(key) {
      // Pass the secret over stdin to `security -i` so it never appears in process arguments.
      const hex = key.toString('hex')
      exec('/usr/bin/security', ['-i'], {
        input: `add-generic-password -U -s ${SERVICE} -a ${account} -w ${hex}\n`,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    },
  }
}

function linuxKeychain(account, exec) {
  return {
    get() {
      try {
        const out = exec('secret-tool', ['lookup', 'service', SERVICE, 'account', account], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        return parseHexKey(out)
      } catch (err) {
        if (err?.status === 1 && !String(err?.stderr ?? '').trim()) return null
        throw err
      }
    },
    set(key) {
      exec('secret-tool', ['store', '--label=atagent', 'service', SERVICE, 'account', account], {
        input: key.toString('hex'),
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    },
  }
}

function windowsKeychain(dir, exec) {
  const keyFile = join(dir, 'master.key.dpapi')
  return {
    get() {
      if (!existsSync(keyFile)) return null
      const blob = readFileSync(keyFile, 'utf8').trim()
      const out = exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', DPAPI_UNPROTECT], {
        input: blob,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      return parseHexKey(out)
    },
    set(key) {
      const blob = exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', DPAPI_PROTECT], {
        input: key.toString('hex'),
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      writeFileSync(keyFile, blob.trim() + '\n', { mode: 0o600 })
      try {
        chmodSync(keyFile, 0o600)
      } catch {}
    },
  }
}

/** Return a `{ get, set }` OS keychain adapter for `dir` on macOS, Linux, or Windows. */
export function osKeychain(dir, { platform = process.platform, exec: run = execFileSync, timeoutMs = KEYCHAIN_TIMEOUT_MS } = {}) {
  const account = accountFor(dir)
  const exec = bounded(run, timeoutMs)
  if (platform === 'darwin') return darwinKeychain(account, exec)
  if (platform === 'linux') return linuxKeychain(account, exec)
  if (platform === 'win32') return windowsKeychain(dir, exec)
  return {
    get() {
      throw new Error(`No OS keychain adapter for platform "${platform}".`)
    },
    set() {
      throw new Error(`No OS keychain adapter for platform "${platform}".`)
    },
  }
}

/** Generate a random 32-byte AES-256-GCM master key. */
export function generateMasterKey() {
  return randomBytes(KEY_BYTES)
}
