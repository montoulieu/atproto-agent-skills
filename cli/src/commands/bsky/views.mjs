// Moderation-aware compact view formatters for Bluesky posts, profiles, notifications, and threads.

import { moderate, activeLabels } from '../../bluesky.mjs'
import { defined, embedSummary, linksOf, quoteOf } from './format.mjs'

function labelValues(labels, now) {
  return [...new Set(activeLabels(labels, now).map((l) => l.val))]
}

function compactAuthor(author, now) {
  const labels = labelValues(author?.labels, now)
  return defined({ did: author?.did, handle: author?.handle, displayName: author?.displayName || undefined, labels: labels.length ? labels : undefined })
}

function applyModeration(subjects, { now, tally }) {
  tally.total += 1
  const decision = moderate(subjects, now)
  const hidden = decision.hide.length > 0
  if (hidden) tally.hidden += 1
  else if (decision.warn.length) tally.warned += 1
  return { decision, hidden }
}

// A post, compact, with what its labels ask for.
function formatPost(view, extra, opts) {
  const record = view.record ?? {}
  const authorDid = view.author?.did
  const { decision, hidden } = applyModeration(
    [
      { on: 'post', labels: view.labels },
      { on: 'account', labels: (view.author?.labels ?? []).filter((l) => l?.uri === authorDid) },
    ],
    opts,
  )
  if (hidden && !opts.showHidden) return { uri: view.uri, author: { did: authorDid, handle: view.author?.handle }, ...extra, hidden: true, why: decision.hide }
  return defined({
    uri: view.uri,
    cid: view.cid,
    author: compactAuthor(view.author, opts.now),
    ...extra,
    text: record.text,
    links: linksOf(record.facets),
    createdAt: record.createdAt,
    replyTo: record.reply?.parent?.uri,
    quote: quoteOf(view.embed ?? record.embed),
    embed: embedSummary(view.embed ?? record.embed),
    counts: { replies: view.replyCount ?? 0, reposts: view.repostCount ?? 0, likes: view.likeCount ?? 0, quotes: view.quoteCount ?? 0 },
    labels: labelValues(view.labels, opts.now),
    muted: view.author?.viewer?.muted ? true : undefined,
    ...(hidden ? { hidden: true, why: decision.hide } : {}),
    warning: decision.warn.length ? decision.warn : undefined,
  })
}

// An account's labels: on the account itself, and on its profile record.
function formatProfile(profile, opts) {
  const labels = profile?.labels ?? []
  const { decision, hidden } = applyModeration(
    [
      { on: 'account', labels: labels.filter((l) => l?.uri === profile?.did) },
      { on: 'profile', labels: labels.filter((l) => l?.uri !== profile?.did) },
    ],
    opts,
  )
  if (hidden && !opts.showHidden) return { did: profile.did, handle: profile.handle, hidden: true, why: decision.hide }
  const counts = defined({ followers: profile.followersCount, follows: profile.followsCount, posts: profile.postsCount })
  const viewer = defined({
    following: profile.viewer?.following ? true : undefined,
    followedBy: profile.viewer?.followedBy ? true : undefined,
    muted: profile.viewer?.muted || undefined,
    blocking: profile.viewer?.blocking ? true : undefined,
    blockedBy: profile.viewer?.blockedBy || undefined,
  })
  return defined({
    did: profile.did,
    handle: profile.handle,
    displayName: profile.displayName || undefined,
    description: profile.description,
    createdAt: profile.createdAt,
    counts: Object.keys(counts).length ? counts : undefined,
    labels: labelValues(profile.labels, opts.now),
    pinnedPost: profile.pinnedPost?.uri,
    viewer: Object.keys(viewer).length ? viewer : undefined,
    ...(hidden ? { hidden: true, why: decision.hide } : {}),
    warning: decision.warn.length ? decision.warn : undefined,
  })
}

function formatNotification(n, opts) {
  const { decision, hidden } = applyModeration(
    [
      { on: 'post', labels: n.labels },
      { on: 'account', labels: (n.author?.labels ?? []).filter((l) => l?.uri === n.author?.did) },
    ],
    opts,
  )
  const base = { uri: n.uri, reason: n.reason }
  if (hidden && !opts.showHidden) return { ...base, author: { did: n.author?.did, handle: n.author?.handle }, hidden: true, why: decision.hide, isRead: n.isRead, indexedAt: n.indexedAt }
  return defined({
    ...base,
    author: compactAuthor(n.author, opts.now),
    subject: n.reasonSubject,
    text: typeof n.record?.text === 'string' ? n.record.text : undefined,
    isRead: n.isRead,
    indexedAt: n.indexedAt,
    ...(hidden ? { hidden: true, why: decision.hide } : {}),
    warning: decision.warn.length ? decision.warn : undefined,
  })
}

function formatFeedItem(item, opts) {
  const reason = item.reason ?? {}
  const extra = {}
  if (reason.$type === 'app.bsky.feed.defs#reasonRepost' && reason.by) extra.repostedBy = { did: reason.by.did, handle: reason.by.handle }
  if (reason.$type === 'app.bsky.feed.defs#reasonPin') extra.pinned = true
  return formatPost(item.post ?? item, extra, opts)
}

function threadEntry(node, depth, opts) {
  if (node?.post) return formatPost(node.post, { depth }, opts)
  if (node?.blocked) return { uri: node.uri, depth, blocked: true }
  return { uri: node?.uri, depth, notFound: true }
}

// Parents first (root at the top), then the post, then replies depth first.
function flattenThread(node, opts) {
  const out = []
  const above = []
  for (let parent = node.parent, depth = -1; parent; parent = parent.parent, depth -= 1) above.unshift([parent, depth])
  for (const [parent, depth] of above) out.push(threadEntry(parent, depth, opts))
  const walk = (n, depth) => {
    out.push(threadEntry(n, depth, opts))
    for (const reply of n.replies ?? []) walk(reply, depth + 1)
  }
  walk(node, 0)
  return out
}

/**
 * Create moderation-aware compact view formatters bound to a timestamp, visibility setting, and tally.
 * @param {{ now: Date, showHidden: boolean, tally: { total: number, hidden: number, warned: number, kind: string } }} options
 * @returns {{ compactPost: Function, compactProfile: Function, compactNotification: Function, feedItem: Function, flatten: Function }}
 */
export function createViewFormatter({ now, showHidden, tally }) {
  const opts = { now, showHidden, tally }
  return {
    compactPost: (view, extra = {}) => formatPost(view, extra, opts),
    compactProfile: (profile) => formatProfile(profile, opts),
    compactNotification: (n) => formatNotification(n, opts),
    feedItem: (item) => formatFeedItem(item, opts),
    flatten: (node) => flattenThread(node, opts),
  }
}
