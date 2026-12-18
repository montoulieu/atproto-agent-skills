// Public facade for discovering existing atproto apps, inspecting what they
// publish, and checking whether accounts use their record types.
//
// An app on atproto describes itself on the network: the domain behind its
// record type names says (in DNS) which account publishes its schemas, and
// that account's repository holds them, along with an optional profile.
//
// What is checked and what is not:
//   - schemas are only listed when the DNS authority for their name points at
//     the account they were read from;
//   - descriptions and the profile are the publisher's own words;
//   - app listings from a directory are passed on unchecked, as leads.
//
// Implementation is organized under `./apps/`:
//   - `publisher.mjs` DNS publisher resolution, schema listing, profile read, `describeApp`
//   - `search.mjs`    relay adoption counts (`collectionUse`), directory search (`findApps`)

/** Resolves an app by NSID, namespace, or domain and summarizes its verified schemas and profile. */
export { describeApp } from './apps/publisher.mjs'

/** Counts accounts using a record type and searches directories for matching apps and schemas. */
export { collectionUse, findApps } from './apps/search.mjs'
