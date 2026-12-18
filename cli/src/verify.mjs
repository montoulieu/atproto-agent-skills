// Cryptographic verification for AT Protocol repositories, MST record proofs,
// and moderation labels, using the signing keys published in DID documents.

import { verifySignature, formatDidKey, multibaseToBytes } from '@atproto/crypto'
import { readCar, decodeCbor, encodeCbor, cborToJson, CODECS, CarError } from './car.mjs'
import { xrpcUrl, getRecord, XrpcError, readXrpcResponse } from './xrpc.mjs'
import { AtagentError } from './errors.mjs'

const utf8 = new TextDecoder()

// Extract a did:key signing key from a DID document's verificationMethod list
// (e.g. '#atproto' for repository commits, '#atproto_label' for labelers).
export function signingKeyOf(doc, fragment = '#atproto') {
  const full = doc?.id ? `${doc.id}${fragment}` : fragment
  const vm = (doc?.verificationMethod ?? []).find((m) => m && (m.id === fragment || m.id === full))
  if (!vm || typeof vm.publicKeyMultibase !== 'string') return null
  if (vm.type === 'Multikey' && vm.publicKeyMultibase.startsWith('z')) {
    return `did:key:${vm.publicKeyMultibase}`
  }
  if (vm.type === 'EcdsaSecp256k1VerificationKey2019') {
    try {
      return formatDidKey('secp256k1', multibaseToBytes(vm.publicKeyMultibase))
    } catch {
      return null
    }
  }
  if (vm.type === 'EcdsaSecp256r1VerificationKey2019') {
    try {
      return formatDidKey('p256', multibaseToBytes(vm.publicKeyMultibase))
    } catch {
      return null
    }
  }
  return null
}

// Verify an ATProto v3 repository commit signature against its account's did:key.
export async function verifyCommit(commit, signingKey) {
  if (!signingKey || !commit || typeof commit !== 'object') return false
  if (!(commit.sig instanceof Uint8Array) || commit.sig.length === 0) return false
  const { sig, ...unsigned } = commit
  try {
    const bytes = encodeCbor(unsigned)
    return await verifySignature(signingKey, bytes, sig, { allowMalleableSig: true })
  } catch {
    return false
  }
}

// Verify a repository CAR archive: every block CID, root commit ownership, and
// (when signingKey is given) the commit signature.
export async function verifyRepoCar(carBytes, { did, signingKey } = {}) {
  const { roots, blocks, bad } = readCar(carBytes)
  if (bad.length) throw new CarError(`${bad.length} block(s) do not match their CID`)
  const root = roots[0]
  const commitBlock = root ? blocks.get(root) : undefined
  if (!commitBlock || commitBlock.codec !== CODECS.DAG_CBOR) throw new CarError('the root commit is not in the CAR')
  const commit = decodeCbor(commitBlock.data)
  if (typeof commit?.did !== 'string' || !commit.data?.$link) throw new CarError('the root block is not a repository commit')
  if (did && commit.did !== did) throw new CarError(`commit DID ${commit.did} does not match ${did}`)
  let signatureVerified = false
  if (signingKey) {
    signatureVerified = await verifyCommit(commit, signingKey)
    if (!signatureVerified) throw new CarError('the repository commit signature did not verify')
  }
  return { root, commit, blocks, rev: typeof commit.rev === 'string' ? commit.rev : null, signatureVerified }
}

// Walk an MST from rootLink looking for exact key `collection/rkey`.
// Returns the record CID string if found, or null if proven absent.
function walkMst(blocks, rootLink, targetKey) {
  let link = rootLink
  const seen = new Set()
  for (let depth = 0; link && depth < 64; depth++) {
    if (seen.has(link)) throw new CarError('cycle in MST proof')
    seen.add(link)
    const block = blocks.get(link)
    if (!block || block.codec !== CODECS.DAG_CBOR) throw new CarError(`missing MST node in proof: ${link}`)
    const node = decodeCbor(block.data)
    if (!Array.isArray(node?.e)) throw new CarError('malformed MST node')

    let prev = ''
    let nextLink = node.l?.$link ?? null
    let descended = false
    for (const entry of node.e) {
      if (typeof entry?.p !== 'number' || entry.p < 0 || entry.p > prev.length || !(entry.k instanceof Uint8Array)) {
        throw new CarError('malformed MST entry')
      }
      const key = prev.slice(0, entry.p) + utf8.decode(entry.k)
      if (prev && key <= prev) throw new CarError('MST keys are out of order')
      prev = key

      if (targetKey === key) {
        if (typeof entry.v?.$link !== 'string') throw new CarError('MST entry missing record CID')
        return entry.v.$link
      }
      if (targetKey < key) {
        link = nextLink
        descended = true
        break
      }
      nextLink = entry.t?.$link ?? null
    }
    if (!descended) link = nextLink
  }
  return null
}

// Verify a com.atproto.sync.getRecord CAR proof for one public record.
export async function verifyRecordProof(carBytes, { did, collection, rkey, signingKey }) {
  if (!signingKey) {
    throw new AtagentError('RecordUnverified', `Cannot verify ${did}: no #atproto signing key in its DID document.`)
  }
  let verified
  try {
    verified = await verifyRepoCar(carBytes, { did, signingKey })
  } catch (err) {
    throw new AtagentError(
      'RecordUnverified',
      `The signed proof for at://${did}/${collection}/${rkey} failed verification: ${err.message}`,
      'Do not trust this response. Try again later; if it keeps failing, the server may be serving tampered data.',
    )
  }
  let recordCid
  try {
    recordCid = walkMst(verified.blocks, verified.commit.data.$link, `${collection}/${rkey}`)
  } catch (err) {
    throw new AtagentError(
      'RecordUnverified',
      `The MST proof for at://${did}/${collection}/${rkey} is invalid: ${err.message}`,
      'Do not trust this response. Try again later.',
    )
  }
  if (!recordCid) return { found: false, verified: true, rev: verified.rev }

  const block = verified.blocks.get(recordCid)
  if (!block || block.codec !== CODECS.DAG_CBOR) {
    throw new AtagentError(
      'RecordUnverified',
      `The signed proof for at://${did}/${collection}/${rkey} omitted the record block ${recordCid}.`,
      'Do not trust this response. Try again later.',
    )
  }
  let value
  try {
    value = cborToJson(decodeCbor(block.data))
  } catch (err) {
    throw new AtagentError('RecordUnverified', `The record block in the proof could not be decoded: ${err.message}`)
  }
  return { found: true, verified: true, uri: `at://${did}/${collection}/${rkey}`, cid: recordCid, value, rev: verified.rev }
}

// Fetch a public record, verifying its MST proof and commit signature via
// com.atproto.sync.getRecord. A proof that is present but fails throws
// RecordUnverified and never falls back. When no proof can be had (no signing
// key, or the server will not give one) the unsigned answer from
// com.atproto.repo.getRecord comes back marked verified: false with an
// unverifiedReason, so a caller can never mistake it for a checked one.
export async function fetchVerifiedRecord({ pds, did, collection, rkey, signingKey, noKeyReason }, net) {
  let reason
  if (!signingKey) {
    reason = noKeyReason ?? 'the account publishes no #atproto signing key in its DID document'
  } else {
    const nsid = 'com.atproto.sync.getRecord'
    const url = xrpcUrl(pds, nsid, { did, collection, rkey })
    let res = null
    try {
      res = await net.fetch(url)
    } catch (err) {
      reason = `its server could not be asked for a signed proof (${err.message})`
    }
    if (res) {
      if (res.ok) {
        const bytes = new Uint8Array(await res.arrayBuffer())
        const proof = await verifyRecordProof(bytes, { did, collection, rkey, signingKey })
        if (!proof.found) {
          throw new XrpcError(400, 'RecordNotFound', `Record not found in signed repository proof: at://${did}/${collection}/${rkey}`)
        }
        return { uri: proof.uri, cid: proof.cid, value: proof.value, verified: true }
      }
      // If the server explicitly answered RecordNotFound / RepoNotFound, surface it.
      const body = await res.clone().json().catch(() => null)
      if ((res.status === 400 || res.status === 404) && body && ['RecordNotFound', 'RepoNotFound'].includes(body.error)) {
        await readXrpcResponse(res, { nsid, host: pds })
      }
      const code = typeof body?.error === 'string' ? ` ${body.error.slice(0, 64)}` : ''
      reason = `its server gave no signed proof (HTTP ${res.status}${code})`
    }
  }
  const record = await getRecord({ pds, repo: did, collection, rkey }, net)
  return { ...record, verified: false, unverifiedReason: reason }
}

function labelSigBytes(sig) {
  if (sig instanceof Uint8Array) return sig
  if (sig && typeof sig === 'object' && typeof sig.$bytes === 'string') return Uint8Array.from(Buffer.from(sig.$bytes, 'base64'))
  if (typeof sig === 'string' && sig.length > 0) return Uint8Array.from(Buffer.from(sig, 'base64'))
  return null
}

// Verify a moderation label's DAG-CBOR signature against its labeler's #atproto_label key.
// Returns 'valid', 'invalid', or 'unsigned' (when the label carries no sig field).
export async function verifyLabelSignature(label, signingKey) {
  const sig = labelSigBytes(label?.sig)
  if (!sig || !signingKey) return 'unsigned'
  const unsigned = {
    ver: label.ver ?? 1,
    src: label.src,
    uri: label.uri,
    ...(label.cid !== undefined ? { cid: label.cid } : {}),
    val: label.val,
    ...(label.neg !== undefined ? { neg: label.neg } : {}),
    cts: label.cts,
    ...(label.exp !== undefined ? { exp: label.exp } : {}),
  }
  try {
    const bytes = encodeCbor(unsigned)
    return (await verifySignature(signingKey, bytes, sig, { allowMalleableSig: true })) ? 'valid' : 'invalid'
  } catch {
    return 'invalid'
  }
}
