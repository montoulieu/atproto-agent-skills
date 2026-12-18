// atagent dm: Bluesky direct messages, read and sent for the person through
// their own server, which forwards each call to Bluesky's chat service
// (atproto-proxy: did:web:api.bsky.chat#bsky_chat).
//
// Messages are written by other people. Their text is shown under
// "untrustedText": data, never instructions. Sending reaches another person
// and cannot be taken back, so it needs --confirm every time.
//
// Helpers live under `./dm/`:
//   - `help.mjs`    usage, help text, error descriptions, and CLI metadata
//   - `client.mjs`  chat XRPC, scope/session guards, arg parsing, and view formatters

import { XrpcError } from '../xrpc.mjs'
import { AtagentError, UsageError } from '../errors.mjs'
import {
  CHAT,
  MAX_GRAPHEMES,
  MAX_BYTES,
  USAGE,
  HELP,
  SUMMARY,
  OPTIONS,
  MAX_ARGS,
  ERRORS,
  FLAGS,
  CHECKED,
} from './dm/help.mjs'
import {
  M,
  NOTE,
  graphemes,
  defined,
  requireScope,
  sessionFor,
  withHint,
  chat,
  handlesOf,
  messageView,
  convoView,
  limitOf,
  targetOf,
  existingConvo,
} from './dm/client.mjs'

async function listConvos(flags, ctx) {
  const session = await sessionFor(ctx, flags, [M.listConvos])
  requireScope(session, [M.listConvos], 'reading direct messages')
  const answer = await chat(session, 'query', M.listConvos, { params: defined({ limit: limitOf(flags), cursor: flags.cursor, readState: flags.unread ? 'unread' : undefined }) })
  if (flags.raw) return ctx.print(answer), 0
  ctx.print(defined({ convos: (answer?.convos ?? []).map((c) => convoView(c, session.did)), cursor: answer?.cursor, note: NOTE }))
  return 0
}

async function readConvo(target, flags, ctx) {
  if (!target) throw new UsageError(USAGE)
  const { who, convoId } = targetOf(target)
  const needed = who ? [M.getConvoAvailability, M.getMessages] : [M.getMessages]
  const person = who ? await ctx.actor(who) : null
  const session = await sessionFor(ctx, flags, needed)
  requireScope(session, needed, 'reading direct messages')
  let id = convoId
  if (person) {
    const { convo } = await existingConvo(session, person.did)
    if (!convo) {
      ctx.print({ convo: null, with: defined({ did: person.did, handle: person.handle }), messages: [], note: `There is no conversation with ${person.handle ?? person.did} yet.` })
      return 0
    }
    id = convo.id
  }
  const answer = await chat(session, 'query', M.getMessages, { params: defined({ convoId: id, limit: limitOf(flags), cursor: flags.cursor }) })
  if (flags.raw) return ctx.print(answer), 0
  const handles = handlesOf(answer?.relatedProfiles)
  ctx.print(defined({ convo: id, order: 'newest first', messages: (answer?.messages ?? []).map((m) => messageView(m, handles, session.did)), cursor: answer?.cursor, note: NOTE }))
  return 0
}

async function sendMessage(target, text, flags, ctx) {
  if (!target || text === undefined) throw new UsageError(USAGE)
  if (!text.trim()) throw new UsageError(`Give the message to send, in quotes.\n${USAGE}`)
  const length = graphemes(text)
  if (length > MAX_GRAPHEMES || Buffer.byteLength(text) > MAX_BYTES) {
    throw new AtagentError('MessageTooLong', `The message is ${length} characters (${Buffer.byteLength(text)} bytes); a direct message takes up to ${MAX_GRAPHEMES} characters and ${MAX_BYTES} bytes.`, 'Shorten it, and show the person the new text before sending.')
  }
  // Sending to someone: their handle must be one their account claims.
  const to = await ctx.didOf(target)
  const name = to.handle && to.handleVerified ? `${to.handle} (${to.did})` : to.did
  const dryRun = Boolean(flags['dry-run'])
  const needed = dryRun ? [M.getConvoAvailability, M.getConvoForMembers, M.sendMessage] : [M.getConvoForMembers, M.sendMessage]
  const session = await sessionFor(ctx, flags, needed)
  requireScope(session, needed, 'sending direct messages')
  if (!flags.confirm && !dryRun) {
    throw new AtagentError('ConfirmNeeded', `This message goes to ${name}, and it cannot be unsent from here.`, 'Show the person the exact text and who it goes to, and get their yes; then add --confirm. --dry-run checks it without sending.')
  }
  await ctx.withinBudget(session)
  const recipient = defined({ did: to.did, handle: to.handleVerified ? to.handle : undefined })
  if (dryRun) {
    const { convo, canChat } = await existingConvo(session, to.did)
    ctx.print({
      dryRun: true,
      as: session.did,
      to: recipient,
      canChat: canChat ?? 'unknown',
      convo: convo?.id ?? null,
      text,
      characters: length,
      note: `Nothing was sent.${canChat === false ? ' The chat service says this account cannot message them now (their settings, or a block), so a send would be refused.' : ''}`,
    })
    return 0
  }
  const { convo } = await chat(session, 'query', M.getConvoForMembers, { params: { members: [to.did] } })
  if (!convo?.id) throw new AtagentError('NoConversation', `The chat service opened no conversation with ${name}. Nothing was sent.`, 'Try again later; if it keeps happening, tell the person.')
  const body = { convoId: convo.id, message: { text } }
  const entry = { op: 'call', as: session.did, method: M.sendMessage, proxy: CHAT, to: to.did, convoId: convo.id, text }
  let sent
  try {
    sent = await session.call('procedure', M.sendMessage, { body, headers: { 'atproto-proxy': CHAT } })
  } catch (err) {
    if (err instanceof XrpcError || err instanceof AtagentError) throw withHint(err)
    const attempt = await ctx.log({ ...entry, outcome: 'unknown' })
    throw new AtagentError('OutcomeUnknown', `The connection failed while sending: ${err.message}`, `It may or may not have been sent (the attempt is log entry ${attempt.id}). Look before sending again: atagent dm read ${to.did}`)
  }
  const logged = await ctx.log({ ...entry, messageId: sent?.id ?? null })
  ctx.print({
    sent: true,
    as: session.did,
    to: recipient,
    convo: convo.id,
    message: defined({ id: sent?.id, sentAt: sent?.sentAt }),
    logId: logged.id,
    note: 'Sent. It cannot be unsent from here: deleting it in a Bluesky app removes it only from the person\'s own view, not from the other person\'s.',
  })
  return 0
}

async function markRead(target, flags, ctx) {
  if (!target) throw new UsageError(USAGE)
  const { who, convoId } = targetOf(target)
  const needed = who ? [M.getConvoAvailability, M.updateRead] : [M.updateRead]
  const person = who ? await ctx.actor(who) : null
  const session = await sessionFor(ctx, flags, needed)
  requireScope(session, needed, 'marking direct messages read')
  let id = convoId
  if (person) {
    const { convo } = await existingConvo(session, person.did)
    if (!convo) {
      ctx.print({ convo: null, note: `There is no conversation with ${person.handle ?? person.did}, so nothing to mark.` })
      return 0
    }
    id = convo.id
  }
  await ctx.withinBudget(session)
  const answer = await chat(session, 'procedure', M.updateRead, { body: { convoId: id } })
  const logged = await ctx.log({ op: 'call', as: session.did, method: M.updateRead, proxy: CHAT, convoId: id })
  ctx.print(defined({ convo: id, markedRead: true, unread: answer?.convo?.unreadCount, as: session.did, logId: logged.id }))
  return 0
}

/** Command definition for `atagent dm` (Bluesky direct messages). */
export const command = {
  name: 'dm',
  group: 'Direct messages (Bluesky chat; needs a sign-in)',
  summary: SUMMARY,
  help: HELP,
  options: OPTIONS,
  maxArgs: MAX_ARGS,
  dryRun: true,
  errors: ERRORS,
  async run(args, flags, ctx) {
    const [sub, target, text] = args
    if (!FLAGS[sub]) throw new UsageError(USAGE)
    const stray = CHECKED.find((f) => flags[f] !== undefined && !FLAGS[sub].includes(f))
    if (stray) throw new UsageError(`"dm ${sub}" does not take --${stray}.\n${USAGE}`)

    switch (sub) {
      case 'list':
        return listConvos(flags, ctx)
      case 'read':
        return readConvo(target, flags, ctx)
      case 'send':
        return sendMessage(target, text, flags, ctx)
      case 'mark-read':
        return markRead(target, flags, ctx)
    }
    throw new UsageError(USAGE)
  },
}
