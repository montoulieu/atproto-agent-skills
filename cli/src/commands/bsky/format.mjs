// Argument validation, URI resolution, and embed/facet formatting helpers for `atagent bsky`.

import { describeIdentity } from '../../identity.mjs'
import { isDid } from '../../syntax.mjs'
import { parseAddress } from '../../bluesky.mjs'
import { UsageError } from '../../errors.mjs'
import { defined } from '../../util.mjs'
import { MAX_LABELERS, NARROWING, TAKES, USAGE } from './help.mjs'

export { defined }

/**
 * Validate flags against the subcommand's allowed flags and value constraints.
 * @param {string} key Subcommand key in `TAKES`.
 * @param {Record<string, unknown>} flags Parsed CLI flags.
 */
export function checkFlags(key, flags) {
  const stray = NARROWING.find((name) => flags[name] !== undefined && !TAKES[key].includes(name))
  if (stray) throw new UsageError(`--${stray} does not apply to "atagent bsky ${key}".`)
  if (flags.raw && flags['show-hidden']) throw new UsageError('--raw prints the answer as the server gave it, with nothing hidden, so --show-hidden does not apply.')
  if (flags.limit !== undefined && !(/^\d+$/.test(flags.limit) && Number(flags.limit) >= 1 && Number(flags.limit) <= 100)) {
    throw new UsageError(`--limit takes a whole number from 1 to 100, not: ${flags.limit}`)
  }
}

/**
 * Extract numeric `limit` and `cursor` paging parameters from CLI flags.
 * @param {Record<string, unknown>} flags
 * @returns {{ limit: number | undefined, cursor: string | undefined }}
 */
export function paging(flags) {
  return { limit: flags.limit !== undefined ? Number(flags.limit) : undefined, cursor: flags.cursor }
}

/**
 * Join search query terms into a non-empty query string.
 * @param {string[]} list
 * @returns {string}
 */
export function words(list) {
  const q = list.join(' ').trim()
  if (!q) throw new UsageError(`${USAGE}\nSay what to search for.`)
  return q
}

/**
 * Parse an account argument (handle, DID, or bsky.app profile URL) into an actor identifier.
 * @param {string | undefined} input
 * @returns {string}
 */
export function who(input) {
  if (input === undefined) throw new UsageError(`${USAGE}\nSay whose: a handle, a DID or a bsky.app profile address.`)
  return parseAddress(input).who
}

/**
 * Resolve a post or feed argument into an `at://` URI with a DID authority.
 * @param {string | undefined} input
 * @param {string} collection Expected collection NSID.
 * @param {string} what Human-readable description (e.g., `'a post'`).
 * @param {object} ctx Command context.
 * @returns {Promise<string>}
 */
export async function recordUri(input, collection, what, ctx) {
  if (input === undefined) throw new UsageError(`${USAGE}\nSay which ${what.replace(/^an? /, '')}.`)
  const address = parseAddress(input)
  if (address.collection !== collection) throw new UsageError(`Not ${what}: ${input}\nGive its at:// address (.../${collection}/...) or its bsky.app address.`)
  let did = address.who
  if (!isDid(did)) {
    const found = await describeIdentity(did, ctx.net)
    ctx.noteUnconfirmed(address.who, found)
    did = found.did
  }
  return `at://${did}/${collection}/${address.rkey}`
}

/**
 * Parse and validate a comma-separated `--labelers` DID list into an HTTP header value.
 * @param {string | undefined} text
 * @returns {string | undefined}
 */
export function labelersHeader(text) {
  if (text === undefined) return undefined
  const dids = [...new Set(text.split(',').map((d) => d.trim()).filter(Boolean))]
  const bad = dids.find((d) => !isDid(d))
  if (!dids.length || bad !== undefined) throw new UsageError(`--labelers takes DIDs separated by commas, such as did:plc:abc,did:plc:def. Not: ${bad ?? text}`)
  if (dids.length > MAX_LABELERS) throw new UsageError(`--labelers takes up to ${MAX_LABELERS} services.`)
  return dids.join(', ')
}

/**
 * Summarize a post embed into compact metadata (images, external link, video, or unknown type).
 * Quoted records are referenced via `quoteOf` rather than copied here.
 * @param {object | undefined} embed
 * @returns {object | undefined}
 */
export function embedSummary(embed) {
  const type = String(embed?.$type ?? '').replace(/#view$/, '')
  switch (type) {
    case 'app.bsky.embed.images':
    case 'app.bsky.embed.gallery': {
      const list = embed.images ?? embed.items
      const images = Array.isArray(list) ? list : []
      return { images: images.length, alt: images.map((i) => (typeof i?.alt === 'string' ? i.alt : '')) }
    }
    case 'app.bsky.embed.external':
      return defined({ link: embed.external?.uri, title: embed.external?.title || undefined })
    case 'app.bsky.embed.video':
      return defined({ video: true, alt: embed.alt || undefined })
    case 'app.bsky.embed.recordWithMedia':
      return embedSummary(embed.media)
    case 'app.bsky.embed.record':
    case '':
      return undefined
    default:
      // Something this tool does not know how to sum up: say what it is.
      return { other: type }
  }
}

/**
 * Extract unique full link URIs from Bluesky richtext facets.
 * @param {Array<object> | undefined} facets
 * @returns {string[] | undefined}
 */
export function linksOf(facets) {
  const links = []
  for (const facet of Array.isArray(facets) ? facets : []) {
    for (const feature of Array.isArray(facet?.features) ? facet.features : []) {
      if (feature?.$type === 'app.bsky.richtext.facet#link' && typeof feature.uri === 'string' && !links.includes(feature.uri)) links.push(feature.uri)
    }
  }
  return links.length ? links : undefined
}

/**
 * Extract the quoted record's `at://` URI from a record or record-with-media embed.
 * @param {object | undefined} embed
 * @returns {string | undefined}
 */
export function quoteOf(embed) {
  const type = String(embed?.$type ?? '').replace(/#view$/, '')
  if (type === 'app.bsky.embed.record') return embed.record?.uri
  if (type === 'app.bsky.embed.recordWithMedia') return embed.record?.record?.uri ?? embed.record?.uri
  return undefined
}
