import { test } from 'node:test'
import assert from 'node:assert/strict'
import { includeAllows, rpcAllows } from '../src/scope.mjs'

const CHAT = 'did:web:api.bsky.chat#bsky_chat'

test('includeAllows a permission set granted by name, with no audience of its own', () => {
  const granted = 'atproto include:org.atgrp.authParticipate'
  assert.equal(includeAllows(granted, { set: 'org.atgrp.authParticipate' }), true)
  assert.equal(includeAllows(granted, { set: 'org.atgrp.authManageAdmin' }), false)
})

test('includeAllows a set that takes its audience only for that audience', () => {
  const granted = 'atproto include:chat.bsky.authFullChatClient?aud=did:web:api.bsky.chat%23bsky_chat'
  assert.equal(includeAllows(granted, { set: 'chat.bsky.authFullChatClient', aud: CHAT }), true)
  assert.equal(includeAllows(granted, { set: 'chat.bsky.authFullChatClient', aud: 'did:web:elsewhere.example#bsky_chat' }), false)
  assert.equal(includeAllows('atproto include:chat.bsky.authFullChatClient', { set: 'chat.bsky.authFullChatClient', aud: CHAT }), false)
})

test('includeAllows refuses when there is no grant at all', () => {
  assert.equal(includeAllows(undefined, { set: 'org.atgrp.authParticipate' }), false)
  assert.equal(includeAllows('atproto repo:a.b.c', { set: 'org.atgrp.authParticipate' }), false)
})

test('a set the server has already expanded is read by rpcAllows as before', () => {
  const expanded = 'atproto rpc?lxm=org.atgrp.requestJoin&lxm=org.atgrp.leaveGroup&aud=*'
  assert.equal(rpcAllows(expanded, { nsid: 'org.atgrp.leaveGroup', aud: 'did:web:groups.example.com#atgrp' }), true)
  assert.equal(rpcAllows(expanded, { nsid: 'org.atgrp.internal.listMembers', aud: 'did:web:groups.example.com#atgrp' }), false)
})

test('includedSets and includeAllows read an include: grant the same way', async () => {
  const { includedSets } = await import('../src/scope.mjs')
  const CHAT = 'did:web:api.bsky.chat#bsky_chat'
  const two = 'include:chat.bsky.authFullChatClient?aud=did:web:api.bsky.chat%23bsky_chat&aud=did:web:other.example%23x'
  const any = 'include:chat.bsky.authFullChatClient?aud=*'
  const none = 'include:org.atgrp.authParticipate'
  const granted = `atproto ${two} ${any} ${none} include:not_an_nsid include:com.example.set?aud=${encodeURIComponent(CHAT)}`
  assert.deepEqual(includedSets(granted), [
    { nsid: 'chat.bsky.authFullChatClient', aud: 'did:web:api.bsky.chat#bsky_chat' },
    { nsid: 'chat.bsky.authFullChatClient', aud: '*' },
    { nsid: 'org.atgrp.authParticipate', aud: undefined },
    { nsid: 'com.example.set', aud: CHAT },
  ])
  // Two audiences on one grant are not one service: never a match for one.
  assert.equal(includeAllows(`atproto ${two}`, { set: 'chat.bsky.authFullChatClient', aud: CHAT }), false)
  assert.equal(includeAllows(`atproto ${two}`, { set: 'chat.bsky.authFullChatClient' }), true)
  assert.equal(includeAllows(`atproto ${any}`, { set: 'chat.bsky.authFullChatClient', aud: CHAT }), true)
  assert.equal(includeAllows(`atproto ${none}`, { set: 'org.atgrp.authParticipate', aud: CHAT }), false)
  assert.equal(includeAllows(granted, { set: 'com.example.set', aud: CHAT }), true)
})
