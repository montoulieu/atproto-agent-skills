// Tests for describeApp and collectionUse: app schema discovery, profile
// metadata, authority verification, Space annotations, and collection counts.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeApp, collectionUse } from '../src/apps.mjs'
import { fakeNet, getRecordUrl } from './helpers.mjs'
import { PUB, OTHER, PDS, SCHEMAS, schema, listUrl, reposUrl, world } from './support/apps-fixture.mjs'

test('an app is described from one of its record types', async () => {
  const app = await describeApp('test.shelf.item', world())
  assert.equal(app.namespace, 'test.shelf')
  assert.deepEqual(app.publisher, { did: PUB, handle: 'shelf.test', handleVerified: true })
  assert.deepEqual(app.records, [
    { nsid: 'test.shelf.catalog.game', key: 'any', description: 'A game in the shared catalogue.' },
    { nsid: 'test.shelf.item', key: 'tid', description: 'A game the person owns.' },
  ])
  assert.deepEqual(app.queries, [{ nsid: 'test.shelf.searchGames', description: 'Find games in the catalogue. No sign-in needed.' }])
  assert.deepEqual(app.procedures, [{ nsid: 'test.shelf.importList', description: 'Import a list.' }])
  assert.deepEqual(app.permissionSets, [
    {
      nsid: 'test.shelf.auth',
      title: 'Full Shelf',
      detail: 'Manage your shelf',
      permissions: [{ type: 'permission', resource: 'repo', collection: ['test.shelf.item'], action: ['create', 'update'] }],
    },
  ])
})

test('the same app is found from its namespace and from its domain', async () => {
  for (const input of ['test.shelf', 'shelf.test']) {
    const app = await describeApp(input, world())
    assert.equal(app.namespace, 'test.shelf', input)
    assert.equal(app.records.length, 2, input)
  }
})

test("schemas outside the app's namespace are left out", async () => {
  const app = await describeApp('test.shelf', world())
  const all = [...app.records, ...app.queries, ...app.procedures, ...app.permissionSets].map((s) => s.nsid)
  assert.ok(!all.includes('test.other.thing'))
})

test('the profile is included, marked as the publisher’s own words, with the website picked out', async () => {
  const app = await describeApp('test.shelf', world())
  assert.deepEqual(app.profile, {
    name: 'Shelf',
    description: 'Track the games you own.',
    website: 'https://shelf.test',
    links: [
      { uri: 'https://shelf.test/privacy', role: 'linkRolePrivacyPolicy', label: 'Privacy' },
      { uri: 'https://shelf.test', role: 'linkRoleWebsite', label: 'Website' },
    ],
    selfDescribed: true,
  })
})

test('an app with no profile record has profile null', async () => {
  const net = world({ http: { [getRecordUrl(PDS, PUB, 'community.lexicon.app.profile', 'self')]: Response.json({ error: 'RecordNotFound', message: 'no' }, { status: 400 }) } })
  assert.equal((await describeApp('test.shelf', net)).profile, null)
})

test('a schema whose own authority names someone else is reported, not listed', async () => {
  const app = await describeApp('test.shelf', world({ txt: { '_lexicon.catalog.shelf.test': [`did=${OTHER}`] } }))
  assert.deepEqual(app.records.map((r) => r.nsid), ['test.shelf.item'])
  assert.deepEqual(app.unverified, ['test.shelf.catalog.game'])
})

test('a schema record filed under a different key than its id is ignored', async () => {
  const forged = { ...schema('test.shelf.item', { type: 'record', key: 'tid', description: 'Forged.' }), uri: `at://${PUB}/${SCHEMAS}/test.shelf.fake` }
  const net = world({ http: { [listUrl('p2')]: { records: [forged] } } })
  const app = await describeApp('test.shelf', net)
  assert.deepEqual(app.records.map((r) => r.description), ['A game the person owns.'])
})

test('long descriptions are cut and line breaks removed', async () => {
  const long = 'First line.\nSecond line. ' + 'x'.repeat(400)
  const net = world({ http: { [listUrl('p2')]: { records: [schema('test.shelf.note', { type: 'record', key: 'tid', description: long })] } } })
  const note = (await describeApp('test.shelf', net)).records.find((r) => r.nsid === 'test.shelf.note')
  assert.ok(note.description.length <= 200)
  assert.ok(!note.description.includes('\n'))
  assert.ok(note.description.startsWith('First line. Second line.'))
})

test('a name nothing is published under says what to give instead', async () => {
  await assert.rejects(describeApp('nothing.here', world()), (err) => err.code === 'AppNotFound' && /record type/.test(err.hint))
  await assert.rejects(describeApp('not a name', world()), (err) => err.code === 'InvalidAppName')
})

// Some record types are kept in private Spaces, not in the public repository.
// The app says so with a schema of type "space" that lists them.
function spaceWorld() {
  return world({
    txt: { '_lexicon.club.shelf.test': [`did=${PUB}`] },
    http: {
      [listUrl('p2')]: {
        records: [
          schema('test.shelf.club', { type: 'space', key: 'tid', title: 'Game club', description: 'A club that shares a shelf.', collections: ['test.shelf.club.night', 'test.shelf.item'] }),
          schema('test.shelf.club.night', { type: 'record', key: 'tid', description: 'A game night.' }),
        ],
      },
    },
  })
}

test('space types are listed with the record types they hold', async () => {
  const app = await describeApp('test.shelf', spaceWorld())
  assert.deepEqual(app.spaces, [
    { nsid: 'test.shelf.club', key: 'tid', title: 'Game club', description: 'A club that shares a shelf.', collections: ['test.shelf.club.night', 'test.shelf.item'] },
  ])
  assert.ok(!app.definitions.includes('test.shelf.club'))
})

test('a record type kept in a Space says which, so a public count of zero is not read as unused', async () => {
  const app = await describeApp('test.shelf', spaceWorld())
  assert.deepEqual(app.records.find((r) => r.nsid === 'test.shelf.club.night'), { nsid: 'test.shelf.club.night', key: 'tid', description: 'A game night.', space: 'test.shelf.club' })
  assert.equal(app.records.find((r) => r.nsid === 'test.shelf.catalog.game')?.space, undefined)
})

test('an app with no space types has an empty list', async () => {
  assert.deepEqual((await describeApp('test.shelf', world())).spaces, [])
})

test('collectionUse counts the accounts that hold a record type', async () => {
  const net = fakeNet({ http: { [reposUrl('test.shelf.item')]: { repos: [{ did: 'did:plc:a' }, { did: 'did:plc:b' }, { did: 'did:plc:c' }] } } })
  assert.deepEqual(await collectionUse('test.shelf.item', net), { collection: 'test.shelf.item', accounts: 3, more: false, sample: ['did:plc:a', 'did:plc:b', 'did:plc:c'] })
})

test('collectionUse says when there are more accounts than it counted', async () => {
  const repos = Array.from({ length: 500 }, (_, i) => ({ did: `did:plc:n${i}` }))
  const net = fakeNet({ http: { [reposUrl('test.shelf.item')]: { repos, cursor: 'next' } } })
  const use = await collectionUse('test.shelf.item', net)
  assert.equal(use.accounts, 500)
  assert.equal(use.more, true)
  assert.equal(use.sample.length, 5)
})

test('collectionUse refuses something that is not a record type name', async () => {
  await assert.rejects(collectionUse('not an nsid', fakeNet()), (err) => err.code === 'InvalidNsid')
})
