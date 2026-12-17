// Spaces: private data, kept private by access control.
//
// A Space has an owner (its "authority"), a type and a key. It is not one
// database: every member keeps their own records for the Space on their own
// server. So reading "the Space" takes three steps:
//   1. this account's server hands out a short-lived token saying who is asking
//   2. the owner's server swaps it for a credential, if this account may read
//   3. each writer's server returns that writer's records for the credential
// Each writer's records come with a MAC made with that writer's own key, and
// they are checked against it here, so a server in the middle cannot add,
// drop or change one unnoticed.
//
// Only the owner manages a Space: its policy (personal, or a member list) and
// who is on the list. Those calls use the owner's own sign-in.

import { P256Keypair } from '@atproto/crypto'
import { jsonToLex, lexToJson } from '@atproto/lex-json'
import { COMMIT_MAC_PROFILE, RECORD_MAC_PROFILE, RepoCommit, createSpaceSigHeaders, encapsulate, formatMacRequest, serializeRecord, verifyCommit, verifyRecord, verifyRepoStarFull } from '@atproto/space'
import { parseSpaceUri, formatSpaceUri } from './aturi.mjs'
import { resolveDid, pdsEndpoint } from './identity.mjs'
import { spaceScopeAllows, spaceScopes, spaceGrantReach, spaceCreateKeys, scopeMissing } from './scope.mjs'
import { XrpcError, xrpcUrl, readXrpcResponse, isRecordNotFound } from './xrpc.mjs'
import { newTid } from './tid.mjs'
import { isNsid } from './syntax.mjs'
import { AtagentError } from './errors.mjs'

const PERSONAL = 'com.atproto.personalspace.policy'
const MEMBERS = 'com.atproto.memberspace.policy'
const MANAGED = 'com.atproto.managedspace.policy'
const POLICY_RECORD = 'com.atproto.space.policy'
const MEMBER_RECORD = 'com.atproto.memberspace.member'
const MAX_PAGES = 200

// Records a server writes into the owner's part of a Space to publish its
// policy and member list. "space show" reports them; listings leave them out.
const BOOKKEEPING = [POLICY_RECORD, MEMBER_RECORD]
const wanted = (collection) => (r) => (collection ? r.collection === collection : !BOOKKEEPING.includes(r.collection))

const kindOf = (policy) => ({ [PERSONAL]: 'personal', [MEMBERS]: 'members', [MANAGED]: 'managed' })[policy?.$type] ?? 'unknown'
const isXrpc = (err, name) => err instanceof XrpcError && err.error === name

// The policy to send. A Space that already has a member list keeps every
// setting this call was not asked to change: who may read, which apps, and
// whether members can see the list.
function policyFor(kind, { hideMembers, showMembers, anyoneCanRead } = {}, prev) {
  if (kind === 'personal') {
    if (anyoneCanRead) throw new AtagentError('Usage', 'A personal Space cannot be opened to anyone.', 'Only a Space with a member list can: --members --anyone-can-read --public')
    return { $type: PERSONAL }
  }
  if (kind !== 'members') throw new AtagentError('Usage', `Unknown kind of Space: ${kind}`, 'A Space is "personal" (the owner only) or has "members".')
  const kept = kindOf(prev) === 'members' ? prev : null
  const policy = { ...kept, $type: MEMBERS }
  // Hiding the member list never hides the policy: a member has to be able to
  // see whether the Space is open to anyone before writing into it.
  if (hideMembers) Object.assign(policy, { publishPolicy: true, publishMembers: false })
  else if (showMembers || !kept) Object.assign(policy, { publishPolicy: true, publishMembers: true })
  if (anyoneCanRead !== undefined) policy.publicRead = anyoneCanRead
  return policy
}

// Opening a Space to every account is as public as a public record.
function requireOpenAck(policy, prev, ackPublic, space) {
  if (policy.publicRead !== true || prev?.publicRead === true || ackPublic) return
  throw new AtagentError(
    'PublicNotAcknowledged',
    `Opening ${space} lets any account read everything in it, what is there now and what is added later.`,
    'Tell the person that nothing in this Space will be private and get their yes, then add --public.',
  )
}

function whoCanRead(policy, owner) {
  switch (kindOf(policy)) {
    case 'personal':
      return `Only the owner (${owner}).`
    case 'members':
      return policy.publicRead ? 'Anyone: this Space is open for any account to read.' : 'The owner and the members listed with read access.'
    case 'managed':
      return `Decided by the app that manages it (${policy.managingApp}).`
    default:
      return 'Unknown.'
  }
}

// Just the Space, when given a Space or a record in one.
function spaceOf(space) {
  const parsed = parseSpaceUri(space)
  return { space: parsed.space, authority: parsed.authority, type: parsed.type, skey: parsed.skey }
}

// suggestMine: the caller has --mine ("atagent ls"), which reads only this
// account's own records and works without reading the whole Space.
function requireRead(session, where, action, { suggestMine = false } = {}) {
  if (spaceScopeAllows(session.scope, session.did, { ...where, action })) return
  if (action === 'read') {
    throw scopeMissing(session, `reading everyone's records in ${where.space}`, spaceScopes({ ...where, read: 'all' }), suggestMine ? "For this account's own records only, add --mine." : undefined)
  }
  throw scopeMissing(session, `reading ${where.space}`, spaceScopes({ ...where, read: 'own' }))
}

// Creating is asked for the whole type, because the key of a new Space is not
// known in advance. Changing or deleting is asked for the one Space.
const quoted = (keys) => `${keys.length === 1 ? 'key' : 'keys'} ${keys.map((k) => `"${k}"`).join(', ')}`

// keyGiven: false when the key was made up here, so there is no one Space to
// ask for and the hint asks for the whole type.
function requireManage(session, where, op, { keyGiven = true } = {}) {
  if (spaceScopeAllows(session.scope, session.did, { ...where, manage: op })) return
  const what = { create: `creating ${where.space}`, update: `changing ${where.space}`, delete: `deleting ${where.space}` }[op]
  const narrow = keyGiven ? { type: where.type, skey: where.skey } : { type: where.type }
  const held = op === 'create' ? spaceCreateKeys(session.scope, session.did, where.type) : null
  const also = held?.length ? `For making ${where.type} Spaces, this sign-in covers only the ${quoted(held)}.` : undefined
  throw scopeMissing(session, keyGiven ? what : `creating ${where.type} Spaces`, spaceScopes({ ...narrow, manage: [op] }), also)
}

function requireOwner(session, where, what) {
  if (where.authority === session.did) return
  throw new AtagentError('NotSpaceOwner', `Only the owner of a Space can ${what}. ${where.space} belongs to ${where.authority}, and you are signed in as ${session.did}.`)
}

const noSuchSpace = (where) =>
  new AtagentError('SpaceNotFound', `There is no Space at ${where.space}.`, `Check the address: atagent space ls. To make it: atagent space create ${where.type} --key ${where.skey}`)

// Follow a cursor to the end. A server that keeps returning a cursor is cut off.
async function allPages(fetchPage, pick) {
  const out = []
  let cursor
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await fetchPage(cursor)
    const items = pick(page) ?? []
    out.push(...items)
    if (!page?.cursor || page.cursor === cursor || items.length === 0) return out
    cursor = page.cursor
  }
  throw new AtagentError('ListTooLong', `The list did not end after ${MAX_PAGES} pages (${out.length} entries).`, 'Nothing is shown, because a cut-off list would look complete. Narrow it: a collection, --mine or --author.')
}

// A change to a Space. When no answer comes back nobody knows whether it
// happened: that goes in the log too, and the error says to look first.
async function sendChange({ session, log }, where, entry, nsid, body) {
  try {
    await session.call('procedure', nsid, { body })
  } catch (err) {
    if (err instanceof XrpcError || err instanceof AtagentError) throw err
    const attempt = await record(log, { ...entry, outcome: 'unknown' })
    throw new AtagentError(
      'OutcomeUnknown',
      `The connection failed while changing ${where.space}: ${err.message}`,
      `It may or may not have happened${attempt.logId ? ` (the attempt is log entry ${attempt.logId})` : ''}. Look before retrying: atagent space show ${where.space}`,
    )
  }
}

async function record(log, entry) {
  try {
    const logged = await log(entry)
    return { logId: logged.id }
  } catch (err) {
    return { logId: null, logError: err.message }
  }
}

// Where an account's records are, and the key its record MACs are made with.
async function hostOf(did, net) {
  const doc = await resolveDid(did, net)
  const pds = pdsEndpoint(doc)
  if (!pds) throw new AtagentError('NoPds', `${did} has no server listed.`)
  const method = (doc.verificationMethod ?? []).find((m) => m.id === '#atproto_kem' || m.id === `${did}#atproto_kem`)
  return { pds, kem: typeof method?.publicKeyMultibase === 'string' ? `did:key:${method.publicKeyMultibase}` : null }
}

// "collection/rkey" back into its parts. A record key has no slash.
function splitPath(path) {
  const at = path.lastIndexOf('/')
  return { collection: path.slice(0, at), rkey: path.slice(at + 1) }
}

function toRecord(where, author, { collection, rkey, cid, value }) {
  return { uri: formatSpaceUri({ ...where, author, collection, rkey }), author, collection, rkey, cid: String(cid), value }
}

// Get a credential for the whole Space. The returned reader fetches with it.
export async function openSpace({ space, session, net, suggestMine = true }) {
  const where = spaceOf(space)
  requireRead(session, where, 'read', { suggestMine })

  const refused = (err) => {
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

  let token
  try {
    ;({ token } = await session.call('query', 'com.atproto.space.getDelegationToken', { params: { space: where.space } }))
  } catch (err) {
    throw refused(err)
  }
  const owner = await hostOf(where.authority, net)
  const keypair = await P256Keypair.create()
  let credential
  try {
    const nsid = 'com.atproto.space.authorizeSpaceSync'
    const res = await net.fetch(xrpcUrl(owner.pds, nsid), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ space: where.space, credentialKey: keypair.did(), delegationToken: token }),
    })
    ;({ credential } = await readXrpcResponse(res, { nsid, host: owner.pds }))
  } catch (err) {
    throw refused(err)
  }

  // Every request made with the credential is signed with the key it is bound
  // to, and names the account whose server it is meant for.
  async function ask(host, audience, nsid, params, headers = {}) {
    const signed = await createSpaceSigHeaders({ authorization: `Atproto-Space-Credential ${credential}`, audience, keypair })
    let res
    try {
      res = await net.fetch(xrpcUrl(host, nsid, params), { headers: { ...signed.headers, ...headers } })
    } catch (err) {
      throw new AtagentError('ServerUnreachable', `Could not reach ${host}: ${err.message}`, 'This is a connection failure, not proof the records are gone. Try again.')
    }
    return res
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

  // Every entry of the writer set, one page after another.
  async function writerUpdates() {
    const nsid = 'com.atproto.space.listWriters'
    return allPages(
      async (cursor) => readXrpcResponse(await ask(owner.pds, where.authority, nsid, { space: where.space, limit: 1000, cursor }), { nsid, host: owner.pds }),
      (page) => page.repos,
    )
  }

  // One account's records in the Space and the commit they match, verified
  // as a whole; null when that account's server holds nothing for the Space.
  async function verifiedRepo(author) {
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

  const gap = (author, why) =>
    new AtagentError('SpaceRepoGap', `The changes ${author} has made in ${where.space} could not be followed: ${why}.`, 'Read their records in full instead: atagent ls <space> --author <did>.')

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
      const updates = await writerUpdates()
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
      for (const update of await writerUpdates()) {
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
      const verified = await verifiedRepo(author)
      if (!verified) return null
      return verified.records.map((r) => toRecord(where, author, { collection: r.collection, rkey: r.rkey, cid: r.cid, value: lexToJson(r.record) }))
    },

    // One account's records, verified, with what it takes to follow their
    // changes later (a "head"): the revision they were read at, and the CID of
    // each record by its path.
    async snapshot(author) {
      await this.requireWriter(author)
      const verified = await verifiedRepo(author)
      if (!verified) return { head: { rev: null, cids: {} }, records: [] }
      const cids = {}
      for (const r of verified.records) cids[`${r.collection}/${r.rkey}`] = String(r.cid)
      const records = verified.records.map((r) => toRecord(where, author, { collection: r.collection, rkey: r.rkey, cid: r.cid, value: lexToJson(r.record) }))
      return { head: { rev: verified.commit.rev, cids }, records }
    },

    // The changes one account has made since a head, checked as strictly as a
    // full read: each page's commit against the MAC its server made for this
    // request, each value against its CID, and the records the changes lead
    // to against that commit. One entry per record that changed, in order.
    // A log that does not lead to the commit (the server dropped old entries,
    // or the head is stale) is a SpaceRepoGap: read the records in full then.
    async changesSince(author, head) {
      await this.requireWriter(author)
      const host = await authorHost(author)
      const nsid = 'com.atproto.space.listRepoOps'
      const state = RepoCommit.fromRecords(Object.entries(head.cids).map(([path, cid]) => ({ ...splitPath(path), cid })))
      const changes = new Map()
      let cursor
      let commit
      let rev = head.rev ?? ''
      for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) throw gap(author, `the list of changes did not end after ${MAX_PAGES} pages`)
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
          if (isXrpc(err, 'InvalidCursor')) throw gap(author, 'its server no longer has the changes from there')
          throw err
        }
        try {
          commit = jsonToLex(body.commit)
          verifyCommit(commit, { ...enc, headers: res.headers, space: where.space, repo: author })
        } catch (err) {
          throw unverified(author, host, err)
        }
        for (const op of body.ops ?? []) {
          if ((head.rev && op.rev <= head.rev) || op.rev < rev) throw gap(author, 'its changes came out of order')
          rev = op.rev
          const path = `${op.collection}/${op.rkey}`
          const before = changes.get(path)
          const known = before ? before.cid : (head.cids[path] ?? null)
          if ((op.prev ?? null) !== known) throw gap(author, `${path} was not where its changes start`)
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
      if (!state.matches(commit)) throw gap(author, 'its changes do not lead to its current records')

      // A value comes only with the last change to a record; read any that
      // did not come, checked on its own.
      for (const change of changes.values()) {
        if (!change.cid || change.value !== undefined) continue
        const found = await this.record(author, change.collection, change.rkey)
        if (found.cid !== change.cid) throw gap(author, `${change.collection}/${change.rkey} changed again while it was read`)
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
    },

    // One record of one account, verified.
    async record(author, collection, rkey) {
      await this.requireWriter(author)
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
    },
  }
}

// This account's own records in a Space come from its own server, with its
// own sign-in. No credential is involved.
async function ownRecords(session, where, collection) {
  const nsid = 'com.atproto.space.listRecords'
  try {
    const rows = await allPages(
      (cursor) => session.call('query', nsid, { params: { space: where.space, repo: session.did, ...(collection ? { collection } : {}), limit: 100, ...(cursor ? { cursor } : {}) } }),
      (page) => page.records,
    )
    return rows.map((row) => toRecord(where, session.did, row))
  } catch (err) {
    if (isXrpc(err, 'RepoNotFound')) return []
    if (isXrpc(err, 'SpaceNotFound')) throw noSuchSpace(where)
    throw err
  }
}

// The records in a Space: everyone's, or with `mine` only this account's.
// Authors whose records could not be fetched or verified are named in
// `incomplete`; they are never left out silently.
export async function listSpaceRecords({ space, session, net, collection, author, mine }) {
  const where = spaceOf(space)
  if (mine || author === session.did) {
    requireRead(session, where, 'read_self')
    return { space: where.space, only: 'own records', records: (await ownRecords(session, where, collection)).filter(wanted(collection)) }
  }

  const reader = await openSpace({ space: where.space, session, net })
  const writers = await reader.writers()
  // The owner first, then the others in a stable order.
  const authors = author ? [author] : [...writers].sort((a, b) => (b === where.authority) - (a === where.authority) || (a < b ? -1 : 1))
  if (author) await reader.requireWriter(author)
  const results = await Promise.all(
    authors.map(async (did) => {
      try {
        const found = await reader.repoOrNull(did)
        return found ? { records: found } : { empty: did }
      } catch (err) {
        return { problem: { author: did, problem: err.message } }
      }
    }),
  )
  const records = results.flatMap((r) => r.records ?? []).filter(wanted(collection))
  const incomplete = results.flatMap((r) => (r.problem ? [r.problem] : []))
  // Listed as writers, yet their own server holds nothing for this Space:
  // they deleted everything, or their server is not showing it.
  const withoutRecords = results.flatMap((r) => (r.empty ? [r.empty] : []))
  return { space: where.space, writers, records, ...(incomplete.length ? { incomplete } : {}), ...(withoutRecords.length ? { withoutRecords } : {}) }
}

export async function getSpaceRecord({ uri, session, net }) {
  const parsed = parseSpaceUri(uri)
  if (!parsed.author) throw new AtagentError('InvalidUri', `Not a record address: ${uri}`, 'A record in a Space is at:space/<owner>/<type>/<key>/<author>/<collection>/<record key>. To list a Space: atagent ls <space>.')
  const where = spaceOf(uri)
  if (parsed.author !== session.did) {
    const reader = await openSpace({ space: where.space, session, net, suggestMine: false })
    return reader.record(parsed.author, parsed.collection, parsed.rkey)
  }
  requireRead(session, where, 'read_self')
  try {
    const found = await session.call('query', 'com.atproto.space.getRecord', { params: { space: where.space, repo: session.did, collection: parsed.collection, rkey: parsed.rkey } })
    return toRecord(where, session.did, { collection: parsed.collection, rkey: parsed.rkey, cid: found.cid, value: found.value })
  } catch (err) {
    if (isRecordNotFound(err) || isXrpc(err, 'RepoNotFound')) throw new AtagentError('RecordNotFound', `There is no record at ${uri}.`)
    if (isXrpc(err, 'SpaceNotFound')) throw noSuchSpace(where)
    throw err
  }
}

// The Spaces this sign-in reaches: those it names outright, and those the
// account owns or has records in under a grant that covers a whole type.
// `from` says which: "sign-in" entries were not checked with any server.
export async function listSpaces({ session }) {
  const { filters, named } = spaceGrantReach(session.scope, session.did)
  if (filters.length === 0 && named.length === 0) {
    throw new AtagentError(
      'ScopeMissing',
      'The current sign-in has no permission for any Space.',
      `The person has to approve access to a Space, or to a type of Space. Ask them, then: atagent login ${session.handle ?? session.did} --space <at:space/... or a Space type>`,
    )
  }
  const found = new Map()
  const add = (where, from) => found.set(where.space, { space: where.space, type: where.type, owner: where.authority, key: where.skey, own: where.authority === session.did, from })
  for (const target of named) add(spaceOf(formatSpaceUri(target)), 'sign-in')
  for (const filter of filters) {
    const views = await allPages(
      (cursor) => session.call('query', 'com.atproto.space.listSpaces', { params: { ...filter, limit: 100, ...(cursor ? { cursor } : {}) } }),
      (page) => page.spaces,
    )
    for (const view of views) {
      const where = spaceOf(view.space)
      if (spaceScopeAllows(session.scope, session.did, { ...where, action: 'read_self' })) add(where, 'server')
    }
  }
  const ownOnly = filters.length > 0 && filters.every((f) => f.spaceDid === session.did) && named.every((n) => n.authority === session.did)
  const note = ownOnly
    ? 'This sign-in covers only your own Spaces. Spaces shared by others are not listed unless the grant covers them (--authority "*" or their Space address).'
    : undefined
  return { spaces: [...found.values()].sort((a, b) => (a.space < b.space ? -1 : 1)), ...(note ? { note } : {}) }
}

async function memberList(session, where) {
  try {
    return await allPages(
      (cursor) => session.call('query', 'com.atproto.memberspace.listMembers', { params: { space: where.space, limit: 1000, ...(cursor ? { cursor } : {}) } }),
      (page) => page.members,
    )
  } catch (err) {
    if (isXrpc(err, 'PolicyMismatch')) {
      throw new AtagentError('NotShared', `${where.space} is a personal Space: it has no member list.`, `To share it, give it one first: atagent space policy ${where.space} --members`)
    }
    if (isXrpc(err, 'SpaceNotFound')) throw noSuchSpace(where)
    throw err
  }
}

async function currentPolicy(session, where) {
  try {
    return (await session.call('query', 'com.atproto.space.getSpace', { params: { space: where.space } })).policy
  } catch (err) {
    if (isXrpc(err, 'SpaceNotFound')) throw noSuchSpace(where)
    throw err
  }
}

// What kind of Space this is, who is in it and who has written. The owner
// sees all of it. Anyone else sees the policy and member list only when the
// owner publishes them.
export async function showSpace({ space, session, net }) {
  const where = spaceOf(space)
  const own = where.authority === session.did
  const canReadAll = spaceScopeAllows(session.scope, session.did, { ...where, action: 'read' })
  const out = { space: where.space, type: where.type, owner: where.authority, key: where.skey }

  if (own) {
    requireRead(session, where, 'read_self')
    const policy = await currentPolicy(session, where)
    Object.assign(out, { youAre: 'owner', kind: kindOf(policy), policy, whoCanRead: whoCanRead(policy, where.authority) })
    if (out.kind === 'members') {
      out.members = (await memberList(session, where)).map(({ did, read, write }) => ({ did, read, write }))
      out.membersCanSeeList = Boolean(policy.publishMembers)
    }
    if (canReadAll) out.writers = await (await openSpace({ space: where.space, session, net })).writers()
    return out
  }

  if (!canReadAll) {
    requireRead(session, where, 'read_self')
    return { ...out, youAre: 'unknown', kind: 'unknown', note: 'This sign-in reads only its own records here, so it cannot tell who else is in the Space. Only the owner can see the policy and member list, unless they publish them.' }
  }

  const reader = await openSpace({ space: where.space, session, net })
  Object.assign(out, { youAre: 'member', writers: await reader.writers() })
  let published
  try {
    published = await reader.repo(where.authority)
  } catch (err) {
    return { ...out, kind: 'unknown', note: `The owner's published policy and member list could not be read just now: ${err.message}` }
  }
  const policy = published.find((r) => r.collection === POLICY_RECORD && r.rkey === 'self')?.value?.policy
  if (!policy) {
    return { ...out, kind: 'unknown', note: 'Only the owner can see the policy and member list of this Space; they have not published them.' }
  }
  Object.assign(out, { kind: kindOf(policy), policy, whoCanRead: whoCanRead(policy, where.authority) })
  const members = published.filter((r) => r.collection === MEMBER_RECORD)
  if (out.kind === 'members' && (policy.publishMembers || members.length)) {
    out.members = members.map((r) => ({ did: r.rkey, read: r.value.read === true, write: r.value.write === true }))
  }
  return out
}

export async function createSpace({ type, key, kind = 'personal', hideMembers, anyoneCanRead, ackPublic, session, log }) {
  if (!isNsid(type)) throw new AtagentError('InvalidUri', `Not a Space type: ${type}`, 'A Space type is a name like com.example.lists.list.')
  const policy = policyFor(kind, { hideMembers, anyoneCanRead })
  const allowed = spaceCreateKeys(session.scope, session.did, type)
  if (key === undefined && allowed?.length) {
    throw new AtagentError(
      'KeyNeeded',
      `This sign-in can make ${type} Spaces only with the ${quoted(allowed)}, and no key was given.`,
      `atagent space create ${type} --key ${allowed[0]}`,
    )
  }
  const where = spaceOf(formatSpaceUri({ authority: session.did, type, skey: key ?? newTid() }))
  requireManage(session, where, 'create', { keyGiven: key !== undefined })
  requireOpenAck(policy, null, ackPublic, where.space)
  let reconciled = false
  try {
    await session.call('procedure', 'com.atproto.space.createSpace', { body: { spaceType: where.type, skey: where.skey, policy } })
  } catch (err) {
    if (isXrpc(err, 'SpaceAlreadyExists')) throw new AtagentError('SpaceExists', `${where.space} already exists.`, `Look at it: atagent space show ${where.space}`)
    if (err instanceof XrpcError) throw err
    // No answer came back. The key was chosen before sending, so look.
    const found = await session.call('query', 'com.atproto.space.getSpace', { params: { space: where.space } }).then(
      () => true,
      (lookup) => (isXrpc(lookup, 'SpaceNotFound') ? false : undefined),
    )
    if (found === undefined) {
      const attempt = await record(log, { op: 'space', as: session.did, uri: where.space, action: 'create', kind, outcome: 'unknown' })
      throw new AtagentError('OutcomeUnknown', `The connection failed while making ${where.space}: ${err.message}`, `It may or may not exist${attempt.logId ? ` (the attempt is log entry ${attempt.logId})` : ''}. Look before retrying: atagent space show ${where.space}`)
    }
    if (!found) {
      throw new AtagentError(
        'WriteNotApplied',
        `The connection failed before ${where.space} was made: ${err.message}`,
        `Nothing was made. It is safe to try again: atagent space create ${where.type} --key ${where.skey}${kind === 'members' ? ' --members' : ''}`,
      )
    }
    reconciled = true
  }
  const logged = await record(log, { op: 'space', as: session.did, uri: where.space, action: 'create', kind })
  return { space: where.space, kind, as: session.did, whoCanRead: whoCanRead(policy, session.did), ...(reconciled ? { reconciled } : {}), ...logged }
}

// Whether anyone at all may read a Space. The owner can always tell. A
// member can tell only when the owner publishes the policy; "unknown" is
// the honest answer otherwise.
export async function spaceAccess({ space, session, net, open = (s) => openSpace({ space: s, session, net }) }) {
  const where = spaceOf(space)
  let policy
  if (where.authority === session.did) {
    policy = await currentPolicy(session, where)
  } else {
    // "unknown" is an answer the caller must act on: a Space nobody can see
    // into is not known to be private. `why` says what stood in the way.
    if (!spaceScopeAllows(session.scope, session.did, { ...where, action: 'read' })) return { open: 'unknown', why: 'no-read-permission' }
    const reader = await open(where.space)
    let published
    try {
      published = await reader.repo(where.authority)
    } catch (err) {
      return { open: 'unknown', why: 'unreachable', detail: err.message }
    }
    policy = published.find((r) => r.collection === POLICY_RECORD && r.rkey === 'self')?.value?.policy
    if (!policy) return { open: 'unknown', why: 'not-published' }
  }
  return { open: policy.publicRead === true, whoCanRead: whoCanRead(policy, where.authority) }
}

// Add a member, or change what a member may do.
export async function setMember({ space, member, canWrite, session, log }) {
  const where = spaceOf(space)
  requireOwner(session, where, 'change who is in it')
  if (member === session.did) throw new AtagentError('AlreadyOwner', `${member} owns this Space and always has full access.`)
  requireManage(session, where, 'update')
  const before = (await memberList(session, where)).find((m) => m.did === member)
  const access = { read: true, write: canWrite === true }
  const prev = before ? { read: before.read, write: before.write } : null
  const entry = { op: 'space', as: session.did, uri: where.space, action: 'add', member, ...access, prev }
  await sendChange({ session, log }, where, entry, 'com.atproto.memberspace.putMembers', { space: where.space, members: [{ did: member, ...access }] })
  const logged = await record(log, entry)
  const note = access.write
    ? `${member} can read this Space and add to it.`
    : `${member} can read this Space but cannot add to it. To let them: atagent space add ${where.space} ${member} --can-write`
  return { space: where.space, member: { did: member, ...access }, ...(prev ? { was: prev } : {}), note, ...logged }
}

export async function removeMember({ space, member, confirm, session, log }) {
  const where = spaceOf(space)
  requireOwner(session, where, 'change who is in it')
  requireManage(session, where, 'update')
  const before = (await memberList(session, where)).find((m) => m.did === member)
  if (!before) throw new AtagentError('NotAMember', `${member} is not on the member list of ${where.space}.`, `See who is: atagent space show ${where.space}`)
  if (!confirm) {
    throw new AtagentError(
      'ConfirmNeeded',
      `Removing ${member} from ${where.space} means they can no longer read it, and their records stop counting in it.`,
      'Tell the person who loses access and get their yes, then add --confirm.',
    )
  }
  const prev = { read: before.read, write: before.write }
  const entry = { op: 'space', as: session.did, uri: where.space, action: 'remove', member, prev }
  await sendChange({ session, log }, where, entry, 'com.atproto.memberspace.removeMembers', { space: where.space, dids: [member] })
  const logged = await record(log, entry)
  return {
    space: where.space,
    removed: member,
    note: `${member} can no longer read this Space, and their records no longer count in it. They keep whatever they already read, and their own records stay on their server.`,
    ...logged,
  }
}

// Turn a personal Space into one with a member list, or back.
export async function setSpacePolicy({ space, kind, hideMembers, showMembers, anyoneCanRead, ackPublic, confirm, session, log }) {
  const where = spaceOf(space)
  requireOwner(session, where, 'change its policy')
  requireManage(session, where, 'update')
  const prev = await currentPolicy(session, where)
  const policy = policyFor(kind, { hideMembers, showMembers, anyoneCanRead }, prev)
  requireOpenAck(policy, prev, ackPublic, where.space)
  if (kindOf(prev) === 'managed' && !confirm) {
    throw new AtagentError(
      'ConfirmNeeded',
      `An app decides who is in ${where.space} (${prev.managingApp ?? 'a managing app'}). Changing its policy takes that away from the app, and everyone the app let in loses access.`,
      'Tell the person what changes and get their yes, then add --confirm.',
    )
  }
  if (kindOf(prev) === 'members' && kind !== 'members' && !confirm) {
    const members = await memberList(session, where)
    if (members.length) {
      throw new AtagentError(
        'ConfirmNeeded',
        `Making ${where.space} personal drops its ${members.length} member${members.length === 1 ? '' : 's'}: they lose access, and the list is not kept.`,
        'Tell the person who loses access and get their yes, then add --confirm.',
      )
    }
  }
  const entry = { op: 'space', as: session.did, uri: where.space, action: 'policy', kind, prev }
  await sendChange({ session, log }, where, entry, 'com.atproto.space.updateSpace', { space: where.space, policy })
  const logged = await record(log, entry)
  return { space: where.space, kind, was: kindOf(prev), whoCanRead: whoCanRead(policy, session.did), ...logged }
}

export async function deleteSpace({ space, confirm, session, log }) {
  const where = spaceOf(space)
  requireOwner(session, where, 'delete it')
  requireManage(session, where, 'delete')
  if (!confirm) {
    throw new AtagentError(
      'ConfirmNeeded',
      `Deleting ${where.space} cannot be undone. Every member loses access, and this account's records in it are deleted.`,
      'Tell the person what will be deleted and get their yes, then add --confirm.',
    )
  }
  const entry = { op: 'space', as: session.did, uri: where.space, action: 'delete' }
  try {
    await sendChange({ session, log }, where, entry, 'com.atproto.space.deleteSpace', { space: where.space })
  } catch (err) {
    if (isXrpc(err, 'SpaceNotFound')) throw noSuchSpace(where)
    throw err
  }
  const logged = await record(log, entry)
  return { space: where.space, deleted: true, note: "Other members keep their own records on their own servers, but can no longer read each other's.", ...logged }
}
