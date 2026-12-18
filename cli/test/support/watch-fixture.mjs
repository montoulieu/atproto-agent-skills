// Shared fixture for Jetstream watch CLI tests: scripted FakeSocket,
// streamNet wrapper, event frame builders, temporary ATAGENT_HOME helper,
// CLI runner, and WebSocket URL parameter helper.

import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../../src/main.mjs'
import { fakeNet } from '../helpers.mjs'

export const EAST = 'wss://jetstream.us-east.bsky.network'
export const ALICE = 'did:plc:alice'
export const POST = 'app.bsky.feed.post'

// A stand-in WebSocket. Each one plays a script: whether it opens, the
// frames it sends, and whether it then drops or stays open until closed.
export class FakeSocket extends EventTarget {
  constructor(url, protocols, script) {
    super()
    Object.assign(this, { url, protocols, closed: false })
    setTimeout(async () => {
      if (!script.open) {
        this.dispatchEvent(new Event('error'))
        return this.fire('close', 1006)
      }
      this.dispatchEvent(new Event('open'))
      for (const frame of script.frames ?? []) {
        await new Promise((resolve) => setImmediate(resolve))
        if (this.closed) return
        this.dispatchEvent(Object.assign(new Event('message'), { data: typeof frame === 'string' ? frame : JSON.stringify(frame) }))
      }
      await new Promise((resolve) => setImmediate(resolve))
      if (script.end === 'drop' && !this.closed) this.fire('close', 1006)
    }, 0)
  }
  fire(type, code) {
    this.dispatchEvent(Object.assign(new Event(type), { code }))
  }
  close() {
    if (this.closed) return
    this.closed = true
    setImmediate(() => this.fire('close', 1000))
  }
}

export function streamNet(scripts, { http = {}, txt = {} } = {}) {
  const net = fakeNet({ http, txt })
  net.sockets = []
  net.openSocket = async (url, protocols) => {
    const socket = new FakeSocket(url, protocols, scripts.shift() ?? { open: true })
    net.sockets.push(socket)
    return socket
  }
  return net
}

export const message = (payload) => ({ $type: 'message', payload })

export const commit = (seq, extra = {}) =>
  message({
    $type: 'network.bsky.jetstream.subscribeEvents#commit',
    seq,
    did: ALICE,
    time: `2026-12-17T16:21:${String(seq % 60).padStart(2, '0')}.684608Z`,
    rev: '3kaaaaaaaaa2a',
    operation: 'create',
    collection: POST,
    rkey: `3k${seq}`,
    record: { $type: POST, text: `post ${seq}`, createdAt: '2026-12-17T16:21:49.000Z' },
    cid: `bafyrei${seq}`,
    ...extra,
  })

export async function home() {
  return join(await mkdtemp(join(tmpdir(), 'atagent-watch-')), 'state')
}

export async function atagent(args, { net, dir }) {
  const out = []
  const err = []
  const code = await run(args, { net, env: { ATAGENT_HOME: dir ?? (await home()) }, stdout: (s) => out.push(s), stderr: (s) => err.push(s) })
  const stdout = out.join('')
  const stderr = err.join('')
  const lines = args[0] === 'watch' ? stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  const error = stderr.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))[0]
  return { code, stdout, stderr, lines, error }
}

export const params = (socket) => new URL(socket.url).searchParams
