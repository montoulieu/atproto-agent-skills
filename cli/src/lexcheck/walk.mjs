// Lexicon keyword allowlists, AST node traversal, edit-distance typo
// suggestions, and ref parsing helpers used during schema validation.

import { isObject } from './naming.mjs'

/** Allowed Lexicon keywords (beyond `type` and `description`) per node type. */
export const TYPE_KEYS = {
  boolean: ['default', 'const'],
  integer: ['default', 'minimum', 'maximum', 'enum', 'const'],
  string: ['format', 'default', 'minLength', 'maxLength', 'minGraphemes', 'maxGraphemes', 'enum', 'const', 'knownValues'],
  unknown: [],
  bytes: ['minLength', 'maxLength'],
  'cid-link': [],
  ref: ['ref'],
  union: ['refs', 'closed'],
  blob: ['accept', 'maxSize'],
  array: ['items', 'minLength', 'maxLength'],
  token: [],
  object: ['required', 'nullable', 'properties'],
  params: ['required', 'properties'],
  record: ['key', 'record'],
  query: ['parameters', 'output', 'errors'],
  procedure: ['parameters', 'input', 'output', 'errors'],
  subscription: ['parameters', 'message', 'errors'],
  'permission-set': ['title', 'title:lang', 'detail', 'detail:lang', 'permissions'],
  space: ['key', 'title', 'title:lang', 'collections'],
}

/** Allowed top-level keywords on a Lexicon document object. */
export const TOP_KEYS = ['lexicon', 'id', 'revision', 'description', 'defs']

/** Allowed keywords on XRPC `input` and `output` body objects. */
export const BODY_KEYS = ['description', 'encoding', 'schema']

/** Allowed keywords on subscription `message` objects. */
export const MESSAGE_KEYS = ['description', 'schema']

/** Allowed keywords on XRPC `errors` entries. */
export const ERROR_KEYS = ['name', 'description']

/**
 * Depth-first generator yielding every Lexicon type node in a definition along
 * with its path and surrounding traversal context.
 *
 * @param {unknown} node
 * @param {Array<string | number>} path
 * @param {object} ctx
 * @returns {Generator<{ node: object, path: Array<string | number>, [key: string]: any }>}
 */
export function* walk(node, path, ctx) {
  if (!isObject(node)) return
  yield { node, path, ...ctx }
  const inner = { ...ctx, field: undefined, parent: undefined, inArray: false }
  switch (node.type) {
    case 'record':
      yield* walk(node.record, [...path, 'record'], { ...inner, inRecord: true })
      break
    case 'object':
    case 'params':
      for (const [field, prop] of Object.entries(node.properties ?? {})) {
        yield* walk(prop, [...path, 'properties', field], { ...inner, field, parent: node, isParam: node.type === 'params' })
      }
      break
    case 'array':
      yield* walk(node.items, [...path, 'items'], { ...ctx, inArray: true })
      break
    case 'query':
    case 'procedure':
    case 'subscription':
      if (node.parameters) yield* walk(node.parameters, [...path, 'parameters'], inner)
      for (const part of ['input', 'output']) if (node[part]?.schema) yield* walk(node[part].schema, [...path, part, 'schema'], { ...inner, body: part })
      if (node.message?.schema) yield* walk(node.message.schema, [...path, 'message', 'schema'], { ...inner, body: 'message' })
      break
  }
}

/**
 * Returns the closest matching keyword from `choices` within Levenshtein
 * distance 2 (case-insensitive), or `null` if none is close.
 *
 * @param {string} word
 * @param {string[]} choices
 * @returns {string | null}
 */
export function closest(word, choices) {
  const distance = (a, b) => {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i)
    for (let i = 1; i <= a.length; i++) {
      let prev = row[0]
      row[0] = i
      for (let j = 1; j <= b.length; j++) {
        const keep = row[j]
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
        prev = keep
      }
    }
    return row[b.length]
  }
  const best = choices.map((c) => [c, distance(word.toLowerCase(), c.toLowerCase())]).sort((x, y) => x[1] - y[1])[0]
  return best && best[1] <= 2 ? best[0] : null
}

/**
 * Splits a Lexicon `ref` string into its target schema NSID and definition
 * name (defaulting to `ownId` for local `#def` refs and `main` when omitted).
 *
 * @param {string} ref
 * @param {string} ownId
 * @returns {{ nsid: string, def: string }}
 */
export function splitRef(ref, ownId) {
  if (ref.startsWith('#')) return { nsid: ownId, def: ref.slice(1) }
  const [nsid, def] = ref.split('#')
  return { nsid, def: def ?? 'main' }
}
