import { test } from 'node:test'
import assert from 'node:assert/strict'
import { refuseRawCall } from '../src/rawcall.mjs'

// A raw call never changes a Space or who is in it: every procedure in the
// Space families is refused, named in the lists or not, in any case.
test('every procedure in a Space family is refused, known or not', () => {
  for (const nsid of [
    'com.atproto.memberspace.addMember',
    'com.atproto.MemberSpace.addMember',
    'com.atproto.space.transferSpace',
    'com.atproto.Space.somethingNew',
    'com.atproto.simplespace.createSpace',
    'com.atproto.simplespace.addMember',
  ]) {
    assert.throws(() => refuseRawCall('procedure', nsid), { code: 'UseSpaceCommand' }, nsid)
  }
})

test('the named Space procedures keep their own refusals and hints', () => {
  assert.throws(() => refuseRawCall('procedure', 'com.atproto.memberspace.putMembers'), (err) => err.code === 'UseSpaceCommand' && /atagent space add/.test(err.hint))
  assert.throws(() => refuseRawCall('procedure', 'com.atproto.space.createRecord'), { code: 'UseGuardedWrite' })
  assert.throws(() => refuseRawCall('procedure', 'com.atproto.space.clearRecords'), { code: 'UseGuardedWrite' })
})

test('queries in the Space families stay callable, and other families are untouched', () => {
  for (const nsid of ['com.atproto.space.listSpaces', 'com.atproto.memberspace.listMembers', 'com.atproto.simplespace.getSpace', 'com.atproto.space.getRecord']) {
    assert.doesNotThrow(() => refuseRawCall('query', nsid), nsid)
  }
  for (const nsid of ['com.example.spacey.doThing', 'com.atproto.spaces.notAFamily', 'app.bsky.graph.muteActor']) {
    assert.doesNotThrow(() => refuseRawCall('procedure', nsid), nsid)
  }
  assert.throws(() => refuseRawCall('query', 'com.atproto.space.getDelegationToken'), { code: 'SecretRefused' })
})
