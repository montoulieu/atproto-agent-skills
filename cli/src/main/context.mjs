// Runtime context factory for CLI commands and dynamically loaded command
// modules: store lifecycle, OAuth sessions, write budget, write dependencies,
// and identity/handle resolution helpers.

import { realNet } from '../net.mjs'
import { openStore, defaultStateDir } from '../store.mjs'
import { describeIdentity } from '../identity.mjs'
import { resolveLexicon, validateRecord, isNotPublished } from '../lexicon.mjs'
import { isDid } from '../syntax.mjs'
import { appendEntry, countSince } from '../journal.mjs'
import { AtagentError, UsageError } from '../errors.mjs'
import * as oauth from '../oauth.mjs'
import * as spaces from '../spaces.mjs'
import { parseDuration, parseSince, parseFields, scopeFromFlags, readJsonInput, loadSchemas } from './parse.mjs'

const WRITE_BUDGET = 100
const WRITE_WINDOW_MS = 10 * 60_000

function resolveKeychainMode(io, env) {
  if (io.keychain !== undefined) return io.keychain
  const mode = String(env.ATAGENT_KEYCHAIN ?? '').toLowerCase()
  if (mode === 'off') return false
  return ['on', 'required', 'auto'].includes(mode) || (!io.net && Boolean(env.PATH)) ? 'os' : false
}

// The signed-in account that will act. Says who it is before anything happens.
async function openSessionFor(as, { io, getStore, env, stderr }) {
  const session = io.openSession
    ? await io.openSession(as)
    : await oauth.openSession(oauth.pickAccount(await getStore(), as), { store: await getStore(), env })
  stderr(session.handle ? `acting as ${session.handle} (${session.did})\n` : `acting as ${session.did} (no verified handle)\n`)
  return session
}

// Reading a Space always takes a sign-in, unlike reading public records.
async function openSpaceSession(space, getSession, as) {
  try {
    return await getSession(as)
  } catch (err) {
    if (err?.code === 'NotSignedIn') {
      err.hint = `Private data needs a sign-in the person approves. Ask them, then: atagent login <handle> --space ${space ?? '<Space address or type>'} --read`
    }
    throw err
  }
}

// A loop that will not stop looks like this from the outside: write after
// write. Past what one job usually takes, the person has to say go on.
// Every command that changes something goes through here first; a raw call
// to a named server is made by no account, and those count together.
async function checkWriteBudget(getStore, session, flags, io) {
  if (flags.bulk || flags['dry-run']) return
  const made = countSince(await getStore(), session.did ?? '', new Date((io.now?.() ?? new Date()).getTime() - WRITE_WINDOW_MS))
  if (made < WRITE_BUDGET) return
  const by = session.did ? 'This account has' : 'Raw calls with --host, made by no account, have'
  throw new AtagentError(
    'WriteBudget',
    `${by} made ${made} changes through atagent in the last ${WRITE_WINDOW_MS / 60_000} minutes, more than one job usually takes.`,
    'Nothing was sent. Stop and tell the person what has been written (atagent log --since 10m). If they want the rest done, add --bulk.',
  )
}

// A Space type's own declaration says which collections belong in it.
async function declaredCollectionsFor(type, schemas, net) {
  const published = await resolveLexicon(type, net).then(
    (found) => found.schema,
    (err) => {
      if (isNotPublished(err)) return undefined
      throw err
    },
  )
  const main = (published ?? schemas.find((schema) => schema.id === type))?.defs?.main
  return main?.type === 'space' && Array.isArray(main.collections) ? main.collections : []
}

function buildWriteDeps({ session, schemas, io, net, log }) {
  // One reading of a Space serves both checks made around a write.
  const opened = new Map()
  const openSpace = (space) => {
    if (!opened.has(space)) opened.set(space, spaces.openSpace({ space, session, net }))
    return opened.get(space)
  }
  return {
    session,
    now: io.now,
    // For a write the published schema decides; a local file only fills in
    // for one that is not published.
    validate: (input) => validateRecord({ ...input, schemas, preferPublished: true }, net),
    log,
    declaredCollections: (type) => declaredCollectionsFor(type, schemas, net),
    openSpace,
    spaceAccess: (space) => spaces.spaceAccess({ space, session, net, open: openSpace }),
  }
}

// A handle is confirmed only when the account it points at claims it back.
const typedHandle = (input) => !isDid(String(input).replace(/^at:\/\//, '').replace(/^@/, ''))

function noteUnconfirmedHandle(input, who, stderr) {
  if (typedHandle(input) && !who.handleVerified) {
    stderr(`note: ${who.handle} points at ${who.did}, but that account does not claim the handle, so it is not confirmed. Check the DID with the person before relying on it.\n`)
  }
}

// An account to act on (add to a Space). An unconfirmed handle is refused.
async function resolveVerifiedDid(input, net) {
  if (!input) throw new UsageError('Give a handle or a DID.')
  const who = await describeIdentity(input, net)
  if (typedHandle(input) && !who.handleVerified) {
    throw new AtagentError(
      'HandleUnverified',
      `${who.handle} points at ${who.did}, but that account does not claim the handle.`,
      `Nothing was changed. Whoever controls the domain chose that DID. Ask the person which account they mean and use its DID (${who.did} only if they confirm it).`,
    )
  }
  return who
}

async function resolveActor(input, net, stderr) {
  if (!input) throw new UsageError('Give a handle or a DID.')
  const who = await describeIdentity(input, net)
  noteUnconfirmedHandle(input, who, stderr)
  if (!who.pds) throw new AtagentError('NoServer', `${who.did} has no server (PDS) in its DID document.`)
  return who
}

/**
 * Create the per-invocation runtime helpers and command module context builder.
 *
 * @param {object} [io={}] - Optional I/O, network, clock, and session overrides.
 * @param {string} version - Current atagent version string.
 * @returns {object} Runtime helpers, lifecycle controls, and contextFor builder.
 */
export function createRuntime(io = {}, version) {
  const env = io.env ?? process.env
  const net = io.net ?? realNet(env)
  const stdout = io.stdout ?? ((s) => process.stdout.write(s))
  const stderr = io.stderr ?? ((s) => process.stderr.write(s))
  const print = (value) => stdout(JSON.stringify(value, null, 2) + '\n')

  let store
  let flags = {}

  const useKeychain = resolveKeychainMode(io, env)
  const getStore = async () => (store ??= await openStore(defaultStateDir(env), { now: io.now?.(), keychain: useKeychain, env, onNote: stderr }))
  const getSession = (as) => openSessionFor(as, { io, getStore, env, stderr })
  const log = async (entry) => appendEntry(await getStore(), entry)
  const withinBudget = (session) => checkWriteBudget(getStore, session, flags, io)
  const writeDeps = async (session, schemas) => buildWriteDeps({ session, schemas, io, net, log })
  const spaceSession = (space) => openSpaceSession(space, getSession, flags.as)
  const noteUnconfirmed = (input, who) => noteUnconfirmedHandle(input, who, stderr)
  const didOf = (input) => resolveVerifiedDid(input, net)
  const actor = (input) => resolveActor(input, net, stderr)

  // What a command kept in its own module gets to work with (src/commands.mjs).
  const contextFor = () => ({
    env,
    net,
    io,
    flags,
    print,
    stdout,
    stderr,
    getStore,
    getSession,
    spaceSession,
    log,
    withinBudget,
    writeDeps,
    actor,
    didOf,
    noteUnconfirmed,
    readJsonInput: (source) => readJsonInput(source, io),
    loadSchemas,
    parseDuration,
    parseSince,
    parseFields,
    scopeFromFlags,
    now: () => io.now?.() ?? new Date(),
    AtagentError,
    UsageError,
    VERSION: version,
  })

  return {
    env,
    net,
    io,
    stdout,
    stderr,
    print,
    getStore,
    getSession,
    spaceSession,
    log,
    withinBudget,
    writeDeps,
    actor,
    didOf,
    noteUnconfirmed,
    contextFor,
    setFlags: (next) => {
      flags = next
    },
    close: () => {
      store?.close()
    },
  }
}
