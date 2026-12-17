// Rich text: a "text" field with "facets" that mark mentions, links and tags
// by position. Positions are counted in UTF-8 bytes. A schema check cannot see
// whether they point at the right words, and positions counted in characters
// are still well-formed numbers, so a post can pass its schema and render with
// the link on the wrong words. This looks at what each range actually covers.
//
// Two levels. Everywhere: ranges must lie inside the text on character
// boundaries, and a range that only makes sense when counted in characters is
// refused. In Bluesky's own record types (app.bsky.*), a mention must also sit
// on an @handle and a tag on a #tag. Other apps reuse these marks more
// loosely (a mention on a person's name), so that part is not forced on them.

import { isDid } from './syntax.mjs'

const PREFIX = 'app.bsky.richtext.facet#'

const isContinuationByte = (byte) => (byte & 0b1100_0000) === 0b1000_0000

function featureKind(feature) {
  const type = feature?.$type
  return typeof type === 'string' && type.startsWith(PREFIX) ? type.slice(PREFIX.length) : null
}

const isMentionText = (s) => s.startsWith('@')
const isTagText = (s) => /^[#＃]/.test(s)

function checkFacet(text, facet, at, strict) {
  const kinds = (Array.isArray(facet?.features) ? facet.features : []).map(featureKind).filter(Boolean)
  const label = `Facet ${at}${kinds.length ? ` (${kinds.join(', ')})` : ''}`
  const start = facet?.index?.byteStart
  const end = facet?.index?.byteEnd
  const bytes = Buffer.from(text, 'utf8')

  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) {
    return [`${label}: byteStart and byteEnd must be whole numbers with byteStart before byteEnd (got ${JSON.stringify(start)} and ${JSON.stringify(end)}).`]
  }
  if (end > bytes.length) {
    return [`${label}: byteEnd ${end} is past the end of the text, which is ${bytes.length} UTF-8 bytes long.`]
  }
  if ((start < bytes.length && isContinuationByte(bytes[start])) || (end < bytes.length && isContinuationByte(bytes[end]))) {
    return [`${label}: the range ${start}-${end} starts or ends in the middle of a character. Positions are counted in UTF-8 bytes.`]
  }

  const covered = bytes.subarray(start, end).toString('utf8')
  // What the same numbers would cover if they were character positions.
  const byChars = text.slice(start, end)
  const slipped = (looksRight) => !looksRight(covered) && looksRight(byChars)
  const slip = () =>
    `${label}: the range ${start}-${end} covers ${JSON.stringify(covered)}, but counted in characters it would cover ${JSON.stringify(byChars)}. Positions are counted in UTF-8 bytes, not characters.`
  const wrongPlace = (expected) =>
    `${label}: the range ${start}-${end} covers ${JSON.stringify(covered)}, not ${expected}. Positions are counted in UTF-8 bytes, not characters.`
  const problems = []

  for (const feature of facet.features ?? []) {
    const kind = featureKind(feature)
    if (kind === 'mention') {
      if (!isDid(feature.did)) problems.push(`${label}: a mention names an account by DID, and ${JSON.stringify(feature.did)} is not one.`)
      else if (slipped(isMentionText)) problems.push(slip())
      else if (strict && !isMentionText(covered)) problems.push(wrongPlace('an @mention'))
    } else if (kind === 'tag') {
      if (typeof feature.tag !== 'string' || !feature.tag || /^[#＃]/.test(feature.tag)) {
        problems.push(`${label}: the tag value is written without the # (got ${JSON.stringify(feature.tag)}).`)
      } else if (slipped(isTagText)) problems.push(slip())
      else if (strict && !isTagText(covered)) problems.push(wrongPlace('a #tag'))
    } else if (kind === 'link') {
      // A link may sit on any words. But when the address itself is in the
      // text, a range that overlaps it without matching it has slipped.
      const uri = typeof feature.uri === 'string' ? feature.uri : ''
      const at = uri ? text.indexOf(uri) : -1
      if (uri && slipped((s) => s === uri)) problems.push(slip())
      else if (at !== -1 && covered !== uri) {
        const uriStart = Buffer.byteLength(text.slice(0, at), 'utf8')
        const uriEnd = uriStart + Buffer.byteLength(uri, 'utf8')
        if (start < uriEnd && end > uriStart) problems.push(wrongPlace(`the link ${uri}`))
      }
    }
  }
  return problems
}

// Returns a list of problems, empty when every range sits where it should.
// Looks through the whole record, because rich text can be nested.
export function checkRichText(record) {
  const problems = []
  const strict = typeof record?.$type === 'string' && record.$type.startsWith('app.bsky.')
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!node || typeof node !== 'object') return
    if (typeof node.text === 'string' && Array.isArray(node.facets)) {
      node.facets.forEach((facet, i) => {
        if (facet && typeof facet === 'object' && facet.index) problems.push(...checkFacet(node.text, facet, i + 1, strict))
      })
    }
    for (const [key, value] of Object.entries(node)) {
      if (key !== 'facets') visit(value)
    }
  }
  visit(record)
  return problems
}
