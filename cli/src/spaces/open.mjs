// Opening a Space for reading: DID/PDS/KEM host discovery, delegation-token
// exchange for a Space credential, signed requests, and writer-set tracking.

import { P256Keypair } from '@atproto/crypto'
import { lexToJson } from '@atproto/lex-json'
import { createSpaceSigHeaders } from '@atproto/space'
import { resolveDid, pdsEndpoint } from '../identity.mjs'
import { xrpcUrl, readXrpcResponse } from '../xrpc.mjs'
import { AtagentError } from '../errors.mjs'
import { isXrpc, spaceOf, requireRead, allPages, toRecord } from './policy.mjs'
import { readVerifiedRepo, readChangesSince, readVerifiedRecord } from './sync.mjs'

// Where an account's records are, and the key its record MACs are made with.
async function hostOf(did, net) {
  const doc = await resolveDid(did, net)
  const pds = pdsEndpoint(doc)
  if (!pds) throw new AtagentError('NoPds', `${did} has no server listed.`)
  const method = (doc.verificationMethod ?? []).find((m) => m.id === '#atproto_kem' || m.id === `${did}#atproto_kem`)
  return { pds, kem: typeof method?.publicKeyMultibase === 'string' ? `did:key:${method.publicKeyMultibase}` : null }
}

function mapSpaceRefusal(err, where, session) {
  if (isXrpc(err, 'SpaceDeleted')) return new AtagentError('SpaceDeleted', `${where.space} has been deleted by its owner.`)
  if (isXrpc(err, 'SpaceNotFound') || ['AccountNotAuthorized', 'AppNotAuthorized', 'NotAuthorized'].some((name) => isXrpc(err, name))) {
    return new AtagentError(
      'SpaceUnreachable',
      `${where.space} does not exist, or ${session.did} may not read it. A server gives the same answer for both.`,
      `Check the address with whoever shared it. If it is right, its owner has to add this account: atagent space add ${where.space} ${session.did}`,
    )
  }
  return err
}

async function acquireSpaceCredential(where, session, net) {
  let token
  try {
    ;({ token } = await session.call('query', 'com.atproto.space.getDelegationToken', { params: { space: where.space } }))
  } catch (err) {
    throw mapSpaceRefusal(err, where, session)
  }
  const owner = await hostOf(where.authority, net)
  const keypair = await P256Keypair.create()
  try {
    const nsid = 'com.atproto.space.authorizeSpaceSync'
    const res = await net.fetch(xrpcUrl(owner.pds, nsid), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ space: where.space, credentialKey: keypair.did(), delegationToken: token }),
    })
    const { credential } = await readXrpcResponse(res, { nsid, host: owner.pds })
    return { owner, keypair, credential }
  } catch (err) {
    throw mapSpaceRefusal(err, where, session)
  }
}

function createSpaceContext({ where, owner, keypair, credential, net }) {
  // Every request made with the credential is signed with the key it is bound
  // to, and names the account whose server it is meant for.
  async function ask(host, audience, nsid, params, headers = {}) {
    const signed = await createSpaceSigHeaders({ authorization: `Atproto-Space-Credential ${credential}`, audience, keypair })
    try {
      return await net.fetch(xrpcUrl(host, nsid, params), { headers: { ...signed.headers, ...headers } })
    } catch (err) {
      throw new AtagentError('ServerUnreachable', `Could not reach ${host}: ${err.message}`, 'This is a connection failure, not proof the records are gone. Try again.')
    }
  }

  const hosts = new Map([[where.authority, owner]])
  async function authorHost(author) {
    if (!hosts.has(author)) hosts.set(author, await hostOf(author, net))
    const host = hosts.get(author)
    if (!host.kem) throw new AtagentError('SpaceDataUnverified', `${author} publishes no key to check their records against.`)
    return host
  }
  const unverified = (author, host, err) =>
    new AtagentError('SpaceDataUnverified', `What ${host.pds} returned for ${author} could not be verified against that account's key: ${err.message}`, 'Do not use it. Try again later; if it keeps happening, tell the person.')

  return { where, ask, authorHost, unverified }
}

// Every entry of the writer set, one page after another.
function listWriterUpdates(owner, where, ask) {
  const nsid = 'com.atproto.space.listWriters'
  return allPages(
    async (cursor) => readXrpcResponse(await ask(owner.pds, where.authority, nsid, { space: where.space, limit: 1000, cursor }), { nsid, host: owner.pds }),
    (page) => page.repos,
  )
}

const formatVerifiedRecords = (where, author, records) =>
  records.map((r) => toRecord(where, author, { collection: r.collection, rkey: r.rkey, cid: r.cid, value: lexToJson(r.record) }))

function buildSpaceReader({ where, owner, ctx }) {
  return {
    space: where.space,
    owner: where.authority,

    // The accounts whose records count in this Space right now.
    writers() {
      return (this.listed ??= this.readWriters())
    },

    // Only a writer's records are part of a Space. The check comes before
    // anything is asked of that account's server, so the Space credential
    // never goes to a server the Space has nothing to do with.
    async requireWriter(author) {
      if (author === where.authority || (await this.writers()).includes(author)) return
      throw new AtagentError(
        'NotAWriter',
        `${author} is not a writer of ${where.space}: the Space does not count any record of theirs.`,
        `Nothing was fetched. See who is: atagent space show ${where.space}`,
      )
    },

    async readWriters() {
      const updates = await listWriterUpdates(owner, where, ctx.ask)
      // One entry per account, the latest last: it says whether that account
      // is still a writer or was removed.
      const present = new Map()
      for (const update of updates) present.set(update.repo, !String(update.$type ?? '').endsWith('#repoRemoved'))
      return [...present].filter(([, here]) => here).map(([did]) => did)
    },

    // Each account in the writer set with its current revision, or marked
    // removed. For a reader kept open while a Space is watched, this also
    // refreshes the list writers() answers with.
    async writerStates() {
      const latest = new Map()
      for (const update of await listWriterUpdates(owner, where, ctx.ask)) {
        latest.set(update.repo, { did: update.repo, removed: String(update.$type ?? '').endsWith('#repoRemoved'), rev: update.repoRev ?? null })
      }
      const states = [...latest.values()]
      this.listed = Promise.resolve(states.filter((s) => !s.removed).map((s) => s.did))
      return states
    },

    // Every record one account has in the Space, verified as a whole.
    async repo(author) {
      return (await this.repoOrNull(author)) ?? []
    },

    // The same, or null when that account's server holds nothing for the Space.
    async repoOrNull(author) {
      await this.requireWriter(author)
      const verified = await readVerifiedRepo(ctx, author)
      return verified ? formatVerifiedRecords(where, author, verified.records) : null
    },

    // One account's records, verified, with what it takes to follow their
    // changes later (a "head"): the revision they were read at, and the CID of
    // each record by its path.
    async snapshot(author) {
      await this.requireWriter(author)
      const verified = await readVerifiedRepo(ctx, author)
      if (!verified) return { head: { rev: null, cids: {} }, records: [] }
      const cids = {}
      for (const r of verified.records) cids[`${r.collection}/${r.rkey}`] = String(r.cid)
      return { head: { rev: verified.commit.rev, cids }, records: formatVerifiedRecords(where, author, verified.records) }
    },

    // The changes one account has made since a head, checked as strictly as a
    // full read.
    async changesSince(author, head) {
      await this.requireWriter(author)
      return readChangesSince(ctx, author, head, (did, collection, rkey) => this.record(did, collection, rkey))
    },

    // One record of one account, verified.
    async record(author, collection, rkey) {
      await this.requireWriter(author)
      return readVerifiedRecord(ctx, author, collection, rkey)
    },
  }
}

/**
 * Acquire a credential for reading a whole Space and return a verified reader
 * bound to that credential.
 *
 * @param {{ space: string, session: object, net: object, suggestMine?: boolean }} opts
 * @returns {Promise<object>} Space reader with `writers`, `writerStates`, `requireWriter`,
 *   `repo`, `repoOrNull`, `snapshot`, `changesSince`, and `record` methods.
 */
export async function openSpace({ space, session, net, suggestMine = true }) {
  const where = spaceOf(space)
  requireRead(session, where, 'read', { suggestMine })
  const { owner, keypair, credential } = await acquireSpaceCredential(where, session, net)
  const ctx = createSpaceContext({ where, owner, keypair, credential, net })
  const reader = buildSpaceReader({ where, owner, ctx })
  reader.credentialExpiresAt = credentialExpiry(credential)
  return reader
}

/**
 * When a Space credential runs out, in milliseconds, read from its `exp`.
 * Only a hint for fetching a new one in time: the owner's server is what
 * checks it. `null` when the credential does not say.
 *
 * @param {string} credential - Space credential JWT.
 * @returns {number | null}
 */
export function credentialExpiry(credential) {
  try {
    const { exp } = JSON.parse(Buffer.from(String(credential).split('.')[1], 'base64url').toString('utf8'))
    return Number.isFinite(exp) ? exp * 1000 : null
  } catch {
    return null
  }
}
