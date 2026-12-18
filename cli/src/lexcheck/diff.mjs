// Lexicon evolution checks: comparing a published schema with a candidate new
// version to classify breaking vs. non-breaking changes, and suggesting a
// versioned NSID when breaking changes require a new schema name.

import { isObject, pathText, same } from './naming.mjs'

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

function compareProps(a, b, path, rec, { params = false } = {}) {
  const { brk, ok } = rec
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
    compareNode(pa[k], pb[k], [...path, 'properties', k], rec)
  }
}

function compareBody(a, b, path, part, rec) {
  const { brk, ok } = rec
  if (!a && !b) return
  if (a && !b) return brk(path, `removed ${part}`)
  if (!a && b) return ok(path, `new ${part}`)
  if (a.encoding !== b.encoding) brk([...path, 'encoding'], 'changed encoding', { was: a.encoding, now: b.encoding })
  if (a.schema && !b.schema) brk([...path, 'schema'], 'removed schema')
  else if (!a.schema && b.schema) ok([...path, 'schema'], 'new schema')
  else if (a.schema) compareNode(a.schema, b.schema, [...path, 'schema'], rec)
}

function compareLimits(a, b, path, { brk }) {
  for (const key of LIMITS) {
    if (a[key] === b[key]) continue
    const kind = ['minimum', 'maximum', 'maxSize'].includes(key) ? 'size' : 'length'
    const verb = a[key] === undefined ? 'added' : b[key] === undefined ? 'removed' : 'changed'
    brk([...path, key], `${verb} ${kind} limit`, { was: a[key], now: b[key] })
  }
}

function comparePrimitive(a, b, path, rec) {
  const { brk, ok } = rec
  compareLimits(a, b, path, rec)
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
  if (a.type === 'array') compareNode(a.items, b.items, [...path, 'items'], rec)
}

function compareNode(a, b, path, rec) {
  const { brk, ok } = rec
  if (!isObject(a) || !isObject(b)) {
    if (!same(a, b)) brk(path, 'changed type', { was: a?.type, now: b?.type })
    return
  }
  if (a.type !== b.type) return brk(path, 'changed type', { was: a.type, now: b.type })
  if (a.description !== b.description) ok([...path, 'description'], 'changed description')
  switch (a.type) {
    case 'record':
      if (a.key !== b.key) brk([...path, 'key'], 'changed record key', { was: a.key, now: b.key })
      compareNode(a.record, b.record, [...path, 'record'], rec)
      break
    case 'object':
    case 'params':
      compareProps(a, b, path, rec, { params: a.type === 'params' })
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
      compareProps(a.parameters ?? { properties: {} }, b.parameters ?? { properties: {} }, [...path, 'parameters'], rec, { params: true })
      compareBody(a.input, b.input, [...path, 'input'], 'input', rec)
      compareBody(a.output, b.output, [...path, 'output'], 'output', rec)
      if (a.message || b.message) compareNode(a.message?.schema, b.message?.schema, [...path, 'message', 'schema'], rec)
      for (const e of a.errors ?? []) if (!(b.errors ?? []).some((x) => x.name === e.name)) ok([...path, 'errors'], 'removed error', { name: e.name })
      for (const e of b.errors ?? []) if (!(a.errors ?? []).some((x) => x.name === e.name)) ok([...path, 'errors'], 'new error', { name: e.name })
      break
    case 'space':
      if (a.key !== b.key) brk([...path, 'key'], 'changed record key', { was: a.key, now: b.key })
      for (const c of a.collections ?? []) if (!(b.collections ?? []).includes(c)) brk([...path, 'collections'], 'removed collection', { was: c })
      for (const c of b.collections ?? []) if (!(a.collections ?? []).includes(c)) ok([...path, 'collections'], 'new collection', { now: c })
      if (!same(a.title, b.title)) ok([...path, 'title'], 'changed title')
      break
    case 'permission-set':
      if (!same(a.permissions, b.permissions)) ok([...path, 'permissions'], 'changed permissions', { note: 'Apps that ask for this set will ask for the new permissions.' })
      for (const k of ['title', 'detail']) if (!same(a[k], b[k])) ok([...path, k], `changed ${k}`)
      break
    default:
      comparePrimitive(a, b, path, rec)
  }
}

/**
 * Compares a published Lexicon schema (`before`) against a candidate new
 * version (`after`) under the Lexicon evolution rules.
 *
 * @param {object} before
 * @param {object} after
 * @returns {{ breaking: Array<object>, nonBreaking: Array<object> }}
 */
export function diffSchemas(before, after) {
  const breaking = []
  const nonBreaking = []
  const brk = (path, change, extra = {}) => breaking.push({ path: pathText(path), change, ...extra, why: WHY[change] })
  const ok = (path, change, extra = {}) => nonBreaking.push({ path: pathText(path), change, ...extra })
  const rec = { brk, ok }

  const da = isObject(before?.defs) ? before.defs : {}
  const db = isObject(after?.defs) ? after.defs : {}
  for (const name of Object.keys(da)) {
    if (!(name in db)) brk(['defs', name], 'removed definition')
    else compareNode(da[name], db[name], ['defs', name], rec)
  }
  for (const name of Object.keys(db)) if (!(name in da)) ok(['defs', name], 'new definition')
  if (before?.description !== after?.description) ok(['description'], 'changed description')
  return { breaking, nonBreaking }
}

/**
 * Suggests the next versioned NSID when breaking changes require publishing a
 * new schema name (`book` -> `bookV2`, `bookV2` -> `bookV3`).
 *
 * @param {string} nsid
 * @returns {string}
 */
export function nextName(nsid) {
  const segments = nsid.split('.')
  const name = segments.pop()
  const numbered = /^(.*?)V(\d+)$/.exec(name)
  return [...segments, numbered ? `${numbered[1]}V${Number(numbered[2]) + 1}` : `${name}V2`].join('.')
}
