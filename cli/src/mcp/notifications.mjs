// Optional account-scoped push bridge. The source owns admission and reads;
// MCP carries only an invalidation hint, never records or Space addresses.

import { pathToFileURL } from 'node:url'
import { isAbsolute } from 'node:path'
import { CAPABILITIES, INVALID_PARAMS, METHOD_NOT_FOUND } from './meta.mjs'

const URI = 'atagent://notifications'
const RESOURCE = { uri: URI, name: 'Account notifications', mimeType: 'application/json' }
const SUBSCRIPTION_ID = 'io.modelcontextprotocol/subscriptionId'
const MAX_SEEN = 4096
const invalid = message => ({ error: { code: INVALID_PARAMS, message } })
const missing = method => ({ error: { code: METHOD_NOT_FOUND, message: `Method not found: ${method}` } })

/** Load an explicitly configured, operator-trusted push adapter for stdio. */
export async function loadNotificationSource(env) {
  const path = env.ATAGENT_MCP_NOTIFICATION_SOURCE
  if (!path) return undefined
  if (!isAbsolute(path)) throw new Error('ATAGENT_MCP_NOTIFICATION_SOURCE must be an absolute module path')
  const { default: source } = await import(pathToFileURL(path).href)
  if (!source) throw new Error('Notification adapter must export a default source')
  return source
}

/**
 * Create connection-scoped resource notifications. A source provides
 * subscribe({signal, onChange}), authorize(event), and read(). It is trusted
 * local code bound to one account. subscribe registers immediately and stops
 * on abort; authorize checks current access and relevance before each hint.
 */
export function createNotifications(source, send) {
  if (source && ['subscribe', 'authorize', 'read'].some(key => typeof source[key] !== 'function')) {
    throw new Error('Notification adapter must provide subscribe, authorize and read')
  }
  const capabilities = source ? { ...CAPABILITIES, resources: { subscribe: true } } : CAPABILITIES
  let active

  function stop() {
    const sub = active
    active = undefined
    if (!sub) return
    sub.controller.abort()
    sub.resolve?.({})
  }

  function start(id) {
    const controller = new AbortController()
    const seen = new Set()
    const pending = new Set()
    let resolve
    const done = id === undefined ? undefined : new Promise(r => { resolve = r })
    const sub = { id, controller, resolve }
    active = sub
    async function onChange(event) {
      if (active !== sub || typeof event?.id !== 'string' || !event.id || seen.has(event.id) || pending.has(event.id)) return
      if (pending.size >= MAX_SEEN) return
      const key = event.id
      pending.add(key)
      try {
        if (await source.authorize(event) !== true || active !== sub) return
        seen.add(key)
        if (seen.size > MAX_SEEN) seen.delete(seen.values().next().value)
        const params = { uri: URI, ...(id === undefined ? {} : { _meta: { [SUBSCRIPTION_ID]: id } }) }
        send({ jsonrpc: '2.0', method: 'notifications/resources/updated', params })
      } catch {
        // Fail closed on unavailable access checks. No private details in logs.
      } finally {
        pending.delete(key)
      }
    }
    try {
      source.subscribe({ signal: controller.signal, onChange })
    } catch {
      stop()
      return invalid('Notification source unavailable')
    }
    if (id === undefined) return {}
    send({ jsonrpc: '2.0', method: 'notifications/subscriptions/acknowledged', params: {
      notifications: { resourceSubscriptions: [URI] }, _meta: { [SUBSCRIPTION_ID]: id },
    } })
    return done
  }

  async function respond(method, params, modern, id, finish) {
    if (!source) return missing(method)
    switch (method) {
      case 'resources/list':
        return finish({ resources: [RESOURCE] })
      case 'resources/read':
        if (params.uri !== URI) return invalid('Unknown resource')
        try {
          return finish({ contents: [{ uri: URI, mimeType: RESOURCE.mimeType, text: JSON.stringify(await source.read()) }] })
        } catch {
          return invalid('Notification resource unavailable')
        }
      case 'resources/subscribe':
      case 'resources/unsubscribe':
        if (modern) return missing(method)
        if (params.uri !== URI) return invalid('Unknown resource')
        if (active?.id !== undefined) return invalid('A subscription is already active')
        if (method === 'resources/unsubscribe') stop()
        else if (!active) {
          const result = start()
          if (result.error) return result
        }
        return finish({})
      case 'subscriptions/listen': {
        if (!modern) return missing(method)
        if (!Array.isArray(params.notifications?.resourceSubscriptions) || !params.notifications.resourceSubscriptions.includes(URI)) {
          return invalid('Request the notification resource')
        }
        if (active) return invalid('A subscription is already active')
        const result = await start(id)
        return result.error ? result : finish({ _meta: { [SUBSCRIPTION_ID]: id } })
      }
      default:
        return missing(method)
    }
  }

  return { capabilities, respond, stop, cancel: id => { if (active?.id === id) stop() } }
}
