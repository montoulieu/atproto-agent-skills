// Shared in-memory PDS session fake, test clock, journal deps, and network
// failure helpers used by the records*.test.mjs test suites.

import { createHash } from 'node:crypto'
import { XrpcError } from '../../src/xrpc.mjs'

export const ME = 'did:plc:me'
export const COLLECTION = 'test.example.note'
export const fakeCid = (value) => 'cid-' + createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12)

// A stand-in for a signed-in account on a PDS. It keeps records in memory and
// can be told to drop the connection before or after applying a write.
export function fakeSession({ scope = `atproto repo:${COLLECTION}`, records = {} } = {}) {
  const db = new Map(Object.entries(records))
  const calls = []
  const session = {
    did: ME,
    handle: 'me.test',
    scope,
    db,
    calls,
    dropConnection: null, // 'before' | 'after'
    async call(kind, nsid, { params, body } = {}) {
      calls.push({ kind, nsid, params, body })
      const key = (c, r) => `${c}/${r}`
      if (nsid === 'com.atproto.repo.getRecord') {
        const value = db.get(key(params.collection, params.rkey))
        if (!value) throw new XrpcError({ status: 400, error: 'RecordNotFound', nsid })
        return { uri: `at://${ME}/${params.collection}/${params.rkey}`, cid: fakeCid(value), value }
      }
      const drop = session.dropConnection
      session.dropConnection = null
      if (drop === 'before') throw new TypeError('fetch failed')
      const k = key(body.collection, body.rkey)
      const current = db.get(k)
      if (body.swapRecord !== undefined && (current ? fakeCid(current) : null) !== body.swapRecord) {
        throw new XrpcError({ status: 400, error: 'InvalidSwap', message: 'Record was at a different version', nsid })
      }
      if (nsid === 'com.atproto.repo.createRecord') {
        if (current) throw new XrpcError({ status: 400, error: 'InvalidRequest', message: 'Record already exists', nsid })
        db.set(k, body.record)
      } else if (nsid === 'com.atproto.repo.putRecord') {
        db.set(k, body.record)
      } else if (nsid === 'com.atproto.repo.deleteRecord') {
        db.delete(k)
      } else {
        throw new Error(`unexpected call ${nsid}`)
      }
      if (drop === 'after') throw new TypeError('fetch failed')
      if (nsid === 'com.atproto.repo.deleteRecord') return {}
      return { uri: `at://${ME}/${body.collection}/${body.rkey}`, cid: fakeCid(body.record) }
    },
  }
  return session
}

// The clock the tests run at: one minute after the notes below were "made".
export const NOW = '2026-12-16T10:01:00.000Z'

export function deps(session, { validate, now = NOW } = {}) {
  const journal = []
  return {
    session,
    journal,
    now: () => new Date(now),
    validate: validate ?? (async () => ({ valid: true, resolved: [COLLECTION] })),
    log: async (entry) => {
      journal.push(entry)
      return { id: `j${journal.length}`, ...entry }
    },
  }
}

export const note = (text = 'hello') => ({ $type: COLLECTION, text, createdAt: '2026-12-16T10:00:00.000Z' })
export const writes = (session) => session.calls.filter((c) => c.kind === 'procedure')

// The write lands, the answer is lost, and the look-up afterwards fails too.
export function lostEverything(session) {
  const real = session.call
  let armed = false
  session.call = async (kind, nsid, opts) => {
    if (kind === 'procedure') {
      await real.call(session, kind, nsid, opts)
      armed = true
      throw new TypeError('fetch failed')
    }
    if (armed) throw new TypeError('fetch failed')
    return real.call(session, kind, nsid, opts)
  }
}
