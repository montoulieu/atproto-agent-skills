// Secret-pattern, Luhn card, and IBAN detection for `atagent memory`.
//
// Each entry is tested against a short list of common secret shapes so
// credentials and sensitive numbers are refused before anything is stored.
// It cannot catch everything and does not judge what is merely personal:
// that is the person's call, made before anything is remembered.

import { AtagentError } from '../../errors.mjs'

const STOP_VALUES = new Set(
  ('stored saved kept in on at the a an my your their his her our its managed set changed reset required needed expired written not no ' +
    'same different long short strong weak secret private unknown empty blank wrong correct incorrect too also still now being been going ' +
    'missing lost forgotten there here what which that this it for by with under inside somewhere elsewhere fine ok okay valid invalid ' +
    'shared protected encrypted hidden saved, managed, case-sensitive and or but if when where who')
    .split(/\s+/),
)

const TOKEN_PATTERNS = [
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\bnpm_[A-Za-z0-9]{30,}/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bAIza[0-9A-Za-z_-]{35}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/i,
]
const KEY_WORDS = /\b(?:api[ _-]?key|apikey|access[ _-]?key|secret[ _-]?key|client[ _-]?secret|access[ _-]?token|auth[ _-]?token|refresh[ _-]?token|token|secret)\s*(?:is|was|[:=])\s*["'`]?([^\s"'`]{8,})/i
const APP_PASSWORD = /\b[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}\b/
const PASSWORD_WORDS = /\b(?:password|passwd|passphrase|pwd)\s*(?:is|was|[:=])\s*["'`]?([^\s"'`]+)/i
const RECOVERY_WORDS = /\b(?:recovery|seed|mnemonic|backup)\s+(?:phrase|words|codes?|key)\s*(?:is|was|are|were|[:=])\s*["'`]?([^\s"'`]+)/i
const CODE_WORDS = /\b(?:pin(?:\s*code)?|passcode|(?:door|alarm|gate|safe|lock|garage|security|entry)\s*code|cvv|cvc)\b\s*(?:is|was|[:=#])?\s*(\d{3,10})\b/i
const SSN = /\b\d{3}-\d{2}-\d{4}\b/
const ID_WORDS = /\b(?:ssn|social\s+security(?:\s+number)?|passport(?:\s+(?:number|no\.?|#))?|national\s+(?:id|identity|insurance)(?:\s+(?:number|no\.?))?|driver'?s\s+licen[cs]e(?:\s+(?:number|no\.?))?|tax\s+(?:id|number)|nino|bsn)\b\s*(?:is|was|[:=#])?\s*([A-Z0-9][A-Z0-9.-]{3,20})/i
const CARD_RUN = /(?:\d[ -]?){12,18}\d/g
const IBAN_RUN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]){11,30}/g

const plainWord = (value) => STOP_VALUES.has(value.toLowerCase().replace(/[.,;!?]+$/, ''))
const digits = (value) => (value.match(/\d/g) ?? []).length

function luhn(number) {
  let sum = 0
  for (let i = 0; i < number.length; i++) {
    let d = Number(number[number.length - 1 - i])
    if (i % 2 === 1) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
  }
  return sum % 10 === 0
}

function ibanValid(text) {
  const moved = text.slice(4) + text.slice(0, 4)
  let rest = 0
  for (const ch of moved) {
    const value = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55)
    for (const d of value) rest = (rest * 10 + Number(d)) % 97
  }
  return rest === 1
}

function hasCard(text) {
  for (const [run] of text.matchAll(CARD_RUN)) {
    const number = run.replace(/[ -]/g, '')
    if (number.length >= 13 && number.length <= 19 && /^[2-6]/.test(number) && luhn(number)) return true
  }
  return false
}

function hasIban(text) {
  for (const [run] of text.matchAll(IBAN_RUN)) {
    const compact = run.replace(/\s/g, '')
    for (let length = Math.min(34, compact.length); length >= 15; length--) {
      if (ibanValid(compact.slice(0, length))) return true
    }
  }
  return false
}

/**
 * Inspect text for patterns that look like a secret (key, password, token,
 * card, IBAN, government ID, recovery phrase, or PIN/code).
 *
 * Returns `{ kind }` describing the match without echoing the secret value,
 * or `null` when nothing matches.
 *
 * @param {unknown} text
 * @returns {{ kind: string } | null}
 */
export function looksSecret(text) {
  const s = String(text ?? '')
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|\bPuTTY-User-Key-File-\d/.test(s)) return { kind: 'a private key' }
  if (APP_PASSWORD.test(s) && (/\d/.test(s.match(APP_PASSWORD)[0]) || /password/i.test(s))) return { kind: 'an app password' }
  if (TOKEN_PATTERNS.some((pattern) => pattern.test(s))) return { kind: 'a key or token' }
  const key = KEY_WORDS.exec(s)
  if (key && /\d/.test(key[1]) && /[A-Za-z]/.test(key[1])) return { kind: 'a key or token' }
  if (hasCard(s)) return { kind: 'a card number' }
  if (hasIban(s)) return { kind: 'a bank account number' }
  if (SSN.test(s)) return { kind: 'a government id number' }
  const id = ID_WORDS.exec(s)
  if (id && digits(id[1]) >= 4) return { kind: 'a government id number' }
  const recovery = RECOVERY_WORDS.exec(s)
  if (recovery && !plainWord(recovery[1])) return { kind: 'a recovery phrase' }
  if (CODE_WORDS.test(s)) return { kind: 'a code' }
  const password = PASSWORD_WORDS.exec(s)
  if (password && password[1].length >= 3 && !plainWord(password[1])) return { kind: 'a password' }
  return null
}

/**
 * Throw `LooksSecret` if any of the provided text fragments look like a secret.
 *
 * @param {...(string | undefined | null)} texts
 */
export function refuseSecret(...texts) {
  const found = looksSecret(texts.filter(Boolean).join('\n'))
  if (!found) return
  throw new AtagentError(
    'LooksSecret',
    `This looks like ${found.kind}, so it was not kept.`,
    'Do not keep secrets in memory: a password manager is the place for them. Tell the person, and keep the value out of the conversation. If it is not a secret, say it without the part that looks like one.',
  )
}
