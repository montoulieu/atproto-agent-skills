// CLI entry point for `atagent memory`: parses subcommands and flags,
// dispatches operations against the local SQLite memory store, and re-exports
// the public store and secret-detection helpers.

import { defaultStateDir } from '../store.mjs'
import { AtagentError, UsageError } from '../errors.mjs'
import { looksSecret, refuseSecret } from './memory/secrets.mjs'
import { memoryPath, openMemory, wordsOf } from './memory/store.mjs'
import { USAGE, HELP, GROUP, SUMMARY, OPTIONS, MAX_ARGS, ERRORS } from './memory/help.mjs'
import {
  checkKind,
  cleanText,
  cleanTopic,
  cleanTags,
  limitOf,
  sinceOf,
  forOf,
  notFound,
  importable,
  readImport,
  writeExport,
} from './memory/validate.mjs'

/** Re-exported helper returning the path to `memory.db` for an environment. */
export { memoryPath }

/** Re-exported helper inspecting text for patterns that look like a secret. */
export { looksSecret }

/** Re-exported helper opening or initializing the local SQLite memory store. */
export { openMemory }

const ALLOWED_FLAGS = {
  // --confirm is taken and changes nothing: no yes makes a secret fit.
  add: ['kind', 'about', 'tag', 'for', 'confirm'],
  search: ['kind', 'about', 'for', 'limit'],
  list: ['kind', 'about', 'for', 'since', 'limit'],
  get: [],
  update: ['kind', 'about', 'tag', 'confirm'],
  forget: ['about', 'confirm'],
  export: ['out'],
  import: [],
}

const CHECKED_FLAGS = ['kind', 'about', 'tag', 'for', 'limit', 'since', 'confirm', 'out']

function validateSubcommand(sub, flags) {
  if (!Object.hasOwn(ALLOWED_FLAGS, sub)) throw new UsageError(USAGE)
  // A flag the subcommand would ignore is a mistake worth hearing about.
  const allowed = ALLOWED_FLAGS[sub]
  const stray = CHECKED_FLAGS.find((f) => flags[f] !== undefined && !allowed.includes(f))
  if (stray) throw new UsageError(`"memory ${sub}" does not take --${stray}.\n${USAGE}`)
}

/** Command definition for `atagent memory`. */
export const command = {
  name: 'memory',
  group: GROUP,
  summary: SUMMARY,
  help: HELP,
  options: OPTIONS,
  maxArgs: MAX_ARGS,
  errors: ERRORS,
  async run(args, flags, ctx) {
    const [sub, ...rest] = args
    const kind = checkKind(flags.kind)
    validateSubcommand(sub, flags)

    const memory = await openMemory({ dir: defaultStateDir(ctx.env) })
    try {
      switch (sub) {
        case 'add': {
          const text = cleanText(rest[0])
          const about = cleanTopic(flags.about)
          const tags = cleanTags(flags.tag) ?? []
          refuseSecret(text, about, ...tags)
          const forDid = await forOf(flags.for, ctx)
          const item = memory.add({ kind: kind ?? 'note', about: about ?? null, tags, text, for: forDid ?? null, source: 'memory add' }, ctx.now())
          ctx.print({ item })
          return 0
        }
        case 'search': {
          if (!rest.length || !wordsOf(rest.join(' ')).length) throw new UsageError(`Give the words to look for.\n${USAGE}`)
          const forDid = await forOf(flags.for, ctx)
          const items = memory.search({ words: rest.join(' '), kind, about: cleanTopic(flags.about), forDid, limit: limitOf(flags) })
          ctx.print({ items, match: memory.fts ? 'full-text' : 'plain' })
          return 0
        }
        case 'list': {
          const forDid = await forOf(flags.for, ctx)
          const { items, total } = memory.list({ kind, about: cleanTopic(flags.about), forDid, since: sinceOf(flags.since, ctx), limit: limitOf(flags) })
          ctx.print({ items, total, more: total > items.length })
          return 0
        }
        case 'get': {
          if (!rest[0]) throw new UsageError(USAGE)
          const item = memory.get(rest[0])
          if (!item) throw notFound(rest[0])
          ctx.print({ item })
          return 0
        }
        case 'update': {
          const [id, given] = rest
          if (!id || given === undefined) throw new UsageError(USAGE)
          const text = cleanText(given)
          const about = cleanTopic(flags.about)
          const tags = cleanTags(flags.tag)
          refuseSecret(text, about, ...(tags ?? []))
          const changes = { text, ...(kind ? { kind } : {}), ...(about !== undefined ? { about } : {}), ...(tags !== undefined ? { tags } : {}) }
          const changed = memory.update(id, changes, ctx.now())
          if (!changed) throw notFound(id)
          ctx.print({ item: changed.after, previous: { text: changed.before.text } })
          return 0
        }
        case 'forget': {
          const [id] = rest
          const about = cleanTopic(flags.about)
          if (Boolean(id) === Boolean(about)) throw new UsageError(`Say what to forget: an id, or --about <topic>.\n${USAGE}`)
          let ids
          let what
          if (id) {
            const item = memory.get(id)
            if (!item) throw notFound(id)
            ids = [id]
            what = `the item ${id} ("${item.text}")`
          } else {
            ids = memory.list({ about, limit: Number.MAX_SAFE_INTEGER }).items.map((i) => i.id)
            what = `${ids.length} ${ids.length === 1 ? 'item' : 'items'} about "${about}"`
          }
          if (!flags.confirm && ids.length) {
            throw new AtagentError('ConfirmNeeded', `Forgetting deletes ${what} from this machine for good.`, 'Make sure this is what the person wants forgotten, then add --confirm. An exported copy is not touched.')
          }
          memory.forget(ids)
          ctx.print({ forgotten: ids })
          return 0
        }
        case 'export': {
          const items = memory.all()
          const file = { format: 'atagent-memory', version: 1, exportedAt: ctx.now().toISOString(), items }
          if (!flags.out) {
            ctx.print(file)
            return 0
          }
          await writeExport(flags.out, file)
          ctx.print({ saved: flags.out, items: items.length, note: 'This file holds everything in memory. It is readable by this user only; keep it that way, and delete it when it is no longer needed.' })
          return 0
        }
        case 'import': {
          if (!rest[0]) throw new UsageError(USAGE)
          const raw = await readImport(rest[0])
          let imported = 0
          let duplicates = 0
          const skipped = []
          raw.forEach((entry, index) => {
            const { item, reason } = importable(entry)
            if (!item) {
              skipped.push({ index, ...(typeof entry?.id === 'string' ? { id: entry.id } : {}), reason })
              return
            }
            if ((item.id && memory.has(item.id)) || memory.duplicate(item)) {
              duplicates++
              return
            }
            memory.add(item, ctx.now(), { id: item.id })
            imported++
          })
          ctx.print({ imported, duplicates, skipped })
          return 0
        }
      }
    } finally {
      memory.close()
    }
  },
}
