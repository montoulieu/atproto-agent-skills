import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Secp256k1Keypair, P256Keypair } from '@atproto/crypto'
import { encode as lexEncode } from '@atproto/lex-cbor'
import { encodeCbor, decodeCbor, cidOfCbor, makeCar } from '../src/car.mjs'
import { signingKeyOf, verifyCommit, verifyRecordProof, verifyLabelSignature } from '../src/verify.mjs'
import { run } from '../src/main.mjs'
import { fakeNet, didDoc } from './helpers.mjs'

const ALICE = 'did:plc:aliceverify1234567890'
const AGENT = 'did:plc:agentverify1234567890'
const MOD = 'did:plc:modverify123456789012'
const PDS = 'https://pds.example.test'
const MOD_HOST = 'https://mod.example.test'

async function buildSignedRepoCar({ keypair, did, records, tamperSig = false, tamperRecord = false }) {
  const blocks = new Map()
  const entries = []
  const sorted = [...records].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  let prevKey = ''
  for (const [fullKey, value] of sorted) {
    const recBytes = encodeCbor(value)
    const recCid = cidOfCbor(recBytes)
    blocks.set(recCid, tamperRecord ? encodeCbor({ ...value, tampered: true }) : recBytes)
    let p = 0
    while (p < prevKey.length && p < fullKey.length && prevKey[p] === fullKey[p]) p++
    entries.push({ p, k: Buffer.from(fullKey.slice(p), 'utf8'), v: { $link: recCid }, t: null })
    prevKey = fullKey
  }
  const mstBytes = encodeCbor({ l: null, e: entries })
  const mstCid = cidOfCbor(mstBytes)
  blocks.set(mstCid, mstBytes)

  const unsigned = { did, version: 3, data: { $link: mstCid }, rev: '3kverify00001', prev: null }
  const sig = Uint8Array.from(await keypair.sign(encodeCbor(unsigned)))
  if (tamperSig) sig[0] ^= 0xff
  const commitBytes = encodeCbor({ ...unsigned, sig })
  const commitCid = cidOfCbor(commitBytes)
  blocks.set(commitCid, commitBytes)

  return { car: makeCar([commitCid], blocks), commitCid, mstCid }
}

function didDocWithKey(did, pds, didKey, { fragment = '#atproto', alsoKnownAs = [] } = {}) {
  const multibase = didKey.slice('did:key:'.length)
  return {
    ...didDoc({ did, pds, handle: null }),
    alsoKnownAs,
    verificationMethod: [
      { id: `${did}${fragment}`, type: 'Multikey', controller: did, publicKeyMultibase: multibase },
    ],
  }
}

async function runCli(argv, { net, env = {} }) {
  const out = []
  const err = []
  const code = await run(argv, { net, env, stdout: (s) => out.push(s), stderr: (s) => err.push(s) })
  return { code, stdout: out.join(''), stderr: err.join(''), json: out.length ? JSON.parse(out.join('')) : null }
}

test('encodeCbor matches @atproto/lex-cbor byte-for-byte including DAG-CBOR key sorting and CID links', () => {
  const sample = {
    bb: 1,
    a: 'hello',
    aaa: [true, false, null, -5, 42],
    z: Uint8Array.from([1, 2, 3]),
  }
  assert.deepEqual(Buffer.from(encodeCbor(sample)), Buffer.from(lexEncode(sample)))
  const cid = cidOfCbor(encodeCbor(sample))
  const withLink = { data: { $link: cid }, did: ALICE }
  assert.deepEqual(decodeCbor(encodeCbor(withLink)), withLink)
})

test('signingKeyOf extracts #atproto and #atproto_label Multikey verification methods', async () => {
  const kp = await Secp256k1Keypair.create()
  const doc = didDocWithKey(ALICE, PDS, kp.did())
  assert.equal(signingKeyOf(doc, '#atproto'), kp.did())
  assert.equal(signingKeyOf(doc, '#atproto_label'), null)
})

test('verifyRecordProof verifies valid secp256k1 and p256 MST proofs and rejects tampered signatures or blocks', async () => {
  for (const kp of [await Secp256k1Keypair.create(), await P256Keypair.create()]) {
    const rec = { $type: 'app.bsky.feed.post', text: 'signed hello', createdAt: '2026-12-17T00:00:00Z' }
    const { car } = await buildSignedRepoCar({ keypair: kp, did: ALICE, records: [['app.bsky.feed.post/r1', rec]] })
    const ok = await verifyRecordProof(car, { did: ALICE, collection: 'app.bsky.feed.post', rkey: 'r1', signingKey: kp.did() })
    assert.equal(ok.found, true)
    assert.equal(ok.verified, true)
    assert.deepEqual(ok.value, rec)

    // Missing key in valid signed tree is proven absent.
    const missing = await verifyRecordProof(car, { did: ALICE, collection: 'app.bsky.feed.post', rkey: 'r9', signingKey: kp.did() })
    assert.equal(missing.found, false)
    assert.equal(missing.verified, true)

    // Bad signature fails.
    const badSig = await buildSignedRepoCar({ keypair: kp, did: ALICE, records: [['app.bsky.feed.post/r1', rec]], tamperSig: true })
    await assert.rejects(() => verifyRecordProof(badSig.car, { did: ALICE, collection: 'app.bsky.feed.post', rkey: 'r1', signingKey: kp.did() }), { code: 'RecordUnverified' })

    // Tampered record bytes fail CID verification.
    const badBlock = await buildSignedRepoCar({ keypair: kp, did: ALICE, records: [['app.bsky.feed.post/r1', rec]], tamperRecord: true })
    await assert.rejects(() => verifyRecordProof(badBlock.car, { did: ALICE, collection: 'app.bsky.feed.post', rkey: 'r1', signingKey: kp.did() }), { code: 'RecordUnverified' })
  }
})

test('atagent get verifies public records via sync.getRecord and refuses tampered proofs', async () => {
  const kp = await Secp256k1Keypair.create()
  const rec = { $type: 'app.bsky.feed.post', text: 'verified post', createdAt: '2026-12-17T00:00:00Z' }
  const good = await buildSignedRepoCar({ keypair: kp, did: ALICE, records: [['app.bsky.feed.post/3k1', rec]] })
  const bad = await buildSignedRepoCar({ keypair: kp, did: ALICE, records: [['app.bsky.feed.post/3k1', rec]], tamperSig: true })
  const syncUrl = `${PDS}/xrpc/com.atproto.sync.getRecord?did=${encodeURIComponent(ALICE)}&collection=app.bsky.feed.post&rkey=3k1`

  const goodNet = fakeNet({
    http: {
      [`https://plc.test/${ALICE}`]: didDocWithKey(ALICE, PDS, kp.did()),
      [syncUrl]: new Response(good.car, { status: 200, headers: { 'content-type': 'application/vnd.ipld.car' } }),
    },
  })
  const ok = await runCli(['get', `at://${ALICE}/app.bsky.feed.post/3k1`], { net: goodNet })
  assert.equal(ok.code, 0)
  assert.equal(ok.json.verified, true)
  assert.deepEqual(ok.json.value, rec)

  const badNet = fakeNet({
    http: {
      [`https://plc.test/${ALICE}`]: didDocWithKey(ALICE, PDS, kp.did()),
      [syncUrl]: new Response(bad.car, { status: 200, headers: { 'content-type': 'application/vnd.ipld.car' } }),
    },
  })
  const refused = await runCli(['get', `at://${ALICE}/app.bsky.feed.post/3k1`], { net: badNet })
  assert.equal(refused.code, 1)
  assert.match(refused.stderr, /"RecordUnverified"/)
})

// A server that will not hand over a signed proof must not get its unsigned
// answer passed off as checked.
test('atagent get marks a record unverified, with a note, when the server gives no signed proof', async () => {
  const kp = await Secp256k1Keypair.create()
  const forged = { $type: 'app.bsky.feed.post', text: 'forged by the server', createdAt: '2026-12-17T00:00:00Z' }
  const syncUrl = `${PDS}/xrpc/com.atproto.sync.getRecord?did=${encodeURIComponent(ALICE)}&collection=app.bsky.feed.post&rkey=3k1`
  const repoUrl = `${PDS}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(ALICE)}&collection=app.bsky.feed.post&rkey=3k1`
  const answers = {
    '501': Response.json({ error: 'MethodNotImplemented', message: 'nope' }, { status: 501 }),
    throws: new Error('connect ECONNRESET'),
    '404 other': Response.json({ error: 'NotHere', message: 'nope' }, { status: 404 }),
    '400 other': Response.json({ error: 'InvalidRequest', message: 'nope' }, { status: 400 }),
  }
  for (const [name, answer] of Object.entries(answers)) {
    const net = fakeNet({
      http: {
        [`https://plc.test/${ALICE}`]: didDocWithKey(ALICE, PDS, kp.did()),
        [syncUrl]: answer,
        [repoUrl]: { uri: `at://${ALICE}/app.bsky.feed.post/3k1`, cid: 'bafyforged', value: forged },
      },
    })
    const res = await runCli(['get', `at://${ALICE}/app.bsky.feed.post/3k1`], { net })
    assert.equal(res.code, 0, name)
    assert.equal(res.json.verified, false, name)
    assert.equal(typeof res.json.unverifiedReason, 'string', name)
    assert.ok(res.json.unverifiedReason.length > 0, name)
    assert.match(res.stderr, /^note: .*not checked against .*signature/m, name)
  }
})

test('atagent get marks a record unverified when no signing key can be had', async () => {
  const rec = { $type: 'app.bsky.feed.post', text: 'plain', createdAt: '2026-12-17T00:00:00Z' }
  const repoUrl = `${PDS}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(ALICE)}&collection=app.bsky.feed.post&rkey=3k1`
  const keyless = fakeNet({
    http: {
      [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, pds: PDS, handle: null }),
      [repoUrl]: { uri: `at://${ALICE}/app.bsky.feed.post/3k1`, cid: 'bafyplain', value: rec },
    },
  })
  const noKey = await runCli(['get', `at://${ALICE}/app.bsky.feed.post/3k1`], { net: keyless })
  assert.equal(noKey.code, 0)
  assert.equal(noKey.json.verified, false)
  assert.match(noKey.json.unverifiedReason, /signing key/)
  assert.match(noKey.stderr, /^note: .*not checked/m)

  // The DID document answers once (to find the server), then fails.
  const kp = await Secp256k1Keypair.create()
  let calls = 0
  const flaky = fakeNet({
    http: {
      [`https://plc.test/${ALICE}`]: () => (calls++ === 0 ? Response.json(didDocWithKey(ALICE, PDS, kp.did())) : new Response('down', { status: 500 })),
      [repoUrl]: { uri: `at://${ALICE}/app.bsky.feed.post/3k1`, cid: 'bafyplain', value: rec },
    },
  })
  const noDoc = await runCli(['get', `at://${ALICE}/app.bsky.feed.post/3k1`], { net: flaky })
  assert.equal(noDoc.code, 0)
  assert.equal(noDoc.json.verified, false)
  assert.match(noDoc.json.unverifiedReason, /DID document/)
  assert.match(noDoc.stderr, /^note: .*not checked/m)
})

test('atagent agent never confirms an agent from an endorsement it could not check', async () => {
  const kp = await Secp256k1Keypair.create()
  const syncUrl = `${PDS}/xrpc/com.atproto.sync.getRecord?did=${encodeURIComponent(ALICE)}&collection=link.ident.endorsement&rkey=${encodeURIComponent(AGENT)}`
  const repoUrl = `${PDS}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(ALICE)}&collection=link.ident.endorsement&rkey=${encodeURIComponent(AGENT)}`
  const agentDoc = { ...didDoc({ did: AGENT, pds: PDS, handle: null }), alsoKnownAs: [`https://ident.link/agent-of/${ALICE}`] }
  const forged = { uri: `at://${ALICE}/link.ident.endorsement/${AGENT}`, cid: 'bafyforged', value: { $type: 'link.ident.endorsement', agent: AGENT } }
  for (const answer of [Response.json({ error: 'MethodNotImplemented' }, { status: 501 }), new Error('connect ECONNRESET')]) {
    const res = await runCli(['agent', AGENT], {
      net: fakeNet({
        http: {
          [`https://plc.test/${AGENT}`]: agentDoc,
          [`https://plc.test/${ALICE}`]: didDocWithKey(ALICE, PDS, kp.did()),
          [syncUrl]: answer,
          [repoUrl]: forged,
        },
      }),
    })
    assert.equal(res.code, 0)
    assert.equal(res.json.isAgent, false)
    assert.equal(res.json.principals[0].status, 'unverified')
    assert.match(res.json.principals[0].reason, /could not be checked against .*signature/)
    assert.equal(res.json.principals[0].verified, undefined)
  }
})

test('atagent agent verifies owner endorsement signatures and rejects forged proofs', async () => {
  const kp = await Secp256k1Keypair.create()
  const endorsement = { $type: 'link.ident.endorsement', agent: AGENT }
  const good = await buildSignedRepoCar({ keypair: kp, did: ALICE, records: [[`link.ident.endorsement/${AGENT}`, endorsement]] })
  const bad = await buildSignedRepoCar({ keypair: kp, did: ALICE, records: [[`link.ident.endorsement/${AGENT}`, endorsement]], tamperSig: true })
  const syncUrl = `${PDS}/xrpc/com.atproto.sync.getRecord?did=${encodeURIComponent(ALICE)}&collection=link.ident.endorsement&rkey=${encodeURIComponent(AGENT)}`
  const agentDoc = { ...didDoc({ did: AGENT, pds: PDS, handle: null }), alsoKnownAs: [`https://ident.link/agent-of/${ALICE}`] }

  const goodRes = await runCli(['agent', AGENT], {
    net: fakeNet({
      http: {
        [`https://plc.test/${AGENT}`]: agentDoc,
        [`https://plc.test/${ALICE}`]: didDocWithKey(ALICE, PDS, kp.did()),
        [syncUrl]: new Response(good.car, { status: 200, headers: { 'content-type': 'application/vnd.ipld.car' } }),
      },
    }),
  })
  assert.equal(goodRes.code, 0)
  assert.equal(goodRes.json.isAgent, true)
  assert.equal(goodRes.json.principals[0].status, 'confirmed')
  assert.equal(goodRes.json.principals[0].verified, true)

  const badRes = await runCli(['agent', AGENT], {
    net: fakeNet({
      http: {
        [`https://plc.test/${AGENT}`]: agentDoc,
        [`https://plc.test/${ALICE}`]: didDocWithKey(ALICE, PDS, kp.did()),
        [syncUrl]: new Response(bad.car, { status: 200, headers: { 'content-type': 'application/vnd.ipld.car' } }),
      },
    }),
  })
  assert.equal(badRes.code, 0)
  assert.equal(badRes.json.isAgent, false)
  assert.equal(badRes.json.principals[0].status, 'unconfirmed')
})

test('atagent export verifies the repository commit signature and rejects a forged commit', async () => {
  const kp = await Secp256k1Keypair.create()
  const rec = { $type: 'app.bsky.feed.post', text: 'archive me', createdAt: '2026-12-17T00:00:00Z' }
  const good = await buildSignedRepoCar({ keypair: kp, did: ALICE, records: [['app.bsky.feed.post/1', rec]] })
  const bad = await buildSignedRepoCar({ keypair: kp, did: ALICE, records: [['app.bsky.feed.post/1', rec]], tamperSig: true })
  const repoUrl = `${PDS}/xrpc/com.atproto.sync.getRepo?did=${encodeURIComponent(ALICE)}`
  const blobsUrl = `${PDS}/xrpc/com.atproto.sync.listBlobs?did=${encodeURIComponent(ALICE)}&limit=1000`

  const outGood = join(await mkdtemp(join(tmpdir(), 'atagent-exp-good-')), 'backup')
  const ok = await runCli(['export', ALICE, '--out', outGood], {
    net: fakeNet({
      http: {
        [`https://plc.test/${ALICE}`]: didDocWithKey(ALICE, PDS, kp.did()),
        [repoUrl]: new Response(good.car, { status: 200, headers: { 'content-type': 'application/vnd.ipld.car' } }),
        [blobsUrl]: { cids: [] },
      },
    }),
  })
  assert.equal(ok.code, 0)
  assert.equal(ok.json.signatureVerified, true)

  const outBad = join(await mkdtemp(join(tmpdir(), 'atagent-exp-bad-')), 'backup')
  const failed = await runCli(['export', ALICE, '--out', outBad], {
    net: fakeNet({
      http: {
        [`https://plc.test/${ALICE}`]: didDocWithKey(ALICE, PDS, kp.did()),
        [repoUrl]: new Response(bad.car, { status: 200, headers: { 'content-type': 'application/vnd.ipld.car' } }),
        [blobsUrl]: { cids: [] },
      },
    }),
  })
  assert.equal(failed.code, 1)
  assert.match(failed.stderr, /"ExportUnverified"/)
})

test('verifyLabelSignature and atagent labels verify signed labels and drop forged signatures', async () => {
  const kp = await Secp256k1Keypair.create()
  const unsignedValid = { ver: 1, src: MOD, uri: ALICE, val: 'spam', cts: '2026-12-17T00:00:00Z' }
  const goodSig = Uint8Array.from(await kp.sign(encodeCbor(unsignedValid)))
  const badSig = Uint8Array.from(goodSig)
  badSig[0] ^= 0xff

  const validLabel = { ...unsignedValid, sig: { $bytes: Buffer.from(goodSig).toString('base64') } }
  const forgedLabel = { ver: 1, src: MOD, uri: ALICE, val: '!hide', cts: '2026-12-17T00:00:00Z', sig: { $bytes: Buffer.from(badSig).toString('base64') } }

  assert.equal(await verifyLabelSignature(validLabel, kp.did()), 'valid')
  assert.equal(await verifyLabelSignature(forgedLabel, kp.did()), 'invalid')
  assert.equal(await verifyLabelSignature(unsignedValid, kp.did()), 'unsigned')

  const modDoc = {
    ...didDocWithKey(MOD, PDS, kp.did(), { fragment: '#atproto_label' }),
    service: [{ id: '#atproto_labeler', type: 'AtprotoLabeler', serviceEndpoint: MOD_HOST }],
  }
  const net = fakeNet({
    http: {
      [`https://plc.test/${MOD}`]: modDoc,
    },
  })
  const origFetch = net.fetch
  net.fetch = async (url, init) => {
    if (String(url).startsWith(`${MOD_HOST}/xrpc/com.atproto.label.queryLabels`)) {
      return Response.json({ labels: [validLabel, forgedLabel] })
    }
    return origFetch(url, init)
  }
  const res = await runCli(['labels', ALICE, '--labeler', MOD], { net })
  assert.equal(res.code, 0)
  assert.equal(res.json.labels.length, 1)
  assert.equal(res.json.labels[0].val, 'spam')
  assert.equal(res.json.labels[0].verified, true)
  assert.equal(res.json.unverified, 1)
  assert.match(res.stderr, /failed signature verification/i)
})
