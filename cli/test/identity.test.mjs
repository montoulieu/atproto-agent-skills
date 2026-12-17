import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveHandle, resolveDid, describeIdentity, declaredPrincipals, checkAgentBinding } from '../src/identity.mjs'
import { fakeNet, didDoc, xrpcError, getRecordUrl } from './helpers.mjs'

const ALICE = 'did:plc:alice111'
const AGENT = 'did:plc:agent222'
const PDS = 'https://pds.test'

test('resolveHandle reads the DNS TXT record', async () => {
  const net = fakeNet({ txt: { '_atproto.alice.test': [`did=${ALICE}`] } })
  assert.equal(await resolveHandle('alice.test', net), ALICE)
})

test('resolveHandle falls back to the HTTPS well-known file', async () => {
  const net = fakeNet({ http: { 'https://alice.test/.well-known/atproto-did': `${ALICE}\n` } })
  assert.equal(await resolveHandle('alice.test', net), ALICE)
})

test('resolveHandle returns null when the handle resolves nowhere', async () => {
  assert.equal(await resolveHandle('nobody.test', fakeNet()), null)
})

test('resolveHandle refuses two TXT records that disagree', async () => {
  const net = fakeNet({ txt: { '_atproto.alice.test': [`did=${ALICE}`, 'did=did:plc:other'] } })
  await assert.rejects(resolveHandle('alice.test', net), /more than one/i)
})

test('resolveDid fetches a did:plc document from the PLC directory', async () => {
  const doc = didDoc({ did: ALICE, handle: 'alice.test', pds: PDS })
  const net = fakeNet({ http: { [`https://plc.test/${ALICE}`]: doc } })
  assert.deepEqual(await resolveDid(ALICE, net), doc)
})

test('resolveDid fetches a did:web document from the domain', async () => {
  const doc = didDoc({ did: 'did:web:alice.test', handle: 'alice.test', pds: PDS })
  const net = fakeNet({ http: { 'https://alice.test/.well-known/did.json': doc } })
  assert.deepEqual(await resolveDid('did:web:alice.test', net), doc)
})

test('resolveDid rejects a document whose id is a different DID', async () => {
  const net = fakeNet({ http: { [`https://plc.test/${ALICE}`]: didDoc({ did: 'did:plc:mallory' }) } })
  await assert.rejects(resolveDid(ALICE, net), /does not match/i)
})

test('describeIdentity verifies a handle in both directions', async () => {
  const net = fakeNet({
    txt: { '_atproto.alice.test': [`did=${ALICE}`] },
    http: { [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, handle: 'alice.test', pds: PDS }) },
  })
  assert.deepEqual(await describeIdentity('alice.test', net), {
    did: ALICE,
    handle: 'alice.test',
    handleVerified: true,
    pds: PDS,
    agentOf: [],
  })
})

test('describeIdentity marks a handle unverified when it does not resolve back', async () => {
  const net = fakeNet({
    http: { [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, handle: 'alice.test', pds: PDS }) },
  })
  const who = await describeIdentity(ALICE, net)
  assert.equal(who.handle, 'alice.test')
  assert.equal(who.handleVerified, false)
})

test('describeIdentity marks a handle unverified when the DID document does not claim it', async () => {
  const net = fakeNet({
    txt: { '_atproto.alice.test': [`did=${ALICE}`] },
    http: { [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, handle: 'someone-else.test', pds: PDS }) },
  })
  const who = await describeIdentity('alice.test', net)
  assert.equal(who.did, ALICE)
  assert.equal(who.handleVerified, false)
})

test('describeIdentity throws when a handle resolves nowhere', async () => {
  await assert.rejects(describeIdentity('nobody.test', fakeNet()), /could not resolve/i)
})

test('declaredPrincipals lists each agent-of entry once and ignores junk', () => {
  const doc = didDoc({
    did: AGENT,
    handle: 'agent.test',
    alsoKnownAs: [
      `https://ident.link/agent-of/${ALICE}`,
      `https://ident.link/agent-of/${ALICE}`,
      'https://ident.link/agent-of/not-a-did',
      'https://example.com/agent-of/did:plc:nope',
    ],
  })
  assert.deepEqual(declaredPrincipals(doc), [ALICE])
})

function bindingNet({ endorsement }) {
  return fakeNet({
    http: {
      [`https://plc.test/${AGENT}`]: didDoc({
        did: AGENT,
        handle: 'agent.test',
        pds: PDS,
        alsoKnownAs: [`https://ident.link/agent-of/${ALICE}`],
      }),
      [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, handle: 'alice.test', pds: PDS }),
      [getRecordUrl(PDS, ALICE, 'link.ident.endorsement', AGENT)]: endorsement,
    },
  })
}

// Confirmation needs the owner's signature: see verify.test.mjs.
test('checkAgentBinding does not confirm an endorsement it could not check against a signature', async () => {
  const net = bindingNet({
    endorsement: {
      uri: `at://${ALICE}/link.ident.endorsement/${AGENT}`,
      cid: 'bafyendorse',
      value: { $type: 'link.ident.endorsement', agent: AGENT },
    },
  })
  const result = await checkAgentBinding(AGENT, net)
  assert.equal(result.isAgent, false)
  assert.equal(result.principals[0].status, 'unverified')
  assert.match(result.principals[0].reason, /signing key/)
})

test('checkAgentBinding leaves a declaration unconfirmed when there is no endorsement', async () => {
  const net = bindingNet({ endorsement: xrpcError('RecordNotFound') })
  const result = await checkAgentBinding(AGENT, net)
  assert.equal(result.isAgent, false)
  assert.equal(result.principals[0].status, 'unconfirmed')
  assert.match(result.principals[0].reason, /no endorsement/i)
})

test('checkAgentBinding leaves a declaration unconfirmed when the endorsement names another agent', async () => {
  const net = bindingNet({
    endorsement: { uri: 'x', cid: 'y', value: { $type: 'link.ident.endorsement', agent: 'did:plc:other' } },
  })
  const result = await checkAgentBinding(AGENT, net)
  assert.equal(result.isAgent, false)
  assert.match(result.principals[0].reason, /different agent/i)
})

test('checkAgentBinding reports unknown, not a denial, when the principal cannot be reached', async () => {
  const net = bindingNet({ endorsement: new Error('connect ECONNREFUSED') })
  const result = await checkAgentBinding(AGENT, net)
  assert.equal(result.isAgent, false)
  assert.equal(result.principals[0].status, 'unknown')
})

test('checkAgentBinding says an account with no declaration is not an agent', async () => {
  const net = fakeNet({
    http: { [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, handle: 'alice.test', pds: PDS }) },
  })
  const result = await checkAgentBinding(ALICE, net)
  assert.equal(result.isAgent, false)
  assert.deepEqual(result.principals, [])
})

// --- what a DID document says is data from a stranger ---

test('a DID document cannot claim something that is not a handle', async () => {
  const net = fakeNet({
    http: { [`https://plc.test/${ALICE}`]: { id: ALICE, alsoKnownAs: ['at://evil.example/@alice.bsky.social'], service: [] } },
  })
  const who = await describeIdentity(ALICE, net)
  assert.equal(who.handle, null)
  assert.equal(who.handleVerified, false)
  assert.equal(net.requests.some((r) => r.url.includes('evil.example')), false)
})

test('resolveDid takes only a bare host for did:web, never a path', async () => {
  const net = fakeNet()
  for (const did of ['did:web:shared-host.example%2Fusers%2Fmallory', 'did:web:host.example%3Fx', 'did:web:user%40host.example', 'did:web:host.example%3A8443']) {
    await assert.rejects(resolveDid(did, net), { code: 'UnsupportedDid' }, did)
  }
  assert.equal(net.requests.length, 0)
})

test('an agent cannot be its own owner', async () => {
  const net = fakeNet({
    http: {
      [`https://plc.test/${AGENT}`]: didDoc({ did: AGENT, handle: 'agent.test', pds: PDS, alsoKnownAs: [`https://ident.link/agent-of/${AGENT}`] }),
      [getRecordUrl(PDS, AGENT, 'link.ident.endorsement', AGENT)]: { uri: `at://${AGENT}/link.ident.endorsement/${AGENT}`, cid: 'c', value: { agent: AGENT } },
    },
    txt: { '_atproto.agent.test': [`did=${AGENT}`] },
  })
  const result = await checkAgentBinding(AGENT, net)
  assert.equal(result.isAgent, false)
  assert.equal(result.principals[0].status, 'unconfirmed')
  assert.match(result.principals[0].reason, /itself/)
})
