// The real network, in the shape the other modules expect.
//
// Most addresses this tool fetches come out of someone else's data: a handle,
// a DID document, the server a document names. So a request goes only to a
// public https address, and is never redirected anywhere else.

import { resolveTxt, lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { AtagentError } from './errors.mjs'

const TIMEOUT_MS = 15_000

// Settings that point the tool away from the real network. They exist for the
// local test network; a run that uses one says so.
const TEST_SETTINGS = ['ATAGENT_PLC_URL', 'ATAGENT_ALLOW_HTTP', 'ATAGENT_LEXICON_AUTHORITY', 'ATAGENT_RELAY_URL', 'ATAGENT_APPS_URL', 'ATAGENT_SCHEMA_SEARCH_URL']

const LOCAL_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp)$/i

function isPrivateAddress(address) {
  const kind = isIP(address)
  if (kind === 4) {
    const [a, b] = address.split('.').map(Number)
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224
  }
  if (kind === 6) {
    const text = address.toLowerCase()
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text)
    if (mapped) return isPrivateAddress(mapped[1])
    return text === '::' || text === '::1' || /^f[cd]/.test(text) || /^fe[89ab]/.test(text) || text.startsWith('ff') || text.startsWith('64:ff9b:')
  }
  return false
}

function refused(url, why) {
  return new AtagentError(
    'AddressRefused',
    `Not fetching ${url.protocol}//${url.host}: ${why}.`,
    'This address came from an account or a server, not from the person. atagent reads only public https addresses. Nothing was sent.',
  )
}

async function assertPublic(url, lookup) {
  if (url.protocol !== 'https:') throw refused(url, 'it is not https')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw refused(url, 'it is a private or local address')
    return
  }
  if (LOCAL_NAMES.test(host) || !host.includes('.')) throw refused(url, 'it is a local name')
  let addresses
  try {
    addresses = await lookup(host, { all: true })
  } catch {
    return // The request itself will report that the name does not resolve.
  }
  // Checked just before the request, which resolves the name again: this
  // stops the ordinary case, not a server that changes its answer in between.
  if (addresses.some((entry) => isPrivateAddress(entry.address))) throw refused(url, 'its name points at a private or local address')
}

// A stream (WebSocket) is held to the same rule as a request: wss only, to a
// public address. The check is the one fetch makes, on the https form of the
// address; a WebSocket handshake never follows a redirect.
async function assertPublicSocket(url, lookup) {
  if (url.protocol !== 'wss:') throw refused(url, 'it is not wss')
  await assertPublic(new URL(url.href.replace(/^wss:/, 'https:')), lookup)
}

export function realNet(env = process.env, { fetch: send = fetch, lookup = dnsLookup, WebSocket: Socket = globalThis.WebSocket } = {}) {
  const local = Boolean(env.ATAGENT_ALLOW_HTTP)
  return {
    // Opens a WebSocket. It is returned as soon as it is made; its events say
    // when it opens, and whether it failed.
    openSocket: async (url, protocols) => {
      const target = new URL(String(url))
      if (!local) await assertPublicSocket(target, lookup)
      return new Socket(target.href, protocols)
    },
    plcUrl: (env.ATAGENT_PLC_URL ?? 'https://plc.directory').replace(/\/$/, ''),
    // A relay knows which accounts hold records of a given type.
    relayUrl: (env.ATAGENT_RELAY_URL ?? 'https://bsky.network').replace(/\/$/, ''),
    // Two directories used only for leads by "atagent find".
    appsDirectoryUrl: (env.ATAGENT_APPS_URL ?? 'https://agentapps.at').replace(/\/$/, ''),
    schemaSearchUrl: (env.ATAGENT_SCHEMA_SEARCH_URL ?? 'https://lexicon.garden').replace(/\/$/, ''),
    // For a test network with no DNS: the one account every schema is read
    // from, in place of each namespace's DNS record. Unset on the real network.
    lexiconAuthority: /^did:[a-z]+:[A-Za-z0-9._:%-]+$/.test(env.ATAGENT_LEXICON_AUTHORITY ?? '') ? env.ATAGENT_LEXICON_AUTHORITY : undefined,
    testSettings: TEST_SETTINGS.filter((name) => env[name]),
    resolveTxt,
    // A failure says which server it was for, so it can be reported as
    // "could not reach X" and not as a bare "fetch failed".
    fetch: async (url, init = {}) => {
      const target = new URL(String(url))
      if (!local) await assertPublic(target, lookup)
      let res
      try {
        res = await send(url, { signal: AbortSignal.timeout(TIMEOUT_MS), ...init, redirect: 'manual' })
      } catch (err) {
        err.host = target.host
        throw err
      }
      if (res.status >= 300 && res.status < 400) {
        const to = res.headers.get('location')
        const refusal = new AtagentError(
          'RedirectRefused',
          `${target.host} answered with a redirect${to ? ` to ${to}` : ''}, which was not followed.`,
          'atagent never follows a redirect: a server could use one to make it read from somewhere else. If the address was typed by hand, use the one it points to.',
        )
        // Where it pointed, for a caller that checks what it gets back (a file
        // named by its CID) and asks for it again, under the same rules.
        if (to && URL.canParse(to, target)) refusal.location = new URL(to, target).href
        throw refusal
      }
      return res
    },
  }
}
