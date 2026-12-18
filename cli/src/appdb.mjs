// Public facade for local per-app SQLite databases.
//
// On atproto an app's data lives in people's repositories, spread across many
// servers. To show or search it, an app needs its own copy to query. Each app
// gets one database file that mirrors the record collections it cares about,
// plus room for tables of its own and a cache:
//   records  one row per mirrored record: uri, did, collection, rkey, cid, value (JSON), synced_at
//   mirrors  which account/collection pairs are mirrored, and when they were last refreshed
//   cache    key, value (JSON), expires_at
// Anything else in the file belongs to the app.
//
// A mirror is a copy, not the authority. Before acting on something where
// permission or freshness matters, read the record again from its server.
//
// Implementation is organized under `./appdb/`:
//   - `open.mjs`     naming, paths, schema init, attach security check, create/list/drop
//   - `sync.mjs`     collection mirroring, full mirror refresh, streaming record writer
//   - `query.mjs`    read-only SQL queries, write SQL exec, and TTL-aware JSON cache
//   - `command.mjs`  `atagent db ...` CLI subcommand dispatcher

/** Path resolution, attach-restriction guard, and app database lifecycle operations. */
export { appDbPath, assertCannotAttach, createAppDb, listAppDbs, dropAppDb } from './appdb/open.mjs'

/** Mirror size limit, collection/full mirroring, and streaming record writer. */
export { DEFAULT_MAX_RECORDS, syncCollection, recordWriter, syncAll } from './appdb/sync.mjs'

/** Read-only queries, write-capable SQL execution, and TTL-aware JSON cache operations. */
export { queryAppDb, execAppDb, cacheSet, cacheGet, cacheDel } from './appdb/query.mjs'

/** CLI subcommand dispatcher for `atagent db ...`. */
export { command } from './appdb/command.mjs'
