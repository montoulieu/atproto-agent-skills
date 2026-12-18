// File I/O, DNS `_lexicon` TXT lookup, Lexicon resolution, and flag checks
// shared across `atagent schema` subcommands.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isNsid } from '../../syntax.mjs'
import { resolveLexicon, nsidAuthorityDomain, isNotPublished } from '../../lexicon.mjs'
import { AtagentError, UsageError } from '../../errors.mjs'
import { SCHEMA_COLLECTION, USAGE, OWN_FLAGS } from './help.mjs'

// DNS answers that mean "there is no such record". Anything else means nobody
// knows (the same split as src/lexicon.mjs).
const DNS_ABSENT = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN', 'ENONAME'])

const ALL_OWN = [...new Set(Object.values(OWN_FLAGS).flat())]

/**
 * Default output file path for `atagent schema new` when `--out` is omitted.
 * @param {string} nsid
 * @returns {string}
 */
export function defaultOut(nsid) {
  return join('lexicons', ...nsid.split('.')) + '.json'
}

/**
 * Return the lowercase DNS authority domain for an NSID.
 * @param {string} nsid
 * @returns {string}
 */
export function authorityOf(nsid) {
  return nsidAuthorityDomain(nsid).toLowerCase()
}

/**
 * Look up the `_lexicon` TXT record for an NSID as DNS currently reports it.
 * Returns `{ name, records, dids }` (with optional `testSetting: true`), or
 * `{ name, failed }` when the DNS lookup failed.
 * @param {string} nsid
 * @param {object} net
 */
export async function lexiconTxt(nsid, net) {
  const name = `_lexicon.${authorityOf(nsid)}`
  if (net.lexiconAuthority) return { name, records: [`did=${net.lexiconAuthority}`], dids: [net.lexiconAuthority], testSetting: true }
  try {
    const records = (await net.resolveTxt(name)).map((chunks) => chunks.join(''))
    const dids = [...new Set(records.filter((r) => r.startsWith('did=')).map((r) => r.slice(4).trim()))]
    return { name, records, dids }
  } catch (err) {
    if (DNS_ABSENT.has(err?.code)) return { name, records: [], dids: [] }
    return { name, failed: err?.code ?? err?.message ?? 'no answer' }
  }
}

/**
 * Build an external Lexicon ref resolver backed by the network client.
 * @param {object} net
 */
export function resolverFor(net) {
  return async (nsid) => {
    try {
      return { doc: (await resolveLexicon(nsid, net)).schema }
    } catch (err) {
      if (isNotPublished(err)) return { missing: err.message }
      return { failed: err?.message ?? String(err) }
    }
  }
}

/**
 * Read a schema JSON file into `{ file, doc }`, or `{ file, problem }` if the
 * file is not valid JSON. Also unwraps `atagent lex` output and schema records.
 * @param {string} file
 */
export async function readEntry(file) {
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch (err) {
    if (err?.code === 'ENOENT') throw new AtagentError('FileNotFound', `There is no file at ${file}.`, 'Give the path of a schema file (JSON).')
    throw err
  }
  let value
  try {
    value = JSON.parse(text)
  } catch (err) {
    return { file, problem: { path: '(file)', rule: 'A schema file is one JSON object: lexicon, id, defs.', problem: `Not JSON: ${err.message}`, fix: 'Fix the JSON.' } }
  }
  if (value && typeof value === 'object' && typeof value.nsid === 'string' && value.schema && !('defs' in value)) value = value.schema
  if (value?.$type === SCHEMA_COLLECTION) {
    const { $type, ...rest } = value
    value = rest
  }
  return { file, doc: value }
}

/**
 * Read and minimally validate a single schema file for diffing or publishing.
 * @param {string} file
 */
export async function readSchema(file) {
  const entry = await readEntry(file)
  if (entry.problem) throw new AtagentError('InvalidJson', `${file} is not JSON: ${entry.problem.problem}`, 'Fix the file, then run the command again.')
  const doc = entry.doc
  if (!doc || typeof doc !== 'object' || !isNsid(doc.id) || !doc.defs || typeof doc.defs !== 'object') {
    throw new AtagentError('SchemaInvalid', `${file} is not a schema: it needs an NSID as its id, and defs.`, `See every problem: atagent schema check ${file}`)
  }
  return doc
}

/**
 * Build a `SchemaInvalid` error summarizing up to three validation findings.
 * @param {string} file
 * @param {Array<{ path: string, problem: string }>} errors
 * @param {boolean} [published=false]
 */
export function schemaInvalid(file, errors, published = false) {
  const shown = errors.slice(0, 3).map((e) => `${e.path}: ${e.problem}`).join(' ')
  return new AtagentError(
    'SchemaInvalid',
    `${file} is not ready to ${published ? 'publish' : 'use'}: ${errors.length} ${errors.length === 1 ? 'problem' : 'problems'}. ${shown}`,
    `Nothing was sent. See every problem and its fix: atagent schema check ${file}`,
  )
}

/**
 * Build a `DnsNotSet` error when `_lexicon` DNS does not uniquely name the
 * signed-in publisher account.
 * @param {string} nsid
 * @param {{ name: string, dids: string[] }} txt
 * @param {{ did: string }} session
 */
export function dnsNotSet(nsid, txt, session) {
  const authority = authorityOf(nsid)
  const value = `did=${session.did}`
  const add = `a DNS TXT record at ${txt.name} with the value "${value}"`
  if (txt.dids.length === 1) {
    return new AtagentError(
      'DnsNotSet',
      `${txt.name} names ${txt.dids[0]} as the publisher of ${nsid}, not this account (${session.did}).`,
      `Nothing was sent. Schemas under this name belong to ${txt.dids[0]}. If that is the person's account, publish as it (--as). Changing the record to "${value}" moves every schema of the group to this account: only with the person's yes, and only if they control ${authority}.`,
    )
  }
  return new AtagentError(
    'DnsNotSet',
    txt.dids.length === 0
      ? `No DNS record says which account publishes ${nsid}: there is no TXT "did=..." at ${txt.name}.`
      : `${txt.name} names more than one account (${txt.dids.join(', ')}); it must name exactly one.`,
    `Nothing was sent. Ask the person to ${txt.dids.length ? 'leave exactly one record' : 'add one'}: ${add}. Only someone who controls ${authority} can. Then check it: atagent schema dns ${nsid} --did ${session.did}`,
  )
}

/**
 * Reject flags that belong to another `atagent schema` subcommand.
 * @param {string} sub
 * @param {Record<string, unknown>} flags
 */
export function checkFlags(sub, flags) {
  const stray = ALL_OWN.find((name) => flags[name] !== undefined && !(OWN_FLAGS[sub] ?? []).includes(name))
  if (stray) throw new UsageError(`"atagent schema ${sub}" does not take --${stray}.\n${USAGE}`)
}
