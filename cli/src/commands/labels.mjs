// atagent labels: which labels moderation services have put on a record or
// an account, asked of each service directly.

import { xrpcQuery } from '../xrpc.mjs'
import { describeIdentity } from '../identity.mjs'
import { isDid } from '../syntax.mjs'
import { UsageError } from '../errors.mjs'
import { BSKY_MODERATION, parseAddress, requireLabeler, activeLabels } from '../bluesky.mjs'
import { verifyLabelSignature } from '../verify.mjs'

const PAGE = 250
const MAX_PAGES = 4
const MAX_LABELERS = 20

const USAGE = 'Usage: atagent labels <at-uri|handle|did|bsky.app address> [--labeler DID ...]'

const HELP = `atagent labels <at-uri|handle|did|bsky.app address> [--labeler DID ...]

The labels in force on one record or one account, asked of each moderation
service (labeler) directly. No sign-in.

  <at-uri>          a record: at://<who>/<collection>/<key>, or its bsky.app
                    address (a post, a feed, a list)
  <handle|did>      an account: labels on the account itself ("on":
                    "account") and on its profile record ("on": "profile")
  --labeler DID     ask this service instead of Bluesky's own moderation
                    service (${BSKY_MODERATION}).
                    Repeat for more, up to ${MAX_LABELERS}. Each is found through the
                    #atproto_labeler entry of its DID document.

Prints { subject, labels: [{ val, src, cts, exp }], labelers }.
  val          the label. src is the service that set it, cts when, exp
               when it runs out (if it does).
  labelers     the services that answered.
  notChecked   services that could not be asked, and why. Not asked is not
               the same as no labels: say so.
  incomplete   more labels than this reads (${PAGE * MAX_PAGES} a service).
Labels that were taken back (negated) or have run out are left out.

What the global values mean (every service uses them the same way):
  !hide        hide it from everyone; the person cannot click through
  !warn        show a warning first; the person can click through
  !no-unauthenticated  the account asks to be shown to signed-in people
               only
  porn, sexual, graphic-media, nudity
               adult or graphic content. By default Bluesky's app hides
               porn, warns before sexual and graphic-media, and shows
               nudity; "atagent bsky" warns for all four
  bot          the account says it is automated
Any other value means what its service says. Its declaration
(atagent get at://<service DID>/app.bsky.labeler.service/self) has
policies.labelValueDefinitions with a name and a description for each.

A label is a statement by its service, not a fact. Signed labels are checked
against the labeler's #atproto_label key (verified: true); invalid signatures
are dropped and counted in "unverified". Unsigned labels show what was sent.

Errors
  NotALabeler  the account names no labeling service (#atproto_labeler)
               in its DID document. Check the DID.`

/** Command definition exported to `src/commands.mjs` for `atagent labels`. */
export const command = {
  name: 'labels',
  group: 'Bluesky',
  summary: { usage: 'atagent labels <at-uri|handle|did>', text: 'the moderation labels on a record or an account' },
  help: HELP,
  options: { labeler: { type: 'string', multiple: true } },
  maxArgs: 1,
  errors: {
    NotALabeler: 'the account named as a moderation service (--labeler, --to) runs none: its DID document has no #atproto_labeler. Check the DID.',
  },
  async run(args, flags, ctx) {
    if (!args[0]) throw new UsageError(USAGE)
    const address = parseAddress(args[0])
    const labelers = [...new Set(flags.labeler ?? [BSKY_MODERATION])]
    const bad = labelers.find((did) => !isDid(did))
    if (bad !== undefined) throw new UsageError(`--labeler takes a moderation service's DID, not: ${bad}`)
    if (labelers.length > MAX_LABELERS) throw new UsageError(`--labeler takes up to ${MAX_LABELERS} services.`)

    let did = address.who
    if (!isDid(did)) {
      const found = await describeIdentity(did, ctx.net)
      ctx.noteUnconfirmed(address.who, found)
      did = found.did
    }
    const subject = address.collection ? `at://${did}/${address.collection}/${address.rkey}` : did
    const profile = `at://${did}/app.bsky.actor.profile/self`
    const uris = address.collection ? [subject] : [did, profile]

    const labels = []
    const answered = []
    const notChecked = []
    let incomplete = false
    let unverified = 0
    let firstError
    for (const labeler of labelers) {
      try {
        const found = await askLabeler(labeler, uris, ctx)
        labels.push(...found.labels)
        incomplete ||= found.incomplete
        unverified += found.unverified
        answered.push(labeler)
      } catch (err) {
        firstError ??= err
        notChecked.push({ labeler, why: err.message })
      }
    }
    if (!answered.length) throw firstError

    const shown = activeLabels(labels, ctx.now()).map((label) => {
      const out = { val: label.val, src: label.src, cts: label.cts }
      if (label.exp) out.exp = label.exp
      if (label._verified) out.verified = true
      if (!address.collection) out.on = label.uri === did ? 'account' : 'profile'
      return out
    })
    if (notChecked.length) ctx.stderr(`note: ${notChecked.length} of ${labelers.length} services were not checked (see "notChecked"). Their labels are not known, not absent.\n`)
    if (unverified) ctx.stderr(`note: ${unverified} label(s) failed signature verification and were dropped.\n`)
    if (incomplete) ctx.stderr(`note: a service had more labels than the ${PAGE * MAX_PAGES} read; there are more.\n`)
    const result = { subject, labels: shown, labelers: answered }
    if (notChecked.length) result.notChecked = notChecked
    if (unverified) result.unverified = unverified
    if (incomplete) result.incomplete = true
    ctx.print(result)
    return 0
  },
}

// One service's labels on these exact addresses. Only labels it signs as its
// own (src) and on the addresses asked about are kept. Signed labels are
// verified against the labeler's #atproto_label key; invalid signatures are dropped.
async function askLabeler(labeler, uris, ctx) {
  const { endpoint, signingKey } = await requireLabeler(labeler, ctx.net)
  const labels = []
  let unverified = 0
  let cursor
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const answer = await xrpcQuery(endpoint, 'com.atproto.label.queryLabels', { uriPatterns: uris, sources: [labeler], limit: PAGE, cursor }, ctx.net)
    const got = Array.isArray(answer?.labels) ? answer.labels : []
    for (const label of got) {
      if (label?.src !== labeler || !uris.includes(label?.uri)) continue
      const check = await verifyLabelSignature(label, signingKey)
      if (check === 'invalid') {
        unverified += 1
        continue
      }
      labels.push(check === 'valid' ? { ...label, _verified: true } : label)
    }
    cursor = answer?.cursor
    if (got.length < PAGE || !cursor) return { labels, incomplete: false, unverified }
  }
  return { labels, incomplete: true, unverified }
}
