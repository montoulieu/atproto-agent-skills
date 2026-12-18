// atagent report: send a moderation report about a record or an account to a
// moderation service, as the person, through their own server.

import { getRecord, isRecordNotFound, XrpcError } from '../xrpc.mjs'
import { isDid } from '../syntax.mjs'
import { rpcScopeMissing } from '../scope.mjs'
import { AtagentError, UsageError } from '../errors.mjs'
import { BSKY_MODERATION, parseAddress, requireLabeler, grantAllowsRpc } from '../bluesky.mjs'

const METHOD = 'com.atproto.moderation.createReport'
const MAX_TEXT = 2000
// Each reason as atproto names it, then the newer name a service may declare
// instead (the lexicon gives these as the preferred replacements).
const REASONS = {
  spam: ['com.atproto.moderation.defs#reasonSpam', 'tools.ozone.report.defs#reasonMisleadingSpam'],
  violation: ['com.atproto.moderation.defs#reasonViolation', 'tools.ozone.report.defs#reasonRuleOther'],
  misleading: ['com.atproto.moderation.defs#reasonMisleading', 'tools.ozone.report.defs#reasonMisleadingOther'],
  sexual: ['com.atproto.moderation.defs#reasonSexual', 'tools.ozone.report.defs#reasonSexualUnlabeled'],
  rude: ['com.atproto.moderation.defs#reasonRude', 'tools.ozone.report.defs#reasonHarassmentOther'],
  other: ['com.atproto.moderation.defs#reasonOther', 'tools.ozone.report.defs#reasonOther'],
}
const REASON_NAMES = Object.keys(REASONS).join('|')

const USAGE = `Usage: atagent report <at-uri|handle|did|bsky.app address> --reason ${REASON_NAMES}
         [--text "..."] [--to <service DID>] --confirm`

const HELP = `atagent report <at-uri|handle|did|bsky.app address>
               --reason ${REASON_NAMES}
               [--text "..."] [--to DID] [--as WHO] --confirm [--dry-run]

Report a record (a post, a profile, a list) or an account to a moderation
service, as the signed-in person. Only when the person asks for it, with
their yes on the exact reason and words: the people who run the service
read it, and it cannot be withdrawn from here.

  --reason R     spam          unwanted promotion, replies or mentions
                 violation     breaks the rules, the law or the terms
                 misleading    misleading identity, affiliation or content
                 sexual        unwanted or unlabelled sexual content
                 rude          rude, harassing or unwelcoming behaviour
                 other         anything else: say what in --text
  --text "..."   the person's own words for the moderators (up to ${MAX_TEXT}
                 characters)
  --to DID       the moderation service. Default: Bluesky's own,
                 ${BSKY_MODERATION} (moderation.bsky.app).
  --confirm      required: the report goes to other people
  --dry-run      check everything and print the request; send nothing
  --as WHO       which signed-in account reports, when there are several

A record is reported at its current version: the tool reads it first. A
handle must be claimed by its account (HandleUnverified otherwise). The
service's declaration says what it takes; a service that names the newer
reason codes (tools.ozone.report.defs) gets the matching one, and a report
it does not take is refused before anything is sent (ReportNotAccepted).

The report goes through the person's own server, which passes it on with
atproto-proxy: <service DID>#atproto_labeler. The sign-in must allow it:
  atagent login <who> --rpc ${METHOD} \\
    --aud ${BSKY_MODERATION}#atproto_labeler
It counts against the write budget and is logged (atagent log); undo
does not apply.

Prints { sent, id, to, reasonType, subject, as, logId }.

Blocking or muting someone is not a report, and not something this tool
does: the person does it in their app.

Errors
  ConfirmNeeded      --confirm is missing. The message has what would be
                     sent: read it to the person and get their yes.
  ReportNotAccepted  the service does not take this reason, this kind of
                     subject or this record type. Nothing was sent.
  NotALabeler        --to names an account that runs no moderation
                     service. Check the DID.
  ScopeMissing       the sign-in does not allow reporting to that service.
                     The hint has the login to ask the person for.
  HandleUnverified   the handle points at an account that does not claim
                     it. Ask the person which account they mean.
  OutcomeUnknown     the connection failed while sending: it may have
                     arrived. Do not send it again without the person.`

/** Command definition exported to `src/commands.mjs` for `atagent report`. */
export const command = {
  name: 'report',
  group: 'Bluesky',
  summary: { usage: 'atagent report <what> --reason R --confirm', text: 'report a record or an account to a moderation service, as the person' },
  help: HELP,
  options: { reason: { type: 'string' }, text: { type: 'string' }, to: { type: 'string' } },
  maxArgs: 1,
  dryRun: true,
  errors: {
    ConfirmNeeded: '"atagent report" sends a report that other people read and that cannot be withdrawn here. Read the reason and text to the person; with their yes, pass --confirm.',
    ReportNotAccepted: 'the moderation service does not take reports of this reason, about this kind of subject, or about this record type. Nothing was sent.',
    OutcomeUnknown: 'a report was sent but no answer came back: it may have arrived. Do not send it again without the person.',
  },
  async run(args, flags, ctx) {
    if (!args[0]) throw new UsageError(USAGE)
    if (flags.reason === undefined) throw new UsageError(`${USAGE}\nSay why, with --reason.`)
    const reasons = REASONS[flags.reason]
    if (!reasons) throw new UsageError(`--reason takes one of ${REASON_NAMES.replaceAll('|', ', ')}. Not: ${flags.reason}`)
    if (flags.text !== undefined) {
      const length = [...new Intl.Segmenter().segment(flags.text)].length
      if (!flags.text.trim()) throw new UsageError('--text is empty. Leave it out, or give the person\'s words.')
      if (length > MAX_TEXT) throw new UsageError(`--text is ${length} characters; a report takes up to ${MAX_TEXT}.`)
    }
    const to = flags.to ?? BSKY_MODERATION
    if (!isDid(to)) throw new UsageError(`--to takes the DID of a moderation service, not: ${to}`)
    const address = parseAddress(args[0])

    // The service, and what it says it takes.
    const labeler = await requireLabeler(to, ctx.net)
    const declaration = await readDeclaration(labeler, ctx)

    // The subject, as it is now.
    const who = await ctx.didOf(address.who)
    let subject
    let shown
    if (address.collection) {
      const pds = who.pds ?? (await ctx.actor(who.did)).pds
      const uri = `at://${who.did}/${address.collection}/${address.rkey}`
      const record = await getRecord({ pds, repo: who.did, collection: address.collection, rkey: address.rkey }, ctx.net)
      subject = { $type: 'com.atproto.repo.strongRef', uri, cid: record.cid }
      shown = uri
    } else {
      subject = { $type: 'com.atproto.admin.defs#repoRef', did: who.did }
      shown = who.did
    }
    const reasonType = acceptedReason(declaration, reasons, address.collection, to, flags.reason)
    const body = { reasonType, subject, ...(flags.text !== undefined ? { reason: flags.text } : {}) }
    const proxy = `${to}#atproto_labeler`

    const session = await ctx.getSession(flags.as).catch((err) => {
      if (err?.code === 'NotSignedIn' && !flags.as) err.hint = `A report is sent as the person. Ask them, then: atagent login <their handle> --rpc ${METHOD} --aud ${proxy}`
      throw err
    })
    const check = await grantAllowsRpc(session.scope, { nsid: METHOD, aud: proxy }, ctx.net)
    if (check.unchecked && !check.allowed) {
      ctx.stderr(`note: could not read the permission set ${check.unchecked.join(', ')} to check this sign-in, so the server will decide.\n`)
    } else if (!check.allowed) {
      throw rpcScopeMissing(session, { nsid: METHOD, aud: proxy, what: `sending reports to ${to}` })
    }

    if (flags['dry-run']) {
      ctx.print({ dryRun: true, as: session.did, to, method: METHOD, proxy, body })
      return 0
    }
    if (!flags.confirm) {
      const words = flags.text !== undefined ? `, with the words "${flags.text}"` : ', with no words of the person\'s own'
      throw new AtagentError(
        'ConfirmNeeded',
        `This would report ${shown} to ${to} as ${session.handle ?? session.did}, for "${flags.reason}"${words}.`,
        'A report is read by the people who run that service and cannot be withdrawn from here. Read it to the person; only with their yes on this reason and these words, run it again with --confirm.',
      )
    }
    await ctx.withinBudget(session)

    const entry = { op: 'call', as: session.did, uri: shown, subject: shown, method: METHOD, proxy, reasonType, ...(flags.text !== undefined ? { text: flags.text } : {}) }
    let answer
    try {
      answer = await session.call('procedure', METHOD, { body, headers: { 'atproto-proxy': proxy } })
    } catch (err) {
      if (err instanceof XrpcError || err instanceof AtagentError) throw err
      const attempt = await ctx.log({ ...entry, outcome: 'unknown' })
      throw new AtagentError(
        'OutcomeUnknown',
        `The connection failed while sending the report: ${err.message}`,
        `It may or may not have arrived (log entry ${attempt.id}). Do not send it again without asking the person: a second copy reaches the moderators too.`,
      )
    }
    const logged = await ctx.log(entry)
    ctx.print({ sent: true, id: answer?.id, to, reasonType, subject: shown, as: session.did, logId: logged.id, note: 'The report cannot be withdrawn from here. The person can follow it up in their app.' })
    return 0
  },
}

// The service's declaration (app.bsky.labeler.service/self), or null when it
// publishes none, which means it takes any report.
async function readDeclaration(labeler, ctx) {
  if (!labeler.pds) return null
  try {
    const { value } = await getRecord({ pds: labeler.pds, repo: labeler.did, collection: 'app.bsky.labeler.service', rkey: 'self' }, ctx.net)
    return value ?? null
  } catch (err) {
    if (!isRecordNotFound(err)) throw err
    ctx.stderr(`note: ${labeler.did} publishes no declaration, so nothing says what reports it takes.\n`)
    return null
  }
}

// The reason code to send, or a refusal when the service says it does not
// take this kind of report. A list it leaves out means any.
function acceptedReason(declaration, [classic, newer], collection, to, name) {
  const refuse = (what) => new AtagentError('ReportNotAccepted', `${to} does not take reports ${what}.`, `Nothing was sent. Its declaration says what it takes: atagent get at://${to}/app.bsky.labeler.service/self. Tell the person; another service may take it (--to).`)
  const kinds = declaration?.subjectTypes
  const kind = collection ? 'record' : 'account'
  if (Array.isArray(kinds) && !kinds.includes(kind)) throw refuse(`about ${kind === 'record' ? 'records' : 'accounts'}`)
  const collections = declaration?.subjectCollections
  if (collection && Array.isArray(collections) && !collections.includes(collection)) throw refuse(`about ${collection} records`)
  const reasons = declaration?.reasonTypes
  if (!Array.isArray(reasons)) return classic
  if (reasons.includes(classic)) return classic
  if (reasons.includes(newer)) return newer
  throw refuse(`for "${name}"`)
}
