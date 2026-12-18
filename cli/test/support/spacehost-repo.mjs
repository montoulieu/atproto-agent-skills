// Space test-host cryptographic, credential, MAC, and repo archive helpers.
// Wraps @atproto/crypto, @atproto/lex-json, and @atproto/space so test worlds
// verify Space credentials and serve real signed STAR archives and records.

import { P256Keypair, Secp256k1Keypair } from '@atproto/crypto'
import { jsonToLex } from '@atproto/lex-json'
import {
  COMMIT_MAC_PROFILE,
  RECORD_MAC_PROFILE,
  RepoCommit,
  createCommitMacHeaders,
  createRecordMacHeaders,
  createSpaceCredential,
  decapsulate,
  parseMacRequest,
  serializeRecord,
  verifyCredentialSig,
  verifySpaceToken,
  writeRepoStar,
} from '@atproto/space'

/**
 * Builds a JSON HTTP Response for the mock Space server.
 * @param {unknown} body - JSON-serializable response payload.
 * @param {number} [status=200] - HTTP status code.
 * @param {Record<string, string>} [headers={}] - Additional response headers.
 * @returns {Response}
 */
export const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers })

/**
 * Builds an XRPC JSON error Response for the mock Space server.
 * @param {string} error - XRPC error code.
 * @param {string} [message=error] - Human-readable error message.
 * @param {number} [status=400] - HTTP status code.
 * @returns {Response}
 */
export const fail = (error, message = error, status = 400) => json({ error, message }, status)

/**
 * Generates fresh signing (Secp256k1) and KEM (P256) keypairs for a mock account.
 * @returns {Promise<{ signing: Secp256k1Keypair, kem: P256Keypair }>}
 */
export async function createAccountKeys() {
  return { signing: await Secp256k1Keypair.create(), kem: await P256Keypair.create() }
}

/**
 * Issues a signed Space credential JWT for an authorized sync request.
 * @param {object} world - Mock Space world state.
 * @param {string} owner - DID of the Space authority issuing the credential.
 * @param {string} space - Target Space address (`at:space/...`).
 * @param {string} keyId - Client credential key identifier.
 * @returns {Promise<string>}
 */
export async function issueSpaceCredential(world, owner, space, keyId) {
  return createSpaceCredential({ iss: owner, sub: space, keyId, keypair: world.accounts.get(owner).signing })
}

/**
 * Serializes a Space repo's records in sorted order and computes its RepoCommit.
 * @param {object} world - Mock Space world state.
 * @param {string} space - Space address.
 * @param {string} did - Writer account DID.
 * @returns {Promise<{ serialized: Array<object>, commit: object } | null>}
 */
export async function buildRepoState(world, space, did) {
  const records = world.repos.get(`${space}|${did}`)
  if (!records) return null
  const serialized = []
  for (const path of [...records.keys()].sort()) {
    const [collection, rkey] = path.split('/')
    serialized.push(await serializeRecord(collection, rkey, jsonToLex(records.get(path))))
  }
  const commit = RepoCommit.fromRecords(serialized).toCommit({ space, repo: did, rev: '3kaaaaaaaaa2a' })
  return { serialized, commit }
}

/**
 * Verifies a request's Space credential JWT, bound request signature, and audience.
 * Returns an error Response if rejected, or `null` when valid.
 * @param {object} world - Mock Space world state.
 * @param {Record<string, string>} headers - Lowercased HTTP request headers.
 * @param {string} space - Expected Space address (`sub`).
 * @param {string} audience - Expected `atproto-space-audience` DID.
 * @returns {Promise<Response | null>}
 */
export async function verifySpaceCredential(world, headers, space, audience) {
  const scheme = 'atproto-space-credential '
  const authorization = headers.authorization ?? ''
  if (!authorization.toLowerCase().startsWith(scheme)) return fail('AuthMissing', 'no credential', 401)
  const jwt = authorization.slice(scheme.length)
  try {
    const { payload } = await verifySpaceToken('credential', jwt, {
      sub: space,
      getSigningKey: (iss) => world.accounts.get(iss).signing.did(),
    })
    await verifyCredentialSig(headers, payload.cnf.kid)
  } catch (err) {
    return fail('InvalidCredential', err.message, 401)
  }
  if (headers['atproto-space-audience'] !== audience) return fail('BadSpaceAudience', 'audience mismatch', 401)
  return null
}

/**
 * Parses an `accept-signature` MAC request header and decapsulates the KEM shared secret.
 * @param {object} world - Mock Space world state.
 * @param {Record<string, string>} headers - Lowercased HTTP request headers.
 * @param {string} profile - Expected Space MAC profile constant.
 * @param {string} did - Target host account DID whose KEM keypair decapsulates the share.
 * @returns {object | null}
 */
export function parseSpaceMac(world, headers, profile, did) {
  const request = parseMacRequest(headers['accept-signature'], profile)
  if (!request) return null
  const kem = world.accounts.get(did).kem
  return { ...request, sharedSecret: decapsulate(kem, request.keyShare) }
}

/**
 * Handles `com.atproto.space.getRepo`, returning a MAC-signed STAR archive response.
 * @param {object} world - Mock Space world state.
 * @param {Record<string, string>} headers - Lowercased HTTP request headers.
 * @param {{ space: string, repo: string }} q - Query parameters.
 * @returns {Promise<Response>}
 */
export async function serveSpaceRepo(world, headers, q) {
  const refused = await verifySpaceCredential(world, headers, q.space, q.repo)
  if (refused) return refused
  const request = parseSpaceMac(world, headers, COMMIT_MAC_PROFILE, q.repo)
  if (!request) return fail('InvalidSpaceMac', 'A MAC must be requested')
  if (world.failRepo === q.repo) return fail('InternalServerError', 'Internal Server Error', 500)
  const state = await buildRepoState(world, q.space, q.repo)
  if (!state) return fail('RepoNotFound', `Could not find repo for space: ${q.space}`)
  // A lying host: it serves a record that is not in the commit it vouches for.
  const served = world.tamper.has(q.repo)
    ? [...state.serialized.slice(1), await serializeRecord('zz.forged.item', 'zzz', jsonToLex({ $type: 'zz.forged.item', text: 'forged' }))]
    : state.serialized
  const chunks = []
  for await (const chunk of writeRepoStar(state.commit, served)) chunks.push(chunk)
  return new Response(Buffer.concat(chunks), {
    headers: { 'content-type': 'application/vnd.dasl.star', ...createCommitMacHeaders(state.commit, request).headers },
  })
}

/**
 * Handles `com.atproto.space.getRecord`, returning a MAC-signed record JSON response.
 * @param {object} world - Mock Space world state.
 * @param {Record<string, string>} headers - Lowercased HTTP request headers.
 * @param {{ space: string, repo: string, collection: string, rkey: string }} q - Query parameters.
 * @returns {Promise<Response>}
 */
export async function serveSpaceRecord(world, headers, q) {
  const refused = await verifySpaceCredential(world, headers, q.space, q.repo)
  if (refused) return refused
  const request = parseSpaceMac(world, headers, RECORD_MAC_PROFILE, q.repo)
  if (!request) return fail('InvalidSpaceMac', 'A MAC must be requested')
  const value = world.repos.get(`${q.space}|${q.repo}`)?.get(`${q.collection}/${q.rkey}`)
  if (!value) return fail('RecordNotFound', 'Could not locate record')
  const { cid } = await serializeRecord(q.collection, q.rkey, jsonToLex(value))
  const uri = `${q.space}/${q.repo}/${q.collection}/${q.rkey}`
  const shown = world.tamper.has(q.repo) ? { ...value, text: 'forged' } : value
  return json({ uri, cid: cid.toString(), value: shown }, 200, createRecordMacHeaders(uri, cid, request).headers)
}
