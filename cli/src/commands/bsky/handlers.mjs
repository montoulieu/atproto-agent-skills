// Bluesky AppView reader: XRPC queries, OAuth scope checks, moderation notes, and subcommand handlers.

import { xrpcUrl, readXrpcResponse } from '../../xrpc.mjs'
import { rpcScopeMissing } from '../../scope.mjs'
import { APPVIEW, PUBLIC_APPVIEW, grantAllowsRpc } from '../../bluesky.mjs'
import { READ_ALL } from './help.mjs'
import { defined, labelersHeader } from './format.mjs'
import { createViewFormatter } from './views.mjs'

/**
 * Create a Bluesky reader for a single invocation with XRPC transport, session auth, and view formatting.
 * @param {string} key Subcommand key (e.g., `'timeline'`, `'search posts'`).
 * @param {Record<string, unknown>} flags Parsed CLI flags.
 * @param {object} ctx Command context.
 * @returns {{ get: Function, done: Function, posts: Function, thread: Function, notifications: Function, people: Function, profile: Function }}
 */
export function makeReader(key, flags, ctx) {
  const labelers = labelersHeader(flags.labelers)
  const showHidden = Boolean(flags['show-hidden'])
  const now = ctx.now()
  const tally = { total: 0, hidden: 0, warned: 0, kind: 'posts' }
  const views = createViewFormatter({ now, showHidden, tally })

  async function get(nsid, params, { signed = false, what, host = PUBLIC_APPVIEW } = {}) {
    const headers = defined({ 'atproto-accept-labelers': labelers })
    if (signed || flags.as !== undefined) {
      const session = await signIn(nsid, what)
      return session.call('query', nsid, { params: defined(params), headers: { 'atproto-proxy': APPVIEW, ...headers } })
    }
    const res = await ctx.net.fetch(xrpcUrl(host, nsid, params), Object.keys(headers).length ? { headers } : undefined)
    return readXrpcResponse(res, { nsid, host })
  }

  async function signIn(nsid, what = key) {
    const session = await ctx.getSession(flags.as).catch((err) => {
      if (err?.code === 'NotSignedIn' && !flags.as) {
        err.hint = `Reading ${what} needs the person's sign-in. Ask them, then: atagent login <their handle> --rpc ${nsid} --aud ${APPVIEW}`
      }
      throw err
    })
    const check = await grantAllowsRpc(session.scope, { nsid, aud: APPVIEW }, ctx.net)
    if (check.unchecked && !check.allowed) {
      ctx.stderr(`note: could not read the permission set ${check.unchecked.join(', ')} to check this sign-in, so the server will decide.\n`)
    } else if (!check.allowed) {
      throw rpcScopeMissing(session, {
        nsid,
        aud: APPVIEW,
        what: `reading ${what} (${nsid} on Bluesky's app server)`,
        also: `If the person would rather allow every Bluesky read at once, ask for the read-only set instead: atagent login ${session.handle ?? session.did} --scope "atproto ${READ_ALL}"`,
      })
    }
    return session
  }

  function done(result) {
    if (tally.hidden) {
      ctx.stderr(`note: ${tally.hidden} of ${tally.total} ${tally.kind} ${tally.hidden === 1 ? 'is' : 'are'} hidden by a !hide label${showHidden ? '; --show-hidden put the content back' : ': no text is shown. --show-hidden shows it, only if the person asks'}.\n`)
    }
    if (tally.warned) {
      ctx.stderr(`note: ${tally.warned} of ${tally.total} ${tally.kind} ${tally.warned === 1 ? 'carries' : 'carry'} a content warning (see "warning"). Tell the person what kind of content it is before showing it.\n`)
    }
    ctx.print(result)
    return 0
  }

  return {
    get,
    done,
    async posts(nsid, params, options) {
      const answer = await get(nsid, params, options)
      if (flags.raw) return done(answer)
      const items = answer.feed ?? answer.posts ?? []
      return done(defined({ posts: items.map(views.feedItem), cursor: answer.cursor, hitsTotal: answer.hitsTotal }))
    },
    async thread(uri) {
      const answer = await get('app.bsky.feed.getPostThread', { uri })
      if (flags.raw) return done(answer)
      return done({ thread: views.flatten(answer.thread ?? {}) })
    },
    async notifications(params) {
      const answer = await get('app.bsky.notification.listNotifications', params, { signed: true, what: 'notifications' })
      if (flags.raw) return done(answer)
      tally.kind = 'notifications'
      return done(defined({ notifications: (answer.notifications ?? []).map(views.compactNotification), cursor: answer.cursor }))
    },
    async people(nsid, params) {
      const answer = await get(nsid, params)
      if (flags.raw) return done(answer)
      tally.kind = 'accounts'
      return done(defined({ people: (answer.actors ?? []).map(views.compactProfile), cursor: answer.cursor }))
    },
    async profile(actor) {
      const answer = await get('app.bsky.actor.getProfile', { actor })
      if (flags.raw) return done(answer)
      tally.kind = 'accounts'
      return done(views.compactProfile(answer))
    },
  }
}
