// atagent memory: what an agent keeps about the person and its work, on this
// machine only.
//
// One SQLite file, memory.db, in the tool's state folder: owner-only like the
// sign-in store, and separate from it. Nothing here is sent anywhere; an
// export is the only way out. Text that looks like a secret is refused: a
// memory store is no place for one, whatever the person says.

import { mkdir, chmod, open, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { defaultStateDir } from '../store.mjs'
import { newTid } from '../tid.mjs'
import { isDid } from '../syntax.mjs'
import { AtagentError, UsageError } from '../errors.mjs'

const KINDS = ['fact', 'preference', 'task', 'note']
const MAX_TEXT = 2000
const MAX_TOPIC = 200
const MAX_TAGS = 20
const MAX_TAG = 100
const DEFAULT_LIMIT = 50
const MAX_LIMIT = 1000
const MAX_IMPORT = 10000
const ID = /^[A-Za-z0-9._:~-]{1,64}$/

export const memoryPath = (env) => join(defaultStateDir(env), 'memory.db')

// ---------------------------------------------------------------------------
// Secrets. A short list of what a secret looks like; each entry is tested.
// It cannot catch everything, and it is not meant to judge what is merely
// personal: that is the person's call, made before anything is remembered.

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

// What kind of secret the text looks like, or null. Never the value itself.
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

function refuseSecret(...texts) {
  const found = looksSecret(texts.filter(Boolean).join('\n'))
  if (!found) return
  throw new AtagentError(
    'LooksSecret',
    `This looks like ${found.kind}, so it was not kept.`,
    'Do not keep secrets in memory: a password manager is the place for them. Tell the person, and keep the value out of the conversation. If it is not a secret, say it without the part that looks like one.',
  )
}

// ---------------------------------------------------------------------------
// The store.

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS memory (
    seq        INTEGER PRIMARY KEY,
    id         TEXT NOT NULL UNIQUE,
    kind       TEXT NOT NULL,
    about      TEXT,
    tags       TEXT NOT NULL DEFAULT '[]',
    text       TEXT NOT NULL,
    for_did    TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    source     TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS memory_by_about ON memory (about COLLATE NOCASE);
  CREATE INDEX IF NOT EXISTS memory_by_updated ON memory (updated_at);
`
// porter matches the forms of a word ("reply" finds "replies"); unicode61
// under it folds case and accents.
const TOKENIZER = 'porter unicode61 remove_diacritics 2'
const FTS = `CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(text, about, tags, tokenize = '${TOKENIZER}')`

const fromRow = (row) => ({
  id: row.id,
  kind: row.kind,
  about: row.about ?? null,
  tags: JSON.parse(row.tags),
  text: row.text,
  for: row.for_did ?? null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  source: row.source,
})

// The words of a search, each a whole token: nothing in them is an operator.
const wordsOf = (text) => String(text ?? '').toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}_]+/gu) ?? []

function filters({ kind, about, forDid, since }) {
  const where = []
  const args = []
  if (kind) where.push('m.kind = ?'), args.push(kind)
  if (about) where.push('m.about = ? COLLATE NOCASE'), args.push(about)
  if (forDid) where.push('m.for_did = ?'), args.push(forDid)
  if (since) where.push('m.updated_at >= ?'), args.push(since.toISOString())
  return { where, args }
}

// Opens the memory store in a state folder. `fts: false` turns full-text
// search off, as on a Node whose SQLite lacks it.
export async function openMemory({ dir, fts = true }) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700)
  const path = join(dir, 'memory.db')
  await (await open(path, 'a', 0o600)).close()
  await chmod(path, 0o600)

  const db = new DatabaseSync(path)
  db.exec('PRAGMA busy_timeout = 5000')
  // A forgotten item is overwritten in the file, not only unlinked.
  db.exec('PRAGMA secure_delete = ON')
  db.exec(SCHEMA)
  let full = false
  if (fts) {
    try {
      // An index made with another tokenizer is made again; the items are
      // indexed below, as for a store kept while search was off.
      const made = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'memory_fts'").get()
      if (made && !made.sql.includes(TOKENIZER)) db.exec('DROP TABLE memory_fts')
      db.exec(FTS)
      full = true
    } catch {
      full = false
    }
  }
  const index = (seq, item) => {
    if (full) db.prepare('INSERT INTO memory_fts (rowid, text, about, tags) VALUES (?, ?, ?, ?)').run(seq, item.text, item.about ?? '', item.tags.join(' '))
  }
  const unindex = (seq) => {
    if (full) db.prepare('DELETE FROM memory_fts WHERE rowid = ?').run(seq)
  }
  // Items kept while search was off are indexed now.
  if (full) {
    const kept = Number(db.prepare('SELECT count(*) AS n FROM memory').get().n)
    const indexed = Number(db.prepare('SELECT count(*) AS n FROM memory_fts').get().n)
    if (kept !== indexed) {
      db.exec('BEGIN IMMEDIATE')
      try {
        db.exec('DELETE FROM memory_fts')
        for (const row of db.prepare('SELECT * FROM memory').all()) index(row.seq, fromRow(row))
        db.exec('COMMIT')
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
    }
  }
  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const out = fn()
      db.exec('COMMIT')
      return out
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
  const rowOf = (id) => db.prepare('SELECT * FROM memory WHERE id = ?').get(id)

  return {
    path,
    fts: full,
    add(item, now, { id } = {}) {
      const stamp = now.toISOString()
      const kept = { id: id ?? newTid(now.getTime()), kind: item.kind, about: item.about ?? null, tags: item.tags ?? [], text: item.text, for: item.for ?? null, createdAt: item.createdAt ?? stamp, updatedAt: item.updatedAt ?? item.createdAt ?? stamp, source: item.source }
      tx(() => {
        const { lastInsertRowid } = db
          .prepare('INSERT INTO memory (id, kind, about, tags, text, for_did, created_at, updated_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(kept.id, kept.kind, kept.about, JSON.stringify(kept.tags), kept.text, kept.for, kept.createdAt, kept.updatedAt, kept.source)
        index(Number(lastInsertRowid), kept)
      })
      return kept
    },
    get(id) {
      const row = rowOf(id)
      return row ? fromRow(row) : null
    },
    has(id) {
      return Boolean(rowOf(id))
    },
    // The same thing said again: same kind, topic, account and text.
    duplicate({ kind, about, for: forDid, text }) {
      return Boolean(
        db.prepare('SELECT 1 FROM memory WHERE kind = ? AND coalesce(about, \'\') = ? COLLATE NOCASE AND coalesce(for_did, \'\') = ? AND text = ?').get(kind, about ?? '', forDid ?? '', text),
      )
    },
    update(id, changes, now) {
      const row = rowOf(id)
      if (!row) return null
      const before = fromRow(row)
      const after = { ...before, ...changes, updatedAt: now.toISOString() }
      tx(() => {
        db.prepare('UPDATE memory SET kind = ?, about = ?, tags = ?, text = ?, updated_at = ? WHERE seq = ?').run(after.kind, after.about, JSON.stringify(after.tags), after.text, after.updatedAt, row.seq)
        unindex(row.seq)
        index(row.seq, after)
      })
      return { before, after }
    },
    forget(ids) {
      tx(() => {
        for (const id of ids) {
          const row = rowOf(id)
          if (!row) continue
          db.prepare('DELETE FROM memory WHERE seq = ?').run(row.seq)
          unindex(row.seq)
        }
      })
      // Merge the index so the forgotten words leave it as well.
      if (full && ids.length) db.exec("INSERT INTO memory_fts (memory_fts) VALUES ('optimize')")
    },
    list({ kind, about, forDid, since, limit = DEFAULT_LIMIT } = {}) {
      const { where, args } = filters({ kind, about, forDid, since })
      const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
      const total = Number(db.prepare(`SELECT count(*) AS n FROM memory m ${clause}`).get(...args).n)
      const items = db.prepare(`SELECT m.* FROM memory m ${clause} ORDER BY m.updated_at DESC, m.seq DESC LIMIT ?`).all(...args, limit).map(fromRow)
      return { items, total }
    },
    all() {
      return db.prepare('SELECT * FROM memory ORDER BY seq').all().map(fromRow)
    },
    // Items with any of the words, best match first.
    search({ words, kind, about, forDid, limit = DEFAULT_LIMIT }) {
      const terms = [...new Set(wordsOf(words))]
      if (!terms.length) return []
      const { where, args } = filters({ kind, about, forDid })
      if (full) {
        const match = terms.map((t) => `"${t}"*`).join(' OR ')
        const clause = ['memory_fts MATCH ?', ...where].join(' AND ')
        return db
          .prepare(`SELECT m.* FROM memory_fts JOIN memory m ON m.seq = memory_fts.rowid WHERE ${clause} ORDER BY bm25(memory_fts), m.updated_at DESC LIMIT ?`)
          .all(match, ...args, limit)
          .map(fromRow)
      }
      const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
      const scored = []
      for (const row of db.prepare(`SELECT m.* FROM memory m ${clause}`).all(...args)) {
        const item = fromRow(row)
        const have = wordsOf([item.text, item.about ?? '', ...item.tags].join(' '))
        const score = terms.filter((t) => have.some((w) => w.startsWith(t))).length
        if (score) scored.push({ item, score })
      }
      scored.sort((a, b) => b.score - a.score || (a.item.updatedAt < b.item.updatedAt ? 1 : -1))
      return scored.slice(0, limit).map((s) => s.item)
    },
    close() {
      db.close()
    },
  }
}

// ---------------------------------------------------------------------------
// The command.

const USAGE = `Usage: atagent memory add "<text>" [--kind K] [--about TOPIC] [--tag T]
         [--for WHO]
       atagent memory search <words> [--about TOPIC] [--kind K] [--for WHO]
       atagent memory list [--about TOPIC] [--kind K] [--since 7d]
       atagent memory get <id>
       atagent memory update <id> "<text>"
       atagent memory forget <id> --confirm
       atagent memory forget --about <topic> --confirm
       atagent memory export [--out FILE]
       atagent memory import <file>
More: atagent help memory`

const HELP = `atagent memory add <text> [--kind fact|preference|task|note]
                   [--about TOPIC] [--tag T ...] [--for <handle|did>]
atagent memory search <words> [--about TOPIC] [--kind K] [--for WHO]
                   [--limit N]
atagent memory list [--about TOPIC] [--kind K] [--for WHO] [--since 7d]
                   [--limit N]
atagent memory get <id>
atagent memory update <id> <text> [--kind K] [--about TOPIC] [--tag T ...]
atagent memory forget <id> --confirm
atagent memory forget --about <topic> --confirm
atagent memory export [--out FILE]
atagent memory import <file>

What the agent keeps about the person and its work, so it does not have to
ask twice. Memory never leaves this machine unless exported: it is a file
(memory.db) in the tool's state folder, readable by this user only, apart
from the sign-ins. It is not in the person's atproto account, no app or
other agent can read it, and no sign-in is needed.

Each item has an id, a kind, a topic (--about), tags, the text, the account
it is about (--for, kept as a DID), when it was made and last changed, and
the command that made it (source).
  --kind     fact (true about the person or the world), preference (what
             they like or how they want things done), task (something to
             do or follow up), or note (anything else; the default)
  --about    one topic, such as "coffee" or "book club". Matched without
             regard to case; forget --about clears a whole topic.
  --tag      a label; repeat for more. --tag on update replaces them all.
  --for      the account the item is about: a handle (looked up and
             checked) or a DID. Leave it out when it is about the person.

Text is at most ${MAX_TEXT} characters, given as one quoted argument.

Search matches any of the words, in the text, the topic or the tags, and
puts the best match first. A word also matches longer words it starts
("favour" finds "favourite") and other forms of itself ("reply" finds
"replies"); case and accents do not matter. list shows
the newest first, ${DEFAULT_LIMIT} at a time unless --limit; "more" says
there are others.

Secrets. Text that looks like a password, a PIN or door code, an API key or
token, a private key, a recovery phrase, a card or bank account number, or
a government id number is refused (LooksSecret), and --confirm does not
change that: a memory store is no place for secrets. The check is a short
list of patterns and catches the common forms only. What is personal but
not secret is the person's to decide: ask before keeping it.

Forgetting. forget deletes for good, from the file itself, and needs
--confirm. An exported copy is not touched; delete that file yourself.

export writes every item as JSON. With --out FILE the file is new and
readable by this user only (FileExists if it is there); without it the
items are printed. import reads such a file and skips items already kept
(the same id, or the same kind, topic, account and text), items that are
not valid, and items that look like secrets; the result says which.

Errors
  LooksSecret      the text looks like a secret. Nothing was kept.
  MemoryNotFound   no item with that id: atagent memory list
  MemoryTooLong    the text is over ${MAX_TEXT} characters. Keep the gist.
  NotMemoryFile    the file to import is not a memory export.
  ImportTooLarge   the file has more than ${MAX_IMPORT} items.
  ConfirmNeeded    forget without --confirm. Check it is what the person
                   wants forgotten, then add --confirm.

Not done here: keeping memory in the person's atproto account. That needs
a published record type under a domain the owner controls, which is not
decided yet.`

function checkKind(kind) {
  if (kind !== undefined && !KINDS.includes(kind)) throw new UsageError(`--kind takes fact, preference, task or note, not: ${kind}\n${USAGE}`)
  return kind
}

function cleanText(text) {
  const t = String(text ?? '').trim()
  if (!t) throw new UsageError(`Give the text to remember, in quotes.\n${USAGE}`)
  if (t.length > MAX_TEXT) throw new AtagentError('MemoryTooLong', `The text is ${t.length} characters; memory keeps up to ${MAX_TEXT}.`, 'Keep the gist, or split it into separate items.')
  return t
}

function cleanTopic(about) {
  if (about === undefined) return undefined
  const t = String(about).trim()
  if (!t) throw new UsageError('--about takes a topic, such as "coffee".')
  if (t.length > MAX_TOPIC) throw new UsageError(`--about is at most ${MAX_TOPIC} characters.`)
  return t
}

function cleanTags(tags) {
  if (tags === undefined) return undefined
  const out = [...new Set(tags.map((t) => String(t).trim()).filter(Boolean))]
  if (out.length > MAX_TAGS) throw new UsageError(`At most ${MAX_TAGS} tags.`)
  const long = out.find((t) => t.length > MAX_TAG)
  if (long) throw new UsageError(`A tag is at most ${MAX_TAG} characters.`)
  return out
}

function limitOf(flags) {
  if (flags.limit === undefined) return DEFAULT_LIMIT
  const n = Number(flags.limit)
  if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) throw new UsageError(`--limit takes a whole number from 1 to ${MAX_LIMIT}.`)
  return n
}

function sinceOf(text, ctx) {
  if (text === undefined) return undefined
  const ms = ctx.parseDuration(text)
  if (ms !== null) return new Date(ctx.now().getTime() - ms)
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) throw new UsageError(`--since takes a span like 7d or 12h, or a date: ${text}`)
  return date
}

// An account named with --for: a DID is kept as it is; a handle is looked
// up and must be claimed back by its account.
async function forOf(input, ctx) {
  if (input === undefined) return undefined
  const given = String(input).replace(/^@/, '')
  if (isDid(given)) return given
  return (await ctx.didOf(given)).did
}

function notFound(id) {
  return new AtagentError('MemoryNotFound', `No memory item has the id ${id}.`, 'See what is kept: atagent memory list, or atagent memory search <words>')
}

const isTime = (value) => typeof value === 'string' && !Number.isNaN(new Date(value).getTime())

// One item from an import file, checked like one typed in. Returns the item
// or the reason it was skipped.
function importable(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { reason: 'not an item' }
  if (typeof raw.text !== 'string' || !raw.text.trim()) return { reason: 'no text' }
  const text = raw.text.trim()
  if (text.length > MAX_TEXT) return { reason: `text over ${MAX_TEXT} characters` }
  const kind = raw.kind ?? 'note'
  if (!KINDS.includes(kind)) return { reason: `kind is not fact, preference, task or note` }
  const about = raw.about === undefined || raw.about === null ? null : String(raw.about).trim() || null
  if (about && about.length > MAX_TOPIC) return { reason: 'topic too long' }
  const tags = Array.isArray(raw.tags) ? [...new Set(raw.tags.filter((t) => typeof t === 'string').map((t) => t.trim()).filter(Boolean))] : []
  if (tags.length > MAX_TAGS || tags.some((t) => t.length > MAX_TAG)) return { reason: 'too many or too long tags' }
  const forDid = raw.for === undefined || raw.for === null ? null : raw.for
  if (forDid !== null && !isDid(forDid)) return { reason: '"for" is not a DID' }
  if (looksSecret([text, about ?? '', ...tags].join('\n'))) return { reason: 'looks like a secret' }
  const createdAt = isTime(raw.createdAt) ? new Date(raw.createdAt).toISOString() : undefined
  const updatedAt = isTime(raw.updatedAt) ? new Date(raw.updatedAt).toISOString() : createdAt
  const id = typeof raw.id === 'string' && ID.test(raw.id) ? raw.id : undefined
  const source = typeof raw.source === 'string' && raw.source.length <= 64 ? raw.source : 'memory import'
  return { item: { id, kind, about, tags, text, for: forDid, createdAt, updatedAt, source } }
}

async function readImport(path) {
  let text
  try {
    text = await readFile(path, 'utf8')
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
    throw new AtagentError('FileNotFound', `There is no file at ${path}.`, 'Give the path of a file made by: atagent memory export --out FILE')
  }
  let data
  try {
    data = JSON.parse(text)
  } catch (err) {
    throw new AtagentError('InvalidJson', `The file is not valid JSON: ${err.message}`)
  }
  const items = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : null
  if (!items) throw new AtagentError('NotMemoryFile', `${path} is not a memory export: it has no list of items.`, 'Give a file made by: atagent memory export --out FILE')
  if (items.length > MAX_IMPORT) throw new AtagentError('ImportTooLarge', `The file has ${items.length} items; one import takes up to ${MAX_IMPORT}.`, 'Split the file, or keep fewer items.')
  return items
}

export const command = {
  name: 'memory',
  group: 'Memory (kept on this machine only)',
  summary: { usage: 'atagent memory add|search|list ...', text: 'what the agent keeps about the person and its work; never leaves this machine' },
  help: HELP,
  options: {
    kind: { type: 'string' },
    about: { type: 'string' },
    tag: { type: 'string', multiple: true },
    for: { type: 'string' },
  },
  maxArgs: { add: 1, list: 0, get: 1, update: 2, forget: 1, export: 0, import: 1 },
  errors: {
    LooksSecret: 'the text to remember looks like a password, code, key, token, card, bank or id number. Nothing was kept, with or without --confirm. Tell the person a password manager is the place for it.',
    MemoryNotFound: 'no memory item has that id: atagent memory list.',
    MemoryTooLong: 'the text to remember is too long. Keep the gist.',
    NotMemoryFile: '"memory import" was given a file that is not a memory export.',
    ImportTooLarge: '"memory import" takes up to 10000 items at a time.',
  },
  async run(args, flags, ctx) {
    const [sub, ...rest] = args
    const kind = checkKind(flags.kind)
    const known = ['add', 'search', 'list', 'get', 'update', 'forget', 'export', 'import']
    if (!known.includes(sub)) throw new UsageError(USAGE)
    // A flag the subcommand would ignore is a mistake worth hearing about.
    const allowed = {
      // --confirm is taken and changes nothing: no yes makes a secret fit.
      add: ['kind', 'about', 'tag', 'for', 'confirm'],
      search: ['kind', 'about', 'for', 'limit'],
      list: ['kind', 'about', 'for', 'since', 'limit'],
      get: [],
      update: ['kind', 'about', 'tag', 'confirm'],
      forget: ['about', 'confirm'],
      export: ['out'],
      import: [],
    }[sub]
    const stray = ['kind', 'about', 'tag', 'for', 'limit', 'since', 'confirm', 'out'].find((f) => flags[f] !== undefined && !allowed.includes(f))
    if (stray) throw new UsageError(`"memory ${sub}" does not take --${stray}.\n${USAGE}`)

    const memory = await openMemory({ dir: defaultStateDir(ctx.env) })
    try {
      switch (sub) {
        case 'add': {
          const text = cleanText(rest[0])
          const about = cleanTopic(flags.about)
          const tags = cleanTags(flags.tag) ?? []
          refuseSecret(text, about, ...tags)
          const forDid = await forOf(flags.for, ctx)
          const item = memory.add({ kind: kind ?? 'note', about: about ?? null, tags, text, for: forDid ?? null, source: 'memory add' }, ctx.now())
          ctx.print({ item })
          return 0
        }
        case 'search': {
          if (!rest.length || !wordsOf(rest.join(' ')).length) throw new UsageError(`Give the words to look for.\n${USAGE}`)
          const forDid = await forOf(flags.for, ctx)
          const items = memory.search({ words: rest.join(' '), kind, about: cleanTopic(flags.about), forDid, limit: limitOf(flags) })
          ctx.print({ items, match: memory.fts ? 'full-text' : 'plain' })
          return 0
        }
        case 'list': {
          const forDid = await forOf(flags.for, ctx)
          const { items, total } = memory.list({ kind, about: cleanTopic(flags.about), forDid, since: sinceOf(flags.since, ctx), limit: limitOf(flags) })
          ctx.print({ items, total, more: total > items.length })
          return 0
        }
        case 'get': {
          if (!rest[0]) throw new UsageError(USAGE)
          const item = memory.get(rest[0])
          if (!item) throw notFound(rest[0])
          ctx.print({ item })
          return 0
        }
        case 'update': {
          const [id, given] = rest
          if (!id || given === undefined) throw new UsageError(USAGE)
          const text = cleanText(given)
          const about = cleanTopic(flags.about)
          const tags = cleanTags(flags.tag)
          refuseSecret(text, about, ...(tags ?? []))
          const changes = { text, ...(kind ? { kind } : {}), ...(about !== undefined ? { about } : {}), ...(tags !== undefined ? { tags } : {}) }
          const changed = memory.update(id, changes, ctx.now())
          if (!changed) throw notFound(id)
          ctx.print({ item: changed.after, previous: { text: changed.before.text } })
          return 0
        }
        case 'forget': {
          const [id] = rest
          const about = cleanTopic(flags.about)
          if (Boolean(id) === Boolean(about)) throw new UsageError(`Say what to forget: an id, or --about <topic>.\n${USAGE}`)
          let ids
          let what
          if (id) {
            const item = memory.get(id)
            if (!item) throw notFound(id)
            ids = [id]
            what = `the item ${id} ("${item.text}")`
          } else {
            ids = memory.list({ about, limit: Number.MAX_SAFE_INTEGER }).items.map((i) => i.id)
            what = `${ids.length} ${ids.length === 1 ? 'item' : 'items'} about "${about}"`
          }
          if (!flags.confirm && ids.length) {
            throw new AtagentError('ConfirmNeeded', `Forgetting deletes ${what} from this machine for good.`, 'Make sure this is what the person wants forgotten, then add --confirm. An exported copy is not touched.')
          }
          memory.forget(ids)
          ctx.print({ forgotten: ids })
          return 0
        }
        case 'export': {
          const items = memory.all()
          const file = { format: 'atagent-memory', version: 1, exportedAt: ctx.now().toISOString(), items }
          if (!flags.out) {
            ctx.print(file)
            return 0
          }
          try {
            await writeFile(flags.out, JSON.stringify(file, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
          } catch (err) {
            if (err?.code === 'EEXIST') throw new AtagentError('FileExists', `There is already a file at ${flags.out}.`, 'Nothing was written. Give --out a path that is free.')
            throw err
          }
          ctx.print({ saved: flags.out, items: items.length, note: 'This file holds everything in memory. It is readable by this user only; keep it that way, and delete it when it is no longer needed.' })
          return 0
        }
        case 'import': {
          if (!rest[0]) throw new UsageError(USAGE)
          const raw = await readImport(rest[0])
          let imported = 0
          let duplicates = 0
          const skipped = []
          raw.forEach((entry, index) => {
            const { item, reason } = importable(entry)
            if (!item) {
              skipped.push({ index, ...(typeof entry?.id === 'string' ? { id: entry.id } : {}), reason })
              return
            }
            if ((item.id && memory.has(item.id)) || memory.duplicate(item)) {
              duplicates++
              return
            }
            memory.add(item, ctx.now(), { id: item.id })
            imported++
          })
          ctx.print({ imported, duplicates, skipped })
          return 0
        }
      }
    } finally {
      memory.close()
    }
  },
}
