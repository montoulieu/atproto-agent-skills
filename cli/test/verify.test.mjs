// Tests for cryptographic verification primitives (DAG-CBOR encoding, signing
// key extraction, MST record proofs) and `atagent get` proof checks.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Secp256k1Keypair, P256Keypair } from '@atproto/crypto'
import { encode as lexEncode } from '@atproto/lex-cbor'
import { encodeCbor, decodeCbor, cidOfCbor } from '../src/car.mjs'
import { signingKeyOf, verifyRecordProof } from '../src/verify.mjs'
import { fakeNet, didDoc } from './helpers.mjs'
import { ALICE, PDS, buildSignedRepoCar, didDocWithKey, runCli } from './support/verify-fixture.mjs'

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
