// Multiformat primitives for CAR archives: varints, base32, CIDv1 parsing,
// SHA-256 hashing, and content-id verification without external dependencies.

import { createHash } from 'node:crypto'

export const SHA256 = 0x12
export const DAG_CBOR = 0x71
const RAW = 0x55
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'

/** Multicodec identifiers supported when inspecting CAR blocks. */
export const CODECS = { DAG_CBOR, RAW }

/** Error thrown when a CAR archive, CID, or DAG-CBOR block is malformed or unsupported. */
export class CarError extends Error {}

/**
 * Decode an unsigned LEB128 varint starting at `at`.
 * @param {Uint8Array} bytes
 * @param {number} at
 * @returns {[number, number]} Tuple of `[value, nextOffset]`.
 */
export function varint(bytes, at) {
  let value = 0
  let shift = 0
  for (let i = at; i < bytes.length && i < at + 9; i++) {
    value += (bytes[i] & 0x7f) * 2 ** shift
    if ((bytes[i] & 0x80) === 0) return [value, i + 1]
    shift += 7
  }
  throw new CarError('a length in the file is cut off or too long')
}

/**
 * Encode a non-negative integer as an unsigned LEB128 varint.
 * @param {number} n
 * @returns {Uint8Array}
 */
export function encodeVarint(n) {
  const out = []
  let value = n
  while (value >= 0x80) {
    out.push((value & 0x7f) | 0x80)
    value = Math.floor(value / 0x80)
  }
  out.push(value)
  return Uint8Array.from(out)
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

/**
 * Parse a binary CIDv1 starting at `at` into codec, hash algorithm, digest, and end offset.
 * @param {Uint8Array} bytes
 * @param {number} [at=0]
 * @returns {{ codec: number, hash: number, digest: Uint8Array, end: number }}
 */
export function cidParts(bytes, at = 0) {
  const [version, a] = varint(bytes, at)
  if (version !== 1) throw new CarError(`CID version ${version} is not supported`)
  const [codec, b] = varint(bytes, a)
  const [hash, c] = varint(bytes, b)
  const [length, d] = varint(bytes, c)
  if (d + length > bytes.length) throw new CarError('a CID is cut off')
  return { codec, hash, digest: bytes.subarray(d, d + length), end: d + length }
}

/**
 * Encode raw binary CID bytes as a multibase base32 string (`"b..."`).
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export const cidString = (bytes) => 'b' + base32(bytes)

/**
 * Decode a multibase base32 CID string (`"bafy..."`) into raw CID bytes.
 * @param {string} text
 * @returns {Uint8Array}
 */
export function cidBytes(text) {
  if (typeof text !== 'string' || !/^b[a-z2-7]{20,200}$/.test(text)) throw new CarError(`not a CID this tool can read: ${text}`)
  return fromBase32(text.slice(1))
}

/**
 * Parse a text CIDv1 (`"bafy..."`) into its codec, multihash code, and digest bytes.
 * @param {string} text
 * @returns {{ codec: number, hash: number, digest: Uint8Array }}
 */
export function parseCid(text) {
  if (typeof text !== 'string' || !/^b[a-z2-7]{20,200}$/.test(text)) throw new CarError(`not a CID this tool can read: ${text}`)
  const bytes = fromBase32(text.slice(1))
  const parts = cidParts(bytes)
  if (parts.end !== bytes.length) throw new CarError(`not a CID: ${text}`)
  return { codec: parts.codec, hash: parts.hash, digest: parts.digest }
}

/**
 * Compute the SHA-256 digest of `bytes`.
 * @param {Uint8Array} bytes
 * @returns {Buffer}
 */
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest()

/**
 * Check whether `bytes` match a CID's digest.
 * Returns `true`/`false` for SHA-256 CIDs, or `null` when the CID uses another hash.
 * @param {string} text
 * @param {Uint8Array} bytes
 * @param {Uint8Array} [digest]
 * @returns {boolean | null}
 */
export function matchesCid(text, bytes, digest = sha256(bytes)) {
  const { hash, digest: expected } = parseCid(text)
  if (hash !== SHA256) return null
  return Buffer.from(expected).equals(Buffer.from(digest))
}

/**
 * Compute a CIDv1 (`dag-cbor`, `sha-256`) string for raw DAG-CBOR bytes.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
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
