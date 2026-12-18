// Shared in-memory MCP client harness, handshake helpers, and fake CLI runner
// for testing the atagent MCP server without spawning a subprocess.

import { PassThrough } from 'node:stream'
import { serve } from '../../src/mcp.mjs'

export const MODERN = '2026-07-28'
export const META = { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': {} }

// A client on the other end of the server's streams. Every line the server
// writes is kept as it was written, so a test can check it is JSON-RPC.
export function connect(options = {}) {
  const input = new PassThrough()
  const lines = []
  const replies = new Map()
  const waiting = new Map()
  const serverRequests = []
  const { onServerRequest, ...serveOptions } = options
  let buffer = ''
  const output = {
    write(text) {
      buffer += text
      let at
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at)
        buffer = buffer.slice(at + 1)
        lines.push(line)
        let message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        if ('method' in message && 'id' in message) {
          serverRequests.push(message)
          if (onServerRequest) {
            Promise.resolve(onServerRequest(message)).then((reply) => {
              input.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...reply }) + '\n')
            })
          }
          continue
        }
        replies.set(message.id, message)
        waiting.get(message.id)?.(message)
      }
    },
  }
  const diagnostics = []
  const done = serve({ input, output, stderr: (s) => diagnostics.push(s), loginWaitMs: 50, ...serveOptions })
  let next = 1
  const send = (text) => input.write(text + '\n')
  const request = (method, params, id = next++) => {
    const reply = new Promise((resolve) => waiting.set(id, resolve))
    send(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }))
    return reply
  }
  const notify = (method, params) => send(JSON.stringify({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) }))
  const close = async () => {
    input.end()
    await done
  }
  // A tools/call in the modern form, with the version on the request itself.
  const call = (name, args) => request('tools/call', { _meta: META, name, arguments: args })
  return { request, notify, send, close, call, lines, replies, diagnostics, serverRequests }
}

export async function handshake(client, version = '2025-11-25', capabilities = {}) {
  const reply = await client.request('initialize', { protocolVersion: version, capabilities, clientInfo: { name: 'test', version: '1' } })
  client.notify('notifications/initialized')
  return reply
}

// Handshake-mode client used by security and path-sandbox tests, where
// tools/call relies on the initialized session rather than per-call _meta.
export function makeClient(options = {}) {
  const client = connect({ stderr: () => {}, commands: [], ...options })
  return {
    serverRequests: client.serverRequests,
    init(capabilities = {}) {
      return client.request('initialize', { protocolVersion: '2025-11-25', capabilities, clientInfo: { name: 'test', version: '1' } })
    },
    call: (name, args = {}) => client.request('tools/call', { name, arguments: args }),
    close: client.close,
  }
}

// Stands in for the command line: records what it was asked to run and what
// it read on standard input, and answers with whatever the test says.
export function fakeRunner(answer = () => ({ code: 0, stdout: '{"ok":true}\n' })) {
  const calls = []
  const runner = async (argv, io) => {
    let stdin = ''
    for await (const chunk of io.stdin) stdin += chunk
    const call = { argv, stdin, env: io.env }
    calls.push(call)
    const { code = 0, stdout = '', stderr = '', wait } = (await answer(argv, io, call)) ?? {}
    if (stderr) io.stderr(stderr)
    if (wait) await wait
    if (stdout) io.stdout(stdout)
    return code
  }
  return { runner, calls }
}

export function deferred() {
  let resolve
  const promise = new Promise((r) => (resolve = r))
  return { promise, resolve }
}

export const tool = (list, name) => list.result.tools.find((t) => t.name === name)
