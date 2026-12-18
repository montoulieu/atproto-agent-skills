// CLI tests for raw XRPC calls (atagent call), call safety refusals,
// proxied RPC permission checks, audit logging of raw calls, and scope building.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { xrpcUrl } from '../src/xrpc.mjs'
import { fakeNet } from './helpers.mjs'
import { NOTE, world, atagent, fakeSession } from './support/main-fixture.mjs'

const APPVIEW = 'did:web:api.bsky.app#bsky_appview'
const TIMELINE_SCOPE = 'atproto rpc:app.bsky.feed.getTimeline?aud=did:web:api.bsky.app%23bsky_appview'

test('scope builds the smallest scope string for the collections named', async () => {
  const { stdout } = await atagent(['scope', '--create', 'buzz.bookhive.book', '--write', NOTE])
  assert.equal(stdout.trim(), `atproto repo:buzz.bookhive.book?action=create repo:${NOTE}`)
})

test('scope --scope adds atproto when omitted', async () => {
  const { code, stdout } = await atagent(['scope', '--scope', 'space:*?action=read', '--broad'])
  assert.equal(code, 0)
  assert.equal(stdout.trim(), 'atproto space:*?action=read')
})

test('call query goes to the named host without signing in', async () => {
  const net = world({ [xrpcUrl('https://api.test', 'app.example.getThing', { id: '7' })]: { thing: 7 } })
  const { json } = await atagent(['call', 'query', 'app.example.getThing', 'id=7', '--host', 'https://api.test'], { net })
  assert.deepEqual(json, { thing: 7 })
})

test('call refuses to write records behind the guarded commands', async () => {
  const { code, error } = await atagent(
    ['call', 'procedure', 'com.atproto.repo.createRecord', 'repo=x', '--confirm'],
    { session: fakeSession() },
  )
  assert.equal(code, 1)
  assert.equal(error.error, 'UseGuardedWrite')
})

test('call procedure needs --confirm, sends typed fields, and is logged', async () => {
  const session = fakeSession()
  const refused = await atagent(['call', 'procedure', 'app.example.ping', 'n:=3'], { session })
  assert.equal(refused.error.error, 'ConfirmNeeded')
  const done = await atagent(['call', 'procedure', 'app.example.ping', 'n:=3', 'name=x', '--confirm'], { session })
  assert.deepEqual(done.json.body, { n: 3, name: 'x' })
  const log = await atagent(['log'], { home: done.home })
  assert.equal(log.json[0].op, 'call')
  assert.equal(log.json[0].nsid, 'app.example.ping')
})

// --- raw calls that would go around the tool's own rules ---

test('call refuses every method that writes records, whichever way it is asked', async () => {
  for (const nsid of ['com.atproto.repo.applyWrites', 'com.atproto.repo.importRepo', 'com.atproto.space.putRecord', 'com.atproto.space.clearRecords']) {
    const { error } = await atagent(['call', 'procedure', nsid, '--confirm'], { session: fakeSession() })
    assert.equal(error.error, 'UseGuardedWrite', nsid)
  }
  const clear = await atagent(['call', 'procedure', 'com.atproto.space.clearRecords', '--confirm'], { session: fakeSession() })
  assert.match(clear.error.hint, /--mine/)
})

test('call refuses to manage a Space, and points at the commands that confirm and log', async () => {
  for (const nsid of ['com.atproto.space.createSpace', 'com.atproto.space.updateSpace', 'com.atproto.space.deleteSpace', 'com.atproto.memberspace.putMembers', 'com.atproto.memberspace.removeMembers']) {
    const { error } = await atagent(['call', 'procedure', nsid, '--confirm'], { session: fakeSession() })
    assert.equal(error.error, 'UseSpaceCommand', nsid)
    assert.match(error.hint, /atagent space/)
  }
})

test('call refuses a method that would print a credential, as a query or a procedure', async () => {
  const session = fakeSession()
  for (const [kind, nsid] of [
    ['query', 'com.atproto.server.getServiceAuth'],
    ['procedure', 'com.atproto.server.createSession'],
    ['procedure', 'com.atproto.server.createAppPassword'],
    ['query', 'com.atproto.space.getDelegationToken'],
    ['procedure', 'com.atproto.identity.signPlcOperation'],
  ]) {
    const { error } = await atagent(['call', kind, nsid, '--confirm'], { session })
    assert.equal(error.error, 'SecretRefused', nsid)
  }
  const direct = await atagent(['call', 'procedure', 'com.atproto.server.createSession', 'identifier=a', 'password=b', '--host', 'https://pds.test', '--confirm'])
  assert.equal(direct.error.error, 'SecretRefused')
  assert.equal(session.calls?.length ?? 0, 0)
})

test("call refuses to change the account itself: its name, keys, sign-in or existence", async () => {
  for (const nsid of [
    'com.atproto.server.deactivateAccount',
    'com.atproto.server.deleteAccount',
    'com.atproto.server.requestAccountDelete',
    'com.atproto.server.updateEmail',
    'com.atproto.identity.updateHandle',
    'com.atproto.identity.submitPlcOperation',
    'com.atproto.admin.updateAccountHandle',
  ]) {
    const { error } = await atagent(['call', 'procedure', nsid, '--confirm'], { session: fakeSession() })
    assert.equal(error.error, 'AccountLevel', nsid)
    assert.match(error.hint, /themselves/)
  }
})

test('call still makes an ordinary raw call', async () => {
  const session = fakeSession()
  const res = await atagent(['call', 'procedure', 'app.example.ping', 'n:=3', '--confirm'], { session })
  assert.equal(res.code, 0, res.stderr)
})

// --- permissions for calling an app's own API ---

test('scope builds the permission for calling one method on one service', async () => {
  const one = await atagent(['scope', '--rpc', 'app.bsky.feed.getTimeline', '--aud', APPVIEW])
  assert.equal(one.stdout.trim(), TIMELINE_SCOPE)
  const mixed = await atagent(['scope', '--create', 'app.bsky.feed.post', '--rpc', 'app.bsky.feed.getTimeline', '--aud', APPVIEW, '--blob', 'image/*'])
  assert.equal(mixed.stdout.trim(), `atproto repo:app.bsky.feed.post?action=create rpc:app.bsky.feed.getTimeline?aud=did:web:api.bsky.app%23bsky_appview blob:image/*`)
  assert.equal((await atagent(['scope', '--rpc', 'app.bsky.feed.getTimeline'])).code, 2)
})

test('scope and login check a permission string typed by hand', async () => {
  const unknown = await atagent(['scope', '--scope', 'atproto banana:everything'])
  assert.equal(unknown.error.error, 'InvalidScope')
  const wide = await atagent(['scope', '--scope', 'atproto transition:generic'])
  assert.equal(wide.error.error, 'BroadScope')
  const agreed = await atagent(['scope', '--scope', 'atproto transition:generic', '--broad'])
  assert.equal(agreed.stdout.trim(), 'atproto transition:generic')
  const login = await atagent(['login', 'alice.test', '--scope', 'atproto identity:*', '--no-open'])
  assert.equal(login.error.error, 'AccountLevel')
})

test('a proxied call is checked against the sign-in before anything is sent', async () => {
  const session = fakeSession({ scope: 'atproto repo:buzz.bookhive.book' })
  const refused = await atagent(['call', 'query', 'app.bsky.feed.getTimeline', '--proxy', APPVIEW], { session })
  assert.equal(refused.error.error, 'ScopeMissing')
  assert.ok(refused.error.hint.includes('rpc:app.bsky.feed.getTimeline?aud=did:web:api.bsky.app%23bsky_appview'), refused.error.hint)
  assert.equal(session.calls.length, 0)

  const allowed = fakeSession({ scope: TIMELINE_SCOPE })
  const ok = await atagent(['call', 'query', 'app.bsky.feed.getTimeline', 'limit:=5', '--proxy', APPVIEW], { session: allowed })
  assert.equal(ok.code, 0, ok.stderr)
  assert.equal(allowed.calls[0].headers['atproto-proxy'], APPVIEW)
})

test('--proxy has to name a service, not just an account', async () => {
  const res = await atagent(['call', 'query', 'app.bsky.feed.getTimeline', '--proxy', 'did:web:api.bsky.app'], { session: fakeSession() })
  assert.equal(res.code, 2)
  assert.match(res.stderr, /did:web:example\.com#service_id|DID#ID/)
})

test('the raw-call refusals do not depend on how the method name is capitalised', async () => {
  for (const [nsid, code] of [
    ['com.atproto.repo.createrecord', 'UseGuardedWrite'],
    ['COM.atproto.repo.applyWrites', 'UseGuardedWrite'],
    ['com.atproto.space.ClearRecords', 'UseGuardedWrite'],
    ['com.atproto.server.createsession', 'SecretRefused'],
    ['com.atproto.Space.deleteSpace', 'UseSpaceCommand'],
    ['com.atproto.identity.UpdateHandle', 'AccountLevel'],
  ]) {
    const session = fakeSession()
    const { error } = await atagent(['call', 'procedure', nsid, '--confirm'], { session })
    assert.equal(error?.error, code, nsid)
    assert.equal(session.calls.length, 0)
  }
})

// --- raw calls leave a full trace ---

test('a raw call is logged with what was sent, also when it went to a named server', async () => {
  const session = fakeSession()
  const first = await atagent(['call', 'procedure', 'app.example.ping', 'n:=3', 'note=hi', '--confirm'], { session })
  assert.equal(first.code, 0, first.stderr)
  const net = fakeNet({ http: { 'https://svc.test/xrpc/app.example.poke': { ok: true } } })
  const second = await atagent(['call', 'procedure', 'app.example.poke', 'x=1', '--host', 'https://svc.test', '--confirm'], { net, home: first.home })
  assert.equal(second.code, 0, second.stderr)
  const log = (await atagent(['log'], { home: first.home })).json
  assert.equal(log.length, 2)
  assert.deepEqual(log[0].fields, { n: 3, note: 'hi' })
  assert.equal(log[1].nsid, 'app.example.poke')
  assert.equal(log[1].host, 'https://svc.test')
  assert.equal(log[1].as, null)
})

test('a raw call whose answer was lost is logged as unknown, not forgotten', async () => {
  const session = fakeSession()
  session.call = async () => {
    throw new TypeError('fetch failed')
  }
  const res = await atagent(['call', 'procedure', 'app.example.ping', '--confirm'], { session })
  assert.equal(res.error.error, 'OutcomeUnknown')
  const log = (await atagent(['log'], { home: res.home })).json
  assert.equal(log.length, 1)
  assert.equal(log[0].outcome, 'unknown')
})

test('a raw call that answers with something other than JSON says what came back', async () => {
  const session = fakeSession()
  session.call = async () => ({ notJson: true, contentType: 'image/png', bytes: 2048 })
  const net = fakeNet({ http: { 'https://svc.test/xrpc/app.example.getPicture': new Response(new Uint8Array(2048), { headers: { 'content-type': 'image/png' } }) } })
  const res = await atagent(['call', 'query', 'app.example.getPicture', '--host', 'https://svc.test'], { net })
  assert.equal(res.code, 0, res.stderr)
  assert.deepEqual(res.json, { notJson: true, contentType: 'image/png', bytes: 2048, note: 'The answer is not JSON, so it is not shown.' })
})

test('a raw call cannot upload a file', async () => {
  const { error } = await atagent(['call', 'procedure', 'com.atproto.repo.uploadBlob', '--confirm'], { session: fakeSession() })
  assert.equal(error.error, 'UseGuardedWrite')
  assert.match(error.hint, /blob upload/)
})
