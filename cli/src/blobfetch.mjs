// A file (blob) asked for by its CID, with com.atproto.sync.getBlob.
//
// Many servers hand a file out from storage elsewhere, by a redirect. It is
// asked for there once, under the same rules as any request (https, a public
// address); a second redirect is not followed. The caller checks what comes
// back against the CID it asked for, so where it came from cannot change it.

import { parseCid } from './car.mjs'

export const BLOB_TIMEOUT_MS = 5 * 60_000

const SHA256 = 0x12

export async function fetchBlob(net, url, { timeoutMs = BLOB_TIMEOUT_MS } = {}) {
  try {
    return await net.fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  } catch (err) {
    if (err?.code !== 'RedirectRefused' || !err.location) throw err
    return net.fetch(err.location, { signal: AbortSignal.timeout(timeoutMs) })
  }
}

// The SHA-256 digest a CID names, to check a file against. Null when the text
// is not a CID this tool reads, or names another kind of hash.
export function sha256Of(cid) {
  let parsed
  try {
    parsed = parseCid(cid)
  } catch {
    return null
  }
  return parsed.hash === SHA256 ? Buffer.from(parsed.digest) : null
}
