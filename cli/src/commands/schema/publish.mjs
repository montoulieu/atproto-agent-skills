// Authenticated `atagent schema publish` operation: validates the schema,
// checks DNS authority and backwards compatibility, and publishes the
// `com.atproto.lexicon.schema` record through the guarded record writer.

import { resolveLexicon, isNotPublished } from '../../lexicon.mjs'
import { scopeAllows, scopeMissing } from '../../scope.mjs'
import { createRecord, updateRecord } from '../../records.mjs'
import { AtagentError, UsageError } from '../../errors.mjs'
import { localFindings, checkSchemas, diffSchemas, nextName, same } from '../../lexcheck.mjs'
import { SCHEMA_COLLECTION, PUBLISH_SCOPE, SCHEMA_RECORD_LEXICON, USAGE } from './help.mjs'
import { lexiconTxt, resolverFor, readSchema, schemaInvalid, dnsNotSet } from './io.mjs'

/**
 * Implement `atagent schema publish`: verify confirmation, scope, budget,
 * Lexicon validity, `_lexicon` DNS ownership, and evolution compatibility, then
 * create or update the `com.atproto.lexicon.schema` record (or dry-run it).
 */
export async function publish([file], flags, ctx) {
  if (!file) throw new UsageError(USAGE)
  const dryRun = Boolean(flags['dry-run'])
  const doc = await readSchema(file)
  const local = localFindings(doc)
  if (local.errors.length) throw schemaInvalid(file, local.errors, true)
  if (!flags.confirm && !dryRun) {
    throw new AtagentError(
      'ConfirmNeeded',
      `Publishing ${doc.id} is public and lasting: anyone can read the schema, apps may start to rely on it, and from then on it can only change in ways that break nothing.`,
      `${flags.public ? '--public is not enough here: a published schema is also a lasting promise about a name. ' : ''}Tell the person the name and what it defines, get their yes, then pass --confirm. --dry-run shows what would be published.`,
    )
  }

  // Who acts, and whether the sign-in covers it, before any request.
  const session = await ctx.getSession(flags.as)
  for (const action of ['create', 'update']) {
    if (!scopeAllows(session.scope, { collection: SCHEMA_COLLECTION, action })) throw scopeMissing(session, 'publishing schemas', [PUBLISH_SCOPE])
  }
  await ctx.withinBudget(session)

  const checked = await checkSchemas([{ file, doc }], resolverFor(ctx.net))
  if (checked.errors.length) throw schemaInvalid(file, checked.errors, true)

  const txt = await lexiconTxt(doc.id, ctx.net)
  if (txt.failed) {
    throw new AtagentError('LexiconLookupFailed', `Could not look up ${txt.name} just now (${txt.failed}).`, 'Nothing was sent. Try again in a moment: this is not an answer about the record.')
  }
  if (txt.dids.length !== 1 || txt.dids[0] !== session.did) throw dnsNotSet(doc.id, txt, session)

  let current = null
  try {
    current = await resolveLexicon(doc.id, ctx.net)
  } catch (err) {
    if (!isNotPublished(err)) throw err
  }
  let changes = []
  if (current) {
    if (same(current.schema, doc)) {
      ctx.print({ id: doc.id, uri: current.uri, cid: current.cid, as: session.did, unchanged: true, note: 'This exact schema is already published. Nothing was sent.' })
      return 0
    }
    const { breaking, nonBreaking } = diffSchemas(current.schema, doc)
    if (breaking.length) {
      const shown = breaking.slice(0, 3).map((b) => `${b.change} at ${b.path}`).join('; ')
      throw new AtagentError(
        'BreakingChange',
        `${doc.id} is published, and this version would break it: ${shown}${breaking.length > 3 ? `, and ${breaking.length - 3} more` : ''}.`,
        `Nothing was sent. A breaking change needs a new name, such as ${nextName(doc.id)}, published as a new schema. Every change: atagent schema diff ${file}`,
      )
    }
    changes = nonBreaking
  }

  const deps = await ctx.writeDeps(session, [SCHEMA_RECORD_LEXICON])
  const record = { $type: SCHEMA_COLLECTION, ...doc }
  const written = current
    ? await updateRecord({ uri: `at://${session.did}/${SCHEMA_COLLECTION}/${doc.id}`, record, ackPublic: true, dryRun, expectCid: current.cid }, deps)
    : await createRecord({ collection: SCHEMA_COLLECTION, rkey: doc.id, record, ackPublic: true, dryRun }, deps)
  // The schema record's own schema defines only "lexicon"; the rest of a
  // schema is not a misspelt field, so that note does not apply here.
  const { undeclaredFields, fieldNote, unpublishedSchemas, schemaNote, validated, ...result } = written
  const style = checked.warnings.length ? { styleWarnings: checked.warnings.map((w) => `${w.path}: ${w.problem}`) } : {}

  if (dryRun) {
    ctx.print({ ...result, id: doc.id, action: current ? 'update' : 'create', ...(current ? { changes } : {}), ...style, note: 'Nothing was sent. With the person\'s yes, run it again with --confirm in place of --dry-run.' })
    return 0
  }
  ctx.print({
    published: doc.id,
    action: current ? 'update' : 'create',
    ...result,
    ...(current ? { changes } : {}),
    ...style,
    readableBy: 'anyone',
    note: `Anyone can now read this schema (atagent lex ${doc.id}), and apps may start relying on it. From now on ${doc.id} can only change in ways that break nothing; a new shape needs a new name.`,
    ...(result.logId
      ? { undo: `atagent undo ${result.logId} --public --confirm takes this version back${current ? '' : ' (that needs delete permission)'}, with the person's yes: apps may rely on it. Anyone who has read it may keep a copy.` }
      : {}),
  })
  return 0
}
