// A throwaway local atproto network: an identity directory (PLC), two servers
// (PDS), a schema publisher, and three test accounts.
//
//   alice.test   a person, on the first server
//   scout.test   an agent that claims alice.test as its owner (the agent's
//                half of the ident.link binding is already in its DID document)
//   bob.test2    another person, on the second server, so that sharing a
//                Space is tried across servers as it happens on the real network
//
// The schema publisher holds the Lexicons in ./lexicons. Both servers resolve
// every Lexicon from it, and `atagent-local` is pointed at it too, so sign-in
// can show a Space type's title and the tool can check records.
//
// Test passwords are generated on every start and written to accounts.json
// (owner-only, git-ignored). Everything is gone when the process stops.

import { TestNetworkNoAppView } from '@atproto/dev-env'
import { randomBytes } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'

const plcPort = Number(process.env.PLC_PORT ?? 2582)
const pdsPort = Number(process.env.PDS_PORT ?? 2583)

const network = await TestNetworkNoAppView.create({
  plc: { port: plcPort },
  pds: { port: pdsPort },
  lexiconAuthority: true,
  extraPdses: 1,
})
const [secondPds] = network.extraPdses

async function createAccount(pds, handle) {
  const password = randomBytes(12).toString('base64url')
  const res = await fetch(`${pds.url}/xrpc/com.atproto.server.createAccount`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ handle, email: `${handle.split('.')[0]}@example.test`, password }),
  })
  if (!res.ok) throw new Error(`createAccount ${handle}: ${res.status} ${await res.text()}`)
  const { did } = await res.json()
  return { handle, did, password, server: pds.url }
}

const alice = await createAccount(network.pds, 'alice.test')
const scout = await createAccount(network.pds, 'scout.test')
const bob = await createAccount(secondPds, 'bob.test2')

// On a real server the account's owner does this through the server's own
// identity tools. Here the test server signs it directly.
await network.pds.ctx.plcClient.updateData(scout.did, network.pds.ctx.plcRotationKey, (last) => ({
  ...last,
  alsoKnownAs: [...last.alsoKnownAs, `https://ident.link/agent-of/${alice.did}`],
}))

// Publish the test Lexicons from the schema publisher's account.
const publisher = network.lexiconAuthority
const lexiconDir = new URL('./lexicons/', import.meta.url)
const published = []
for (const name of (await readdir(lexiconDir)).filter((n) => n.endsWith('.json')).sort()) {
  const doc = JSON.parse(await readFile(new URL(name, lexiconDir), 'utf8'))
  await publisher.agent.com.atproto.repo.createRecord({
    repo: publisher.did,
    collection: 'com.atproto.lexicon.schema',
    rkey: doc.id,
    record: doc,
  })
  published.push(doc.id)
}

const accounts = [alice, scout, bob]
await writeFile(new URL('./accounts.json', import.meta.url), JSON.stringify(accounts, null, 2), { mode: 0o600 })
await writeFile(
  new URL('./network.json', import.meta.url),
  JSON.stringify({ plc: network.plc.url, servers: [network.pds.url, secondPds.url], lexiconAuthority: publisher.did }, null, 2),
)

console.log(
  JSON.stringify(
    {
      plc: network.plc.url,
      servers: [network.pds.url, secondPds.url],
      lexiconAuthority: publisher.did,
      lexicons: published,
      accounts: accounts.map(({ handle, did, server }) => ({ handle, did, server })),
    },
    null,
    2,
  ),
)
console.log('Ready. Passwords are in checks/accounts.json. Stop with Ctrl-C.')

const stop = async () => {
  await network.close()
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
setInterval(() => {}, 1 << 30)
