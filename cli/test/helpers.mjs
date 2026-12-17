// A stand-in network for tests: DNS TXT answers and HTTP responses by exact URL.
// Anything not listed behaves like the real network would for a missing name
// or path, so tests exercise the same failure branches the tool meets live.

export function fakeNet({ txt = {}, http = {} } = {}) {
  const requests = []
  return {
    requests,
    plcUrl: 'https://plc.test',
    relayUrl: 'https://relay.test',
    appsDirectoryUrl: 'https://apps.test',
    schemaSearchUrl: 'https://schemas.test',
    resolveTxt: async (name) => {
      if (!(name in txt)) {
        const err = new Error(`queryTxt ENOTFOUND ${name}`)
        err.code = 'ENOTFOUND'
        throw err
      }
      return txt[name].map((value) => [value])
    },
    fetch: async (url, init) => {
      const key = String(url)
      requests.push({ url: key, method: init?.method ?? 'GET', body: init?.body })
      const hit = http[key]
      if (hit === undefined) return new Response('Not Found', { status: 404 })
      if (hit instanceof Error) throw hit
      if (typeof hit === 'function') return hit(key, init)
      if (hit instanceof Response) return hit.clone()
      if (typeof hit === 'string') return new Response(hit)
      return Response.json(hit)
    },
  }
}

export function didDoc({ did, handle, pds, alsoKnownAs = [] }) {
  return {
    id: did,
    alsoKnownAs: [...(handle ? [`at://${handle}`] : []), ...alsoKnownAs],
    service: pds ? [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: pds }] : [],
  }
}

export function xrpcError(error, message = error, status = 400) {
  return Response.json({ error, message }, { status })
}

export function getRecordUrl(pds, repo, collection, rkey) {
  const q = new URLSearchParams({ repo, collection, rkey })
  return `${pds}/xrpc/com.atproto.repo.getRecord?${q}`
}
