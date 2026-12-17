// A stand-in for the servers behind a Space, for tests. It is built from the
// server half of the official library, so the tool's requests are checked the
// way a real server checks them: the credential's signature, the request
// signature bound to it, and the audience. Repos are served as real archives
// with real MACs, so the tool's verification is exercised too.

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
import { XrpcError } from '../src/xrpc.mjs'

const PLC = 'https://plc.test'
const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers })
const fail = (error, message = error, status = 400) => json({ error, message }, status)

// world.accounts: did -> { pds, signing, kem }
// world.spaces:   space address -> { policy, members: Map(did -> { read, write }), removed: Set(did), deleted }
// world.repos:    `${space}|${did}` -> Map(`${collection}/${rkey}` -> record)
export async function spaceWorld(people, handles = {}) {
  const world = { accounts: new Map(), spaces: new Map(), repos: new Map(), delegations: new Map(), down: new Set(), tamper: new Set(), requests: [] }
  const handleOf = (did) => Object.keys(handles).find((handle) => handles[handle] === did)
  for (const [did, pds] of Object.entries(people)) {
    world.accounts.set(did, { pds, signing: await Secp256k1Keypair.create(), kem: await P256Keypair.create() })
  }

  world.addSpace = (space, { policy = { $type: 'com.atproto.personalspace.policy' }, members = {} } = {}) => {
    world.spaces.set(space, { policy, members: new Map(Object.entries(members)), removed: new Set(), deleted: false })
  }
  world.put = (space, did, collection, rkey, record) => {
    const key = `${space}|${did}`
    if (!world.repos.has(key)) world.repos.set(key, new Map())
    world.repos.get(key).set(`${collection}/${rkey}`, record)
  }
  const ownerOf = (space) => space.split('/')[1]
  const canRead = (space, did) => {
    const s = world.spaces.get(space)
    return !!s && (did === ownerOf(space) || s.members.get(did)?.read === true || s.policy.publicRead === true)
  }
  const writers = (space) => {
    const s = world.spaces.get(space)
    const out = []
    for (const key of world.repos.keys()) {
      const [sp, did] = key.split('|')
      if (sp !== space) continue
      if (did === ownerOf(space) || s.members.get(did)?.write || s.removed.has(did)) out.push(did)
    }
    // An account the owner's server still lists, though its own server holds nothing.
    for (const did of s.stillListed ?? []) if (!out.includes(did)) out.push(did)
    return out
  }

  async function repoState(space, did) {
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

  // Check a request made with a Space credential the way a server does.
  async function credentialAuth(headers, space, audience) {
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

  function mac(headers, profile, did) {
    const request = parseMacRequest(headers['accept-signature'], profile)
    if (!request) return null
    let kem = world.accounts.get(did).kem
    return { ...request, sharedSecret: decapsulate(kem, request.keyShare) }
  }

  const net = {
    plcUrl: PLC,
    resolveTxt: async (name) => {
      const handle = name.replace(/^_atproto\./, '')
      if (name.startsWith('_atproto.') && handles[handle]) return [[`did=${handles[handle]}`]]
      throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' })
    },
    async fetch(input, init = {}) {
      const url = new URL(String(input))
      const headers = Object.fromEntries([...new Headers(init.headers ?? {})].map(([k, v]) => [k.toLowerCase(), v]))
      world.requests.push({ url: url.href, method: init.method ?? 'GET', headers })

      if (url.origin === PLC) {
        const did = decodeURIComponent(url.pathname.slice(1))
        const account = world.accounts.get(did)
        if (!account) return new Response('not found', { status: 404 })
        return json({
          id: did,
          alsoKnownAs: handleOf(did) ? [`at://${handleOf(did)}`] : [],
          verificationMethod: [
            { id: `${did}#atproto`, type: 'Multikey', controller: did, publicKeyMultibase: account.signing.did().slice('did:key:'.length) },
            ...(account.kem ? [{ id: `${did}#atproto_kem`, type: 'Multikey', controller: did, publicKeyMultibase: account.kem.did().slice('did:key:'.length) }] : []),
          ],
          service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: account.pds }],
        })
      }

      if (world.down.has(url.origin)) throw new TypeError('fetch failed')
      const nsid = url.pathname.replace('/xrpc/', '')
      const q = Object.fromEntries(url.searchParams)

      if (nsid === 'com.atproto.space.authorizeSpaceSync') {
        const body = JSON.parse(init.body)
        const s = world.spaces.get(body.space)
        if (s?.deleted) return fail('SpaceDeleted', 'Space has been deleted')
        const who = world.delegations.get(body.delegationToken)
        world.delegations.delete(body.delegationToken)
        if (!who || who.space !== body.space || !canRead(body.space, who.did)) return fail('SpaceNotFound', 'Space not found')
        const owner = ownerOf(body.space)
        if (world.accounts.get(owner).pds !== url.origin) return fail('SpaceNotFound', 'Space not found')
        const credential = await createSpaceCredential({ iss: owner, sub: body.space, keyId: body.credentialKey, keypair: world.accounts.get(owner).signing })
        return json({ credential, spaceRev: '3kaaaaaaaaa2s' })
      }

      if (nsid === 'com.atproto.space.listWriters') {
        const refused = await credentialAuth(headers, q.space, ownerOf(q.space))
        if (refused) return refused
        const s = world.spaces.get(q.space)
        const repos = writers(q.space).map((did) =>
          s.removed.has(did)
            ? { $type: 'com.atproto.space.defs#repoRemoved', repo: did, spaceRev: '3kaaaaaaaaa2s' }
            : { $type: 'com.atproto.space.defs#repoWrite', repo: did, repoRev: '3kaaaaaaaaa2a', data: { $bytes: 'AA' }, spaceRev: '3kaaaaaaaaa2s' },
        )
        // Two pages, to exercise the cursor.
        if (!q.cursor && repos.length > 1) return json({ repos: repos.slice(0, 1), cursor: 'page2' })
        return json({ repos: q.cursor ? repos.slice(1) : repos })
      }

      if (nsid === 'com.atproto.space.getRepo') {
        const refused = await credentialAuth(headers, q.space, q.repo)
        if (refused) return refused
        const request = mac(headers, COMMIT_MAC_PROFILE, q.repo)
        if (!request) return fail('InvalidSpaceMac', 'A MAC must be requested')
        if (world.failRepo === q.repo) return fail('InternalServerError', 'Internal Server Error', 500)
        const state = await repoState(q.space, q.repo)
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

      if (nsid === 'com.atproto.space.getRecord') {
        const refused = await credentialAuth(headers, q.space, q.repo)
        if (refused) return refused
        const request = mac(headers, RECORD_MAC_PROFILE, q.repo)
        if (!request) return fail('InvalidSpaceMac', 'A MAC must be requested')
        const value = world.repos.get(`${q.space}|${q.repo}`)?.get(`${q.collection}/${q.rkey}`)
        if (!value) return fail('RecordNotFound', 'Could not locate record')
        const { cid } = await serializeRecord(q.collection, q.rkey, jsonToLex(value))
        const uri = `${q.space}/${q.repo}/${q.collection}/${q.rkey}`
        const shown = world.tamper.has(q.repo) ? { ...value, text: 'forged' } : value
        return json({ uri, cid: cid.toString(), value: shown }, 200, createRecordMacHeaders(uri, cid, request).headers)
      }

      return new Response('Not Found', { status: 404 })
    },
  }

  // A signed-in account on its own server, for the calls that use the account's
  // own sign-in rather than a Space credential.
  world.session = (did, { scope, handle = null } = {}) => {
    const calls = []
    let tokens = 0
    const refuse = (error, message = error) => {
      throw new XrpcError({ status: 400, error, message })
    }
    return {
      did,
      handle,
      scope,
      calls,
      pds: world.accounts.get(did).pds,
      async call(kind, nsid, { params, body } = {}) {
        calls.push({ kind, nsid, params, body })
        const input = params ?? body ?? {}
        const s = input.space ? world.spaces.get(input.space) : null
        const own = (space) => space.split('/')[1] === did
        switch (nsid) {
          case 'com.atproto.space.getDelegationToken': {
            const token = `delegation-${did}-${++tokens}`
            world.delegations.set(token, { did, space: input.space })
            return { token }
          }
          case 'com.atproto.space.listRecords': {
            if (input.repo !== did) refuse('RepoNotFound', `Could not find repo for DID: ${input.repo}`)
            const all = [...(world.repos.get(`${input.space}|${did}`) ?? [])].sort(([a], [b]) => (a < b ? -1 : 1))
            const start = input.cursor ? Number(input.cursor) : 0
            const page = all
              .slice(start, start + 2)
              .map(([path, value]) => ({ collection: path.split('/')[0], rkey: path.split('/')[1], cid: `cid-${path}`, value }))
              .filter((r) => !input.collection || r.collection === input.collection)
            return { records: page, ...(start + 2 < all.length ? { cursor: String(start + 2) } : {}) }
          }
          case 'com.atproto.space.getRecord': {
            if (input.repo !== did) refuse('RepoNotFound')
            const value = world.repos.get(`${input.space}|${did}`)?.get(`${input.collection}/${input.rkey}`)
            if (!value) refuse('RecordNotFound')
            return { uri: `${input.space}/${did}/${input.collection}/${input.rkey}`, cid: `cid-${input.collection}/${input.rkey}`, value }
          }
          case 'com.atproto.space.createRecord':
          case 'com.atproto.space.putRecord': {
            if (input.repo !== did) refuse('InvalidRequest', 'repo must be the signed-in account')
            if (own(input.space) && !s) refuse('SpaceNotFound', 'Space not found')
            world.put(input.space, did, input.collection, input.rkey, input.record)
            return { uri: `${input.space}/${did}/${input.collection}/${input.rkey}`, cid: `cid-${input.collection}/${input.rkey}` }
          }
          case 'com.atproto.space.deleteRecord':
            world.repos.get(`${input.space}|${did}`)?.delete(`${input.collection}/${input.rkey}`)
            return undefined
          case 'com.atproto.space.listSpaces': {
            const spaces = [...world.spaces.keys()].filter((space) => {
              const [, owner, type] = space.split('/')
              if (input.spaceDid && owner !== input.spaceDid) return false
              if (input.spaceType && type !== input.spaceType) return false
              return owner === did || world.repos.has(`${space}|${did}`)
            })
            return { spaces: spaces.map((space) => ({ space, ...(world.repos.has(`${space}|${did}`) ? { repoRev: '3kaaaaaaaaa2a' } : {}) })) }
          }
          case 'com.atproto.space.getSpace':
            if (!s || s.deleted) refuse('SpaceNotFound', 'Space not found')
            if (!own(input.space)) refuse('NotAuthorized', 'Not the space authority')
            return { space: input.space, policy: s.policy }
          case 'com.atproto.memberspace.listMembers': {
            if (!s) refuse('SpaceNotFound', 'Space not found')
            if (!own(input.space)) refuse('NotAuthorized', 'Not the space authority')
            if (s.policy.$type !== 'com.atproto.memberspace.policy') refuse('PolicyMismatch', 'Not a memberspace')
            return { members: [...s.members].map(([member, access]) => ({ did: member, ...access })) }
          }
          case 'com.atproto.space.createSpace': {
            const space = `at:space/${did}/${input.spaceType}/${input.skey}`
            if (world.spaces.has(space)) refuse('SpaceAlreadyExists', 'Space already exists')
            world.addSpace(space, { policy: input.policy })
            return { space }
          }
          case 'com.atproto.space.updateSpace':
            if (!s) refuse('SpaceNotFound', 'Space not found')
            if (!own(input.space)) refuse('NotAuthorized', 'Not the space authority')
            if (s.policy.$type !== input.policy.$type) s.members.clear()
            s.policy = input.policy
            return undefined
          case 'com.atproto.space.deleteSpace':
            if (!s) refuse('SpaceNotFound', 'Space not found')
            if (!own(input.space)) refuse('NotAuthorized', 'Not the space authority')
            world.spaces.delete(input.space)
            return undefined
          case 'com.atproto.memberspace.putMembers':
            if (!s) refuse('SpaceNotFound', 'Space not found')
            if (!own(input.space)) refuse('NotAuthorized', 'Not the space authority')
            if (s.policy.$type !== 'com.atproto.memberspace.policy') refuse('PolicyMismatch', 'Not a memberspace')
            for (const { did: member, read, write } of input.members) s.members.set(member, { read, write })
            return undefined
          case 'com.atproto.memberspace.removeMembers':
            if (!s) refuse('SpaceNotFound', 'Space not found')
            if (!own(input.space)) refuse('NotAuthorized', 'Not the space authority')
            if (s.policy.$type !== 'com.atproto.memberspace.policy') refuse('PolicyMismatch', 'Not a memberspace')
            for (const member of input.dids) s.members.delete(member)
            return undefined
          default:
            throw new Error(`unexpected call ${nsid}`)
        }
      },
    }
  }

  world.net = net
  return world
}
