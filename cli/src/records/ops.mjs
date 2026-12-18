// Core guarded record write operations (`createRecord`, `updateRecord`,
// `deleteRecord`) and journal-backed reversal (`undoEntry`).

import { parseAtUri, parseSpaceUri, isSpaceUri } from '../aturi.mjs'
import { undoPlan, UNDO_WINDOW_MS } from '../journal.mjs'
import { AtagentError } from '../errors.mjs'
import { publicPlace, spacePlace, locate, readCurrent, openForeign, seenByOthers } from './places.mjs'
import { sameJson, checkRecord, checkCreatedAt, schemaNote, recordKeyFor, changedSince, isDefiniteRefusal, refused, logWrite, loggedAs } from './checks.mjs'

/**
 * Creates a record in the public repository or a Space after enforcing
 * visibility acknowledgement, scope, schema, timestamp, key, and read-back
 * reconciliation gates.
 *
 * @param {object} input Create options (`collection`, `record`, `rkey?`, `space?`, `ackPublic?`, `skipValidation?`, `asDated?`, `dryRun?`, `undoes?`).
 * @param {object} deps Runtime dependencies (`session`, `validate`, `log`, optional Space helpers).
 * @returns {Promise<object>} Write result, idempotent hit, or dry-run preview.
 */
export async function createRecord({ collection, rkey: givenKey, record, space, ackPublic, skipValidation, asDated, dryRun, undoes }, deps) {
  const { session } = deps
  const place = space ? spacePlace(session, space, deps) : publicPlace(session)
  place.requireAck(ackPublic, `Creating a ${collection} record`)
  await place.requireScope(collection, 'create')
  await place.checkOpen?.(ackPublic)
  const checked = await checkRecord({ collection, record, skipValidation }, deps)
  // Putting a deleted record back keeps the time it had.
  if (!undoes) checkCreatedAt(checked.record, asDated, deps)
  const as = session.did
  const { rkey: madeKey, chosen: rkey } = recordKeyFor(collection, givenKey, checked.keyType)
  const target = { collection, rkey: madeKey }
  const uri = place.uri(target)
  const where = place.space ? { space: place.space, ...(place.whoCanRead ? { whoCanRead: place.whoCanRead } : {}) } : {}

  // A caller-chosen key may already be taken: saving the same thing twice is
  // not an error, and overwriting something else is not a create.
  if (rkey) {
    const existing = await readCurrent(place, target)
    if (existing) {
      if (sameJson(existing.value, checked.record)) {
        return { uri, cid: existing.cid, as, ...where, alreadyPresent: true, verified: true }
      }
      throw new AtagentError('RecordExists', `A different record already exists at ${uri}.`, 'Use "atagent put" to change it.')
    }
  }

  const request = place.request(target, { record: checked.record })
  if (dryRun) return { dryRun: true, as, request, validated: checked.validated, ...schemaNote(checked) }

  const opened = await openForeign(place, deps)

  let written
  let reconciled = false
  try {
    written = await place.create(target, checked.record)
  } catch (err) {
    if (isDefiniteRefusal(err)) throw refused(err, 'create the record', place)
    const found = await readCurrent(place, target).catch(() => undefined)
    if (found === undefined) {
      const attempt = await logWrite(deps, { op: 'create', as, uri, cid: null, prev: null, outcome: 'unknown', ...(undoes ? { undoes } : {}) })
      throw new AtagentError(
        'OutcomeUnknown',
        `The connection failed and the record could not be checked: ${err.message}`,
        `It may or may not have been written${loggedAs(attempt)}. Before retrying, look for it: atagent get ${uri}`,
      )
    }
    if (found === null) {
      throw new AtagentError('WriteNotApplied', `The connection failed before the record was written: ${err.message}`, 'Nothing was written. It is safe to try again.')
    }
    written = { uri: found.uri, cid: found.cid }
    reconciled = true
  }

  const readback = await readCurrent(place, target).catch(() => null)
  const verified = readback?.cid === written.cid
  const log = await logWrite(deps, { op: 'create', as, uri, cid: written.cid, prev: null, ...(undoes ? { undoes } : {}) })
  const seen = await seenByOthers(place, opened, deps)
  return { uri, cid: written.cid, as, ...where, verified, validated: checked.validated, ...schemaNote(checked), ...(reconciled ? { reconciled } : {}), ...seen, ...log }
}

/**
 * Replaces an existing record at `uri`, checking ownership, acknowledgement,
 * scope, schema, optional `expectCid`, read-back verification, and logging.
 *
 * @param {object} input Update options (`uri`, `record`, `ackPublic?`, `skipValidation?`, `dryRun?`, `expectCid?`, `undoes?`).
 * @param {object} deps Runtime dependencies (`session`, `validate`, `log`, optional Space helpers).
 * @returns {Promise<object>} Write result or dry-run preview.
 */
export async function updateRecord({ uri, record, ackPublic, skipValidation, dryRun, expectCid, undoes }, deps) {
  const { session } = deps
  const { place, target } = locate(uri, deps)
  place.requireAck(ackPublic, `Changing ${uri}`)
  await place.requireScope(target.collection, 'update')
  await place.checkOpen?.(ackPublic)
  const checked = await checkRecord({ collection: target.collection, record, skipValidation }, deps)
  const where = place.space ? { space: place.space, ...(place.whoCanRead ? { whoCanRead: place.whoCanRead } : {}) } : {}

  const current = await readCurrent(place, target)
  if (!current) throw new AtagentError('RecordNotFound', `There is no record at ${uri}.`, 'Use "atagent create" to make one.')
  if (expectCid && current.cid !== expectCid) {
    throw changedSince(uri, expectCid, current.cid, undoes)
  }

  const request = place.request(target, { record: checked.record, ...(place.space ? {} : { swapRecord: current.cid }) })
  if (dryRun) return { dryRun: true, as: session.did, request, replaces: current.value }

  const opened = await openForeign(place, deps)

  let written
  try {
    written = await place.put(target, checked.record, current.cid)
  } catch (err) {
    if (isDefiniteRefusal(err)) throw refused(err, 'change the record', place)
    const found = await readCurrent(place, target).catch(() => undefined)
    if (!found || !sameJson(found.value, checked.record)) {
      // Read back and still the old value: it did not happen. Otherwise nobody knows.
      if (found && found.cid === current.cid) throw new AtagentError('WriteNotApplied', `The connection failed before ${uri} was changed: ${err.message}`, 'Nothing changed. It is safe to try again.')
      const attempt = await logWrite(deps, { op: 'update', as: session.did, uri, cid: null, prev: { cid: current.cid, value: current.value }, outcome: 'unknown', ...(undoes ? { undoes } : {}) })
      throw new AtagentError('OutcomeUnknown', `The connection failed while changing ${uri}: ${err.message}`, `It may or may not have changed${loggedAs(attempt)}. Look at it before retrying: atagent get ${uri}`)
    }
    written = { uri, cid: found.cid }
  }

  const readback = await readCurrent(place, target).catch(() => null)
  const verified = readback?.cid === written.cid
  const log = await logWrite(deps, {
    op: 'update',
    as: session.did,
    uri,
    cid: written.cid,
    prev: { cid: current.cid, value: current.value },
    ...(undoes ? { undoes } : {}),
  })
  const seen = await seenByOthers(place, opened, deps)
  return { uri, cid: written.cid, as: session.did, ...where, verified, validated: checked.validated, ...schemaNote(checked), ...seen, ...log }
}

/**
 * Deletes an existing record at `uri`, enforcing ownership, acknowledgement,
 * scope, optional `expectCid`, read-back verification, and journal logging.
 *
 * @param {object} input Delete options (`uri`, `ackPublic?`, `dryRun?`, `expectCid?`, `undoes?`).
 * @param {object} deps Runtime dependencies (`session`, `log`, optional Space helpers).
 * @returns {Promise<object>} Delete result or dry-run preview.
 */
export async function deleteRecord({ uri, ackPublic, dryRun, expectCid, undoes }, deps) {
  const { session } = deps
  const { place, target } = locate(uri, deps)
  place.requireAck(ackPublic, `Deleting ${uri}`)
  await place.requireScope(target.collection, 'delete')
  const where = place.space ? { space: place.space } : {}

  const current = await readCurrent(place, target)
  if (!current) throw new AtagentError('RecordNotFound', `There is no record at ${uri}.`)
  if (expectCid && current.cid !== expectCid) {
    throw changedSince(uri, expectCid, current.cid, undoes)
  }

  const request = place.request(target, place.space ? {} : { swapRecord: current.cid })
  if (dryRun) return { dryRun: true, as: session.did, request, removes: current.value }

  try {
    await place.del(target, current.cid)
  } catch (err) {
    if (isDefiniteRefusal(err)) throw refused(err, 'delete the record', place)
    const found = await readCurrent(place, target).catch(() => undefined)
    if (found !== null) {
      if (found && found.cid === current.cid) throw new AtagentError('WriteNotApplied', `The connection failed before ${uri} was deleted: ${err.message}`, 'Nothing changed. It is safe to try again.')
      const attempt = await logWrite(deps, { op: 'delete', as: session.did, uri, cid: null, prev: { cid: current.cid, value: current.value }, outcome: 'unknown', ...(undoes ? { undoes } : {}) })
      throw new AtagentError('OutcomeUnknown', `The connection failed while deleting ${uri}: ${err.message}`, `It may or may not be gone${loggedAs(attempt)}. Look at it before retrying: atagent get ${uri}`)
    }
  }

  const verified = (await readCurrent(place, target).catch(() => undefined)) === null
  const log = await logWrite(deps, {
    op: 'delete',
    as: session.did,
    uri,
    cid: null,
    prev: { cid: current.cid, value: current.value },
    ...(undoes ? { undoes } : {}),
  })
  return { uri, as: session.did, ...where, deleted: true, verified, ...log }
}

function undoExpired(entry) {
  const why =
    entry.prev.dropped === 'forgotten'
      ? 'it was dropped from the log at the person\'s request (atagent log forget)'
      : `the log keeps old values for ${UNDO_WINDOW_MS / 86_400_000} days, and this write is older`
  const inSpace = isSpaceUri(entry.uri)
  const { collection, rkey, space } = inSpace ? parseSpaceUri(entry.uri) : parseAtUri(entry.uri)
  const hint =
    entry.op === 'update'
      ? `Nothing was sent. Look at the record as it is now: atagent get ${entry.uri}. If the person has the old version (a copy, or the app it came from), write it back with "atagent put".`
      : `Nothing was sent. The record stays deleted. If the person has a copy of it, make it again: atagent create ${collection} <file> ${inSpace ? `--space ${space}` : '--public'} --rkey ${rkey}`
  return new AtagentError('UndoExpired', `Log entry ${entry.id} cannot be undone: the value ${entry.uri} had before it is gone, because ${why}.`, hint)
}

/**
 * Reverses a single logged write. Refuses if the record is no longer at the
 * version that write left it at, or if its prior value is no longer retained.
 *
 * @param {object} input Undo options (`entry`, `ackPublic?`, `dryRun?`).
 * @param {object} deps Runtime dependencies (`session`, `validate`, `log`, optional Space helpers).
 * @returns {Promise<object>} Reversal result or dry-run preview.
 */
export async function undoEntry({ entry, ackPublic, dryRun }, deps) {
  if (entry.as !== deps.session.did) {
    throw new AtagentError('NotYourRepo', `That record belongs to ${entry.as}, and you are signed in as ${deps.session.did}.`)
  }
  if (entry.outcome === 'unknown') {
    throw new AtagentError('OutcomeUnknown', `Nobody knows whether that write happened: the connection failed and the record could not be checked.`, `Look at the record and decide from what is there: atagent get ${entry.uri}`)
  }
  // Without the version that was written there is no telling whether the
  // record has been changed since, so nothing is reversed blind.
  if ((entry.op === 'create' || entry.op === 'update') && !entry.cid) {
    throw new AtagentError('CannotUndo', `The log entry ${entry.id} does not say which version was written, so a later change could not be told apart from it.`, `Look at the record and change it by hand if the person wants: atagent get ${entry.uri}`)
  }
  // Putting the old value back needs the old value, and the log keeps it
  // only for a while.
  if ((entry.op === 'update' || entry.op === 'delete') && entry.prev && entry.prev.value == null) throw undoExpired(entry)
  const plan = undoPlan(entry)
  const common = { ackPublic, dryRun, undoes: entry.id, skipValidation: true }
  let result
  if (plan.op === 'delete') {
    result = await deleteRecord({ uri: plan.uri, expectCid: plan.expectCid, ...common }, deps)
  } else if (plan.op === 'update') {
    result = await updateRecord({ uri: plan.uri, record: plan.record, expectCid: plan.expectCid, ...common }, deps)
  } else if (isSpaceUri(plan.uri)) {
    const { space, collection, rkey } = parseSpaceUri(plan.uri)
    result = await createRecord({ collection, rkey, record: plan.record, space, ...common }, deps)
  } else {
    const { collection, rkey } = parseAtUri(plan.uri)
    result = await createRecord({ collection, rkey, record: plan.record, ...common }, deps)
  }
  const restoreNote = !dryRun && plan.op !== 'delete' ? { validationNote: 'Skipped: restoring the previous value from the log.' } : {}
  return dryRun ? { wouldUndo: entry.id, ...result } : { undid: entry.id, ...result, ...restoreNote }
}
