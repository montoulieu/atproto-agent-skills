// Unauthenticated `atagent schema` subcommands: scaffolding (`new`), validation
// (`check`), evolution comparison (`diff`), and `_lexicon` DNS inspection (`dns`).

import { writeFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isDid, isNsid } from '../../syntax.mjs'
import { resolveLexicon, isNotPublished } from '../../lexicon.mjs'
import { AtagentError, UsageError } from '../../errors.mjs'
import { starterSchema, nameProblems, checkSchemas, diffSchemas, nextName, isKeyType, STYLE_GUIDE } from '../../lexcheck.mjs'
import { USAGE } from './help.mjs'
import { defaultOut, authorityOf, lexiconTxt, resolverFor, readEntry, readSchema } from './io.mjs'

const KINDS = ['record', 'query', 'procedure', 'space']

const STATUS_MEANS = {
  set: 'DNS names one account as the publisher of these schemas: "publisher".',
  missing: 'There is no such record, so nobody can find schemas under this name.',
  'points-elsewhere': 'DNS names another account than --did as the publisher.',
  several: 'DNS names more than one account; resolvers need exactly one.',
  'lookup-failed': 'The lookup failed. This says nothing about whether the record is there: try again.',
}

/**
 * Implement `atagent schema new`: scaffold a starter Lexicon file following the
 * style guide without overwriting an existing file.
 */
export async function newSchema([nsid], flags, ctx) {
  if (!nsid) throw new UsageError(USAGE)
  const kinds = KINDS.filter((k) => flags[k] !== undefined && flags[k] !== false)
  if (kinds.length !== 1) throw new UsageError(`Say what the schema is, once: --record, --query, --procedure or --space TYPES.\n${USAGE}`)
  const [kind] = kinds
  if (flags.key !== undefined && kind !== 'record' && kind !== 'space') throw new UsageError('--key is for --record and --space: the kind of key their records take.')
  if (flags.key !== undefined && !isKeyType(flags.key)) {
    throw new UsageError(`--key takes tid (a new key per record), literal:self (one record per account), nsid or any, not: ${flags.key}`)
  }
  let collections = []
  if (kind === 'space') {
    collections = String(flags.space).split(',').map((s) => s.trim()).filter(Boolean)
    const bad = collections.find((c) => !isNsid(c))
    if (!collections.length || bad !== undefined) {
      throw new UsageError(`--space here takes the record types the Space type keeps, as NSIDs separated by commas (com.example.lists.item), not: ${flags.space}`)
    }
  }
  if (!isNsid(nsid)) {
    throw new AtagentError('InvalidNsid', `Not an NSID: ${nsid}`, 'An NSID is a domain the person controls, reversed, then a name: com.example.book for example.com.')
  }
  const problems = nameProblems(nsid, kind)
  if (problems.length) {
    throw new AtagentError(
      'SchemaNameStyle',
      `${nsid} does not follow the Lexicon style guide: ${problems.map((p) => p.problem).join(' ')}`,
      `Nothing was written. ${problems.map((p) => p.fix).join(' ')}`,
    )
  }
  const key = kind === 'record' ? (flags.key ?? 'tid') : kind === 'space' ? (flags.key ?? 'any') : undefined
  const doc = starterSchema({ nsid, kind, key, collections })
  const out = flags.out ?? defaultOut(nsid)
  await mkdir(dirname(out), { recursive: true })
  try {
    await writeFile(out, JSON.stringify(doc, null, 2) + '\n', { flag: 'wx' })
  } catch (err) {
    if (err?.code === 'EEXIST') throw new AtagentError('FileExists', `There is already a file at ${out}.`, 'Nothing was written. Edit that file, or give --out a path that is free.')
    throw err
  }
  ctx.print({
    created: out,
    id: nsid,
    kind,
    ...(key ? { key } : {}),
    dnsRecord: `_lexicon.${authorityOf(nsid)}`,
    next: [
      `Edit ${out}: replace every text that starts with "TODO", and add the fields. Keep fields optional unless a record is useless without them.`,
      `atagent schema check ${out}`,
      `atagent schema dns ${nsid} --did <the publishing account>`,
      `atagent schema publish ${out} --as <who> --confirm, with the person's yes`,
    ],
  })
  return 0
}

/**
 * Implement `atagent schema check`: validate one or more local Lexicon files
 * against syntax, ref resolution, and style guide rules.
 */
export async function check(files, flags, ctx) {
  if (!files.length) throw new UsageError(USAGE)
  const entries = []
  for (const file of files) entries.push(await readEntry(file))
  const { errors, warnings } = await checkSchemas(entries, resolverFor(ctx.net))
  ctx.print({
    valid: errors.length === 0,
    checked: entries.map((e) => ({ file: e.file, ...(typeof e.doc?.id === 'string' ? { id: e.doc.id } : {}) })),
    errors,
    warnings,
    styleGuide: STYLE_GUIDE,
  })
  return errors.length ? 1 : 0
}

/**
 * Implement `atagent schema diff`: compare a local schema file against the
 * published version (or `--against` file) under Lexicon evolution rules.
 */
export async function diff([file], flags, ctx) {
  if (!file) throw new UsageError(USAGE)
  const after = await readSchema(file)
  let before
  let against
  if (flags.against !== undefined) {
    before = await readSchema(flags.against)
    if (before.id !== after.id) {
      throw new UsageError(`--against takes another version of the same schema. ${flags.against} is ${before.id}, ${file} is ${after.id}: different names never break each other.`)
    }
    against = { file: flags.against }
  } else {
    try {
      const found = await resolveLexicon(after.id, ctx.net)
      before = found.schema
      against = { published: found.uri, cid: found.cid, publisher: found.publisher }
    } catch (err) {
      if (!isNotPublished(err)) throw err
      ctx.print({
        id: after.id,
        published: false,
        compatible: true,
        breaking: [],
        nonBreaking: [],
        note: 'Nothing is published under this name yet, so there is nothing to break. Once it is published, it can only change in ways that break nothing.',
      })
      return 0
    }
  }
  const { breaking, nonBreaking } = diffSchemas(before, after)
  ctx.print({
    id: after.id,
    against,
    compatible: breaking.length === 0,
    breaking,
    nonBreaking,
    ...(breaking.length ? { next: `A breaking change needs a new name, such as ${nextName(after.id)}: publish that as a new schema and leave ${after.id} as it is.` } : {}),
  })
  return breaking.length ? 1 : 0
}

/**
 * Implement `atagent schema dns`: inspect the `_lexicon` TXT record for an NSID
 * and report whether DNS matches the expected publisher DID.
 */
export async function dns([nsid], flags, ctx) {
  if (!nsid) throw new UsageError(USAGE)
  if (!isNsid(nsid)) throw new AtagentError('InvalidNsid', `Not an NSID: ${nsid}`, 'Give a name such as com.example.book.')
  let did
  if (flags.did !== undefined) {
    const given = [flags.did].flat()
    if (given.length > 1) throw new ctx.UsageError('schema dns takes one --did: the account that publishes the schemas.')
    did = isDid(given[0]) ? given[0] : (await ctx.didOf(given[0])).did
  }
  const authority = authorityOf(nsid)
  const group = nsid.split('.').slice(0, -1).join('.')
  const txt = await lexiconTxt(nsid, ctx.net)
  const status = txt.failed
    ? 'lookup-failed'
    : txt.dids.length === 0
      ? 'missing'
      : txt.dids.length > 1
        ? 'several'
        : did && txt.dids[0] !== did
          ? 'points-elsewhere'
          : 'set'
  const labels = authority.split('.')
  const inside = labels.length > 2 ? ` (a provider that asks for the name within ${labels.slice(-2).join('.')} wants _lexicon.${labels.slice(0, -2).join('.')})` : ''
  ctx.print({
    nsid,
    record: { type: 'TXT', name: txt.name, value: did ? `did=${did}` : 'did=<DID of the account that publishes the schemas>' },
    status,
    meaning: STATUS_MEANS[status],
    ...(txt.failed ? { problem: txt.failed } : { found: txt.records }),
    ...(txt.dids?.length === 1 ? { publisher: txt.dids[0] } : {}),
    covers: `Schemas named ${group}.<name>. It is not hierarchical: ${group}.<group>.<name> needs a record of its own.`,
    ...(status === 'set' ? {} : { howTo: `Only someone who controls ${authority} can add it, at its DNS provider${inside}.` }),
    ...(txt.testSetting ? { testSetting: 'ATAGENT_LEXICON_AUTHORITY stands in for DNS: this is not the real network.' } : {}),
  })
  return txt.failed ? 1 : 0
}
