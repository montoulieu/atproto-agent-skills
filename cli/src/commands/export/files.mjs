// Shared export constants, filesystem preparation, streaming download/hashing,
// concurrency pool, and blob listing helpers for `atagent export`.

import { mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { xrpcUrl, readXrpcResponse } from '../../xrpc.mjs'

/** Export manifest format version identifier. */
export const FORMAT = 'atagent-export/1'

/** Request timeout in milliseconds for downloading a repository CAR archive. */
export const CAR_TIMEOUT_MS = 30 * 60_000

/** Maximum accepted size in bytes for a single exported blob file. */
export const MAX_BLOB_BYTES = 100 * 1024 * 1024

/**
 * Maximum CAR file size in bytes to read back into memory for record counting
 * and verification. Past this the archive is kept without reading it back.
 */
export const MAX_SUMMARY_BYTES = 1024 * 1024 * 1024

/** Maximum pagination requests when listing an account's blobs. */
const MAX_BLOB_PAGES = 1000

/** Number of concurrent blob downloads during a repository export. */
export const AT_ONCE = 4

/** Progress reporting interval (number of blobs processed) written to stderr. */
export const PROGRESS_EVERY = 250

/** Return the path to `manifest.json` inside an export output directory. */
export const manifestPath = (dir) => join(dir, 'manifest.json')

/** Write a JSON value to `path` with mode `0600` and a trailing newline. */
export async function writeJson(path, value) {
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
}

/**
 * Validate and create the export output directory (`0700`). Ensures it is new
 * or empty unless `resume` is true, in which case it must hold a previous
 * repository export manifest for `did`.
 */
export async function prepare(dir, { resume, did }, ctx) {
  let entries = null
  try {
    entries = await readdir(dir)
  } catch (err) {
    if (err.code === 'ENOTDIR') throw new ctx.AtagentError('OutNotEmpty', `${dir} is a file, not a folder.`, 'Nothing was written. Give --out a new or empty folder.')
    if (err.code !== 'ENOENT') throw err
  }
  if (entries?.length) {
    if (!resume) {
      throw new ctx.AtagentError('OutNotEmpty', `${dir} is not empty.`, 'Nothing was written. Give --out a new or empty folder. To go on with an export that stopped part-way: --resume <dir>.')
    }
    let before
    try {
      before = JSON.parse(await readFile(manifestPath(dir), 'utf8'))
    } catch {}
    if (before?.format !== FORMAT || before.kind !== 'repository' || before.did !== did) {
      throw new ctx.AtagentError('ExportMismatch', `${dir} does not hold an export of ${did}.`, 'Nothing was written. Resume into the folder of an export of the same account, or start in a new folder.')
    }
  }
  await mkdir(dir, { recursive: true, mode: 0o700 })
}

/**
 * Stream an HTTP response body into `path` via a `.partial` temp file while
 * computing its SHA-256 digest. If `check` returns false for the digest, the
 * partial file is removed and `null` is returned.
 */
export async function save(res, path, { maxBytes = Infinity, check } = {}) {
  const partial = `${path}.partial`
  const hash = createHash('sha256')
  let bytes = 0
  const file = await open(partial, 'w', 0o600)
  try {
    for await (const chunk of res.body ?? []) {
      bytes += chunk.length
      if (bytes > maxBytes) {
        await res.body.cancel?.().catch(() => {})
        throw Object.assign(new Error('too large'), { tooLarge: true })
      }
      hash.update(chunk)
      await file.write(chunk)
    }
  } catch (err) {
    await file.close()
    await rm(partial, { force: true })
    throw err
  }
  await file.close()
  const digest = hash.digest()
  if (check && !check(digest)) {
    await rm(partial, { force: true })
    return null
  }
  await rename(partial, path)
  return { bytes, sha256: digest.toString('hex') }
}

/** Run `work` over `items` with at most `size` concurrent executions. */
export async function pool(items, size, work) {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) await work(items[next++])
    }),
  )
}

/** List all unique blob CIDs for an account from its PDS via `listBlobs`. */
export async function listBlobs(who, net) {
  const nsid = 'com.atproto.sync.listBlobs'
  const cids = []
  let cursor
  for (let page = 0; page < MAX_BLOB_PAGES; page++) {
    const body = await readXrpcResponse(await net.fetch(xrpcUrl(who.pds, nsid, { did: who.did, limit: 1000, cursor })), { nsid, host: who.pds })
    const found = Array.isArray(body?.cids) ? body.cids : []
    cids.push(...found)
    if (!body?.cursor || body.cursor === cursor || found.length === 0) return [...new Set(cids)]
    cursor = body.cursor
  }
  return [...new Set(cids)]
}
