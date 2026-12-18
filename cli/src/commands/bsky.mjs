// `atagent bsky` command definition and subcommand dispatcher for reading Bluesky.

import { SEARCH_APPVIEW } from '../bluesky.mjs'
import { UsageError } from '../errors.mjs'
import { FILTERS, TAKES, USAGE, HELP, SUMMARY, OPTIONS, MAX_ARGS, ERRORS } from './bsky/help.mjs'
import { checkFlags, paging, words, who, recordUri } from './bsky/format.mjs'
import { makeReader } from './bsky/handlers.mjs'

/** Command module definition for `atagent bsky`. */
export const command = {
  name: 'bsky',
  group: 'Bluesky',
  summary: SUMMARY,
  help: HELP,
  options: OPTIONS,
  maxArgs: MAX_ARGS,
  errors: ERRORS,
  async run(args, flags, ctx) {
    const [sub, ...rest] = args
    const key = sub === 'search' ? `search ${rest[0]}` : sub
    if (!TAKES[key]) throw new UsageError(USAGE)
    checkFlags(key, flags)
    const reader = makeReader(key, flags, ctx)

    switch (key) {
      case 'timeline':
        return reader.posts('app.bsky.feed.getTimeline', { ...paging(flags) }, { signed: true, what: 'the home timeline' })
      case 'feed': {
        const feed = await recordUri(rest[0], 'app.bsky.feed.generator', 'a feed', ctx)
        return reader.posts('app.bsky.feed.getFeed', { feed, ...paging(flags) })
      }
      case 'posts': {
        const actor = who(rest[0])
        if (flags.filter !== undefined && !FILTERS.includes(flags.filter)) throw new UsageError(`--filter takes one of: ${FILTERS.join(', ')}. Not: ${flags.filter}`)
        return reader.posts('app.bsky.feed.getAuthorFeed', { actor, ...paging(flags), filter: flags.filter })
      }
      case 'thread': {
        const uri = await recordUri(rest[0], 'app.bsky.feed.post', 'a post', ctx)
        return reader.thread(uri)
      }
      case 'notifications':
        if (flags.unread) {
          if (flags.limit !== undefined || flags.cursor !== undefined) throw new UsageError('--unread gives one number, so --limit and --cursor do not apply.')
          const answer = await reader.get('app.bsky.notification.getUnreadCount', {}, { signed: true, what: 'the unread count' })
          return reader.done(flags.raw ? answer : { unread: answer?.count })
        }
        return reader.notifications({ ...paging(flags) })
      case 'search posts': {
        const q = words(rest.slice(1))
        if (flags.sort !== undefined && !['top', 'latest'].includes(flags.sort)) throw new UsageError(`--sort takes top or latest, not: ${flags.sort}`)
        const params = { q, sort: flags.sort, since: flags.since !== undefined ? ctx.parseSince(flags.since).toISOString() : undefined, author: flags.author !== undefined ? who(flags.author) : undefined, ...paging(flags) }
        return reader.posts('app.bsky.feed.searchPosts', params, { host: SEARCH_APPVIEW })
      }
      case 'search people':
        return reader.people('app.bsky.actor.searchActors', { q: words(rest.slice(1)), ...paging(flags) })
      case 'profile':
        return reader.profile(who(rest[0]))
    }
  },
}
