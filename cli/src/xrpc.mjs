// Unauthenticated XRPC calls. Errors carry the server's error name so callers
// can tell "record not found" from "server unreachable".

/** Error thrown when an XRPC HTTP response returns a non-OK status, preserving server code and `retryAfter`. */
export class XrpcError extends Error {
  constructor({ status, error, message, nsid, host, retryAfter }) {
    super(message || error || `HTTP ${status}`)
    this.name = 'XrpcError'
    this.status = status
    this.error = error
    this.nsid = nsid
    this.host = host
    // Seconds to wait, when a rate-limited server said.
    if (retryAfter !== undefined) this.retryAfter = retryAfter
  }
}

/** Build an XRPC endpoint URL on `host` for `nsid` with query parameters. */
export function xrpcUrl(host, nsid, params) {
  const url = new URL(`/xrpc/${nsid}`, host)
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === undefined || value === null) continue
    for (const v of Array.isArray(value) ? value : [value]) url.searchParams.append(key, String(v))
  }
  return url.toString()
}

// How long a rate-limited server asks callers to wait, in seconds.
function waitFrom(headers) {
  const after = Number(headers.get('retry-after'))
  if (Number.isFinite(after) && after > 0) return Math.ceil(after)
  const reset = Number(headers.get('ratelimit-reset'))
  if (Number.isFinite(reset) && reset > 0) return Math.max(1, Math.ceil(reset - Date.now() / 1000))
  return undefined
}

/** Decode an XRPC `Response` as JSON or a binary summary, throwing `XrpcError` on non-OK status. */
export async function readXrpcResponse(res, { nsid, host }) {
  const bytes = new Uint8Array(await res.arrayBuffer())
  const text = new TextDecoder().decode(bytes)
  let body
  let parsed = true
  try {
    body = text ? JSON.parse(text) : undefined
  } catch {
    parsed = false
  }
  if (!res.ok) {
    const limited = res.status === 429 || body?.error === 'RateLimitExceeded'
    throw new XrpcError({ status: res.status, error: body?.error ?? (limited ? 'RateLimitExceeded' : undefined), message: body?.message, nsid, host, ...(limited ? { retryAfter: waitFrom(res.headers) } : {}) })
  }
  // An image, a file, a page: say so, and never pass it off as an empty answer.
  if (!parsed) return { notJson: true, contentType: res.headers.get('content-type') ?? 'unknown', bytes: bytes.length }
  return body
}

/** Perform an unauthenticated XRPC query against `host` for `nsid` and return the parsed response. */
export async function xrpcQuery(host, nsid, params, net) {
  const res = await net.fetch(xrpcUrl(host, nsid, params))
  return readXrpcResponse(res, { nsid, host })
}

/** Fetch a single public record via `com.atproto.repo.getRecord`. */
export async function getRecord({ pds, repo, collection, rkey }, net) {
  return xrpcQuery(pds, 'com.atproto.repo.getRecord', { repo, collection, rkey }, net)
}

/** Return true when `err` is an `XrpcError` indicating that the requested record does not exist. */
export function isRecordNotFound(err) {
  if (!(err instanceof XrpcError)) return false
  if (err.error === 'RecordNotFound') return true
  return err.status === 400 && /could not locate record|record not found/i.test(err.message ?? '')
}
