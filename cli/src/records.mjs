// Public facade for guarded record writes to the public repository or a Space.
//
// Every write goes through the same gates, in this order:
//   1. it is the signed-in account's own record
//   2. the caller has said where it goes: acknowledged as public, or a Space
//   3. the grant covers this collection and action there
//   4. the record fits its Lexicon
// and then: the record key is made here, the write is read back, and it is
// logged with whatever it replaced so it can be undone.
//
// A Space owned by someone else adds two checks, because a server accepts a
// write to any such Space, whether or not it exists or lists the writer: the
// Space must be reachable before the write, and afterwards the result says
// whether the Space counts this account as a writer.
//
// Implementation is organized under `./records/`:
//   - `places.mjs` public/Space storage adapters, target location, foreign Space checks
//   - `checks.mjs` schema & timestamp validation, key selection, refusal & log helpers
//   - `ops.mjs`    create, update, delete, and journal-backed undo operations
//
// deps: { session, validate, log, declaredCollections?, openSpace?, spaceAccess? }
//   session             { did, scope, call(kind, nsid, { params, body }) }
//   validate            async ({ collection, record }) => { valid, error?, unresolved? }
//   log                 async (entry) => entry with an id
//   declaredCollections async (spaceType) => the collections that type declares
//   openSpace           async (space) => { writers() }, or throws SpaceUnreachable
//   spaceAccess         async (space) => { open, whoCanRead?, why?, detail? }

/** Timestamp drift check and undeclared-field notice shared with read/check commands. */
export { createdAtProblem, UNDECLARED_NOTE } from './records/checks.mjs'

/** Guarded record creation, replacement, deletion, and journal-backed undo. */
export { createRecord, updateRecord, deleteRecord, undoEntry } from './records/ops.mjs'
