// CLI dispatcher for `atagent db <subcommand>` operations.

import { AtagentError } from '../errors.mjs'
import { appDbPath, openDb, createAppDb, listAppDbs, dropAppDb } from './open.mjs'
import { syncCollection, syncAll } from './sync.mjs'
import { queryAppDb, execAppDb, cacheSet, cacheGet, cacheDel } from './query.mjs'

const jsonOrText = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/**
 * Dispatches `atagent db <subcommand>` CLI invocations (`create`, `list`, `path`,
 * `sync`, `query`, `exec`, `cache`, `drop`).
 *
 * @param {string[]} args Positional arguments after `db`.
 * @param {Record<string, any>} flags Parsed CLI flags (`max`, `ttl`, `confirm`).
 * @param {{ env?: Record<string, string>, net: object, actor: Function, parseDuration: Function, UsageError: Function }} runtime CLI runtime helpers.
 * @returns {Promise<any>} Result payload for stdout formatting.
 */
export async function command(args, flags, { env, net, actor, parseDuration, UsageError }) {
  const ctx = { env, net }
  if (flags.max !== undefined) {
    const max = Number(flags.max)
    if (!Number.isInteger(max) || max < 1) throw new UsageError('--max takes a whole number of records.')
    ctx.maxRecords = max
  }
  const [sub, app, ...rest] = args
  const usage = (text) => new UsageError(`Usage: atagent db ${text}`)

  switch (sub) {
    case 'create':
      if (!app) throw usage('create <app>')
      return createAppDb(app, ctx)
    case 'list':
      return listAppDbs(ctx)
    case 'path': {
      if (!app) throw usage('path <app>')
      await openDb(app, ctx, { readOnly: true }).then((db) => db.close())
      return appDbPath(app, ctx)
    }
    case 'sync': {
      if (!app) throw usage('sync <app> [<handle|did> <collection>]')
      if (rest.length === 0) return syncAll(app, ctx)
      if (rest.length !== 2) throw usage('sync <app> <handle|did> <collection>')
      const who = await actor(rest[0])
      return syncCollection(app, { did: who.did, handle: who.handleVerified ? who.handle : null, pds: who.pds, collection: rest[1] }, ctx)
    }
    case 'query': {
      if (!app || !rest[0]) throw usage('query <app> "<select ...>" [parameter ...]')
      return queryAppDb(app, rest[0], rest.slice(1).map(jsonOrText), ctx)
    }
    case 'exec': {
      if (!app || !rest[0]) throw usage('exec <app> "<sql>"')
      return execAppDb(app, rest[0], ctx)
    }
    case 'cache': {
      const [action, key, value] = rest
      if (!app || !key) throw usage('cache <app> get|set|del <key> [value] [--ttl 1h]')
      if (action === 'get') return { key, value: (await cacheGet(app, key, ctx)) ?? null }
      if (action === 'del') return cacheDel(app, key, ctx)
      if (action === 'set') {
        if (value === undefined) throw usage('cache <app> set <key> <value> [--ttl 1h]')
        let ttlMs
        if (flags.ttl) {
          ttlMs = parseDuration(flags.ttl)
          if (ttlMs === null) throw new UsageError(`--ttl takes a span like 30m, 12h or 7d: ${flags.ttl}`)
        }
        return cacheSet(app, key, jsonOrText(value), { ttlMs }, ctx)
      }
      throw usage('cache <app> get|set|del <key> [value] [--ttl 1h]')
    }
    case 'drop': {
      if (!app) throw usage('drop <app> --confirm')
      if (!flags.confirm) {
        throw new AtagentError('ConfirmNeeded', `Dropping "${app}" deletes its database file, including any tables the app made.`, 'Mirrored records can be synced again; the app\'s own tables cannot. Pass --confirm to go ahead.')
      }
      return dropAppDb(app, ctx)
    }
    default:
      throw usage('create|list|path|sync|query|exec|cache|drop ...')
  }
}
