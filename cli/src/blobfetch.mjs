// A file (blob) asked for by its CID, with com.atproto.sync.getBlob.
//
// Many servers hand a file out from storage elsewhere, by a redirect. It is
// asked for there once, under the same rules as any request (https, a public
// address); a second redirect is not followed. The caller checks what comes
// back against the CID it asked for, so where it came from cannot change it.

import { parseCid } from './car.mjs'

/** Default timeout in milliseconds when downloading a blob. */
export const BLOB_TIMEOUT_MS = 5 * 60_000

const SHA256 = 0x12

/** Fetch a blob URL, following at most one `RedirectRefused` location under the same `net` rules. */
export async function fetchBlob(net, url, { timeoutMs = BLOB_TIMEOUT_MS } = {}) {
  try {
    return await net.fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  } catch (err) {
    if (err?.code !== 'RedirectRefused' || !err.location) throw err
    return net.fetch(err.location, { signal: AbortSignal.timeout(timeoutMs) })
  }
}

/** Extract the SHA-256 digest buffer from a CID string, or `null` if invalid or another hash algorithm. */
export function sha256Of(cid) {
  let parsed
  try {
    parsed = parseCid(cid)
  } catch {
    return null
  }
  return parsed.hash === SHA256 ? Buffer.from(parsed.digest) : null
}
