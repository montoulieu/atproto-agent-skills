// OAuth scopes for public-repository writes, scope merging, and grant diff notes.
//
// Grammar (atproto permission spec):
//   repo:<collection>?action=create&action=update
//   repo?collection=a&collection=b&action=create
// Omitting `action` grants all three repository write actions.

/** All supported public-repository write actions in canonical order. */
export const ALL_ACTIONS = ['create', 'update', 'delete']

/**
 * Builds the narrowest OAuth scope string covering the requested repository writes.
 *
 * @param {{ write?: Array<{ collection: string, actions?: string[] }> }} [options]
 * @returns {string}
 */
export function scopeFor({ write = [] } = {}) {
  const parts = ['atproto']
  for (const { collection, actions = ALL_ACTIONS } of write) {
    const wanted = ALL_ACTIONS.filter((a) => actions.includes(a))
    const query = wanted.length === ALL_ACTIONS.length ? '' : '?' + wanted.map((a) => `action=${a}`).join('&')
    parts.push(`repo:${collection}${query}`)
  }
  return parts.join(' ')
}

/**
 * Parses a single `repo` scope token into its collections and permitted actions.
 *
 * @param {string} scope
 * @returns {{ collections: string[], actions: string[] } | null}
 */
export function parseRepoScope(scope) {
  const match = /^repo(?::([^?]*))?(?:\?(.*))?$/.exec(scope)
  if (!match) return null
  const params = new URLSearchParams(match[2] ?? '')
  const collections = match[1] !== undefined ? [match[1]] : params.getAll('collection')
  const actions = params.getAll('action')
  return { collections, actions: actions.length ? actions : ALL_ACTIONS }
}

/**
 * Returns whether a granted OAuth scope string permits `action` on `collection`.
 *
 * @param {string | null | undefined} granted
 * @param {{ collection: string, action: string }} target
 * @returns {boolean}
 */
export function scopeAllows(granted, { collection, action }) {
  for (const scope of String(granted ?? '').split(/\s+/)) {
    if (scope === 'transition:generic') return true
    const repo = parseRepoScope(scope)
    if (!repo) continue
    const collectionOk = repo.collections.includes('*') || repo.collections.includes(collection)
    if (collectionOk && repo.actions.includes(action)) return true
  }
  return false
}

/**
 * Merges already-granted permissions with newly requested ones without repeats.
 * Used when signing in again, because a new sign-in replaces the prior grant.
 *
 * @param {string | null | undefined} granted
 * @param {string | null | undefined} requested
 * @returns {string}
 */
export function mergeScopes(granted, requested) {
  const parts = [...(granted ?? '').split(/\s+/), ...(requested ?? '').split(/\s+/)].filter((p) => p && p !== 'atproto')
  return ['atproto', ...new Set(parts)].join(' ')
}

/**
 * Returns a notice when the server normalized or narrowed the granted scope
 * relative to `requested`, or `null` if they match (modulo whitespace) or one
 * is absent.
 *
 * @param {string | null | undefined} granted
 * @param {string | null | undefined} requested
 * @returns {string | null}
 */
export function scopeDiffNote(granted, requested) {
  const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ')
  if (!requested || !granted || norm(granted) === norm(requested)) return null
  return 'The server normalized or narrowed the granted scope compared to requestedScope.'
}
