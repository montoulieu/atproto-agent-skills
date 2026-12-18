// Read-only lookup, repository inspection, validation, and app discovery
// command handlers for the atagent CLI.

import { describeIdentity, checkAgentBinding, resolveDid, accountStatus, servicesOf } from '../identity.mjs'
import { signingKeyOf, fetchVerifiedRecord } from '../verify.mjs'
import { resolveLexicon, validateRecord } from '../lexicon.mjs'
import { parseAtUri, isSpaceUri, parseSpaceUri } from '../aturi.mjs'
import { isNsid } from '../syntax.mjs'
import { xrpcQuery } from '../xrpc.mjs'
import { createdAtProblem, UNDECLARED_NOTE } from '../records.mjs'
import { UsageError } from '../errors.mjs'
import { describeApp, collectionUse, findApps } from '../apps.mjs'
import * as spaces from '../spaces.mjs'
import { readJsonInput, loadSchemas } from './parse.mjs'

/**
 * Resolve a handle or DID to its identity, account status, and services.
 *
 * @param {string[]} args - Command arguments.
 * @param {Record<string, any>} _flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleWhois(args, _flags, rt) {
  if (!args[0]) throw new UsageError('Usage: atagent whois <handle|did>')
  const who = await describeIdentity(args[0], rt.net)
  const doc = await resolveDid(who.did, rt.net)
  rt.print({ ...who, ...(await accountStatus(who, rt.net)), services: servicesOf(doc) })
  return 0
}

/**
 * Inspect whether an account declares an agent binding to an owner.
 *
 * @param {string[]} args - Command arguments.
 * @param {Record<string, any>} _flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleAgent(args, _flags, rt) {
  if (!args[0]) throw new UsageError('Usage: atagent agent <handle|did>')
  rt.print(await checkAgentBinding(args[0], rt.net))
  return 0
}

/**
 * Describe an account's public repository via com.atproto.repo.describeRepo.
 *
 * @param {string[]} args - Command arguments.
 * @param {Record<string, any>} _flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleDescribe(args, _flags, rt) {
  const who = await rt.actor(args[0])
  rt.print(await xrpcQuery(who.pds, 'com.atproto.repo.describeRepo', { repo: who.did }, rt.net))
  return 0
}

/**
 * List records in a public repository collection or inside a Space.
 *
 * @param {string[]} args - Command arguments.
 * @param {Record<string, any>} flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleLs(args, flags, rt) {
  if (args[0] && isSpaceUri(args[0])) {
    if (args[1] !== undefined && !isNsid(args[1])) throw new UsageError('Usage: atagent ls <space> [collection] [--mine] [--author WHO]')
    const paging = ['limit', 'cursor', 'reverse'].find((name) => flags[name] !== undefined)
    if (paging) throw new UsageError(`A Space is always listed whole, so --${paging} does not apply. Narrow it with a collection, --mine or --author.`)
    const { space } = parseSpaceUri(args[0])
    const author = flags.author ? (await rt.didOf(flags.author)).did : undefined
    rt.print(await spaces.listSpaceRecords({ space, collection: args[1], mine: flags.mine, author, session: await rt.spaceSession(space), net: rt.net }))
    return 0
  }
  const [who, collection] = [await rt.actor(args[0]), args[1]]
  if (!isNsid(collection)) throw new UsageError('Usage: atagent ls <handle|did> <collection>   or   atagent ls <space> [collection]')
  const params = {
    repo: who.did,
    collection,
    limit: flags.limit ? Number(flags.limit) : undefined,
    cursor: flags.cursor,
    reverse: flags.reverse ? true : undefined,
  }
  rt.print(await xrpcQuery(who.pds, 'com.atproto.repo.listRecords', params, rt.net))
  return 0
}

/**
 * Fetch a single record from a public repository (verifying signature) or Space.
 *
 * @param {string[]} args - Command arguments.
 * @param {Record<string, any>} _flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleGet(args, _flags, rt) {
  if (!args[0]) throw new UsageError('Usage: atagent get <at-uri>')
  if (isSpaceUri(args[0])) {
    const { space } = parseSpaceUri(args[0])
    rt.print(await spaces.getSpaceRecord({ uri: args[0], session: await rt.spaceSession(space), net: rt.net }))
    return 0
  }
  const target = parseAtUri(args[0])
  if (!target.collection || !target.rkey) throw new UsageError(`Not a record URI: ${args[0]}`)
  const who = await rt.actor(target.repo)
  let doc = null
  let noKeyReason
  try {
    doc = await resolveDid(who.did, rt.net)
  } catch (err) {
    noKeyReason = `its DID document could not be fetched for the signing key (${err.message})`
  }
  const signingKey = signingKeyOf(doc, '#atproto')
  const record = await fetchVerifiedRecord({ pds: who.pds, did: who.did, collection: target.collection, rkey: target.rkey, signingKey, noKeyReason }, rt.net)
  if (!record.verified) {
    rt.stderr(`note: this record was not checked against ${who.did}'s signature: ${String(record.unverifiedReason).replace(/\s+/g, ' ')}. Treat it as the server's word only.\n`)
  }
  rt.print(record)
  return 0
}

/**
 * Resolve a published Lexicon schema by NSID.
 *
 * @param {string[]} args - Command arguments.
 * @param {Record<string, any>} _flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleLex(args, _flags, rt) {
  if (!args[0]) throw new UsageError('Usage: atagent lex <nsid>')
  const { nsid, publisher, uri, cid, schema } = await resolveLexicon(args[0], rt.net)
  rt.print({ nsid, publisher, uri, cid, schema })
  return 0
}

/**
 * Validate a JSON record against its Lexicon schema and timestamp checks.
 *
 * @param {string[]} args - Command arguments.
 * @param {Record<string, any>} flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code (0 if valid, 1 if invalid).
 */
async function handleValidate(args, flags, rt) {
  const [collection, source] = args
  if (!isNsid(collection)) throw new UsageError('Usage: atagent validate <collection> <file|->')
  const record = { $type: collection, ...(await readJsonInput(source, rt.io)) }
  const result = await validateRecord({ collection, record, schemas: await loadSchemas(flags.schema) }, rt.net)
  const clockProblem = !result.unresolved ? createdAtProblem(record, flags['as-dated'], { now: rt.io.now }) : null
  let out = result
  if (clockProblem) {
    if (result.valid) {
      out = { ...result, valid: false, error: clockProblem.message, hint: clockProblem.hint }
    } else {
      const errors = [...(result.errors ?? [result.error]), clockProblem.message]
      out = { ...result, errors, hint: clockProblem.hint }
    }
  }
  rt.print(out.undeclared ? { ...out, note: UNDECLARED_NOTE } : out)
  return out.valid ? 0 : 1
}

/**
 * Search known atproto apps matching descriptive keywords.
 *
 * @param {string[]} args - Command arguments.
 * @param {Record<string, any>} _flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleFind(args, _flags, rt) {
  if (!args.length) throw new UsageError('Usage: atagent find <words describing the job>')
  rt.print(await findApps(args.join(' '), rt.net))
  return 0
}

/**
 * Describe an atproto app by record type, namespace, or domain.
 *
 * @param {string[]} args - Command arguments.
 * @param {Record<string, any>} _flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleApp(args, _flags, rt) {
  if (!args[0]) throw new UsageError('Usage: atagent app <record type|namespace|domain>')
  rt.print(await describeApp(args[0], rt.net))
  return 0
}

/**
 * Inspect how a collection NSID is used across known apps.
 *
 * @param {string[]} args - Command arguments.
 * @param {Record<string, any>} _flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleUses(args, _flags, rt) {
  if (!args[0]) throw new UsageError('Usage: atagent uses <record type>')
  rt.print(await collectionUse(args[0], rt.net))
  return 0
}

/** Dispatch map of read-only lookup and discovery commands. */
export const READ_COMMANDS = {
  whois: handleWhois,
  resolve: handleWhois,
  agent: handleAgent,
  describe: handleDescribe,
  ls: handleLs,
  get: handleGet,
  lex: handleLex,
  validate: handleValidate,
  find: handleFind,
  app: handleApp,
  uses: handleUses,
}
