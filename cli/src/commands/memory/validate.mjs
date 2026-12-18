// Input validation, account lookup, and JSON export/import helpers for
// `atagent memory`.

import { readFile, writeFile } from 'node:fs/promises'
import { isDid } from '../../syntax.mjs'
import { AtagentError, UsageError } from '../../errors.mjs'
import { parseLimit } from '../../util.mjs'
import { looksSecret } from './secrets.mjs'
import {
  KINDS,
  MAX_TEXT,
  MAX_TOPIC,
  MAX_TAGS,
  MAX_TAG,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MAX_IMPORT,
  ID,
  USAGE,
} from './help.mjs'

const isTime = (value) => typeof value === 'string' && !Number.isNaN(new Date(value).getTime())

/**
 * Validate an optional `--kind` flag value.
 *
 * @param {string | undefined} kind
 * @returns {string | undefined}
 */
export function checkKind(kind) {
  if (kind !== undefined && !KINDS.includes(kind)) throw new UsageError(`--kind takes fact, preference, task or note, not: ${kind}\n${USAGE}`)
  return kind
}

/**
 * Trim and validate memory item text against emptiness and `MAX_TEXT`.
 *
 * @param {unknown} text
 * @returns {string}
 */
export function cleanText(text) {
  const t = String(text ?? '').trim()
  if (!t) throw new UsageError(`Give the text to remember, in quotes.\n${USAGE}`)
  if (t.length > MAX_TEXT) throw new AtagentError('MemoryTooLong', `The text is ${t.length} characters; memory keeps up to ${MAX_TEXT}.`, 'Keep the gist, or split it into separate items.')
  return t
}

/**
 * Trim and validate an optional `--about` topic string.
 *
 * @param {string | undefined} about
 * @returns {string | undefined}
 */
export function cleanTopic(about) {
  if (about === undefined) return undefined
  const t = String(about).trim()
  if (!t) throw new UsageError('--about takes a topic, such as "coffee".')
  if (t.length > MAX_TOPIC) throw new UsageError(`--about is at most ${MAX_TOPIC} characters.`)
  return t
}

/**
 * Deduplicate, trim, and validate an optional list of `--tag` values.
 *
 * @param {string[] | undefined} tags
 * @returns {string[] | undefined}
 */
export function cleanTags(tags) {
  if (tags === undefined) return undefined
  const out = [...new Set(tags.map((t) => String(t).trim()).filter(Boolean))]
  if (out.length > MAX_TAGS) throw new UsageError(`At most ${MAX_TAGS} tags.`)
  const long = out.find((t) => t.length > MAX_TAG)
  if (long) throw new UsageError(`A tag is at most ${MAX_TAG} characters.`)
  return out
}

/**
 * Parse and bound the `--limit` flag, defaulting to `DEFAULT_LIMIT`.
 *
 * @param {{ limit?: string | number }} flags
 * @returns {number}
 */
export const limitOf = (flags) => parseLimit(flags.limit, { max: MAX_LIMIT, fallback: DEFAULT_LIMIT })

/**
 * Parse an optional `--since` span (such as `7d`) or date string into a `Date`.
 *
 * @param {string | undefined} text
 * @param {{ parseDuration: (s: string) => number | null, now: () => Date }} ctx
 * @returns {Date | undefined}
 */
export function sinceOf(text, ctx) {
  if (text === undefined) return undefined
  const ms = ctx.parseDuration(text)
  if (ms !== null) return new Date(ctx.now().getTime() - ms)
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) throw new UsageError(`--since takes a span like 7d or 12h, or a date: ${text}`)
  return date
}

/**
 * Resolve an optional `--for` account argument to a DID. A DID is kept as-is;
 * a handle is resolved and verified through `ctx.didOf`.
 *
 * @param {string | undefined} input
 * @param {{ didOf: (handle: string) => Promise<{ did: string }> }} ctx
 * @returns {Promise<string | undefined>}
 */
export async function forOf(input, ctx) {
  if (input === undefined) return undefined
  const given = String(input).replace(/^@/, '')
  if (isDid(given)) return given
  return (await ctx.didOf(given)).did
}

/**
 * Create a `MemoryNotFound` error for an unknown memory item id.
 *
 * @param {string} id
 * @returns {AtagentError}
 */
export function notFound(id) {
  return new AtagentError('MemoryNotFound', `No memory item has the id ${id}.`, 'See what is kept: atagent memory list, or atagent memory search <words>')
}

/**
 * Validate and normalize one raw entry from an import file, checking all field
 * constraints and refusing anything that looks like a secret.
 *
 * @param {unknown} raw
 * @returns {{ item: object } | { reason: string }}
 */
export function importable(raw) {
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

/**
 * Read and parse a memory export JSON file and enforce `MAX_IMPORT`.
 *
 * @param {string} path
 * @returns {Promise<unknown[]>}
 */
export async function readImport(path) {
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

/**
 * Write a memory export JSON document to a new owner-only file, failing with
 * `FileExists` if the target path already exists.
 *
 * @param {string} path
 * @param {object} file
 */
export async function writeExport(path, file) {
  try {
    await writeFile(path, JSON.stringify(file, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  } catch (err) {
    if (err?.code === 'EEXIST') throw new AtagentError('FileExists', `There is already a file at ${path}.`, 'Nothing was written. Give --out a path that is free.')
    throw err
  }
}
