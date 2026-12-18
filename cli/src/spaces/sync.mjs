// Cryptographically verified Space repository, operation-log, and single-record
// readers using each writer's KEM key and MAC signatures.

import { jsonToLex } from '@atproto/lex-json'
import {
  COMMIT_MAC_PROFILE,
  RECORD_MAC_PROFILE,
  RepoCommit,
  encapsulate,
  formatMacRequest,
  serializeRecord,
  verifyCommit,
  verifyRecord,
  verifyRepoStarFull,
} from '@atproto/space'
import { formatSpaceUri } from '../aturi.mjs'
import { readXrpcResponse, isRecordNotFound } from '../xrpc.mjs'
import { AtagentError } from '../errors.mjs'
import { MAX_PAGES, isXrpc, splitPath, toRecord } from './policy.mjs'

const repoGap = (where, author, why) =>
  new AtagentError('SpaceRepoGap', `The changes ${author} has made in ${where.space} could not be followed: ${why}.`, 'Read their records in full instead: atagent ls <space> --author <did>.')

/**
 * Fetch and fully verify one author's repository CAR in a Space.
 * Returns `null` when the author's server holds no records for the Space.
 *
 * @param {object} ctx - Open Space transport context (`where`, `ask`, `authorHost`, `unverified`).
 * @param {string} author - Author DID to fetch.
 * @returns {Promise<object | null>} Verified repo result (`{ commit, records }`) or `null`.
 */
export async function readVerifiedRepo(ctx, author) {
  const { where, ask, authorHost, unverified } = ctx
  const host = await authorHost(author)
  const nsid = 'com.atproto.space.getRepo'
  const enc = await encapsulate(host.kem)
  const res = await ask(host.pds, author, nsid, { space: where.space, repo: author }, { 'accept-signature': formatMacRequest(COMMIT_MAC_PROFILE, enc.keyShare) })
  if (!res.ok) {
    try {
      await readXrpcResponse(res, { nsid, host: host.pds })
    } catch (err) {
      if (isXrpc(err, 'RepoNotFound')) return null
      throw err
    }
  }
  try {
    return await verifyRepoStarFull(res.body, { ...enc, headers: res.headers, space: where.space, repo: author })
  } catch (err) {
    throw unverified(author, host, err)
  }
}

/**
 * Fetch and verify all record changes an author has made since a saved head.
 * Verifies each page's commit MAC, every inline value's CID, and the resulting
 * repository state against the latest commit; throws `SpaceRepoGap` if the log
 * cannot be reconciled from the given head.
 *
 * @param {object} ctx - Open Space transport context (`where`, `ask`, `authorHost`, `unverified`).
 * @param {string} author - Author DID to sync.
 * @param {{ rev: string | null, cids: Record<string, string> }} head - Previously verified head.
 * @param {(author: string, collection: string, rkey: string) => Promise<{ cid: string, value: unknown }>} readRecord
 *   Fallback reader for records whose value was omitted from the op log.
 * @returns {Promise<{ head: { rev: string | null, cids: Record<string, string> }, changes: object[] }>}
 */
export async function readChangesSince(ctx, author, head, readRecord) {
  const { where, ask, authorHost, unverified } = ctx
  const host = await authorHost(author)
  const nsid = 'com.atproto.space.listRepoOps'
  const state = RepoCommit.fromRecords(Object.entries(head.cids).map(([path, cid]) => ({ ...splitPath(path), cid })))
  const changes = new Map()
  let cursor
  let commit
  let rev = head.rev ?? ''
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) throw repoGap(where, author, `the list of changes did not end after ${MAX_PAGES} pages`)
    const enc = await encapsulate(host.kem)
    const params = { space: where.space, repo: author, ...(head.rev ? { since: head.rev } : {}), limit: 1000, ...(cursor ? { cursor } : {}) }
    const res = await ask(host.pds, author, nsid, params, { 'accept-signature': formatMacRequest(COMMIT_MAC_PROFILE, enc.keyShare) })
    let body
    try {
      body = await readXrpcResponse(res, { nsid, host: host.pds })
    } catch (err) {
      // Its server holds nothing for the Space any more: every record went.
      if (isXrpc(err, 'RepoNotFound')) {
        const gone = Object.keys(head.cids).map((path) => ({ ...splitPath(path), cid: null, prev: head.cids[path], rev: null }))
        return { head: { rev: null, cids: {} }, changes: gone }
      }
      if (isXrpc(err, 'InvalidCursor')) throw repoGap(where, author, 'its server no longer has the changes from there')
      throw err
    }
    try {
      commit = jsonToLex(body.commit)
      verifyCommit(commit, { ...enc, headers: res.headers, space: where.space, repo: author })
    } catch (err) {
      throw unverified(author, host, err)
    }
    for (const op of body.ops ?? []) {
      if ((head.rev && op.rev <= head.rev) || op.rev < rev) throw repoGap(where, author, 'its changes came out of order')
      rev = op.rev
      const path = `${op.collection}/${op.rkey}`
      const before = changes.get(path)
      const known = before ? before.cid : (head.cids[path] ?? null)
      if ((op.prev ?? null) !== known) throw repoGap(where, author, `${path} was not where its changes start`)
      if (op.cid && op.value !== undefined) {
        const { cid } = await serializeRecord(op.collection, op.rkey, jsonToLex(op.value))
        if (String(cid) !== op.cid) throw unverified(author, host, new Error(`${path} does not match its CID`))
      }
      state.applyOp({ collection: op.collection, rkey: op.rkey, cid: op.cid ?? null, prev: op.prev ?? null })
      changes.set(path, { collection: op.collection, rkey: op.rkey, cid: op.cid ?? null, prev: before ? before.prev : (op.prev ?? null), rev: op.rev, value: op.cid ? op.value : undefined })
    }
    cursor = body.cursor
    if (!cursor) break
  }
  if (!state.matches(commit)) throw repoGap(where, author, 'its changes do not lead to its current records')

  // A value comes only with the last change to a record; read any that
  // did not come, checked on its own.
  for (const change of changes.values()) {
    if (!change.cid || change.value !== undefined) continue
    const found = await readRecord(author, change.collection, change.rkey)
    if (found.cid !== change.cid) throw repoGap(where, author, `${change.collection}/${change.rkey} changed again while it was read`)
    change.value = found.value
  }
  const cids = { ...head.cids }
  for (const [path, change] of changes) {
    if (change.cid) cids[path] = change.cid
    else delete cids[path]
  }
  // A record made and deleted again since the head did not change.
  const changed = [...changes.values()].filter((c) => c.cid || c.prev)
  return { head: { rev: commit.rev, cids }, changes: changed }
}

/**
 * Fetch and cryptographically verify a single record from an author's server.
 *
 * @param {object} ctx - Open Space transport context (`where`, `ask`, `authorHost`, `unverified`).
 * @param {string} author - Record author DID.
 * @param {string} collection - Collection NSID.
 * @param {string} rkey - Record key.
 * @returns {Promise<object>} Verified Space record with `verified: true`.
 */
export async function readVerifiedRecord(ctx, author, collection, rkey) {
  const { where, ask, authorHost, unverified } = ctx
  const host = await authorHost(author)
  const nsid = 'com.atproto.space.getRecord'
  const uri = formatSpaceUri({ ...where, author, collection, rkey })
  const enc = await encapsulate(host.kem)
  const res = await ask(host.pds, author, nsid, { space: where.space, repo: author, collection, rkey }, { 'accept-signature': formatMacRequest(RECORD_MAC_PROFILE, enc.keyShare) })
  let body
  try {
    body = await readXrpcResponse(res, { nsid, host: host.pds })
  } catch (err) {
    if (isRecordNotFound(err) || isXrpc(err, 'RepoNotFound')) throw new AtagentError('RecordNotFound', `There is no record at ${uri}.`)
    throw err
  }
  try {
    await verifyRecord({ uri: body.uri, cid: body.cid, value: jsonToLex(body.value) }, { ...enc, headers: res.headers, uri })
  } catch (err) {
    throw unverified(author, host, err)
  }
  return { ...toRecord(where, author, { collection, rkey, cid: body.cid, value: body.value }), verified: true }
}
