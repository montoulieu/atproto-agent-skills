// Tests for cryptographic verification in `atagent agent` endorsements,
// `atagent export` repository commits, and `atagent labels` signatures.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Secp256k1Keypair } from '@atproto/crypto'
import { encodeCbor } from '../src/car.mjs'
import { verifyLabelSignature } from '../src/verify.mjs'
import { fakeNet, didDoc } from './helpers.mjs'
import { ALICE, AGENT, MOD, PDS, MOD_HOST, buildSignedRepoCar, didDocWithKey, runCli } from './support/verify-fixture.mjs'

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
