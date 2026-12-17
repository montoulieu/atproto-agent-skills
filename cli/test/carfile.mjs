// Builds small repository archives (CAR files) for tests, with the encoder
// the atproto libraries use.

import { encode, cidForLex } from '@atproto/lex-cbor'
import { jsonToLex } from '@atproto/lex-json'
import { createHash } from 'node:crypto'

function varint(n) {
  const out = []
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80)
    n = Math.floor(n / 128)
  }
  out.push(n)
  return Uint8Array.from(out)
}

const cat = (parts) => Buffer.concat(parts.map((p) => Buffer.from(p)))

async function block(value) {
  const lex = jsonToLex(value)
  return { cid: await cidForLex(lex), data: encode(lex) }
}

export function car(roots, blocks) {
  const header = encode(jsonToLex({ version: 1, roots: roots.map((cid) => ({ $link: String(cid) })) }))
  const parts = [varint(header.length), header]
  for (const { cid, data } of blocks) {
    const id = cid.bytes
    parts.push(varint(id.length + data.length), id, data)
  }
  return cat(parts)
}

// A repository with the given records, split over two tree nodes so the
// count has to follow a link.
export async function repoCar({ did, rev = '3kaaaaaaaaa2a', records }) {
  const recordBlocks = await Promise.all(records.map((r) => block(r.value)))
  const entries = records.map((r, i) => ({ p: 0, k: { $bytes: Buffer.from(`${r.collection}/${r.rkey}`).toString('base64').replace(/=+$/, '') }, v: { $link: String(recordBlocks[i].cid) }, t: null }))
  const half = Math.ceil(entries.length / 2)
  const lower = await block({ l: null, e: entries.slice(half) })
  const top = await block({ l: { $link: String(lower.cid) }, e: entries.slice(0, half) })
  const commit = await block({ did, version: 3, data: { $link: String(top.cid) }, rev, prev: null, sig: { $bytes: 'AAAA' } })
  return car([commit.cid], [commit, top, lower, ...recordBlocks])
}

// The CID of a file's bytes, as a blob reference gives it.
export async function blobCid(bytes) {
  const { cidForRawBytes } = await import('@atproto/lex-data')
  return String(await cidForRawBytes(bytes))
}

export const sha256hex = (bytes) => createHash('sha256').update(bytes).digest('hex')
