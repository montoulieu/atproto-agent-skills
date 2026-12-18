// Lexicons: find the schema for a record type on the network, and check a
// record against it before anything is written.
//
// Resolution (atproto Lexicon spec): the NSID's authority, reversed, is a
// domain. A DNS TXT record at _lexicon.<domain> names the publisher's DID.
// That account's repository holds one com.atproto.lexicon.schema record per
// NSID, keyed by the NSID.

import { checkRichText } from './richtext.mjs'
import { Lexicons, jsonToLex } from '@atproto/lexicon'
import { isDid, isNsid } from './syntax.mjs'
import { resolveDid, pdsEndpoint } from './identity.mjs'
import { getRecord, isRecordNotFound } from './xrpc.mjs'
import { AtagentError } from './errors.mjs'

const SCHEMA_HINT =
  'If you have the schema as a file, pass it with --schema FILE. Otherwise the record cannot be checked; write it with --no-validate only if the person accepts that.'

const SCHEMA_COLLECTION = 'com.atproto.lexicon.schema'

// DNS answers that mean "there is no such record". Anything else (a timeout,
// a server failure, a refused connection) means nobody knows.
const DNS_ABSENT = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN', 'ENONAME'])
const LOOKUP_HINT = 'Nothing was decided. Try again in a moment.'
const lookupFailed = (nsid, what, err) =>
  new AtagentError('LexiconLookupFailed', `Could not look up the Lexicon for ${nsid}: ${what} (${err?.code ?? err?.message ?? 'no answer'}).`, LOOKUP_HINT)
/** Return whether an error is `LexiconNotFound`, the only failure a local `--schema` file may fill in for. */
export const isNotPublished = (err) => err instanceof AtagentError && err.code === 'LexiconNotFound'

/** Convert an NSID's authority segments into the reversed DNS domain name. */
export function nsidAuthorityDomain(nsid) {
  return nsid.split('.').slice(0, -1).reverse().join('.')
}

/** Resolve an NSID's published Lexicon schema via `_lexicon.<domain>` DNS TXT and the publisher's PDS. */
export async function resolveLexicon(nsid, net) {
  if (!isNsid(nsid)) throw new AtagentError('InvalidNsid', `Not an NSID: ${nsid}`)
  const name = `_lexicon.${nsidAuthorityDomain(nsid)}`

  let publisher = net.lexiconAuthority
  if (!publisher) {
    let records = []
    try {
      records = (await net.resolveTxt(name)).map((chunks) => chunks.join(''))
    } catch (err) {
      if (!DNS_ABSENT.has(err?.code)) throw lookupFailed(nsid, `the DNS lookup of ${name} failed`, err)
      records = []
    }
    const dids = [...new Set(records.filter((r) => r.startsWith('did=')).map((r) => r.slice(4).trim()))]
    if (dids.length !== 1 || !isDid(dids[0])) {
      throw new AtagentError('LexiconNotFound', `No Lexicon publisher found for ${nsid}: expected one DNS TXT record "did=..." at ${name}.`, SCHEMA_HINT)
    }
    publisher = dids[0]
  }

  let doc
  try {
    doc = await resolveDid(publisher, net)
  } catch (err) {
    if (err instanceof AtagentError && err.code === 'DidNotFound') {
      throw new AtagentError('LexiconNotFound', `The Lexicon publisher ${publisher} named at ${name} does not exist.`, SCHEMA_HINT)
    }
    throw lookupFailed(nsid, `the publisher ${publisher} could not be resolved`, err)
  }
  const pds = pdsEndpoint(doc)
  if (!pds) throw new AtagentError('LexiconNotFound', `The Lexicon publisher ${publisher} has no PDS in its DID document.`, SCHEMA_HINT)

  let record
  try {
    record = await getRecord({ pds, repo: publisher, collection: SCHEMA_COLLECTION, rkey: nsid }, net)
  } catch (err) {
    if (isRecordNotFound(err)) {
      throw new AtagentError('LexiconNotFound', `The publisher ${publisher} has no schema record for ${nsid}.`, SCHEMA_HINT)
    }
    throw lookupFailed(nsid, `the publisher's server ${pds} did not answer`, err)
  }
  const { $type, ...schema } = record.value ?? {}
  if (schema.id !== nsid) {
    throw new AtagentError('LexiconMismatch', `Schema record id ${schema.id} does not match ${nsid}.`)
  }
  return { nsid, publisher, pds, uri: `at://${publisher}/${SCHEMA_COLLECTION}/${nsid}`, cid: record.cid, schema }
}

// NSIDs of other Lexicons a schema refers to.
function externalRefs(schema) {
  const found = new Set()
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!node || typeof node !== 'object') return
    const refs = [...(typeof node.ref === 'string' ? [node.ref] : []), ...(Array.isArray(node.refs) ? node.refs : [])]
    for (const ref of refs) {
      if (typeof ref !== 'string' || ref.startsWith('#')) continue
      const nsid = ref.split('#')[0]
      if (nsid !== schema.id && isNsid(nsid)) found.add(nsid)
    }
    Object.values(node).forEach(visit)
  }
  visit(schema.defs)
  return [...found]
}

// Check a record against its Lexicon and everything that Lexicon refers to.
// Returns { valid, error?, unresolved?, resolved }. A Lexicon that cannot be
// found is reported as unresolved, never as valid.
//   schemas          schemas read from local files (--schema)
//   preferPublished  for a write: a local file is used only for a schema that
//                    is not published. A file can never stand in for the
//                    published one, or it could wave anything through.
// The answer names the schemas that came from a file in `unpublished`.
// @atproto/lexicon stops at the first failing property of an object. When a
// record fails, check each declared property on its own so an agent can fix
// every problem in one pass instead of one error per round trip.
function collectRecordErrors(lexicons, collection, lexRecord, firstErr) {
  const doc = lexicons.get(collection)
  const main = doc?.defs?.main
  const obj = main?.type === 'record' ? main.record : null
  if (obj?.type !== 'object' || !obj.properties || !lexRecord || typeof lexRecord !== 'object' || Array.isArray(lexRecord)) {
    return [firstErr.message]
  }
  const errors = []
  for (const [key, propDef] of Object.entries(obj.properties)) {
    const single = {
      type: 'object',
      properties: { [key]: propDef },
      ...(obj.required?.includes(key) ? { required: [key] } : {}),
      ...(obj.nullable?.includes(key) ? { nullable: [key] } : {}),
    }
    lexicons.remove(collection)
    lexicons.add({ ...doc, defs: { ...doc.defs, main: { ...main, record: single } } })
    try {
      lexicons.assertValidRecord(collection, lexRecord)
    } catch (err) {
      errors.push(err.message)
    }
  }
  return errors.length ? errors : [firstErr.message]
}

/**
 * Validate a record against its Lexicon, transitive external refs, and rich-text facets.
 * When `preferPublished` is true, local `schemas` fill in only for unpublished Lexicons.
 */
export async function validateRecord({ collection, record, schemas = [], preferPublished = false }, net) {
  const local = new Map(schemas.map((s) => [s.id, s]))
  const known = new Map(preferPublished ? [] : local)
  const resolved = []
  const unpublished = preferPublished ? [] : [...local.keys()]

  if (record?.$type !== collection) {
    return { valid: false, error: `The record's $type must be "${collection}" (got ${JSON.stringify(record?.$type)}).`, resolved }
  }

  const queue = [collection]
  while (queue.length) {
    const nsid = queue.shift()
    if (resolved.includes(nsid)) continue
    let schema = known.get(nsid)
    if (!schema) {
      try {
        schema = (await resolveLexicon(nsid, net)).schema
      } catch (err) {
        // Only a schema that is known not to be published may come from a
        // file. One that could not be looked up might be published and
        // stricter than the file, so the answer is "not checked".
        if (!isNotPublished(err)) return { valid: false, unresolved: true, lookupFailed: true, error: err.message, resolved }
        if (!local.has(nsid)) return { valid: false, unresolved: true, error: err.message, resolved }
        schema = local.get(nsid)
        unpublished.push(nsid)
      }
      known.set(nsid, schema)
    }
    resolved.push(nsid)
    queue.push(...externalRefs(schema))
  }

  const lexicons = new Lexicons()
  try {
    for (const nsid of resolved) lexicons.add(structuredClone(known.get(nsid)))
  } catch (err) {
    return { valid: false, error: err.message, resolved }
  }
  const lexRecord = jsonToLex(record)
  const errors = []
  try {
    lexicons.assertValidRecord(collection, lexRecord)
  } catch (err) {
    errors.push(...collectRecordErrors(lexicons, collection, lexRecord, err))
  }
  // A schema cannot see whether a mention, link or tag sits on the right words.
  const misplaced = checkRichText(record)
  if (misplaced.length) errors.push(...misplaced)
  if (errors.length) {
    return { valid: false, error: errors[0], ...(errors.length > 1 ? { errors } : {}), resolved }
  }
  const used = unpublished.filter((nsid) => resolved.includes(nsid))
  // A schema lets a record carry fields it does not define, so a misspelt
  // field name passes. Name them: the app that reads the record ignores them.
  const declared = known.get(collection)?.defs?.main?.record?.properties
  const undeclared = declared ? Object.keys(record).filter((key) => key !== '$type' && !(key in declared)) : []
  return {
    valid: true,
    resolved,
    keyType: known.get(collection)?.defs?.main?.key,
    ...(used.length ? { unpublished: used } : {}),
    ...(undeclared.length ? { undeclared } : {}),
  }
}
