// TIDs: 13-character, time-sortable record keys. 53 bits of microseconds since
// the epoch, then 10 bits of clock id, in the base32-sortable alphabet.
// Record keys are made on the client so that a write whose outcome is unknown
// can be looked up by its exact key before anything is retried.

import { randomInt } from 'node:crypto'

const ALPHABET = '234567abcdefghijklmnopqrstuvwxyz'
const clockId = BigInt(randomInt(1024))
let lastMicros = 0n

/** Generate a monotonically increasing 13-character base32-sortable TID for `nowMs`. */
export function newTid(nowMs = Date.now()) {
  let micros = BigInt(Math.floor(nowMs)) * 1000n
  if (micros <= lastMicros) micros = lastMicros + 1n
  lastMicros = micros
  const value = (micros << 10n) | clockId
  let out = ''
  for (let i = 12n; i >= 0n; i--) out += ALPHABET[Number((value >> (5n * i)) & 31n)]
  return out
}
