// Synthetic account-wide push source, MCP subscription and cleanup tests.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { connect, handshake, META, deferred } from './support/mcp-fixture.mjs'

const uri = 'atagent://notifications'
const methods = (client, method) => client.lines.map(JSON.parse).filter(m => m.method === method)
const updates = client => methods(client, 'notifications/resources/updated')
const tick = () => new Promise(resolve => setImmediate(resolve))

function fixture(actor) {
  const bus = new EventEmitter()
  const allowed = new Set(['page-a', 'page-b'])
  const source = {
    async read() { return { status: 'ready' } },
    subscribe({ signal, onChange }) {
      const listener = event => onChange(event)
      bus.on('change', listener)
      signal.addEventListener('abort', () => bus.off('change', listener), { once: true })
    },
    async authorize(event) {
      return event.actor === actor && allowed.has(event.page)
    },
  }
  return { bus, allowed, source, push: (id, page, who = actor) => bus.emit('change', { id, page, actor: who }) }
}

test('legacy opt-in receives aggregate push hints, deduplicated and access checked', async () => {
  const f = fixture('alice')
  const client = connect({ commands: [], notificationSource: f.source })
  const init = await handshake(client)
  assert.deepEqual(init.result.capabilities.resources, { subscribe: true })
  assert.equal(f.bus.listenerCount('change'), 0)
  assert.equal((await client.request('resources/list')).result.resources[0].uri, uri)
  assert.equal((await client.request('resources/subscribe', { uri: 'wrong' })).error.code, -32602)
  await client.request('resources/subscribe', { uri })
  await client.request('resources/subscribe', { uri })
  assert.equal(f.bus.listenerCount('change'), 1)
  f.push('1', 'page-a')
  f.push('1', 'page-a')
  f.push('2', 'page-b')
  f.push('3', 'page-b', 'bob')
  f.allowed.delete('page-a')
  f.push('4', 'page-a')
  // authorization is asynchronous; allow pending deliveries to settle.
  await tick()
  assert.equal(updates(client).length, 2)
  assert.deepEqual(updates(client).map(m => m.params), [{ uri }, { uri }])
  await client.request('resources/unsubscribe', { uri })
  assert.equal(f.bus.listenerCount('change'), 0)
  f.push('5', 'page-b')
  await tick()
  assert.equal(updates(client).length, 2)
  await client.close()
})

test('modern listen correlates notifications and cleans up on cancellation', async () => {
  const f = fixture('alice')
  const client = connect({ commands: [], notificationSource: f.source })
  const discovery = await client.request('server/discover', { _meta: META })
  assert.equal(discovery.result.capabilities.resources.subscribe, true)
  client.request('subscriptions/listen', { _meta: META, notifications: { resourceSubscriptions: [uri], toolsListChanged: true } }, 'listen')
  await client.request('ping', { _meta: META })
  const ack = methods(client, 'notifications/subscriptions/acknowledged')[0]
  assert.deepEqual(ack.params.notifications, { resourceSubscriptions: [uri] })
  assert.equal(ack.params._meta['io.modelcontextprotocol/subscriptionId'], 'listen')
  f.push('1', 'page-a')
  await tick()
  assert.equal(updates(client)[0].params._meta['io.modelcontextprotocol/subscriptionId'], 'listen')
  client.notify('notifications/cancelled', { requestId: 'listen' })
  await client.request('ping', { _meta: META })
  assert.equal(f.bus.listenerCount('change'), 0)
  await client.close()
})

test('disconnect drops in-flight authorization and removes the source listener', async () => {
  const f = fixture('alice')
  const gate = deferred()
  f.source.authorize = () => gate.promise
  const client = connect({ commands: [], notificationSource: f.source })
  await handshake(client)
  await client.request('resources/subscribe', { uri })
  f.push('1', 'page-a')
  await client.close()
  gate.resolve(true)
  await tick()
  assert.equal(updates(client).length, 0)
  assert.equal(f.bus.listenerCount('change'), 0)
})

test('two account connections share a push stream without sharing access', async () => {
  const f = fixture('alice')
  const other = fixture('bob')
  other.source.subscribe = f.source.subscribe
  const alice = connect({ commands: [], notificationSource: f.source })
  const bob = connect({ commands: [], notificationSource: other.source })
  await handshake(alice)
  await handshake(bob)
  await alice.request('resources/subscribe', { uri })
  await bob.request('resources/subscribe', { uri })
  f.push('1', 'page-a')
  f.push('2', 'page-b', 'bob')
  await tick()
  assert.equal(updates(alice).length, 1)
  assert.equal(updates(bob).length, 1)
  f.source.authorize = async () => { throw new Error('grant revoked') }
  f.push('3', 'page-b')
  await tick()
  assert.equal(updates(alice).length, 1)
  await alice.close()
  assert.equal(f.bus.listenerCount('change'), 1)
  await bob.close()
  assert.equal(f.bus.listenerCount('change'), 0)
})

test('resource read and incompatible methods preserve ordinary tools', async () => {
  const f = fixture('alice')
  const client = connect({ commands: [], notificationSource: f.source })
  await handshake(client)
  const result = await client.request('resources/read', { uri })
  assert.deepEqual(JSON.parse(result.result.contents[0].text), { status: 'ready' })
  assert.equal((await client.request('subscriptions/listen', { notifications: { resourceSubscriptions: [uri] } })).error.code, -32601)
  assert.equal((await client.request('resources/subscribe', { uri, _meta: META })).error.code, -32601)
  assert.ok((await client.request('tools/list')).result.tools)
  await client.close()
})

test('modern disconnect removes listener without hanging', async () => {
  const f = fixture('alice')
  const client = connect({ commands: [], notificationSource: f.source })
  client.request('subscriptions/listen', { _meta: META, notifications: { resourceSubscriptions: [uri] } }, 'listen')
  await client.request('ping', { _meta: META })
  assert.equal(f.bus.listenerCount('change'), 1)
  await client.close()
  assert.equal(f.bus.listenerCount('change'), 0)
})
