// Shared fixture for memory CLI tests: mock identity network, temporary
// ATAGENT_HOME directory helper, and JSON-parsing CLI runner.

import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../../src/main.mjs'
import { fakeNet, didDoc } from '../helpers.mjs'

export const ALICE = 'did:plc:alice111'

export const world = () =>
  fakeNet({
    txt: { '_atproto.alice.test': [`did=${ALICE}`] },
    http: { [`https://plc.test/${ALICE}`]: didDoc({ did: ALICE, handle: 'alice.test', pds: 'https://pds.test' }) },
  })

export async function home() {
  return join(await mkdtemp(join(tmpdir(), 'atagent-memory-')), 'state')
}

export async function atagent(args, { dir, net = world(), now = '2026-12-17T10:00:00.000Z' } = {}) {
  const out = []
  const err = []
  const code = await run(args, { now: () => new Date(now), env: { ATAGENT_HOME: dir ?? (await home()) }, net, stdout: (s) => out.push(s), stderr: (s) => err.push(s) })
  const parse = (text) => {
    try {
      return JSON.parse(text)
    } catch {
      return undefined
    }
  }
  const stderr = err.join('')
  return { code, stdout: out.join(''), stderr, json: parse(out.join('')), error: parse(stderr.split('\n').filter((l) => l.startsWith('{')).join('')) }
}
