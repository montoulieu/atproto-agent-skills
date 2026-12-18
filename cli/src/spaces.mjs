// Public facade for atproto Spaces: private, access-controlled repositories.
//
// A Space has an owner (its "authority"), a type, and a key. Every member keeps
// their own records for the Space on their own server, verified against MACs
// made with that writer's key. Only the owner manages policy and membership.
//
// Implementation is organized under `./spaces/`:
//   - `policy.mjs`   policy/access/scope/owner checks, pagination, metadata helpers
//   - `sync.mjs`     cryptographically verified repo, op-log, and record readers
//   - `open.mjs`     host/KEM discovery, credential exchange, and Space reader
//   - `records.mjs`  Space listing, record reads, inspection, and access summary
//   - `manage.mjs`   create, membership, policy update, and delete mutations

/** Opens a Space with a signed credential and returns a verified reader. */
export { openSpace } from './spaces/open.mjs'

/** Lists or fetches Space records, lists reachable Spaces, inspects a Space, or checks read access. */
export { listSpaceRecords, getSpaceRecord, listSpaces, showSpace, spaceAccess } from './spaces/records.mjs'

/** Creates, updates membership or policy on, and deletes owner-managed Spaces. */
export { createSpace, setMember, removeMember, setSpacePolicy, deleteSpace } from './spaces/manage.mjs'
