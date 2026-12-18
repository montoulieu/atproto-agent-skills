// Shared fixture for cryptographic verification tests: test DIDs/hosts,
// signed repository CAR builder, DID document helper, and CLI runner.

import { encodeCbor, cidOfCbor, makeCar } from '../../src/car.mjs'
import { run } from '../../src/main.mjs'
import { didDoc } from '../helpers.mjs'

export const ALICE = 'did:plc:aliceverify1234567890'
export const AGENT = 'did:plc:agentverify1234567890'
export const MOD = 'did:plc:modverify123456789012'
export const PDS = 'https://pds.example.test'
export const MOD_HOST = 'https://mod.example.test'

export async function buildSignedRepoCar({ keypair, did, records, tamperSig = false, tamperRecord = false }) {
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

export function didDocWithKey(did, pds, didKey, { fragment = '#atproto', alsoKnownAs = [] } = {}) {
  const multibase = didKey.slice('did:key:'.length)
  return {
    ...didDoc({ did, pds, handle: null }),
    alsoKnownAs,
    verificationMethod: [
      { id: `${did}${fragment}`, type: 'Multikey', controller: did, publicKeyMultibase: multibase },
    ],
  }
}

export async function runCli(argv, { net, env = {} }) {
  const out = []
  const err = []
  const code = await run(argv, { net, env, stdout: (s) => out.push(s), stderr: (s) => err.push(s) })
  return { code, stdout: out.join(''), stderr: err.join(''), json: out.length ? JSON.parse(out.join('')) : null }
}
