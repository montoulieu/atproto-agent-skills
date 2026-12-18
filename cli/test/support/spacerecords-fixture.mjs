// Shared Space record test fixture: identities, scope grant helpers, fake Space
// session, dependency factory, and record helpers for cli/test/spacerecords*.test.mjs.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { XrpcError } from '../../src/xrpc.mjs'

export const ME = 'did:plc:me'
export const OWNER = 'did:plc:owner'
export const TYPE = 'com.example.lists.list'
export const ITEM = 'com.example.lists.item'
export const MINE = `at:space/${ME}/${TYPE}/groceries`
export const THEIRS = `at:space/${OWNER}/${TYPE}/groceries`

export const fakeCid = (value) => 'cid-' + createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12)
export const grant = (space, rest) => `space:${TYPE}?authority=${space.split('/')[1]}&skey=groceries&${rest}`
export const FULL = (space) => `atproto ${grant(space, `collection=${ITEM}&action=read&action=create&action=update&action=delete`)}`

// A stand-in for a signed-in account on a server that supports Spaces. Records
// are kept per Space. Spaces owned by this account must exist before a write;
// a Space owned by someone else accepts any write, as real servers do.
export function fakeSession({ scope = FULL(MINE), spaces = [MINE], records = {} } = {}) {
  const db = new Map(Object.entries(records))
  const calls = []
  const session = {
    did: ME,
    handle: 'me.test',
    scope,
    db,
    calls,
    dropConnection: null,
    async call(kind, nsid, { params, body } = {}) {
      calls.push({ kind, nsid, params, body })
      const input = params ?? body
      const key = `${input.space}|${input.collection}/${input.rkey}`
      const uri = `${input.space}/${input.repo}/${input.collection}/${input.rkey}`
      assert.equal(input.repo, ME, 'a Space write or own read names the signed-in account as repo')
      if (nsid === 'com.atproto.space.getRecord') {
        const value = db.get(key)
        if (!value) throw new XrpcError({ status: 400, error: 'RecordNotFound', nsid })
        return { uri, cid: fakeCid(value), value }
      }
      const drop = session.dropConnection
      session.dropConnection = null
      if (drop === 'before') throw new TypeError('fetch failed')
      if (input.space.startsWith(`at:space/${ME}/`) && !spaces.includes(input.space)) {
        throw new XrpcError({ status: 400, error: 'SpaceNotFound', message: 'Space not found', nsid })
      }
      assert.equal('swapRecord' in input, false, 'Space writes have no swapRecord')
      if (nsid === 'com.atproto.space.createRecord') {
        if (db.has(key)) throw new XrpcError({ status: 400, error: 'RecordAlreadyExists', nsid })
        db.set(key, input.record)
      } else if (nsid === 'com.atproto.space.putRecord') {
        db.set(key, input.record)
      } else if (nsid === 'com.atproto.space.deleteRecord') {
        db.delete(key)
      } else {
        throw new Error(`unexpected call ${nsid}`)
      }
      if (drop === 'after') throw new TypeError('fetch failed')
      if (nsid === 'com.atproto.space.deleteRecord') return {}
      return { uri, cid: fakeCid(input.record), validationStatus: 'unknown' }
    },
  }
  return session
}

export function deps(session, extra = {}) {
  const journal = []
  return {
    session,
    journal,
    now: () => new Date('2026-12-17T10:01:00.000Z'),
    validate: async () => ({ valid: true, resolved: [ITEM] }),
    // Tests that are not about who can read write into a Space known to be closed.
    spaceAccess: async () => ({ open: false }),
    log: async (entry) => {
      journal.push(entry)
      return { id: `j${journal.length}`, ...entry }
    },
    ...extra,
  }
}

export const item = (text = 'oat milk') => ({ $type: ITEM, text, createdAt: '2026-12-17T10:00:00.000Z' })
export const writes = (session) => session.calls.filter((c) => c.kind === 'procedure')
export const key = (space, rkey) => `${space}|${ITEM}/${rkey}`
