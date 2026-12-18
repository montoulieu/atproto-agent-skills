// DAG-CBOR codec and ATProto JSON projection for repository blocks and records.
//
// Supports canonical DAG-CBOR encoding (RFC 7049 / IPLD DAG-CBOR key ordering),
// strict decoding with tag-42 CID links as `{ $link: cid }`, and conversion of
// binary byte strings to ATProto `{ $bytes: base64 }` JSON form.

import { CarError, cidBytes, cidString } from './cid.mjs'

/**
 * Decode a DAG-CBOR byte buffer into JavaScript values.
 * CID links (tag 42) decode as `{ $link: cid }`, and byte strings as `Uint8Array`.
 * @param {Uint8Array} bytes
 * @returns {unknown}
 */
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

/**
 * Encode a JavaScript value as canonical DAG-CBOR bytes.
 * Map keys are sorted by UTF-8 byte length first, then bytewise lexicographically;
 * `{ $link: cid }` objects encode as CBOR tag 42 CID links.
 * @param {unknown} value
 * @returns {Uint8Array}
 */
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

/**
 * Convert a decoded DAG-CBOR value into ATProto JSON (`Uint8Array` -> `{ $bytes }`).
 * @param {unknown} value
 * @returns {unknown}
 */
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
