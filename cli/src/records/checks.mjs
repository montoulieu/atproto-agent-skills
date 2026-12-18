// Record validation, timestamp checks, record-key selection, deep JSON
// comparison, refusal/conflict error builders, and write-journal helpers.

import { parseSpaceUri } from '../aturi.mjs'
import { newTid } from '../tid.mjs'
import { XrpcError } from '../xrpc.mjs'
import { AtagentError } from '../errors.mjs'
import { isNsid, isRecordKey, isTid } from '../syntax.mjs'

/**
 * Warning attached to write results when a validated record contains fields
 * not declared by its Lexicon schema.
 */
export const UNDECLARED_NOTE = 'The schema does not define these fields, so nothing checked them and an app that goes by the schema will ignore them. Check the spelling against "atagent lex", or tell the person.'

/**
 * Deeply compares two JSON-compatible values for structural equality.
 *
 * @param {unknown} a First value.
 * @param {unknown} b Second value.
 * @returns {boolean} `true` if structurally identical.
 */
export function sameJson(a, b) {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && sameJson(a[k], b[k]))
}

/**
 * Checks a record's shape, `$type`, and (unless skipped) its Lexicon schema.
 *
 * @param {{ collection: string, record: object, skipValidation?: boolean }} input Record details.
 * @param {object} deps Dependencies providing `validate`.
 * @returns {Promise<object>} Normalized record plus validation metadata.
 */
export async function checkRecord({ collection, record, skipValidation }, deps) {
  if (!isNsid(collection)) throw new AtagentError('InvalidRecord', `Not a collection NSID: ${collection}`)
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new AtagentError('InvalidRecord', 'The record must be a JSON object.')
  }
  if (record.$type !== undefined && record.$type !== collection) {
    throw new AtagentError('InvalidRecord', `The record's $type is "${record.$type}" but the collection is "${collection}".`)
  }
  const typed = { $type: collection, ...record }
  if (skipValidation) return { record: typed, validated: false }

  const result = await deps.validate({ collection, record: typed })
  if (result.valid) {
    const note = result.unpublished?.length
      ? { unpublishedSchemas: result.unpublished, schemaNote: 'Checked against a local schema file, because no published schema was found for these. Other apps cannot check this record.' }
      : {}
    return { record: typed, validated: true, keyType: result.keyType, ...note, ...(result.undeclared ? { undeclaredFields: result.undeclared } : {}) }
  }
  if (result.lookupFailed) {
    throw new AtagentError(
      'LexiconLookupFailed',
      `The Lexicon for ${collection} could not be looked up just now: ${result.error}`,
      'Nothing was sent. Try again in a moment. A local schema file cannot stand in for a published schema that could not be reached.',
    )
  }
  if (result.unresolved) {
    throw new AtagentError(
      'LexiconUnresolved',
      `Could not find the Lexicon for ${collection}: ${result.error}`,
      'Check the NSID. If the schema is real but not published, pass it with --schema <file>. Use --no-validate only when the person accepts an unchecked write.',
    )
  }
  const detail = result.errors?.length > 1 ? result.errors.join('; ') : result.error
  throw new AtagentError('InvalidRecord', `The record does not fit ${collection}: ${detail}`)
}

// A new record says when it was made. An agent that does not look at the
// clock makes a time up, so a time far from the clock is refused, with the
// time to use. Only "createdAt", by convention; its format is the schema's job.
const CLOCK_SLACK_MS = 10 * 60 * 1000

function span(ms) {
  const minutes = Math.round(ms / 60_000)
  if (minutes < 120) return `${minutes} minutes`
  const hours = Math.round(minutes / 60)
  return hours < 72 ? `${hours} hours` : `${Math.round(hours / 24)} days`
}

/**
 * Checks whether a record's `createdAt` timestamp is far from the current clock.
 * Returns `{ message, hint }` when off by more than the allowed slack, or `null`.
 *
 * @param {object} record Record object to inspect.
 * @param {boolean} [asDated] When truthy, allows historical/future timestamps.
 * @param {{ now?: () => Date }} [deps] Optional clock override.
 * @returns {{ message: string, hint: string }|null} Problem description or `null`.
 */
export function createdAtProblem(record, asDated, deps = {}) {
  if (asDated || typeof record?.createdAt !== 'string') return null
  const made = Date.parse(record.createdAt)
  if (Number.isNaN(made)) return null
  const now = deps.now?.() ?? new Date()
  const off = made - now.getTime()
  if (Math.abs(off) <= CLOCK_SLACK_MS) return null
  const clock = now.toISOString().replace(/\.\d{3}Z$/, 'Z')
  return {
    message: `createdAt is ${record.createdAt}, ${span(Math.abs(off))} ${off < 0 ? 'before' : 'after'} the clock (${clock}).`,
    hint: `Nothing was sent. For a record made now, set createdAt to ${clock} (in a shell: date -u +%Y-%m-%dT%H:%M:%SZ). If it really was made at that time, as in an import, pass --as-dated.`,
  }
}

/**
 * Throws `TimestampOff` if `record.createdAt` is too far from the current clock.
 *
 * @param {object} record Record object to check.
 * @param {boolean} [asDated] When truthy, skips the clock check.
 * @param {{ now?: () => Date }} [deps] Optional clock override.
 */
export function checkCreatedAt(record, asDated, deps) {
  const problem = createdAtProblem(record, asDated, deps)
  if (problem) throw new AtagentError('TimestampOff', problem.message, problem.hint)
}

/**
 * Formats optional schema notes (`unpublishedSchemas`, `undeclaredFields`) from
 * a `checkRecord` result for inclusion in a write response.
 *
 * @param {object} checked Result from `checkRecord`.
 * @returns {object} Extra response fields, if any.
 */
export const schemaNote = (checked) => ({
  ...(checked.unpublishedSchemas ? { unpublishedSchemas: checked.unpublishedSchemas, schemaNote: checked.schemaNote } : {}),
  ...(checked.undeclaredFields ? { undeclaredFields: checked.undeclaredFields, fieldNote: UNDECLARED_NOTE } : {}),
})

/**
 * Builds a `ChangedSince` error when the current record CID no longer matches
 * the expected version.
 *
 * @param {string} uri Record URI.
 * @param {string} expected Expected CID.
 * @param {string} now Current CID.
 * @param {string} [undoes] Log entry id if this write is an undo.
 * @returns {AtagentError}
 */
export const changedSince = (uri, expected, now, undoes) =>
  new AtagentError(
    'ChangedSince',
    undoes ? `${uri} has changed since that write (now ${now}).` : `${uri} is not at the version you gave (${expected}); it is now ${now}.`,
    'Nothing was sent. Look at the current record before deciding what to do.',
  )

const badKey = (message, hint) => new AtagentError('InvalidRecordKey', message, `Nothing was sent. ${hint}`)

/**
 * Chooses and validates the record key for a collection according to the
 * schema's declared key type (`literal:*`, `tid`, `nsid`, or `any`).
 *
 * @param {string} collection Collection NSID.
 * @param {string|undefined} given Caller-supplied record key, if any.
 * @param {string|undefined} keyType Key type declared by the Lexicon schema.
 * @returns {{ rkey: string, chosen: boolean }}
 */
export function recordKeyFor(collection, given, keyType) {
  const literal = keyType?.startsWith('literal:') ? keyType.slice('literal:'.length) : null
  const rkey = given ?? literal ?? newTid()
  if (!isRecordKey(rkey)) throw badKey(`Not a valid record key: "${rkey}"`, 'A key is letters, digits and . _ : ~ - only, up to 512, with no spaces or slashes.')
  if (literal !== null && rkey !== literal) throw badKey(`${collection} holds one record per account, at the key "${literal}".`, `Pass --rkey ${literal}, or leave --rkey out.`)
  if (keyType === 'tid' && !isTid(rkey)) throw badKey(`${collection} takes a time-based key (a TID), not "${rkey}".`, 'Leave --rkey out and one is made.')
  if (keyType === 'nsid' && !isNsid(rkey)) throw badKey(`${collection} takes a name like com.example.thing as its key, not "${rkey}".`, 'Pass such a name with --rkey.')
  return { rkey, chosen: given !== undefined || literal !== null }
}

/**
 * Returns `true` for 4xx XRPC responses (definite server refusals); other
 * failures leave the write outcome unknown and require read-back reconciliation.
 *
 * @param {unknown} err Thrown error.
 * @returns {boolean}
 */
export const isDefiniteRefusal = (err) => err instanceof XrpcError && err.status >= 400 && err.status < 500

/**
 * Converts a definite XRPC refusal into a `SpaceNotFound` or `WriteRefused`
 * `AtagentError`.
 *
 * @param {XrpcError} err Server error.
 * @param {string} what Human description of the attempted action.
 * @param {object} place Storage place adapter.
 * @returns {AtagentError}
 */
export function refused(err, what, place) {
  if (place.space && err.error === 'SpaceNotFound') {
    const { type, skey } = parseSpaceUri(place.space)
    return new AtagentError('SpaceNotFound', `There is no Space at ${place.space}.`, `Check the address: atagent space ls. To make it: atagent space create ${type} --key ${skey}`)
  }
  return new AtagentError('WriteRefused', `The server refused to ${what}: ${err.message}`, err.error ? `Server error: ${err.error}` : undefined)
}

/**
 * Records a completed or unknown write in the local journal without failing
 * the caller if logging itself throws.
 *
 * @param {object} deps Dependencies providing `log`.
 * @param {object} entry Journal entry payload.
 * @returns {Promise<{ logId: string|null, logError?: string }>}
 */
export async function logWrite(deps, entry) {
  try {
    const logged = await deps.log(entry)
    return { logId: logged.id }
  } catch (err) {
    return { logId: null, logError: err.message }
  }
}

/**
 * Formats an optional log-id suffix for `OutcomeUnknown` hints.
 *
 * @param {{ logId: string|null }} attempt Result from `logWrite`.
 * @returns {string}
 */
export const loggedAs = (attempt) => (attempt.logId ? ` (the attempt is log entry ${attempt.logId})` : '')
