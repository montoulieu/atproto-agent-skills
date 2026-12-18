// Owner Space lifecycle and membership mutations: create, add/remove members,
// update policies, and delete Spaces, with journal logging and reconciliation.

import { formatSpaceUri } from '../aturi.mjs'
import { spaceCreateKeys } from '../scope.mjs'
import { XrpcError } from '../xrpc.mjs'
import { newTid } from '../tid.mjs'
import { isNsid } from '../syntax.mjs'
import { AtagentError } from '../errors.mjs'
import {
  kindOf,
  isXrpc,
  quoted,
  policyFor,
  requireOpenAck,
  whoCanRead,
  spaceOf,
  requireManage,
  requireOwner,
  noSuchSpace,
  memberList,
  currentPolicy,
} from './policy.mjs'

async function record(log, entry) {
  try {
    const logged = await log(entry)
    return { logId: logged.id }
  } catch (err) {
    return { logId: null, logError: err.message }
  }
}

// A change to a Space. When no answer comes back nobody knows whether it
// happened: that goes in the log too, and the error says to look first.
async function sendChange({ session, log }, where, entry, nsid, body) {
  try {
    await session.call('procedure', nsid, { body })
  } catch (err) {
    if (err instanceof XrpcError || err instanceof AtagentError) throw err
    const attempt = await record(log, { ...entry, outcome: 'unknown' })
    throw new AtagentError(
      'OutcomeUnknown',
      `The connection failed while changing ${where.space}: ${err.message}`,
      `It may or may not have happened${attempt.logId ? ` (the attempt is log entry ${attempt.logId})` : ''}. Look before retrying: atagent space show ${where.space}`,
    )
  }
}

/**
 * Create a new Space owned by the signed-in account, reconciling uncertain
 * network failures by checking whether the chosen Space key now exists.
 *
 * @param {{ type: string, key?: string, kind?: string, hideMembers?: boolean, anyoneCanRead?: boolean, ackPublic?: boolean, session: object, log: Function }} opts
 * @returns {Promise<object>} Creation result with `space`, `kind`, `as`, `whoCanRead`, and log metadata.
 */
export async function createSpace({ type, key, kind = 'personal', hideMembers, anyoneCanRead, ackPublic, session, log }) {
  if (!isNsid(type)) throw new AtagentError('InvalidUri', `Not a Space type: ${type}`, 'A Space type is a name like com.example.lists.list.')
  const policy = policyFor(kind, { hideMembers, anyoneCanRead })
  const allowed = spaceCreateKeys(session.scope, session.did, type)
  if (key === undefined && allowed?.length) {
    throw new AtagentError(
      'KeyNeeded',
      `This sign-in can make ${type} Spaces only with the ${quoted(allowed)}, and no key was given.`,
      `atagent space create ${type} --key ${allowed[0]}`,
    )
  }
  const where = spaceOf(formatSpaceUri({ authority: session.did, type, skey: key ?? newTid() }))
  requireManage(session, where, 'create', { keyGiven: key !== undefined })
  requireOpenAck(policy, null, ackPublic, where.space)
  let reconciled = false
  try {
    await session.call('procedure', 'com.atproto.space.createSpace', { body: { spaceType: where.type, skey: where.skey, policy } })
  } catch (err) {
    if (isXrpc(err, 'SpaceAlreadyExists')) throw new AtagentError('SpaceExists', `${where.space} already exists.`, `Look at it: atagent space show ${where.space}`)
    if (err instanceof XrpcError) throw err
    // No answer came back. The key was chosen before sending, so look.
    const found = await session.call('query', 'com.atproto.space.getSpace', { params: { space: where.space } }).then(
      () => true,
      (lookup) => (isXrpc(lookup, 'SpaceNotFound') ? false : undefined),
    )
    if (found === undefined) {
      const attempt = await record(log, { op: 'space', as: session.did, uri: where.space, action: 'create', kind, outcome: 'unknown' })
      throw new AtagentError('OutcomeUnknown', `The connection failed while making ${where.space}: ${err.message}`, `It may or may not exist${attempt.logId ? ` (the attempt is log entry ${attempt.logId})` : ''}. Look before retrying: atagent space show ${where.space}`)
    }
    if (!found) {
      throw new AtagentError(
        'WriteNotApplied',
        `The connection failed before ${where.space} was made: ${err.message}`,
        `Nothing was made. It is safe to try again: atagent space create ${where.type} --key ${where.skey}${kind === 'members' ? ' --members' : ''}`,
      )
    }
    reconciled = true
  }
  const logged = await record(log, { op: 'space', as: session.did, uri: where.space, action: 'create', kind })
  return { space: where.space, kind, as: session.did, whoCanRead: whoCanRead(policy, session.did), ...(reconciled ? { reconciled } : {}), ...logged }
}

/**
 * Add a member to a member-policy Space or update an existing member's write access.
 *
 * @param {{ space: string, member: string, canWrite?: boolean, session: object, log: Function }} opts
 * @returns {Promise<object>} Updated member entry, prior access (if any), note, and log metadata.
 */
export async function setMember({ space, member, canWrite, session, log }) {
  const where = spaceOf(space)
  requireOwner(session, where, 'change who is in it')
  if (member === session.did) throw new AtagentError('AlreadyOwner', `${member} owns this Space and always has full access.`)
  requireManage(session, where, 'update')
  const before = (await memberList(session, where)).find((m) => m.did === member)
  const access = { read: true, write: canWrite === true }
  const prev = before ? { read: before.read, write: before.write } : null
  const entry = { op: 'space', as: session.did, uri: where.space, action: 'add', member, ...access, prev }
  await sendChange({ session, log }, where, entry, 'com.atproto.memberspace.putMembers', { space: where.space, members: [{ did: member, ...access }] })
  const logged = await record(log, entry)
  const note = access.write
    ? `${member} can read this Space and add to it.`
    : `${member} can read this Space but cannot add to it. To let them: atagent space add ${where.space} ${member} --can-write`
  return { space: where.space, member: { did: member, ...access }, ...(prev ? { was: prev } : {}), note, ...logged }
}

/**
 * Remove a member from a member-policy Space (requires explicit confirmation).
 *
 * @param {{ space: string, member: string, confirm?: boolean, session: object, log: Function }} opts
 * @returns {Promise<object>} Removal result with `space`, `removed`, `note`, and log metadata.
 */
export async function removeMember({ space, member, confirm, session, log }) {
  const where = spaceOf(space)
  requireOwner(session, where, 'change who is in it')
  requireManage(session, where, 'update')
  const before = (await memberList(session, where)).find((m) => m.did === member)
  if (!before) throw new AtagentError('NotAMember', `${member} is not on the member list of ${where.space}.`, `See who is: atagent space show ${where.space}`)
  if (!confirm) {
    throw new AtagentError(
      'ConfirmNeeded',
      `Removing ${member} from ${where.space} means they can no longer read it, and their records stop counting in it.`,
      'Tell the person who loses access and get their yes, then add --confirm.',
    )
  }
  const prev = { read: before.read, write: before.write }
  const entry = { op: 'space', as: session.did, uri: where.space, action: 'remove', member, prev }
  await sendChange({ session, log }, where, entry, 'com.atproto.memberspace.removeMembers', { space: where.space, dids: [member] })
  const logged = await record(log, entry)
  return {
    space: where.space,
    removed: member,
    note: `${member} can no longer read this Space, and their records no longer count in it. They keep whatever they already read, and their own records stay on their server.`,
    ...logged,
  }
}

/**
 * Change a Space's policy between personal and member-list modes, or update
 * member-list visibility and public-read settings.
 *
 * @param {{ space: string, kind: string, hideMembers?: boolean, showMembers?: boolean, anyoneCanRead?: boolean, ackPublic?: boolean, confirm?: boolean, session: object, log: Function }} opts
 * @returns {Promise<object>} Policy update result with `space`, `kind`, `was`, `whoCanRead`, and log metadata.
 */
export async function setSpacePolicy({ space, kind, hideMembers, showMembers, anyoneCanRead, ackPublic, confirm, session, log }) {
  const where = spaceOf(space)
  requireOwner(session, where, 'change its policy')
  requireManage(session, where, 'update')
  const prev = await currentPolicy(session, where)
  const policy = policyFor(kind, { hideMembers, showMembers, anyoneCanRead }, prev)
  requireOpenAck(policy, prev, ackPublic, where.space)
  if (kindOf(prev) === 'managed' && !confirm) {
    throw new AtagentError(
      'ConfirmNeeded',
      `An app decides who is in ${where.space} (${prev.managingApp ?? 'a managing app'}). Changing its policy takes that away from the app, and everyone the app let in loses access.`,
      'Tell the person what changes and get their yes, then add --confirm.',
    )
  }
  if (kindOf(prev) === 'members' && kind !== 'members' && !confirm) {
    const members = await memberList(session, where)
    if (members.length) {
      throw new AtagentError(
        'ConfirmNeeded',
        `Making ${where.space} personal drops its ${members.length} member${members.length === 1 ? '' : 's'}: they lose access, and the list is not kept.`,
        'Tell the person who loses access and get their yes, then add --confirm.',
      )
    }
  }
  const entry = { op: 'space', as: session.did, uri: where.space, action: 'policy', kind, prev }
  await sendChange({ session, log }, where, entry, 'com.atproto.space.updateSpace', { space: where.space, policy })
  const logged = await record(log, entry)
  return { space: where.space, kind, was: kindOf(prev), whoCanRead: whoCanRead(policy, session.did), ...logged }
}

/**
 * Permanently delete a Space owned by the signed-in account (requires confirmation).
 *
 * @param {{ space: string, confirm?: boolean, session: object, log: Function }} opts
 * @returns {Promise<object>} Deletion result with `space`, `deleted: true`, `note`, and log metadata.
 */
export async function deleteSpace({ space, confirm, session, log }) {
  const where = spaceOf(space)
  requireOwner(session, where, 'delete it')
  requireManage(session, where, 'delete')
  if (!confirm) {
    throw new AtagentError(
      'ConfirmNeeded',
      `Deleting ${where.space} cannot be undone. Every member loses access, and this account's records in it are deleted.`,
      'Tell the person what will be deleted and get their yes, then add --confirm.',
    )
  }
  const entry = { op: 'space', as: session.did, uri: where.space, action: 'delete' }
  try {
    await sendChange({ session, log }, where, entry, 'com.atproto.space.deleteSpace', { space: where.space })
  } catch (err) {
    if (isXrpc(err, 'SpaceNotFound')) throw noSuchSpace(where)
    throw err
  }
  const logged = await record(log, entry)
  return { space: where.space, deleted: true, note: "Other members keep their own records on their own servers, but can no longer read each other's.", ...logged }
}
