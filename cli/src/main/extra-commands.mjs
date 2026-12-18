// Raw XRPC call and local app database command handlers ("atagent call",
// "atagent db") for the atagent CLI.

import { isNsid } from '../syntax.mjs'
import { xrpcQuery, xrpcUrl, readXrpcResponse, XrpcError } from '../xrpc.mjs'
import { rpcScopes, rpcAllows, isServiceRef, scopeMissing } from '../scope.mjs'
import { appendEntry } from '../journal.mjs'
import { AtagentError, UsageError } from '../errors.mjs'
import * as appdb from '../appdb.mjs'
import { refuseRawCall } from '../rawcall.mjs'
import { parseDuration, parseFields } from './parse.mjs'

/**
 * Send a raw XRPC query or procedure call to a named host or authenticated PDS/proxy.
 *
 * @param {string[]} args - Kind ("query"|"procedure"), NSID, and key=value pairs.
 * @param {Record<string, any>} flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleCall(args, flags, rt) {
  const [kind, nsid, ...pairs] = args
  if (!['query', 'procedure'].includes(kind) || !isNsid(nsid)) {
    throw new UsageError('Usage: atagent call query|procedure <nsid> [key=value ...]')
  }
  const fields = parseFields(pairs)
  refuseRawCall(kind, nsid)
  if (kind === 'procedure') {
    if (!flags.confirm) {
      throw new AtagentError('ConfirmNeeded', `${nsid} is a raw call that changes something. This tool cannot check it or undo it.`, 'Make sure the person wants it, then pass --confirm.')
    }
  }
  const shown = (result) => (result?.notJson ? { ...result, note: 'The answer is not JSON, so it is not shown.' } : (result ?? {}))
  // A raw change is logged with what was sent. If no answer comes back
  // it is logged as unknown: it may have happened.
  const logged = async (who, extra, send) => {
    const entry = { op: 'call', as: who, nsid, fields, ...extra }
    let result
    try {
      result = await send()
    } catch (err) {
      if (err instanceof XrpcError || err instanceof AtagentError) throw err
      const attempt = appendEntry(await rt.getStore(), { ...entry, outcome: 'unknown' })
      throw new AtagentError('OutcomeUnknown', `The connection failed during ${nsid}: ${err.message}`, `It may or may not have happened (the attempt is log entry ${attempt.id}). Find out before sending it again.`)
    }
    appendEntry(await rt.getStore(), entry)
    return result
  }
  if (flags.host) {
    if (kind === 'query') {
      rt.print(shown(await xrpcQuery(flags.host, nsid, fields, rt.net)))
    } else {
      await rt.withinBudget({ did: null })
      const result = await logged(null, { host: flags.host }, async () => {
        const res = await rt.net.fetch(xrpcUrl(flags.host, nsid), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(fields),
        })
        return readXrpcResponse(res, { nsid, host: flags.host })
      })
      rt.print(shown(result))
    }
    return 0
  }
  if (flags.proxy !== undefined && !isServiceRef(flags.proxy)) {
    throw new UsageError('--proxy takes a service: a DID and a service id, as in did:web:example.com#service_id (DID#ID). "atagent whois <did>" lists an account\'s services.')
  }
  const session = await rt.getSession(flags.as)
  if (flags.proxy && !rpcAllows(session.scope, { nsid, aud: flags.proxy })) {
    throw scopeMissing(session, `calling ${nsid} on ${flags.proxy}`, rpcScopes({ methods: [nsid], aud: flags.proxy }))
  }
  const headers = flags.proxy ? { 'atproto-proxy': flags.proxy } : undefined
  if (kind === 'procedure') await rt.withinBudget(session)
  const result =
    kind === 'query'
      ? await session.call(kind, nsid, { params: fields, headers })
      : await logged(session.did, flags.proxy ? { proxy: flags.proxy } : {}, () => session.call(kind, nsid, { body: fields, headers }))
  rt.print(shown(result))
  return 0
}

/**
 * Run a local SQLite app database subcommand via appdb.
 *
 * @param {string[]} args - Subcommand and positional arguments.
 * @param {Record<string, any>} flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleDb(args, flags, rt) {
  const result = await appdb.command(args, flags, { env: rt.env, net: rt.net, actor: rt.actor, parseDuration, UsageError })
  if (typeof result === 'string') rt.stdout(result + '\n')
  else rt.print(result)
  return 0
}

/** Dispatch map of raw XRPC and local database commands. */
export const EXTRA_COMMANDS = {
  call: handleCall,
  db: handleDb,
}
