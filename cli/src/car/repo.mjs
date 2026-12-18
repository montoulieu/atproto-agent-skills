// CAR v1 archive reading, writing, and ATProto repository inspection.
//
// A CAR v1 file is a DAG-CBOR header (listing root CIDs) followed by length-
// prefixed blocks, each a binary CID and its raw payload. Every SHA-256 block
// is checked against its CID when read; commit signatures are not checked here.

import { CarError, DAG_CBOR, SHA256, cidBytes, cidParts, cidString, encodeVarint, sha256, varint } from './cid.mjs'
import { decodeCbor, encodeCbor } from './cbor.mjs'

/**
 * Read every block of a CAR v1 archive, checking each SHA-256 block against its CID.
 * @param {Uint8Array} bytes
 * @returns {{ roots: Array<string | undefined>, blocks: Map<string, { codec: number, data: Uint8Array }>, bad: string[] }}
 */
export function readCar(bytes) {
  const [headerLength, start] = varint(bytes, 0)
  const header = decodeCbor(bytes.subarray(start, start + headerLength))
  if (header?.version !== 1 || !Array.isArray(header.roots)) throw new CarError('not a CAR file (version 1)')
  const roots = header.roots.map((root) => root?.$link)
  const blocks = new Map()
  const bad = []
  let at = start + headerLength
  while (at < bytes.length) {
    const [size, next] = varint(bytes, at)
    const end = next + size
    if (end > bytes.length) throw new CarError('the last block is cut off')
    const cid = cidParts(bytes, next)
    const rawCid = bytes.subarray(next, cid.end)
    const data = bytes.subarray(cid.end, end)
    const id = cidString(rawCid)
    if (cid.hash === SHA256 && !Buffer.from(cid.digest).equals(sha256(data))) bad.push(id)
    blocks.set(id, { codec: cid.codec, data })
    at = end
  }
  return { roots, blocks, bad }
}

/**
 * Summarize a repository CAR export: owner DID, revision, root CID, MST record
 * count, total block count, and any blocks whose bytes failed CID verification.
 * @param {Uint8Array} bytes
 * @returns {{ did: string, rev: string | null, root: string, records: number, blocks: number, badBlocks: string[] }}
 */
export function summarizeRepo(bytes) {
  const { roots, blocks, bad } = readCar(bytes)
  const root = roots[0]
  const commitBlock = root ? blocks.get(root) : undefined
  if (!commitBlock || commitBlock.codec !== DAG_CBOR) throw new CarError('the root commit is not in the file')
  const commit = decodeCbor(commitBlock.data)
  if (typeof commit?.did !== 'string' || !commit.data?.$link) throw new CarError('the root block is not a repository commit')
  // Each record is one entry in one node of the tree, so counting the
  // entries counts the records, whatever their contents.
  let records = 0
  const seen = new Set()
  const walk = (link, depth) => {
    if (!link || seen.has(link) || depth > 64) return
    seen.add(link)
    const block = blocks.get(link)
    if (!block) throw new CarError(`a tree node is missing from the file: ${link}`)
    const node = decodeCbor(block.data)
    if (!Array.isArray(node?.e)) throw new CarError('a tree node has an unexpected shape')
    walk(node.l?.$link, depth + 1)
    for (const entry of node.e) {
      records++
      walk(entry.t?.$link, depth + 1)
    }
  }
  walk(commit.data.$link, 0)
  return { did: commit.did, rev: typeof commit.rev === 'string' ? commit.rev : null, root, records, blocks: blocks.size, badBlocks: bad }
}

/**
 * Build a CAR v1 archive from root CIDs and a `Map<cidString, Uint8Array>` of blocks.
 * @param {string[]} roots
 * @param {Iterable<[string, Uint8Array]>} blocks
 * @returns {Uint8Array}
 */
export function makeCar(roots, blocks) {
  const header = encodeCbor({ version: 1, roots: roots.map((r) => ({ $link: r })) })
  const parts = [encodeVarint(header.length), header]
  for (const [cid, data] of blocks) {
    const rawCid = cidBytes(cid)
    parts.push(encodeVarint(rawCid.length + data.length), rawCid, data)
  }
  return new Uint8Array(Buffer.concat(parts))
}
