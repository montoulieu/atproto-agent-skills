// Who is this? Handles, DIDs, DID documents, and the agent-to-principal
// binding defined at ident.link.
//
// Every function takes `net`: { fetch, resolveTxt, plcUrl }. Nothing here
// needs a signed-in account.

import { isDid, isHandle } from './syntax.mjs'
import { isRecordNotFound, xrpcQuery, XrpcError } from './xrpc.mjs'
import { signingKeyOf, fetchVerifiedRecord } from './verify.mjs'
import { AtagentError } from './errors.mjs'

const AGENT_OF = 'https://ident.link/agent-of/'
const ENDORSEMENT = 'link.ident.endorsement'

function isMissingName(err) {
  return ['ENOTFOUND', 'ENODATA', 'ESERVFAIL', 'ENXDOMAIN'].includes(err?.code)
}

/** Resolve a handle to a DID via `_atproto.<handle>` DNS TXT, then `/.well-known/atproto-did`, or `null`. */
export async function resolveHandle(handle, net) {
  let records = []
  try {
    records = (await net.resolveTxt(`_atproto.${handle}`)).map((chunks) => chunks.join(''))
  } catch (err) {
    if (!isMissingName(err)) throw err
  }
  const dids = [...new Set(records.filter((r) => r.startsWith('did=')).map((r) => r.slice(4).trim()))]
  if (dids.length > 1) {
    throw new AtagentError('HandleAmbiguous', `Handle ${handle} has more than one DNS record naming a DID; it cannot be trusted.`)
  }
  if (dids.length === 1) return isDid(dids[0]) ? dids[0] : null

  let res
  try {
    res = await net.fetch(`https://${handle}/.well-known/atproto-did`)
  } catch {
    return null
  }
  if (!res.ok) return null
  const did = (await res.text()).trim()
  return isDid(did) ? did : null
}

/** Fetch and validate the DID document for a `did:plc:` or bare-host `did:web:` identifier. */
export async function resolveDid(did, net) {
  let url
  if (did.startsWith('did:plc:')) {
    url = `${net.plcUrl ?? 'https://plc.directory'}/${did}`
  } else if (did.startsWith('did:web:')) {
    // atproto allows only the bare-hostname form of did:web (no path segments).
    const encoded = did.slice('did:web:'.length)
    if (encoded.includes(':')) throw new AtagentError('UnsupportedDid', `Unsupported did:web form: ${did}`)
    let host
    try {
      host = decodeURIComponent(encoded)
    } catch {
      host = ''
    }
    // A domain name and nothing else. A port is allowed for localhost only.
    const local = /^localhost(:\d+)?$/.test(host)
    if (!local && !isHandle(host)) throw new AtagentError('UnsupportedDid', `Unsupported did:web form: ${did}`, 'atproto takes did:web for a bare domain only, with no path or port.')
    const scheme = local ? 'http' : 'https'
    url = `${scheme}://${host}/.well-known/did.json`
  } else {
    throw new AtagentError('UnsupportedDid', `Unsupported DID method: ${did}`)
  }
  const res = await net.fetch(url)
  if (res.status === 404) throw new AtagentError('DidNotFound', `No DID document found for ${did}`)
  if (!res.ok) throw new AtagentError('DidUnavailable', `Could not fetch the DID document for ${did} (HTTP ${res.status})`, 'This is a lookup failure, not proof the account is gone. Try again.')
  const doc = await res.json()
  if (doc?.id !== did) throw new AtagentError('DidMismatch', `DID document id ${doc?.id} does not match ${did}`)
  return doc
}

/** Extract the `#atproto_pds` service endpoint URL (without trailing slash) from a DID document, or `null`. */
export function pdsEndpoint(doc) {
  const service = (doc?.service ?? []).find(
    (s) => (s.id === '#atproto_pds' || s.id === `${doc.id}#atproto_pds`) && s.type === 'AtprotoPersonalDataServer',
  )
  return typeof service?.serviceEndpoint === 'string' ? service.serviceEndpoint.replace(/\/$/, '') : null
}

/** List every service in a DID document as `{ service, type, endpoint }` with normalized `<did>#<id>` IDs. */
export function servicesOf(doc) {
  return (doc?.service ?? [])
    .filter((s) => typeof s?.id === 'string' && typeof s?.serviceEndpoint === 'string')
    .map((s) => ({ service: s.id.startsWith('#') ? `${doc.id}${s.id}` : s.id, type: s.type, endpoint: s.serviceEndpoint.replace(/\/$/, '') }))
}

/** Query the PDS for repository status and return `{ active, status? }`, or `{ active: 'unknown' }`. */
export async function accountStatus({ did, pds }, net) {
  if (!pds) return { active: 'unknown' }
  try {
    const found = await xrpcQuery(pds, 'com.atproto.sync.getRepoStatus', { did }, net)
    if (typeof found?.active !== 'boolean') return { active: 'unknown' }
    return { active: found.active, ...(found.status ? { status: found.status } : {}) }
  } catch (err) {
    if (err instanceof XrpcError && err.error === 'RepoNotFound') return { active: false, status: 'not found on its server' }
    return { active: 'unknown' }
  }
}

/** Extract the first valid `at://` handle claimed in a DID document's `alsoKnownAs`, or `null`. */
export function claimedHandle(doc) {
  const entry = (doc?.alsoKnownAs ?? []).find((aka) => typeof aka === 'string' && aka.startsWith('at://'))
  const handle = entry ? entry.slice('at://'.length) : null
  // The document is the account's own claim: take it only if it is a handle.
  return isHandle(handle) ? handle : null
}

/** Extract unique principal DIDs declared via `ident.link/agent-of/` entries in `alsoKnownAs`. */
export function declaredPrincipals(doc) {
  const out = []
  for (const aka of doc?.alsoKnownAs ?? []) {
    if (typeof aka !== 'string' || !aka.startsWith(AGENT_OF)) continue
    const did = aka.slice(AGENT_OF.length)
    if (isDid(did) && !out.includes(did)) out.push(did)
  }
  return out
}

/** Resolve a handle or DID to `{ did, handle, handleVerified, pds, agentOf }` with bidirectional handle verification. */
export async function describeIdentity(input, net) {
  const given = String(input).replace(/^at:\/\//, '').replace(/^@/, '')
  let did
  if (isDid(given)) {
    did = given
  } else if (isHandle(given)) {
    did = await resolveHandle(given, net)
    if (!did) throw new AtagentError('HandleNotFound', `Could not resolve the handle ${given} to a DID.`, 'Check the spelling. A handle is a domain name, like alice.example.com.')
  } else {
    throw new AtagentError('InvalidIdentifier', `Neither a handle nor a DID: ${input}`)
  }

  const doc = await resolveDid(did, net)
  const claimed = claimedHandle(doc)
  let handleVerified = false
  if (isDid(given)) {
    if (claimed) handleVerified = (await resolveHandle(claimed, net).catch(() => null)) === did
  } else {
    handleVerified = claimed?.toLowerCase() === given.toLowerCase()
  }

  return {
    did,
    handle: isDid(given) ? claimed : given,
    handleVerified,
    pds: pdsEndpoint(doc),
    agentOf: declaredPrincipals(doc),
  }
}

/**
 * Verify whether an account's declared `agent-of` principals have signed `link.ident.endorsement` records on their PDS.
 * Uncheckable endorsements report `'unverified'` and never confirm the agent.
 */
export async function checkAgentBinding(input, net) {
  const who = await describeIdentity(input, net)
  const principals = []
  for (const principal of who.agentOf) {
    principals.push({ did: principal, ...(await checkEndorsement(principal, who.did, net)) })
  }
  return {
    did: who.did,
    handle: who.handle,
    handleVerified: who.handleVerified,
    isAgent: principals.some((p) => p.status === 'confirmed'),
    principals,
  }
}

async function checkEndorsement(principalDid, agentDid, net) {
  if (principalDid === agentDid) return { status: 'unconfirmed', reason: 'The account names itself as its owner. An agent is vouched for by someone else.' }
  let doc
  let pds
  try {
    doc = await resolveDid(principalDid, net)
    pds = pdsEndpoint(doc)
  } catch (err) {
    return { status: 'unknown', reason: `Could not resolve the principal: ${err.message}` }
  }
  if (!pds) return { status: 'unknown', reason: 'The principal has no PDS in its DID document.' }

  let record
  try {
    const signingKey = signingKeyOf(doc, '#atproto')
    record = await fetchVerifiedRecord({ pds, did: principalDid, collection: ENDORSEMENT, rkey: agentDid, signingKey }, net)
  } catch (err) {
    if (err instanceof AtagentError && err.code === 'RecordUnverified') {
      return { status: 'unconfirmed', reason: `The endorsement signature did not verify: ${err.message}` }
    }
    if (isRecordNotFound(err)) {
      return { status: 'unconfirmed', reason: 'The principal has published no endorsement of this agent.' }
    }
    return { status: 'unknown', reason: `Could not read the endorsement: ${err.message}` }
  }
  if (record?.value?.agent !== agentDid) {
    return { status: 'unconfirmed', reason: 'The endorsement record names a different agent.' }
  }
  if (!record.verified) {
    return {
      status: 'unverified',
      reason: `The owner's endorsement record was found but could not be checked against the owner's signature: ${record.unverifiedReason}. It does not confirm the agent.`,
    }
  }
  return { status: 'confirmed', verified: true }
}
