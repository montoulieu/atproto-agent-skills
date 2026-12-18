// Lexicon spec/style-guide URLs, rule descriptions, shared predicates, and
// NSID naming checks.
//
// Sources: the Lexicon spec (language, publication, evolution) and the
// Lexicon style guide, both on atproto.com.

import { isRecordKey } from '../syntax.mjs'

/** URL for the published AT Protocol Lexicon style guide. */
export const STYLE_GUIDE = 'https://atproto.com/guides/lexicon-style-guide'

/** URL for the published AT Protocol Lexicon specification. */
export const LEXICON_SPEC = 'https://atproto.com/specs/lexicon'

/** Short descriptions of each Lexicon language, NSID, and style-guide rule. */
export const RULE = {
  json: 'A schema file is one JSON object: lexicon, id, defs.',
  language: 'A schema follows the Lexicon language (Lexicon spec).',
  unknownKey: 'Every keyword is one the Lexicon language defines (Lexicon spec).',
  unfinished: 'No starting text from "atagent schema new" is left in.',
  dollarField: 'No field name starts with "$": those are kept for the protocol.',
  keyType: 'A record key type is tid, nsid, any or literal:<key> (Lexicon spec).',
  nullable: 'nullable names only fields that are defined (Lexicon spec).',
  refResolves: 'Every ref points at a definition that exists (Lexicon spec).',
  oneFile: 'One file per schema id.',
  authorityCase: 'The domain part of an NSID is lowercase (NSID spec).',
  lowerCamel: 'Schema, definition and field names are lowerCamelCase.',
  upperCamelError: 'Error names are UpperCamelCase.',
  kebab: 'Fixed strings, such as knownValues, are kebab-case.',
  genericName: 'Avoid generic names such as default or length.',
  defsName: 'A .defs schema holds shared definitions only.',
  recordName: 'Records are named with singular nouns (post, like, profile).',
  methodName: 'Queries and procedures are named verb-noun (getPost, listLikes, putProfile).',
  subscriptionName: 'Subscriptions are named subscribe-plural-noun (subscribeLabels).',
  permissionSetName: 'Permission sets probably start with "auth" (authBasic).',
  nameGroup: 'A name is not both a schema and a group of schemas.',
  mainDescription: 'Every main definition has a description.',
  authDescription: "An endpoint's description says whether it needs authentication.",
  ambiguousField: 'Fields with generic names like uri or cid have a description.',
  noEnum: 'Avoid enum, a closed set that can never grow: use knownValues.',
  openUnion: 'Unions are open, so new types can be added later.',
  stringMaxLength: 'String fields in records have a maximum length, unless they have a format.',
  formatAndLength: 'Do not give both a format and length limits.',
  graphemesAndBytes: 'A grapheme limit comes with a byte limit, 10 to 20 bytes per grapheme.',
  booleanDefault: 'An optional boolean is phrased so that false is the default.',
  pagination: 'A paged query takes an optional limit and cursor and returns an optional cursor and a required, plural array.',
  output: 'An endpoint declares an output with an encoding, even an empty object.',
  didNotHandle: 'Records refer to accounts by DID, never by handle.',
  atIdentifier: 'A parameter that names an account is an at-identifier.',
  cidString: 'A CID in a record is a string with format cid; cid-link is for protocol data.',
  recordKey: 'A record says which kind of key it takes (Lexicon spec).',
}

/** Leading verbs conventionally used for read-only query endpoints. */
export const QUERY_VERBS = ['get', 'list', 'search', 'query']

/** Leading verbs conventionally used for mutating procedure endpoints. */
export const PROCEDURE_VERBS = ['create', 'update', 'delete', 'upsert', 'put']

/** Matches lowerCamelCase identifiers. */
export const LOWER_CAMEL = /^[a-z][a-zA-Z0-9]*$/

/** Matches UpperCamelCase identifiers (such as XRPC error names). */
export const UPPER_CAMEL = /^[A-Z][a-zA-Z0-9]*$/

/** Matches kebab-case string tokens (such as knownValues). */
export const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** Generic identifier names that clash with common programming languages. */
export const GENERIC = new Set(['default', 'length'])

/** Matches endpoint description wording that states authentication behavior. */
export const AUTH_WORDS = /auth|sign(ed|s)?[ -]?in|log(ged)?[ -]?in|credential|session|public|anyone|personali[sz]/i

/** Lexicon definition types that represent XRPC endpoints. */
export const ENDPOINTS = ['query', 'procedure', 'subscription']

/** Returns whether `name` begins with one of `verbs` followed by an uppercase letter or digit. */
export const startsWithVerb = (name, verbs) =>
  verbs.some((verb) => name.startsWith(verb) && /^[A-Z0-9]/.test(name.slice(verb.length)))

/** Capitalizes the first character of `word`. */
export const capital = (word) => word.charAt(0).toUpperCase() + word.slice(1)

/** Lowercases the first character of `word`. */
export const lower = (word) => word.charAt(0).toLowerCase() + word.slice(1)

/** Returns whether `value` is a non-null plain (non-array) object. */
export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Formats a schema path segment array as a dot-delimited string or `(top)`. */
export const pathText = (path) => (path.length ? path.join('.') : '(top)')

/**
 * Checks whether `key` is a valid Lexicon record key type (`tid`, `nsid`,
 * `any`, or `literal:<record-key>`).
 *
 * @param {unknown} key
 * @returns {boolean}
 */
export function isKeyType(key) {
  if (key === 'tid' || key === 'nsid' || key === 'any') return true
  return typeof key === 'string' && key.startsWith('literal:') && isRecordKey(key.slice('literal:'.length))
}

/**
 * Deep structural equality where object key order does not matter.
 *
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
export function same(a, b) {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
}

/**
 * Checks an NSID against style-guide and spec naming rules for a given schema
 * kind (`record`, `query`, `procedure`, `subscription`, `space`,
 * `permission-set`, or `defs`).
 *
 * @param {string} nsid
 * @param {string} kind
 * @returns {Array<{ rule: string, problem: string, fix: string }>}
 */
export function nameProblems(nsid, kind) {
  const segments = nsid.split('.')
  const name = segments.at(-1)
  const authority = segments.slice(0, -1).join('.')
  const out = []
  const add = (rule, problem, fix) => out.push({ rule, problem, fix })
  if (/[A-Z]/.test(authority)) add(RULE.authorityCase, `The domain part of ${nsid} has capital letters.`, `Write it in lowercase: ${authority.toLowerCase()}.${name}`)
  if (!LOWER_CAMEL.test(name)) add(RULE.lowerCamel, `"${name}" is not lowerCamelCase.`, `Start it with a lowercase letter: ${authority}.${lower(name)}`)
  if (GENERIC.has(name)) add(RULE.genericName, `"${name}" is a generic name that clashes with programming languages.`, 'Choose a name that says what it is.')
  if (name === 'defs' && kind !== 'defs') add(RULE.defsName, `"defs" is the name for a schema of shared definitions, not for a ${kind}.`, 'Name it for what it is.')
  if ((kind === 'record' || kind === 'space') && startsWithVerb(name, [...QUERY_VERBS, ...PROCEDURE_VERBS, 'subscribe'])) {
    add(RULE.recordName, `"${name}" is named like a call, not like a thing.`, `Name the thing one record is, as a singular noun.`)
  }
  if (kind === 'query' || kind === 'procedure') {
    const wrong = kind === 'query' ? PROCEDURE_VERBS : QUERY_VERBS
    if (!/[A-Z0-9]/.test(name.slice(1))) {
      // "getbooks" is a verb and a noun run together: getBooks.
      const verb = [...QUERY_VERBS, ...PROCEDURE_VERBS].find((v) => name.startsWith(v) && name.length > v.length)
      const suggestions = verb ? [`${verb}${capital(name.slice(verb.length))}`] : (kind === 'query' ? ['get', 'list'] : ['create', 'put']).map((v) => `${v}${capital(name)}`)
      add(RULE.methodName, `"${name}" is not verb-noun.`, `Say what it does and to what, for example ${suggestions.map((s) => `${authority}.${s}`).join(' or ')}.`)
    } else if (startsWithVerb(name, wrong)) {
      add(
        RULE.methodName,
        kind === 'query'
          ? `"${name}" starts with a verb for a procedure (a change), but a query only reads.`
          : `"${name}" starts with a verb for a query (a read), but a procedure changes something.`,
        kind === 'query' ? 'If it changes something, make it a procedure. If it reads, name it get, list, search or query.' : 'If it only reads, make it a query. If it changes something, name it create, update, delete, upsert or put.',
      )
    }
  }
  if (kind === 'subscription' && !startsWithVerb(name, ['subscribe'])) add(RULE.subscriptionName, `"${name}" does not start with "subscribe".`, `Name it subscribe plus what it streams, in the plural.`)
  if (kind === 'permission-set' && !/^auth[A-Z0-9]/.test(name)) add(RULE.permissionSetName, `"${name}" does not start with "auth".`, `Consider auth${capital(name)}. The convention is not settled yet.`)
  return out
}

/**
 * Heuristic check for whether a record name appears to be plural.
 * Used only for warnings, never hard errors.
 *
 * @param {string} name
 * @returns {boolean}
 */
export function looksPlural(name) {
  return /[^s]s$/.test(name) && !/(us|is|ics|news|series|ss)$/.test(name)
}
