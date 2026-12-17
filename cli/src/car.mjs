// Reading a repository archive (a CAR file) and checking content ids (CIDs):
// enough to check an export and count what is in it, without another library.
//
// A CAR is a header (the root CIDs) followed by blocks, each a CID and its
// bytes. A public repository is a signed commit (the root), the nodes of a
// search tree (MST) whose entries point at records, and the records. Every
// block's CID is the hash of its bytes, so each block can be checked on its
// own. Nothing here checks the commit's signature.

import { createHash } from 'node:crypto'

const SHA256 = 0x12
const DAG_CBOR = 0x71
const RAW = 0x55
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'

export class CarError extends Error {}

function varint(bytes, at) {
  let value = 0
  let shift = 0
  for (let i = at; i < bytes.length && i < at + 9; i++) {
    value += (bytes[i] & 0x7f) * 2 ** shift
    if ((bytes[i] & 0x80) === 0) return [value, i + 1]
    shift += 7
  }
  throw new CarError('a length in the file is cut off or too long')
}

function base32(bytes) {
  let out = ''
  let bits = 0
  let value = 0
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31]
  return out
}

function fromBase32(text) {
  const out = []
  let bits = 0
  let value = 0
  for (const char of text) {
    const index = BASE32.indexOf(char)
    if (index < 0) throw new CarError(`not a base32 character: ${char}`)
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Uint8Array.from(out)
}

// The parts of a binary CID (version 1): codec and multihash.
function cidParts(bytes, at = 0) {
  const [version, a] = varint(bytes, at)
  if (version !== 1) throw new CarError(`CID version ${version} is not supported`)
  const [codec, b] = varint(bytes, a)
  const [hash, c] = varint(bytes, b)
  const [length, d] = varint(bytes, c)
  if (d + length > bytes.length) throw new CarError('a CID is cut off')
  return { codec, hash, digest: bytes.subarray(d, d + length), end: d + length }
}

export const cidString = (bytes) => 'b' + base32(bytes)

// A CID in its usual text form ("bafy..."), taken apart.
export function parseCid(text) {
  if (typeof text !== 'string' || !/^b[a-z2-7]{20,200}$/.test(text)) throw new CarError(`not a CID this tool can read: ${text}`)
  const bytes = fromBase32(text.slice(1))
  const parts = cidParts(bytes)
  if (parts.end !== bytes.length) throw new CarError(`not a CID: ${text}`)
  return { codec: parts.codec, hash: parts.hash, digest: parts.digest }
}

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest()

// Whether these bytes are what a CID names: true, false, or null when the
// CID uses a hash this tool does not compute.
export function matchesCid(text, bytes, digest = sha256(bytes)) {
  const { hash, digest: expected } = parseCid(text)
  if (hash !== SHA256) return null
  return Buffer.from(expected).equals(Buffer.from(digest))
}

// DAG-CBOR, the encoding of records and repository blocks. A link (tag 42)
// comes out as { $link: cid }, bytes as a Uint8Array.
export function decodeCbor(bytes) {
  let at = 0
  const take = (n) => {
    if (at + n > bytes.length) throw new CarError('a block is cut off')
    const out = bytes.subarray(at, at + n)
    at += n
    return out
  }
  const length = (info) => {
    if (info < 24) return info
    const size = { 24: 1, 25: 2, 26: 4, 27: 8 }[info]
    if (!size) throw new CarError('a block uses CBOR this tool does not read')
    let value = 0
    for (const byte of take(size)) value = value * 256 + byte
    return value
  }
  const item = (depth) => {
    if (depth > 200) throw new CarError('a block is nested too deeply')
    const head = take(1)[0]
    const major = head >> 5
    const info = head & 31
    switch (major) {
      case 0:
        return length(info)
      case 1:
        return -1 - length(info)
      case 2:
        return Uint8Array.from(take(length(info)))
      case 3:
        return new TextDecoder().decode(take(length(info)))
      case 4: {
        const n = length(info)
        const out = []
        for (let i = 0; i < n; i++) out.push(item(depth + 1))
        return out
      }
      case 5: {
        const n = length(info)
        const out = {}
        for (let i = 0; i < n; i++) {
          const key = item(depth + 1)
          if (typeof key !== 'string') throw new CarError('a map key is not text')
          out[key] = item(depth + 1)
        }
        return out
      }
      case 6: {
        const tag = length(info)
        const inner = item(depth + 1)
        if (tag !== 42 || !(inner instanceof Uint8Array) || inner[0] !== 0) throw new CarError(`a block uses CBOR tag ${tag}`)
        return { $link: cidString(inner.subarray(1)) }
      }
      default: {
        if (info === 20) return false
        if (info === 21) return true
        if (info === 22) return null
        if (info === 27) return Buffer.from(take(8)).readDoubleBE(0)
        throw new CarError('a block uses CBOR this tool does not read')
      }
    }
  }
  const value = item(0)
  if (at !== bytes.length) throw new CarError('a block has bytes left over')
  return value
}

// Every block of a CAR (version 1), each checked against its CID.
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
    const cidBytes = bytes.subarray(next, cid.end)
    const data = bytes.subarray(cid.end, end)
    const id = cidString(cidBytes)
    if (cid.hash === SHA256 && !Buffer.from(cid.digest).equals(sha256(data))) bad.push(id)
    blocks.set(id, { codec: cid.codec, data })
    at = end
  }
  return { roots, blocks, bad }
}

// What a repository export holds: whose it is, its revision, how many
// records, and whether every block matched its CID.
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

export function cidBytes(text) {
  if (typeof text !== 'string' || !/^b[a-z2-7]{20,200}$/.test(text)) throw new CarError(`not a CID this tool can read: ${text}`)
  return fromBase32(text.slice(1))
}

function encodeVarint(n) {
  const out = []
  let value = n
  while (value >= 0x80) {
    out.push((value & 0x7f) | 0x80)
    value = Math.floor(value / 0x80)
  }
  out.push(value)
  return Uint8Array.from(out)
}

function cborHead(major, n) {
  const prefix = major << 5
  if (n < 24) return Uint8Array.from([prefix | n])
  if (n < 0x100) return Uint8Array.from([prefix | 24, n])
  if (n < 0x10000) return Uint8Array.from([prefix | 25, (n >> 8) & 0xff, n & 0xff])
  if (n < 0x100000000) return Uint8Array.from([prefix | 26, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff])
  const buf = Buffer.alloc(9)
  buf[0] = prefix | 27
  buf.writeBigUInt64BE(BigInt(n), 1)
  return new Uint8Array(buf)
}

// Canonical DAG-CBOR encoder (RFC 7049 / IPLD DAG-CBOR: map keys sorted by
// UTF-8 byte length first, then bytewise lexicographical order).
export function encodeCbor(value) {
  const chunks = []
  const push = (bytes) => chunks.push(bytes)
  const enc = new TextEncoder()

  const write = (item) => {
    if (item === null) return push(Uint8Array.from([0xf6]))
    if (item === false) return push(Uint8Array.from([0xf4]))
    if (item === true) return push(Uint8Array.from([0xf5]))
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) throw new CarError('DAG-CBOR does not allow NaN or Infinity')
      if (Number.isInteger(item) && Number.isSafeInteger(item)) {
        if (item >= 0) return push(cborHead(0, item))
        return push(cborHead(1, -1 - item))
      }
      const buf = Buffer.alloc(9)
      buf[0] = 0xfb
      buf.writeDoubleBE(item, 1)
      return push(new Uint8Array(buf))
    }
    if (typeof item === 'string') {
      const bytes = enc.encode(item)
      push(cborHead(3, bytes.length))
      return push(bytes)
    }
    if (item instanceof Uint8Array) {
      push(cborHead(2, item.length))
      return push(item)
    }
    if (Array.isArray(item)) {
      push(cborHead(4, item.length))
      for (const el of item) write(el)
      return
    }
    if (typeof item === 'object') {
      const keys = Object.keys(item).filter((k) => item[k] !== undefined)
      if (keys.length === 1 && keys[0] === '$link' && typeof item.$link === 'string') {
        const raw = cidBytes(item.$link)
        const payload = new Uint8Array(raw.length + 1)
        payload[0] = 0
        payload.set(raw, 1)
        push(cborHead(6, 42))
        push(cborHead(2, payload.length))
        return push(payload)
      }
      const sorted = keys
        .map((k) => ({ k, b: enc.encode(k) }))
        .sort((a, b) => a.b.length - b.b.length || Buffer.compare(a.b, b.b))
      push(cborHead(5, sorted.length))
      for (const { k, b } of sorted) {
        push(cborHead(3, b.length))
        push(b)
        write(item[k])
      }
      return
    }
    throw new CarError(`cannot encode value of type ${typeof item} in DAG-CBOR`)
  }

  write(value)
  return new Uint8Array(Buffer.concat(chunks))
}

// Compute a CIDv1 (dag-cbor, sha-256) for raw DAG-CBOR bytes.
export function cidOfCbor(bytes) {
  const digest = sha256(bytes)
  const raw = new Uint8Array(4 + digest.length)
  raw[0] = 1
  raw[1] = DAG_CBOR
  raw[2] = SHA256
  raw[3] = digest.length
  raw.set(digest, 4)
  return cidString(raw)
}

// Convert a decoded DAG-CBOR value to ATProto JSON (Uint8Array -> { $bytes }).
export function cborToJson(value) {
  if (value instanceof Uint8Array) return { $bytes: Buffer.from(value).toString('base64') }
  if (Array.isArray(value)) return value.map(cborToJson)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = cborToJson(v)
    return out
  }
  return value
}

// Build a CAR v1 archive from root CIDs and a Map<cidString, Uint8Array>.
export function makeCar(roots, blocks) {
  const header = encodeCbor({ version: 1, roots: roots.map((r) => ({ $link: r })) })
  const parts = [encodeVarint(header.length), header]
  for (const [cid, data] of blocks) {
    const rawCid = cidBytes(cid)
    parts.push(encodeVarint(rawCid.length + data.length), rawCid, data)
  }
  return new Uint8Array(Buffer.concat(parts))
}

export const CODECS = { DAG_CBOR, RAW }
