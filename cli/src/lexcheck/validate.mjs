// Offline and multi-file Lexicon schema validation against the Lexicon
// language specification and the published AT Protocol style guide.
//
// Nothing here touches the network directly: cross-schema refs are resolved
// through the caller-supplied `resolve(nsid)` callback.

import { lexiconDoc } from '@atproto/lexicon'
import { isNsid } from '../syntax.mjs'
import {
  LEXICON_SPEC, RULE, LOWER_CAMEL, UPPER_CAMEL, KEBAB, GENERIC, AUTH_WORDS,
  ENDPOINTS, startsWithVerb, capital, lower, isObject, pathText, isKeyType,
  nameProblems, looksPlural,
} from './naming.mjs'
import { TYPE_KEYS, TOP_KEYS, BODY_KEYS, MESSAGE_KEYS, ERROR_KEYS, walk, closest, splitRef } from './walk.mjs'

function scanTodos(value, path, error) {
  if (typeof value === 'string' && /^TODO\b/.test(value)) {
    error(path, RULE.unfinished, `This is still the starting text: "${value.slice(0, 60)}${value.length > 60 ? '…' : ''}"`, 'Replace it with the real text, or remove the example it describes.')
  } else if (Array.isArray(value)) value.forEach((v, i) => scanTodos(v, [...path, i], error))
  else if (isObject(value)) for (const [k, v] of Object.entries(value)) scanTodos(v, [...path, k], error)
}

function checkUnknownKeys(node, path, allowed, error) {
  for (const key of Object.keys(node)) {
    if (allowed.includes(key)) continue
    const near = closest(key, allowed)
    error([...path, key], RULE.unknownKey, `"${key}" is not a Lexicon keyword here, so nothing reads it.`, near ? `Did you mean "${near}"?` : `Remove it. Here the keywords are: ${allowed.join(', ')}.`)
  }
}

function checkRef(ref, refPath, id, defs, { error, refs }) {
  const target = splitRef(ref, id)
  if (target.nsid === id) {
    if (!(target.def in defs)) error(refPath, RULE.refResolves, `${ref} names a definition this schema does not have.`, `Add a definition "${target.def}" or fix the ref.`)
  } else refs.push({ path: pathText(refPath), ref, ...target })
}

function checkStringNode(node, path, here, { inRecord, isParam }, warn) {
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
      warn(path, RULE.graphemesAndBytes, `${here} allows ${node.maxLength} bytes for ${node.maxGraphemes} graphemes (${Number(ratio.toFixed(1))} per grapheme).`, `Set maxLength between ${node.maxGraphemes * 10} and ${node.maxGraphemes * 20}, so text in any language fits the grapheme limit. A value that is always plain ASCII may ignore this.`)
    }
  }
  if (node.format === 'handle' && inRecord) warn(path, RULE.didNotHandle, `${here} holds a handle.`, 'Use format "did": a handle can change hands.')
  if (node.format === 'handle' && isParam) warn(path, RULE.atIdentifier, `${here} takes only a handle.`, 'Use format "at-identifier", which takes a handle or a DID.')
}

function checkNode({ node, path, field, parent, inRecord, isParam, inArray }, id, defs, out) {
  const { error, warn } = out
  const here = field ? `"${field}"` : pathText(path)
  checkUnknownKeys(node, path, ['type', 'description', ...(TYPE_KEYS[node.type] ?? [])], error)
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
    case 'ref':
      checkRef(node.ref, [...path, 'ref'], id, defs, out)
      break
    case 'union':
      node.refs.forEach((ref, i) => checkRef(ref, [...path, 'refs', i], id, defs, out))
      if (node.closed) warn(path, RULE.openUnion, `The union ${here} is closed, so it can never take another type.`, 'Remove "closed": true unless the set can truly never grow.')
      break
    case 'string':
      checkStringNode(node, path, here, { inRecord, isParam }, warn)
      break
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

function checkDefinition(defName, def, id, defs, out) {
  const { error, warn } = out
  const defPath = ['defs', defName]
  if (defName !== 'main') {
    if (!LOWER_CAMEL.test(defName)) warn(defPath, RULE.lowerCamel, `Definition "${defName}" is not lowerCamelCase.`, `Rename it ${lower(defName.replace(/[-_](\w)/g, (_, c) => c.toUpperCase()))}.`)
    if (GENERIC.has(defName)) warn(defPath, RULE.genericName, `"${defName}" is a generic name.`, 'Choose a name that says what it is.')
  }
  for (const entry of walk(def, defPath, {})) checkNode(entry, id, defs, out)
  if (!ENDPOINTS.includes(def.type)) return
  for (const part of ['input', 'output']) if (def[part]) checkUnknownKeys(def[part], [...defPath, part], BODY_KEYS, error)
  if (def.message) checkUnknownKeys(def.message, [...defPath, 'message'], MESSAGE_KEYS, error)
  ;(def.errors ?? []).forEach((e, i) => {
    checkUnknownKeys(e, [...defPath, 'errors', i], ERROR_KEYS, error)
    if (!UPPER_CAMEL.test(e.name)) warn([...defPath, 'errors', i], RULE.upperCamelError, `Error "${e.name}" is not UpperCamelCase.`, `Name it ${capital(e.name.replace(/[-_](\w)/g, (_, c) => c.toUpperCase()))}.`)
  })
}

function checkMainDef(main, name, warn) {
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

/**
 * Checks a single parsed Lexicon document without touching the network.
 * Returns local `errors`, style `warnings`, and external `refs` for the caller
 * to resolve against other schemas.
 *
 * @param {unknown} doc
 * @returns {{ errors: Array<object>, warnings: Array<object>, refs: Array<{ path: string, ref: string, nsid: string, def: string }> }}
 */
export function localFindings(doc) {
  const errors = []
  const warnings = []
  const refs = []
  const error = (path, rule, problem, fix) => errors.push({ path: pathText(path), rule, problem, fix })
  const warn = (path, rule, problem, fix) => warnings.push({ path: pathText(path), rule, problem, fix })
  const out = { error, warn, refs }

  if (!isObject(doc)) {
    error([], RULE.json, 'The file is not a JSON object.', 'A schema is an object with lexicon: 1, id and defs.')
    return { errors, warnings, refs }
  }

  scanTodos(doc, [], error)
  const parsed = lexiconDoc.safeParse(doc)
  if (!parsed.success) {
    for (const issue of parsed.error.issues) error(issue.path, RULE.language, issue.message, `Fix this part so it follows the Lexicon language (${LEXICON_SPEC}).`)
    return { errors, warnings, refs }
  }

  checkUnknownKeys(doc, [], doc.$type === 'com.atproto.lexicon.schema' ? [...TOP_KEYS, '$type'] : TOP_KEYS, error)
  const id = doc.id
  const kind = doc.defs.main?.type ?? 'defs'
  for (const p of nameProblems(id, ENDPOINTS.includes(kind) || ['record', 'space', 'permission-set'].includes(kind) ? kind : 'defs')) warn(['id'], p.rule, p.problem, p.fix)
  const name = id.split('.').at(-1)
  if (kind === 'record' && looksPlural(name)) warn(['id'], RULE.recordName, `"${name}" looks plural.`, 'If one record is one thing, name it in the singular. If it already names one thing, ignore this.')

  for (const [defName, def] of Object.entries(doc.defs)) checkDefinition(defName, def, id, doc.defs, out)
  if (doc.defs.main) checkMainDef(doc.defs.main, name, warn)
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

/**
 * Validates a set of schema file entries together, resolving external refs
 * against sibling files first and then via `resolve(nsid)`.
 *
 * @param {Array<{ file: string, doc?: object, problem?: object }>} entries
 * @param {(nsid: string) => Promise<{ doc?: object, missing?: string, failed?: string }>} resolve
 * @returns {Promise<{ errors: Array<object>, warnings: Array<object> }>}
 */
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
