// Writing a schema (Lexicon) of one's own: a starting file, a check against
// the Lexicon language and the published style guide, and a comparison with
// the published version under the evolution rules. Nothing here touches the
// network: a check is given resolve(nsid) for refs to other schemas.
//
// Sources: the Lexicon spec (the language, publication, evolution) and the
// Lexicon style guide, both on atproto.com.

import { lexiconDoc } from '@atproto/lexicon'
import { isNsid, isRecordKey } from './syntax.mjs'

export const STYLE_GUIDE = 'https://atproto.com/guides/lexicon-style-guide'
export const LEXICON_SPEC = 'https://atproto.com/specs/lexicon'

// The rules, in short. Style rules come from the style guide; the others from
// the Lexicon and NSID specs.
const RULE = {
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

const QUERY_VERBS = ['get', 'list', 'search', 'query']
const PROCEDURE_VERBS = ['create', 'update', 'delete', 'upsert', 'put']
const LOWER_CAMEL = /^[a-z][a-zA-Z0-9]*$/
const UPPER_CAMEL = /^[A-Z][a-zA-Z0-9]*$/
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/
const GENERIC = new Set(['default', 'length'])
const AUTH_WORDS = /auth|sign(ed|s)?[ -]?in|log(ged)?[ -]?in|credential|session|public|anyone|personali[sz]/i
const ENDPOINTS = ['query', 'procedure', 'subscription']

const startsWithVerb = (name, verbs) => verbs.some((verb) => name.startsWith(verb) && /^[A-Z0-9]/.test(name.slice(verb.length)))
const capital = (word) => word.charAt(0).toUpperCase() + word.slice(1)
const lower = (word) => word.charAt(0).toLowerCase() + word.slice(1)
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

export function isKeyType(key) {
  if (key === 'tid' || key === 'nsid' || key === 'any') return true
  return typeof key === 'string' && key.startsWith('literal:') && isRecordKey(key.slice('literal:'.length))
}

// Deep equality where the order of an object's keys does not matter.
export function same(a, b) {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
}

// --- names -----------------------------------------------------------------

// What is wrong with an NSID as the name of this kind of schema. kind is a
// def type (record, query, procedure, subscription, space, permission-set),
// or 'defs' for a file of shared definitions.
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

// A guess, so only ever a warning: a record name that reads as a plural.
function looksPlural(name) {
  return /[^s]s$/.test(name) && !/(us|is|ics|news|series|ss)$/.test(name)
}

// --- starting schemas ------------------------------------------------------

const TODO_MAIN = 'TODO: one or two sentences on what this is.'
const TODO_ENDPOINT = 'TODO: what it does and returns. Say whether it needs authentication, and if that is optional, whether answers are personalised.'

// The noun a list or search query returns: listBookReviews -> bookReviews.
function nounOf(name) {
  const verb = [...QUERY_VERBS, ...PROCEDURE_VERBS].find((v) => startsWithVerb(name, [v]))
  const noun = lower(verb ? name.slice(verb.length) : name)
  return { plural: noun, singular: noun.length > 1 && /[^s]s$/.test(noun) ? noun.slice(0, -1) : noun }
}

// A starting schema of the given kind that follows the style guide. Text to
// replace starts with "TODO", which the check reports until it is gone.
export function starterSchema({ nsid, kind, key, collections = [] }) {
  const name = nsid.split('.').at(-1)
  const doc = { lexicon: 1, id: nsid, defs: {} }
  if (kind === 'record') {
    doc.defs.main = {
      type: 'record',
      description: TODO_MAIN,
      key: key ?? 'tid',
      record: {
        type: 'object',
        required: ['createdAt'],
        properties: {
          exampleKind: {
            type: 'string',
            description: 'TODO: an example field: rename or remove it. A set of values that can grow is a string with knownValues, never enum. Fields are optional unless a record is useless without them.',
            knownValues: ['first-kind', 'second-kind'],
            maxGraphemes: 64,
            maxLength: 640,
          },
          createdAt: { type: 'string', format: 'datetime', description: 'When the record was made, read from the clock.' },
        },
      },
    }
  } else if (kind === 'space') {
    doc.defs.main = { type: 'space', description: TODO_MAIN, title: 'TODO: a short name people see', key: key ?? 'any', collections }
  } else if (kind === 'query') {
    const paged = startsWithVerb(name, ['list', 'search', 'query'])
    if (paged) {
      const { plural, singular } = nounOf(name)
      const view = `${singular}View`
      doc.defs.main = {
        type: 'query',
        description: TODO_ENDPOINT,
        parameters: {
          type: 'params',
          properties: {
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 50, description: 'The most results to return. Fewer may come back while more remain.' },
            cursor: { type: 'string', description: 'The cursor from the previous page; leave it out for the first page.' },
          },
        },
        output: {
          encoding: 'application/json',
          schema: {
            type: 'object',
            required: [plural],
            properties: {
              cursor: { type: 'string', description: 'Present while there are more results: pass it back to get the next page.' },
              [plural]: { type: 'array', items: { type: 'ref', ref: `#${view}` } },
            },
          },
        },
      }
      doc.defs[view] = {
        type: 'object',
        description: 'TODO: one result.',
        required: ['uri'],
        properties: { uri: { type: 'string', format: 'at-uri', description: 'TODO: the address of the record this result describes.' } },
      }
    } else {
      doc.defs.main = {
        type: 'query',
        description: TODO_ENDPOINT,
        output: { encoding: 'application/json', schema: { type: 'object', description: 'TODO: what comes back.', properties: {} } },
      }
    }
  } else if (kind === 'procedure') {
    doc.defs.main = {
      type: 'procedure',
      description: TODO_ENDPOINT,
      input: { encoding: 'application/json', schema: { type: 'object', description: 'TODO: what the caller sends.', properties: {} } },
      output: { encoding: 'application/json', schema: { type: 'object', description: 'What comes back. Empty for now; optional fields can be added later.', properties: {} } },
    }
  } else {
    throw new Error(`no starting schema for a ${kind}`)
  }
  return doc
}

// --- walking a schema ------------------------------------------------------

const TYPE_KEYS = {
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
const TOP_KEYS = ['lexicon', 'id', 'revision', 'description', 'defs']
const BODY_KEYS = ['description', 'encoding', 'schema']
const MESSAGE_KEYS = ['description', 'schema']
const ERROR_KEYS = ['name', 'description']

const pathText = (path) => (path.length ? path.join('.') : '(top)')

// Every type node in a definition, with where it sits.
function* walk(node, path, ctx) {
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

// The closest keyword to a misspelt one, if any is close.
function closest(word, choices) {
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

// A ref as written, split into the schema and the definition it names.
function splitRef(ref, ownId) {
  if (ref.startsWith('#')) return { nsid: ownId, def: ref.slice(1) }
  const [nsid, def] = ref.split('#')
  return { nsid, def: def ?? 'main' }
}

// --- the check, without the network ----------------------------------------

// Findings that need nothing but the file: { errors, warnings, refs }. refs are
// the refs to other schemas, for the caller to resolve.
export function localFindings(doc) {
  const errors = []
  const warnings = []
  const refs = []
  const error = (path, rule, problem, fix) => errors.push({ path: pathText(path), rule, problem, fix })
  const warn = (path, rule, problem, fix) => warnings.push({ path: pathText(path), rule, problem, fix })

  if (!isObject(doc)) {
    error([], RULE.json, 'The file is not a JSON object.', 'A schema is an object with lexicon: 1, id and defs.')
    return { errors, warnings, refs }
  }

  // Starting text left in, wherever it is.
  const scan = (value, path) => {
    if (typeof value === 'string' && /^TODO\b/.test(value)) {
      error(path, RULE.unfinished, `This is still the starting text: "${value.slice(0, 60)}${value.length > 60 ? '…' : ''}"`, 'Replace it with the real text, or remove the example it describes.')
    } else if (Array.isArray(value)) value.forEach((v, i) => scan(v, [...path, i]))
    else if (isObject(value)) for (const [k, v] of Object.entries(value)) scan(v, [...path, k])
  }
  scan(doc, [])

  const parsed = lexiconDoc.safeParse(doc)
  if (!parsed.success) {
    for (const issue of parsed.error.issues) error(issue.path, RULE.language, issue.message, `Fix this part so it follows the Lexicon language (${LEXICON_SPEC}).`)
    return { errors, warnings, refs }
  }

  const unknownKeys = (node, path, allowed) => {
    for (const key of Object.keys(node)) {
      if (allowed.includes(key)) continue
      const near = closest(key, allowed)
      error([...path, key], RULE.unknownKey, `"${key}" is not a Lexicon keyword here, so nothing reads it.`, near ? `Did you mean "${near}"?` : `Remove it. Here the keywords are: ${allowed.join(', ')}.`)
    }
  }
  unknownKeys(doc, [], doc.$type === 'com.atproto.lexicon.schema' ? [...TOP_KEYS, '$type'] : TOP_KEYS)

  const id = doc.id
  const kind = doc.defs.main?.type ?? 'defs'
  for (const p of nameProblems(id, ENDPOINTS.includes(kind) || ['record', 'space', 'permission-set'].includes(kind) ? kind : 'defs')) warn(['id'], p.rule, p.problem, p.fix)
  const name = id.split('.').at(-1)
  if (kind === 'record' && looksPlural(name)) warn(['id'], RULE.recordName, `"${name}" looks plural.`, 'If one record is one thing, name it in the singular. If it already names one thing, ignore this.')

  for (const [defName, def] of Object.entries(doc.defs)) {
    const defPath = ['defs', defName]
    if (defName !== 'main') {
      if (!LOWER_CAMEL.test(defName)) warn(defPath, RULE.lowerCamel, `Definition "${defName}" is not lowerCamelCase.`, `Rename it ${lower(defName.replace(/[-_](\w)/g, (_, c) => c.toUpperCase()))}.`)
      if (GENERIC.has(defName)) warn(defPath, RULE.genericName, `"${defName}" is a generic name.`, 'Choose a name that says what it is.')
    }
    for (const { node, path, field, parent, inRecord, isParam, inArray } of walk(def, defPath, {})) {
      const here = field ? `"${field}"` : pathText(path)
      unknownKeys(node, path, ['type', 'description', ...(TYPE_KEYS[node.type] ?? [])])
      if (field?.startsWith('$') && !inArray) error(path, RULE.dollarField, `Field ${here} starts with "$".`, 'Rename it without the "$".')
      else if (field && !inArray && !LOWER_CAMEL.test(field)) warn(path, RULE.lowerCamel, `Field ${here} is not lowerCamelCase.`, `Rename it ${lower(field.replace(/[-_](\w)/g, (_, c) => c.toUpperCase()))}.`)
      if ((field === 'uri' || field === 'cid') && !inArray && !node.description) {
        warn(path, RULE.ambiguousField, `Field ${here} has no description.`, field === 'cid' ? 'Say which content it is the CID of.' : 'Say what it is the address of.')
      }

      switch (node.type) {
        case 'record':
        case 'space':
          if (node.key === undefined) {
            if (node.type === 'record') warn(path, RULE.recordKey, 'The record does not say what its keys are.', 'Add "key": "tid" (one per new record), "literal:self" (one per account), "nsid" or "any".')
          } else if (!isKeyType(node.key)) {
            error([...path, 'key'], RULE.keyType, `"${node.key}" is not a record key type.`, 'Use tid, nsid, any, or literal:<key> such as literal:self.')
          }
          break
        case 'object':
          for (const n of node.nullable ?? []) if (!(n in (node.properties ?? {}))) error([...path, 'nullable'], RULE.nullable, `"${n}" is nullable but not defined.`, `Define "${n}" or take it out of nullable.`)
          break
        case 'ref': {
          const target = splitRef(node.ref, id)
          if (target.nsid === id) {
            if (!(target.def in doc.defs)) error([...path, 'ref'], RULE.refResolves, `${node.ref} names a definition this schema does not have.`, `Add a definition "${target.def}" or fix the ref.`)
          } else refs.push({ path: pathText([...path, 'ref']), ref: node.ref, ...target })
          break
        }
        case 'union':
          node.refs.forEach((ref, i) => {
            const target = splitRef(ref, id)
            if (target.nsid === id) {
              if (!(target.def in doc.defs)) error([...path, 'refs', i], RULE.refResolves, `${ref} names a definition this schema does not have.`, `Add a definition "${target.def}" or fix the ref.`)
            } else refs.push({ path: pathText([...path, 'refs', i]), ref, ...target })
          })
          if (node.closed) warn(path, RULE.openUnion, `The union ${here} is closed, so it can never take another type.`, 'Remove "closed": true unless the set can truly never grow.')
          break
        case 'string': {
          if (node.enum) warn(path, RULE.noEnum, `${here} lists its values with enum.`, `Use knownValues: ${JSON.stringify(node.enum)}.`)
          const odd = (node.knownValues ?? []).filter((v) => !KEBAB.test(v) && !(v.includes('#') && isNsid(v.split('#')[0])))
          if (odd.length) warn(path, RULE.kebab, `Not kebab-case: ${odd.slice(0, 5).join(', ')}${odd.length > 5 ? ', …' : ''}.`, 'Write fixed values as lowercase words joined by "-", or refer to a token (com.example.defs#someValue).')
          const limits = ['minLength', 'maxLength', 'minGraphemes', 'maxGraphemes'].filter((k) => node[k] !== undefined)
          if (node.format && limits.length) warn(path, RULE.formatAndLength, `${here} has format ${node.format} and ${limits.join(', ')}.`, `Remove ${limits.join(', ')}: the format already bounds it.`)
          const bounded = node.format || node.maxLength !== undefined || node.maxGraphemes !== undefined || node.enum || node.const !== undefined
          if (inRecord && !bounded) warn(path, RULE.stringMaxLength, `${here} has no maximum length.`, 'Add maxGraphemes for the length people see and maxLength in bytes (10 to 20 times as many), or a format.')
          if (node.maxGraphemes !== undefined && node.maxLength === undefined && !node.format) {
            warn(path, RULE.graphemesAndBytes, `${here} limits graphemes but not bytes.`, `Add maxLength between ${node.maxGraphemes * 10} and ${node.maxGraphemes * 20}.`)
          } else if (node.maxGraphemes > 0 && node.maxLength !== undefined) {
            const ratio = node.maxLength / node.maxGraphemes
            if (ratio < 10 || ratio > 20) {
              warn(
                path,
                RULE.graphemesAndBytes,
                `${here} allows ${node.maxLength} bytes for ${node.maxGraphemes} graphemes (${Number(ratio.toFixed(1))} per grapheme).`,
                `Set maxLength between ${node.maxGraphemes * 10} and ${node.maxGraphemes * 20}, so text in any language fits the grapheme limit. A value that is always plain ASCII may ignore this.`,
              )
            }
          }
          if (node.format === 'handle' && inRecord) warn(path, RULE.didNotHandle, `${here} holds a handle.`, 'Use format "did": a handle can change hands.')
          if (node.format === 'handle' && isParam) warn(path, RULE.atIdentifier, `${here} takes only a handle.`, 'Use format "at-identifier", which takes a handle or a DID.')
          break
        }
        case 'integer':
          if (node.enum) warn(path, RULE.noEnum, `${here} lists its values with enum.`, 'Use a documented range (minimum, maximum), or a string with knownValues.')
          break
        case 'boolean':
          if (parent && !inArray && !(parent.required ?? []).includes(field) && node.default === true) {
            warn(path, RULE.booleanDefault, `${here} defaults to true.`, 'Turn the meaning around so false is the default (includeX rather than excludeX).')
          }
          break
        case 'cid-link':
          if (inRecord) warn(path, RULE.cidString, `${here} is a cid-link.`, 'Use a string with format "cid".')
          break
      }
    }

    if (ENDPOINTS.includes(def.type)) {
      for (const part of ['input', 'output']) if (def[part]) unknownKeys(def[part], [...defPath, part], BODY_KEYS)
      if (def.message) unknownKeys(def.message, [...defPath, 'message'], MESSAGE_KEYS)
      ;(def.errors ?? []).forEach((e, i) => {
        unknownKeys(e, [...defPath, 'errors', i], ERROR_KEYS)
        if (!UPPER_CAMEL.test(e.name)) warn([...defPath, 'errors', i], RULE.upperCamelError, `Error "${e.name}" is not UpperCamelCase.`, `Name it ${capital(e.name.replace(/[-_](\w)/g, (_, c) => c.toUpperCase()))}.`)
      })
    }
  }

  const main = doc.defs.main
  if (main) {
    const mainPath = ['defs', 'main']
    if (!main.description?.trim()) warn(mainPath, RULE.mainDescription, 'The main definition has no description.', 'Add one or two sentences on what it is.')
    else if (ENDPOINTS.includes(main.type) && !AUTH_WORDS.test(main.description)) {
      warn([...mainPath, 'description'], RULE.authDescription, 'The description does not say whether authentication is needed.', 'Add it, for example "Does not require authentication." If it is optional, say whether answers are personalised.')
    }
    if ((main.type === 'query' || main.type === 'procedure') && !main.output) {
      warn(mainPath, RULE.output, 'There is no output.', 'Add "output": { "encoding": "application/json", "schema": { "type": "object", "properties": {} } }.')
    }
    if (main.type === 'query') pagination(main, mainPath, name, warn)
  }
  return { errors, warnings, refs }
}

function pagination(main, path, name, warn) {
  const out = main.output?.schema?.type === 'object' ? main.output.schema : null
  if (!startsWithVerb(name, ['list', 'search']) && !out?.properties?.cursor) return
  const params = main.parameters?.properties ?? {}
  const required = main.parameters?.required ?? []
  const paramPath = [...path, 'parameters']
  if (!params.limit) warn(paramPath, RULE.pagination, 'There is no limit parameter.', 'Add an optional "limit": an integer with a minimum, a maximum and a default.')
  else if (params.limit.type !== 'integer') warn([...paramPath, 'properties', 'limit'], RULE.pagination, 'limit is not an integer.', 'Make it an integer.')
  if (!params.cursor) warn(paramPath, RULE.pagination, 'There is no cursor parameter.', 'Add an optional "cursor": a string.')
  else if (params.cursor.type !== 'string') warn([...paramPath, 'properties', 'cursor'], RULE.pagination, 'cursor is not a string.', 'Make it a string.')
  for (const p of ['limit', 'cursor']) {
    if (required.includes(p)) warn([...paramPath, 'properties', p], RULE.pagination, `The ${p} parameter is required.`, 'Make it optional: the first request has no cursor.')
  }
  if (!out) return
  const outPath = [...path, 'output', 'schema']
  const outRequired = out.required ?? []
  if (!out.properties?.cursor) warn(outPath, RULE.pagination, 'The output has no cursor.', 'Add an optional "cursor" string, present while more results remain.')
  else if (outRequired.includes('cursor')) warn([...outPath, 'properties', 'cursor'], RULE.pagination, 'The output cursor is required.', 'Make it optional: no cursor means the last page.')
  const arrays = Object.entries(out.properties ?? {}).filter(([, p]) => p.type === 'array')
  if (!arrays.some(([n]) => outRequired.includes(n))) warn(outPath, RULE.pagination, 'The output has no required array of results.', 'Add one, named for what it holds in the plural (posts, likes), and list it in required.')
}

// --- the whole check -------------------------------------------------------

// Check schema files together. entries: [{ file, doc } | { file, problem }].
// resolve(nsid) answers { doc } | { missing: why } | { failed: why } for a
// schema that is not among the files. Returns { errors, warnings }, each
// finding with the file it is in.
export async function checkSchemas(entries, resolve) {
  const errors = []
  const warnings = []
  const docs = new Map()
  for (const e of entries) {
    if (!e.doc || typeof e.doc.id !== 'string') continue
    if (docs.has(e.doc.id)) errors.push({ file: e.file, path: 'id', rule: RULE.oneFile, problem: `Another file given also defines ${e.doc.id}.`, fix: 'Give one file per schema.' })
    else docs.set(e.doc.id, e.doc)
  }
  const asked = new Map()
  const lookup = (nsid) => {
    if (!asked.has(nsid)) asked.set(nsid, resolve(nsid).catch((err) => ({ failed: err?.message ?? String(err) })))
    return asked.get(nsid)
  }
  for (const e of entries) {
    if (e.problem) {
      errors.push({ file: e.file, ...e.problem })
      continue
    }
    const local = localFindings(e.doc)
    errors.push(...local.errors.map((f) => ({ file: e.file, ...f })))
    warnings.push(...local.warnings.map((f) => ({ file: e.file, ...f })))
    for (const { path, ref, nsid, def } of local.refs) {
      const fail = (problem, fix) => errors.push({ file: e.file, path, rule: RULE.refResolves, problem, fix })
      if (!isNsid(nsid)) {
        fail(`${ref} does not name a schema.`, 'A ref is #name for this schema, or an NSID with an optional #name.')
        continue
      }
      let target = docs.get(nsid)
      if (!target) {
        const answer = await lookup(nsid)
        if (answer.failed) {
          fail(`${ref} could not be looked up just now: ${answer.failed}`, 'Try again. A ref that could not be checked is not a pass.')
          continue
        }
        if (answer.missing) {
          fail(`${ref}: ${nsid} is not published, and no file for it was given.`, `Check the name. If ${nsid} is a new schema, give its file too, and publish it first.`)
          continue
        }
        target = answer.doc
      }
      if (!isObject(target?.defs) || !(def in target.defs)) {
        fail(`${nsid} has no definition "${def}".`, `Use one it has: ${Object.keys(target?.defs ?? {}).join(', ') || 'none'}.`)
      }
    }
  }
  // A name that is also a group (com.example.feed and com.example.feed.post).
  const ids = [...docs.keys()]
  for (const e of entries) {
    const id = e.doc?.id
    const under = ids.find((other) => other.startsWith(`${id}.`))
    if (typeof id === 'string' && under) {
      warnings.push({ file: e.file, path: 'id', rule: RULE.nameGroup, problem: `${id} is a schema, and ${under} uses it as a group.`, fix: 'Rename one so that no schema name is the start of another.' })
    }
  }
  return { errors, warnings }
}

// --- evolution -------------------------------------------------------------

// Why each kind of breaking change breaks.
const WHY = {
  'removed definition': 'Records and schemas that refer to it stop resolving.',
  'changed type': 'Records written under the published schema no longer fit, and new ones do not fit the old.',
  'changed record key': 'Existing records have keys of the old kind.',
  'new required field': 'Records written before do not have it.',
  'optional field made required': 'Records written before may not have it.',
  'required field made optional': 'Apps that go by the published schema count on it in every record.',
  'removed required field': 'Apps that go by the published schema count on it in every record.',
  'removed field': 'Records that have it are no longer checked, and the name could come back with another type.',
  'renamed field': 'To the network a rename is a removed field and a new one.',
  'changed nullable': 'Whether null is allowed is part of the type.',
  'added format': 'A format is part of the type.',
  'removed format': 'A format is part of the type.',
  'changed format': 'A format is part of the type.',
  'changed closed set (enum)': 'An enum is closed: it can never gain or lose a value.',
  'changed const': 'A const is part of the type.',
  'changed accepted file types': 'Which files are accepted is a limit, and limits never change.',
  'changed whether the union is closed': 'A closed union can never change, and an open one cannot become closed.',
  'changed closed union': 'A closed union can never gain or lose a type.',
  'changed encoding': 'Callers send or expect the old encoding.',
  'removed input': 'Callers send it.',
  'removed output': 'Callers expect it.',
  'removed schema': 'Callers send or expect it.',
  'new required parameter': 'Callers written before do not send it.',
  'removed collection': 'Grants and apps that rely on the declaration stop covering that collection.',
}
const LIMITS = ['minLength', 'maxLength', 'minGraphemes', 'maxGraphemes', 'minimum', 'maximum', 'maxSize']
for (const kind of ['length', 'size']) for (const verb of ['added', 'removed', 'changed']) WHY[`${verb} ${kind} limit`] = 'Length and size limits can never be added, removed or changed.'

const without = (node, key) => {
  if (!isObject(node)) return node
  const { [key]: _, ...rest } = node
  return rest
}

// Compare a published schema with a new version. Returns { breaking,
// nonBreaking }: each { path, change, was?, now?, why? }.
export function diffSchemas(before, after) {
  const breaking = []
  const nonBreaking = []
  const brk = (path, change, extra = {}) => breaking.push({ path: pathText(path), change, ...extra, why: WHY[change] })
  const ok = (path, change, extra = {}) => nonBreaking.push({ path: pathText(path), change, ...extra })

  const compareProps = (a, b, path, { params = false } = {}) => {
    const pa = a?.properties ?? {}
    const pb = b?.properties ?? {}
    const ra = new Set(a?.required ?? [])
    const rb = new Set(b?.required ?? [])
    const removed = Object.keys(pa).filter((k) => !(k in pb))
    const added = Object.keys(pb).filter((k) => !(k in pa))
    const renamed = new Map()
    for (const r of removed) {
      const to = added.find((n) => ![...renamed.values()].includes(n) && same(without(pa[r], 'description'), without(pb[n], 'description')))
      if (to) renamed.set(r, to)
    }
    for (const r of removed) {
      if (renamed.has(r)) brk([...path, 'properties', r], 'renamed field', { now: renamed.get(r) })
      else brk([...path, 'properties', r], ra.has(r) ? 'removed required field' : 'removed field')
    }
    for (const n of added) {
      if ([...renamed.values()].includes(n)) continue
      if (rb.has(n)) brk([...path, 'properties', n], params ? 'new required parameter' : 'new required field')
      else ok([...path, 'properties', n], params ? 'new optional parameter' : 'new optional field')
    }
    const na = new Set(a?.nullable ?? [])
    const nb = new Set(b?.nullable ?? [])
    for (const k of Object.keys(pa).filter((k) => k in pb)) {
      if (ra.has(k) && !rb.has(k)) brk([...path, 'properties', k], 'required field made optional')
      if (!ra.has(k) && rb.has(k)) brk([...path, 'properties', k], 'optional field made required')
      if (na.has(k) !== nb.has(k)) brk([...path, 'properties', k], 'changed nullable', { was: na.has(k), now: nb.has(k) })
      compare(pa[k], pb[k], [...path, 'properties', k])
    }
  }

  const compareBody = (a, b, path, part) => {
    if (!a && !b) return
    if (a && !b) return brk(path, `removed ${part}`)
    if (!a && b) return ok(path, `new ${part}`)
    if (a.encoding !== b.encoding) brk([...path, 'encoding'], 'changed encoding', { was: a.encoding, now: b.encoding })
    if (a.schema && !b.schema) brk([...path, 'schema'], 'removed schema')
    else if (!a.schema && b.schema) ok([...path, 'schema'], 'new schema')
    else if (a.schema) compare(a.schema, b.schema, [...path, 'schema'])
  }

  const compareLimits = (a, b, path) => {
    for (const key of LIMITS) {
      if (a[key] === b[key]) continue
      const kind = ['minimum', 'maximum', 'maxSize'].includes(key) ? 'size' : 'length'
      const verb = a[key] === undefined ? 'added' : b[key] === undefined ? 'removed' : 'changed'
      brk([...path, key], `${verb} ${kind} limit`, { was: a[key], now: b[key] })
    }
  }

  const compare = (a, b, path) => {
    if (!isObject(a) || !isObject(b)) {
      if (!same(a, b)) brk(path, 'changed type', { was: a?.type, now: b?.type })
      return
    }
    if (a.type !== b.type) return brk(path, 'changed type', { was: a.type, now: b.type })
    if (a.description !== b.description) ok([...path, 'description'], 'changed description')
    switch (a.type) {
      case 'record':
        if (a.key !== b.key) brk([...path, 'key'], 'changed record key', { was: a.key, now: b.key })
        compare(a.record, b.record, [...path, 'record'])
        break
      case 'object':
      case 'params':
        compareProps(a, b, path, { params: a.type === 'params' })
        break
      case 'ref':
        if (a.ref !== b.ref) brk([...path, 'ref'], 'changed type', { was: a.ref, now: b.ref })
        break
      case 'union': {
        const added = b.refs.filter((r) => !a.refs.includes(r))
        const removed = a.refs.filter((r) => !b.refs.includes(r))
        if (Boolean(a.closed) !== Boolean(b.closed)) brk([...path, 'closed'], 'changed whether the union is closed', { was: Boolean(a.closed), now: Boolean(b.closed) })
        else if (a.closed && (added.length || removed.length)) brk([...path, 'refs'], 'changed closed union', { added, removed })
        else {
          if (added.length) ok([...path, 'refs'], 'union takes more types', { added })
          if (removed.length) ok([...path, 'refs'], 'union names fewer types', { removed, note: 'Records with those types still pass; apps may stop showing them.' })
        }
        break
      }
      case 'query':
      case 'procedure':
      case 'subscription':
        compareProps(a.parameters ?? { properties: {} }, b.parameters ?? { properties: {} }, [...path, 'parameters'], { params: true })
        compareBody(a.input, b.input, [...path, 'input'], 'input')
        compareBody(a.output, b.output, [...path, 'output'], 'output')
        if (a.message || b.message) compare(a.message?.schema, b.message?.schema, [...path, 'message', 'schema'])
        for (const e of a.errors ?? []) if (!(b.errors ?? []).some((x) => x.name === e.name)) ok([...path, 'errors'], 'removed error', { name: e.name })
        for (const e of b.errors ?? []) if (!(a.errors ?? []).some((x) => x.name === e.name)) ok([...path, 'errors'], 'new error', { name: e.name })
        break
      case 'space': {
        if (a.key !== b.key) brk([...path, 'key'], 'changed record key', { was: a.key, now: b.key })
        for (const c of a.collections ?? []) if (!(b.collections ?? []).includes(c)) brk([...path, 'collections'], 'removed collection', { was: c })
        for (const c of b.collections ?? []) if (!(a.collections ?? []).includes(c)) ok([...path, 'collections'], 'new collection', { now: c })
        if (!same(a.title, b.title)) ok([...path, 'title'], 'changed title')
        break
      }
      case 'permission-set':
        if (!same(a.permissions, b.permissions)) ok([...path, 'permissions'], 'changed permissions', { note: 'Apps that ask for this set will ask for the new permissions.' })
        for (const k of ['title', 'detail']) if (!same(a[k], b[k])) ok([...path, k], `changed ${k}`)
        break
      default:
        compareLimits(a, b, path)
        if (a.format !== b.format) {
          brk([...path, 'format'], a.format === undefined ? 'added format' : b.format === undefined ? 'removed format' : 'changed format', { was: a.format, now: b.format })
        }
        if (!same(a.enum, b.enum)) brk([...path, 'enum'], 'changed closed set (enum)', { was: a.enum, now: b.enum })
        if (!same(a.const, b.const)) brk([...path, 'const'], 'changed const', { was: a.const, now: b.const })
        if (a.type === 'blob' && !same(a.accept, b.accept)) brk([...path, 'accept'], 'changed accepted file types', { was: a.accept, now: b.accept })
        if (!same(a.knownValues, b.knownValues)) {
          const was = a.knownValues ?? []
          const now = b.knownValues ?? []
          ok([...path, 'knownValues'], 'changed knownValues', { added: now.filter((v) => !was.includes(v)), removed: was.filter((v) => !now.includes(v)) })
        }
        if (!same(a.default, b.default)) ok([...path, 'default'], 'changed default', { was: a.default, now: b.default })
        if (a.type === 'array') compare(a.items, b.items, [...path, 'items'])
    }
  }

  const da = isObject(before?.defs) ? before.defs : {}
  const db = isObject(after?.defs) ? after.defs : {}
  for (const name of Object.keys(da)) {
    if (!(name in db)) brk(['defs', name], 'removed definition')
    else compare(da[name], db[name], ['defs', name])
  }
  for (const name of Object.keys(db)) if (!(name in da)) ok(['defs', name], 'new definition')
  if (before?.description !== after?.description) ok(['description'], 'changed description')
  return { breaking, nonBreaking }
}

// The name for a version that breaks the old one: bookV2, then bookV3.
export function nextName(nsid) {
  const segments = nsid.split('.')
  const name = segments.pop()
  const numbered = /^(.*?)V(\d+)$/.exec(name)
  return [...segments, numbered ? `${numbered[1]}V${Number(numbered[2]) + 1}` : `${name}V2`].join('.')
}
