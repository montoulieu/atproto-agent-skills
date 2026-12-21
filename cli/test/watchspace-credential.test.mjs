import { test } from 'node:test'
import assert from 'node:assert/strict'
import { credentialExpiry } from '../src/spaces/open.mjs'
import { refreshAt } from '../src/commands/watch/space.mjs'
import { ALICE, BOB, ITEM, SPACE, read, item, livingWorld, atagent } from './support/watchspace-world.mjs'

const jwt = (payload) => ['e30', Buffer.from(JSON.stringify(payload)).toString('base64url'), 'sig'].join('.')
const brief = (l) => [l.did === ALICE ? 'alice' : 'bob', l.operation, l.record?.text ?? l.rkey]

test('a Space credential says when it runs out', () => {
  assert.equal(credentialExpiry(jwt({ exp: 1_800_000_600 })), 1_800_000_600_000)
  assert.equal(credentialExpiry(jwt({ sub: 'no exp' })), null)
  assert.equal(credentialExpiry('not a jwt'), null)
})

test('a fresh credential is fetched a little before the one in hand runs out', () => {
  const opened = 1_000_000
  // The default ten minutes: a minute to spare.
  assert.equal(refreshAt({ credentialExpiresAt: opened + 600_000 }, opened), opened + 540_000)
  // A short one: a fifth of its life to spare.
  assert.equal(refreshAt({ credentialExpiresAt: opened + 100_000 }, opened), opened + 80_000)
  // One that does not say, or has already run out: replaced every few minutes.
  assert.equal(refreshAt({ credentialExpiresAt: null }, opened), opened + 300_000)
  assert.equal(refreshAt({ credentialExpiresAt: opened - 1 }, opened), opened + 300_000)
})

test('a credential that runs out during a watch is replaced, and nothing is missed', async () => {
  const w = await livingWorld()
  const session = w.session(BOB, { scope: read })
  const res = await atagent(['watch', 'space', SPACE, '--every', '10s', '--for', '30s'], {
    w,
    session,
    between: [
      async () => {
        w.expireCredentials()
        await w.change(ALICE, ITEM, '3kccc', item('tea'))
      },
      async () => {
        await w.change(ALICE, ITEM, '3kddd', item('bread'))
      },
    ],
  })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.lines.map(brief).sort(), [
    ['alice', 'create', 'bread'],
    ['alice', 'create', 'tea'],
  ])
  assert.doesNotMatch(res.stderr, /token expired/)
  assert.equal(w.issued.length, 2, 'one fresh credential, fetched once')
})

test('a credential refused on a member read is replaced and that member read again', async () => {
  const w = await livingWorld()
  const session = w.session(BOB, { scope: read })
  let expireNext = false
  const inner = w.net.fetch
  // The writer list still answers, then the member's server refuses the credential.
  w.net.fetch = async (input, init) => {
    if (expireNext && String(input).includes('com.atproto.space.listRepoOps')) {
      expireNext = false
      w.expireCredentials()
    }
    return inner(input, init)
  }
  const res = await atagent(['watch', 'space', SPACE, '--every', '10s', '--for', '20s'], {
    w,
    session,
    between: [
      async () => {
        await w.change(ALICE, ITEM, '3kccc', item('tea'))
        expireNext = true
      },
    ],
  })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.lines.map(brief), [['alice', 'create', 'tea']])
  assert.doesNotMatch(res.stderr, /could not read what/)
  assert.equal(w.issued.length, 2)
})
