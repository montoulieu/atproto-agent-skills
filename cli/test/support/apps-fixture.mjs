// Shared app-discovery test fixture: mock publisher network, schema record
// builders, and XRPC URL helpers for cli/test/apps*.test.mjs.

import { xrpcUrl } from '../../src/xrpc.mjs'
import { fakeNet, didDoc, getRecordUrl } from '../helpers.mjs'

export const PUB = 'did:plc:pub111'
export const OTHER = 'did:plc:other222'
export const PDS = 'https://pds.test'
export const SCHEMAS = 'com.atproto.lexicon.schema'

export const schema = (id, main) => ({
  uri: `at://${PUB}/${SCHEMAS}/${id}`,
  cid: `cid-${id}`,
  value: { $type: SCHEMAS, lexicon: 1, id, defs: main ? { main } : { thing: { type: 'object', properties: {} } } },
})

export const listUrl = (cursor) => xrpcUrl(PDS, 'com.atproto.repo.listRecords', { repo: PUB, collection: SCHEMAS, limit: 100, cursor })

export const reposUrl = (collection, limit = 500) => xrpcUrl('https://relay.test', 'com.atproto.sync.listReposByCollection', { collection, limit })

export const profile = {
  $type: 'community.lexicon.app.profile',
  name: 'Shelf',
  description: 'Track the games you own.',
  links: [
    { uri: 'https://shelf.test/privacy', role: 'community.lexicon.app.defs#linkRolePrivacyPolicy', label: 'Privacy' },
    { uri: 'https://shelf.test', role: 'community.lexicon.app.defs#linkRoleWebsite', label: 'Website' },
  ],
}

// An app at shelf.test that publishes test.shelf.* schemas over two pages,
// with one deeper namespace (test.shelf.catalog.*) that has its own authority.
export function world({ txt = {}, http = {} } = {}) {
  return fakeNet({
    txt: {
      '_lexicon.shelf.test': [`did=${PUB}`],
      '_lexicon.catalog.shelf.test': [`did=${PUB}`],
      '_atproto.shelf.test': [`did=${PUB}`],
      ...txt,
    },
    http: {
      [`https://plc.test/${PUB}`]: didDoc({ did: PUB, handle: 'shelf.test', pds: PDS }),
      [listUrl()]: {
        records: [
          schema('test.shelf.item', { type: 'record', key: 'tid', description: 'A game the person owns.', record: { type: 'object', properties: {} } }),
          schema('test.shelf.searchGames', { type: 'query', description: 'Find games in the catalogue. No sign-in needed.' }),
          schema('test.shelf.defs'),
        ],
        cursor: 'p2',
      },
      [listUrl('p2')]: {
        records: [
          schema('test.shelf.importList', { type: 'procedure', description: 'Import a list.' }),
          schema('test.shelf.auth', {
            type: 'permission-set',
            title: 'Full Shelf',
            detail: 'Manage your shelf',
            permissions: [{ type: 'permission', resource: 'repo', collection: ['test.shelf.item'], action: ['create', 'update'] }],
          }),
          schema('test.shelf.catalog.game', { type: 'record', key: 'any', description: 'A game in the shared catalogue.' }),
          schema('test.other.thing', { type: 'record', key: 'tid', description: 'Something else this account publishes.' }),
        ],
        cursor: 'p3',
      },
      [listUrl('p3')]: { records: [] },
      [getRecordUrl(PDS, PUB, 'community.lexicon.app.profile', 'self')]: { uri: 'x', cid: 'y', value: profile },
      ...http,
    },
  })
}
