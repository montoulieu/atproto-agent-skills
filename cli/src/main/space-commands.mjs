// Space lifecycle and membership command handlers ("atagent space ...") for
// the atagent CLI.

import { isSpaceUri, parseSpaceUri } from '../aturi.mjs'
import { isNsid } from '../syntax.mjs'
import { UsageError } from '../errors.mjs'
import * as spaces from '../spaces.mjs'

const SPACE_USAGE = `Usage: atagent space <subcommand>
  ls                                the Spaces this account can reach
  show <space>                      its kind, members and writers
  create <type> [--key K] [--members]
  add <space> <handle|did> [--can-write]
  remove <space> <handle|did>
  policy <space> --members|--personal
  delete <space> --confirm`

/**
 * Dispatch "atagent space <subcommand>" operations for listing, inspecting,
 * creating, updating membership/policy, and deleting Spaces.
 *
 * @param {string[]} args - Subcommand and positional arguments.
 * @param {Record<string, any>} flags - Parsed flags.
 * @param {object} rt - CLI runtime context.
 * @returns {Promise<number>} Exit code.
 */
async function handleSpace(args, flags, rt) {
  const [sub, target, who] = args
  const needSpace = () => {
    if (!target || !isSpaceUri(target)) throw new UsageError(`${SPACE_USAGE}\nA Space address looks like at:space/<owner DID>/<type>/<key>.`)
    return parseSpaceUri(target).space
  }
  // Every change to a Space counts against the write budget.
  const changer = async () => {
    const session = await rt.getSession(flags.as)
    await rt.withinBudget(session)
    return session
  }
  switch (sub) {
    case 'ls':
      rt.print(await spaces.listSpaces({ session: await rt.spaceSession() }))
      return 0
    case 'show': {
      const space = needSpace()
      rt.print(await spaces.showSpace({ space, session: await rt.spaceSession(space), net: rt.net }))
      return 0
    }
    case 'create': {
      if (!isNsid(target) || (flags.members && flags.personal)) throw new UsageError(SPACE_USAGE)
      const kind = flags.members ? 'members' : 'personal'
      rt.print(await spaces.createSpace({ type: target, key: flags.key, kind, hideMembers: flags['hide-members'], anyoneCanRead: flags['anyone-can-read'], ackPublic: flags.public, session: await changer(), log: rt.log }))
      return 0
    }
    case 'add':
    case 'remove': {
      const space = needSpace()
      if (!who) throw new UsageError(SPACE_USAGE)
      const member = await rt.didOf(who)
      const session = await changer()
      if (sub === 'remove') {
        rt.print(await spaces.removeMember({ space, member: member.did, confirm: flags.confirm, session, log: rt.log }))
        return 0
      }
      if (flags['read-only'] && flags['can-write']) throw new UsageError(`${SPACE_USAGE}\nSay one: --read-only or --can-write.`)
      const result = await spaces.setMember({ space, member: member.did, canWrite: flags['can-write'], session, log: rt.log })
      if (member.handleVerified) result.member = { did: member.did, handle: member.handle, read: result.member.read, write: result.member.write }
      rt.print(result)
      return 0
    }
    case 'policy': {
      const space = needSpace()
      if (Boolean(flags.members) === Boolean(flags.personal)) throw new UsageError(`${SPACE_USAGE}\nSay which: --members or --personal.`)
      const kind = flags.members ? 'members' : 'personal'
      if (flags['anyone-can-read'] && flags['members-only']) throw new UsageError(`${SPACE_USAGE}\nSay one: --anyone-can-read or --members-only.`)
      const anyoneCanRead = flags['anyone-can-read'] ? true : flags['members-only'] ? false : undefined
      rt.print(
        await spaces.setSpacePolicy({
          space,
          kind,
          hideMembers: flags['hide-members'],
          showMembers: flags['show-members'],
          anyoneCanRead,
          ackPublic: flags.public,
          confirm: flags.confirm,
          session: await changer(),
          log: rt.log,
        }),
      )
      return 0
    }
    case 'delete': {
      const space = needSpace()
      rt.print(await spaces.deleteSpace({ space, confirm: flags.confirm, session: await changer(), log: rt.log }))
      return 0
    }
    default:
      throw new UsageError(SPACE_USAGE)
  }
}

/** Dispatch map of Space commands. */
export const SPACE_COMMANDS = {
  space: handleSpace,
}
