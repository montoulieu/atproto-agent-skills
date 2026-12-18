// JSON-RPC 2.0 MCP server loop, protocol negotiation (2026-07-28 and legacy
// initialize handshakes), request dispatch, and stdio transport wrapper.

import { run, VERSION } from '../main.mjs'
import { loadCommands, optionsWith } from '../commands.mjs'
import { OPTIONS } from '../options.mjs'
import {
  ANNOTATIONS_SINCE,
  CAPABILITIES_KEY,
  HANDSHAKE,
  INSTRUCTIONS,
  INTERNAL_ERROR,
  INVALID_PARAMS,
  INVALID_REQUEST,
  LIST_TTL_MS,
  MODERN,
  PARSE_ERROR,
  PROTOCOL_VERSIONS,
  SERVER_INFO,
  SERVER_KEY,
  STRUCTURED_SINCE,
  UNSUPPORTED_VERSION,
  VERSION_KEY,
  isObject,
  parseJson,
} from './meta.mjs'
import { buildTools } from './schema.mjs'
import { createCommandRunner } from './runner.mjs'
import { createLoginManager } from './login.mjs'
import { createNotifications, loadNotificationSource } from './notifications.mjs'

function toolResult({ texts, structured, isError }, version) {
  const result = { content: texts.map((text) => ({ type: 'text', text })), isError: Boolean(isError) }
  const modern = MODERN.includes(version)
  if (structured !== undefined && version >= STRUCTURED_SINCE && (modern || isObject(structured))) result.structuredContent = structured
  return result
}

function listed(tool, version) {
  const { name, description, inputSchema, annotations } = tool
  return { name, description, inputSchema, ...(version >= ANNOTATIONS_SINCE ? { annotations } : {}) }
}

const failure = (code, message, data) => ({ error: { code, message, ...(data === undefined ? {} : { data }) } })
const validId = (id) => typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id))

function createClientRequester(send) {
  const pending = new Map()
  let nextServerId = 1
  const requestClient = (method, params, timeoutMs = 300_000) => {
    const id = `atagent-${nextServerId++}`
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        rejectReq(new Error(`Client did not answer ${method} in time.`))
      }, timeoutMs)
      pending.set(id, {
        resolve: (result) => (clearTimeout(timer), resolveReq(result)),
        reject: (err) => (clearTimeout(timer), rejectReq(err)),
      })
      send({ jsonrpc: '2.0', id, method, params })
    })
  }
  const settleClientResponse = (message) => {
    const hit = pending.get(message.id)
    if (!hit) return
    pending.delete(message.id)
    if ('error' in message) hit.reject(new Error(message.error?.message ?? 'Client error'))
    else hit.resolve(message.result)
  }
  return { requestClient, settleClientResponse }
}

function resolveProtocolVersion(method, meta, agreed) {
  const asked = meta[VERSION_KEY]
  if (asked !== undefined) {
    if (!PROTOCOL_VERSIONS.includes(asked)) {
      return { error: failure(UNSUPPORTED_VERSION, 'Unsupported protocol version', { supported: PROTOCOL_VERSIONS, requested: String(asked) }) }
    }
    if (MODERN.includes(asked) && !isObject(meta[CAPABILITIES_KEY])) {
      return { error: failure(INVALID_PARAMS, `Invalid params: params._meta needs "${CAPABILITIES_KEY}" (an empty object will do)`) }
    }
    return { version: asked }
  }
  if (agreed) return { version: agreed }
  if (method === 'ping') return { version: HANDSHAKE[0] }
  return {
    error: failure(
      INVALID_PARAMS,
      `Invalid params: no protocol version. Put "${VERSION_KEY}" in params._meta (${MODERN.join(', ')}), or begin with "initialize" (${HANDSHAKE.join(', ')}).`,
    ),
  }
}

function createResponder({ tools, byName, handlers, runCommand, notifications }) {
  // The version and client capabilities "initialize" settled on.
  let agreed
  let initCapabilities = {}

  // Runs synchronously up to the first await, so "initialize" has settled
  // the version before the next line is read.
  return async function respond({ method, params = {}, id }) {
    if (!isObject(params)) return failure(INVALID_PARAMS, 'Invalid params: params must be an object')
    if (method === 'initialize') {
      agreed = HANDSHAKE.includes(params.protocolVersion) ? params.protocolVersion : HANDSHAKE[0]
      initCapabilities = isObject(params.capabilities) ? params.capabilities : {}
      return { result: { protocolVersion: agreed, capabilities: notifications.capabilities, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS } }
    }
    const meta = isObject(params._meta) ? params._meta : {}
    const resolved = resolveProtocolVersion(method, meta, agreed)
    if (resolved.error) return resolved.error
    const { version } = resolved
    const modern = MODERN.includes(version)
    const finish = (body) => ({ result: modern ? { resultType: 'complete', ...body, _meta: { ...body._meta, [SERVER_KEY]: SERVER_INFO } } : body })
    switch (method) {
      case 'ping':
        return finish({})
      case 'server/discover':
        return finish({ supportedVersions: PROTOCOL_VERSIONS, capabilities: notifications.capabilities, instructions: INSTRUCTIONS, ttlMs: LIST_TTL_MS, cacheScope: notifications.capabilities.resources ? 'private' : 'public', _meta: { [SERVER_KEY]: SERVER_INFO } })
      case 'tools/list':
        return finish({ tools: tools.map((tool) => listed(tool, version)), ...(modern ? { ttlMs: LIST_TTL_MS, cacheScope: 'public' } : {}) })
      case 'tools/call': {
        if (typeof params.name !== 'string') return failure(INVALID_PARAMS, 'Invalid params: tools/call needs "name", the tool to call')
        const tool = byName.get(params.name)
        if (!tool) return failure(INVALID_PARAMS, `Unknown tool: ${params.name}`)
        const given = params.arguments ?? {}
        if (!isObject(given)) return failure(INVALID_PARAMS, 'Invalid params: "arguments" must be an object')
        const clientCaps = isObject(meta[CAPABILITIES_KEY]) ? meta[CAPABILITIES_KEY] : initCapabilities
        const handler = handlers[tool.name] ?? ((args) => runCommand(tool.command, args, clientCaps))
        return finish(toolResult(await handler(given, clientCaps), version))
      }
      default:
        return notifications.respond(method, params, modern, id, finish)
    }
  }
}

function createLineDispatcher({ respond, send, stderr, settleClientResponse, notifications }) {
  const active = new Set()
  const cancelled = new Set()
  const inFlight = new Set()

  function receive(line) {
    if (!line.trim()) return
    const message = parseJson(line)
    if (message === undefined) {
      stderr('atagent mcp: a line that is not JSON was refused\n')
      return send({ jsonrpc: '2.0', id: null, ...failure(PARSE_ERROR, 'Parse error: the line is not JSON') })
    }
    if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      if (isObject(message) && message.jsonrpc === '2.0' && ('result' in message || 'error' in message)) return settleClientResponse(message)
      return send({ jsonrpc: '2.0', id: validId(message?.id) ? message.id : null, ...failure(INVALID_REQUEST, 'Invalid Request: expected a JSON-RPC 2.0 request or notification') })
    }
    if (!('id' in message)) {
      // notifications/initialized and the rest need nothing from this server.
      if (message.method === 'notifications/cancelled' && isObject(message.params) && active.has(message.params.requestId)) {
        cancelled.add(message.params.requestId)
        notifications.cancel(message.params.requestId)
      }
      return
    }
    if (!validId(message.id)) return send({ jsonrpc: '2.0', id: null, ...failure(INVALID_REQUEST, 'Invalid Request: the id must be a string or a number') })
    const { id } = message
    active.add(id)
    const task = respond(message)
      .catch((err) => {
        stderr(`atagent mcp: ${message.method} failed: ${err?.stack ?? err}\n`)
        return failure(INTERNAL_ERROR, `Internal error: ${err?.message ?? err}`)
      })
      .then((reply) => {
        active.delete(id)
        if (!cancelled.delete(id)) send({ jsonrpc: '2.0', id, ...reply })
      })
    inFlight.add(task)
    task.finally(() => inFlight.delete(task))
  }

  const drainInFlight = async () => {
    while (inFlight.size) await Promise.allSettled([...inFlight])
  }
  return { receive, drainInFlight }
}

async function readLines(input, receive) {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of input) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
    let at
    while ((at = buffer.indexOf('\n')) >= 0) {
      receive(buffer.slice(0, at).replace(/\r$/, ''))
      buffer = buffer.slice(at + 1)
    }
  }
  buffer += decoder.decode()
  if (buffer.trim()) receive(buffer)
}

/**
 * Runs the MCP JSON-RPC server until `input` ends and every in-flight request
 * has been answered.
 *
 * `input` yields lines (a stream or any async iterable of strings or bytes);
 * `output.write` receives complete newline-terminated JSON-RPC lines; `runner`
 * executes CLI commands as `run(argv, io) => exitCode`.
 *
 * @param {{
 *   input?: AsyncIterable<string | Uint8Array>,
 *   output?: { write: (text: string) => unknown },
 *   stderr?: (text: string) => unknown,
 *   runner?: Function,
 *   env?: Record<string, string | undefined>,
 *   runIo?: Record<string, unknown>,
 *   commands?: Array<Record<string, unknown>>,
 *   notificationSource?: object,
 *   loginWaitMs?: number,
 *   loginStartMs?: number,
 * }} [options]
 * @returns {Promise<{ waitingLogins: number }>}
 */
export async function serve({
  input,
  output,
  stderr = (text) => process.stderr.write(text),
  runner = run,
  env = process.env,
  runIo = {},
  commands,
  notificationSource,
  loginWaitMs = 45_000,
  loginStartMs = 60_000,
} = {}) {
  commands ??= await loadCommands()
  const options = optionsWith(OPTIONS, commands)
  const modules = new Map(commands.map((c) => [c.name, c]))
  const tools = buildTools(commands)
  const byName = new Map(tools.map((t) => [t.name, t]))
  const send = (message) => output.write(JSON.stringify(message) + '\n')
  const { requestClient, settleClientResponse } = createClientRequester(send)
  const { execute, usageResult, outcomeResult, maybeElicit, runCommand, help, clock } = createCommandRunner({
    runner, env, runIo, commands, options, modules, stderr, requestClient,
  })
  const { startLogin, waitLogin, waitingCount } = createLoginManager({
    options, execute, usageResult, outcomeResult, maybeElicit, loginStartMs, loginWaitMs,
  })
  const handlers = { atagent_help: help, atagent_clock: clock, atagent_login: startLogin, atagent_login_wait: waitLogin }
  const notifications = createNotifications(notificationSource, send)
  const respond = createResponder({ tools, byName, handlers, runCommand, notifications })
  const { receive, drainInFlight } = createLineDispatcher({ respond, send, stderr, settleClientResponse, notifications })

  stderr(`atagent ${VERSION}: MCP server on stdin and stdout, ${tools.length} tools\n`)
  try {
    await readLines(input, receive)
  } finally {
    notifications.stop()
  }
  await drainInFlight()
  return { waitingLogins: waitingCount() }
}

/**
 * Serves the MCP protocol over this process's stdin and stdout.
 * Standard output carries JSON-RPC lines exclusively; any stray writes to
 * `process.stdout` or `console.log`/`info`/`debug` are redirected to stderr.
 * @param {Record<string, unknown>} [options]
 * @returns {Promise<number>}
 */
export async function serveStdio(options = {}) {
  const write = process.stdout.write.bind(process.stdout)
  process.stdout.write = (...args) => process.stderr.write(...args)
  for (const level of ['log', 'info', 'debug']) console[level] = (...args) => console.error(...args)
  const { waitingLogins } = await serve({
    ...options,
    notificationSource: options.notificationSource ?? await loadNotificationSource(options.env ?? process.env),
    input: process.stdin,
    output: { write: (text) => write(text) },
    stderr: (text) => process.stderr.write(text),
  })
  await new Promise((resolve) => write('', resolve))
  // A sign-in still waiting keeps its listener open. The app has gone, so stop.
  if (waitingLogins) process.exit(0)
  return 0
}
