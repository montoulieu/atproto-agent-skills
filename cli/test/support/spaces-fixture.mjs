// Shared Space test fixture: mock multi-server world, common identities, scopes,
// journal logger, and network-drop helper for cli/test/spaces*.test.mjs.

import { spaceWorld } from '../spacehost.mjs'

export const ALICE = 'did:plc:alice'
export const BOB = 'did:plc:bob'
export const CAROL = 'did:plc:carol'
export const TYPE = 'com.example.lists.list'
export const ITEM = 'com.example.lists.item'
export const SPACE = `at:space/${ALICE}/${TYPE}/groceries`
export const MEMBERS = { $type: 'com.atproto.memberspace.policy' }
export const OPEN_POLICY = {
  $type: 'com.atproto.memberspace.policy',
  publicRead: true,
  publicWrite: true,
  allowedApps: ['https://app.example/client.json'],
  publishPolicy: true,
  publishMembers: false,
}

export const item = (text) => ({ $type: ITEM, text, createdAt: '2026-12-17T10:00:00.000Z' })
export const readAll = `atproto space:${TYPE}?authority=${ALICE}&skey=groceries&action=read`
export const readOwn = `atproto space:${TYPE}?authority=${ALICE}&skey=groceries&action=read_self`
export const manage = (ops) => `atproto space:${TYPE}?action=read_self&${ops.map((o) => `manage=${o}`).join('&')}`

// alice owns a shared list on one server; bob is a member on another.
export async function world() {
  const w = await spaceWorld({ [ALICE]: 'https://one.test', [BOB]: 'https://two.test', [CAROL]: 'https://one.test' })
  w.addSpace(SPACE, { policy: MEMBERS, members: { [BOB]: { read: true, write: true } } })
  w.put(SPACE, ALICE, ITEM, '3kaaa', item('oat milk'))
  w.put(SPACE, ALICE, ITEM, '3kaab', item('bread'))
  w.put(SPACE, BOB, ITEM, '3kbbb', item('coffee'))
  return w
}

export function logTo(journal) {
  return async (entry) => {
    journal.push(entry)
    return { id: `j${journal.length}`, ...entry }
  }
}

export function dropAfter(session, nsid, { apply }) {
  const real = session.call
  session.call = async (kind, name, opts) => {
    if (name !== nsid) return real.call(session, kind, name, opts)
    if (apply) await real.call(session, kind, name, opts)
    session.call = real
    throw new TypeError('fetch failed')
  }
}
