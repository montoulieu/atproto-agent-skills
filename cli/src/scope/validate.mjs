// Hand-typed OAuth scope validation and `ScopeMissing` error construction.
//
// Validates scope strings before anyone is asked to approve them: tokens must
// match a protocol-defined permission kind, never touch account-level access
// (`account:*`, `identity:*`), and gate broad wildcards behind `{ broad: true }`.

import { AtagentError } from '../errors.mjs'
import { isNsid } from '../syntax.mjs'
import { ALL_ACTIONS, parseRepoScope } from './repo.mjs'
import { SPACE_ACTIONS, MANAGE_OPS, parseSpaceScope } from './space.mjs'
import { MIME, isServiceRef, parseRpcScope, parseBlobScope } from './rpc.mjs'

const KINDS = ['repo', 'space', 'rpc', 'blob', 'include']
const TRANSITIONS = ['transition:generic', 'transition:chat.bsky', 'transition:email']

/**
 * Builds an `InvalidScope` error for an unknown or malformed scope token.
 *
 * @param {string} token
 * @param {string} [why]
 * @returns {AtagentError}
 */
function invalidScope(token, why) {
  return new AtagentError(
    'InvalidScope',
    `Not a permission this tool can ask for: ${token}${why ? ` (${why})` : ''}`,
    `Permissions are "atproto" plus any of these kinds: ${KINDS.join(', ')}. "atagent help scope" has the flags that build them.`,
  )
}

/**
 * Builds a `ScopeMissing` error whose login hint preserves all permissions
 * already held on `session` while appending `missing`.
 *
 * @param {{ scope?: string, handle?: string, did: string }} session
 * @param {string} what - Human-readable description of the blocked action.
 * @param {string[]} missing - Additional scope tokens required.
 * @param {string} [also] - Extra CLI flags appended to the suggested login command.
 * @returns {AtagentError}
 */
export function scopeMissing(session, what, missing, also) {
  const held = (session.scope ?? '').split(/\s+/).filter((part) => part && part !== 'atproto')
  const needed = ['atproto', ...new Set([...held, ...missing])].join(' ')
  return new AtagentError(
    'ScopeMissing',
    `The current sign-in does not allow ${what}.`,
    `The person has to approve this. Ask them, then sign in again: atagent login ${session.handle ?? session.did} --scope "${needed}"${also ? ` ${also}` : ''}`,
  )
}

/**
 * Validates and normalizes a whitespace-separated OAuth scope string, ensuring
 * `atproto` comes first, rejecting unknown/malformed or account-level tokens,
 * and refusing broad wildcards unless `broad` is `true`.
 *
 * @param {string | null | undefined} text
 * @param {{ broad?: boolean }} [options]
 * @returns {string}
 */
export function checkScopes(text, { broad = false } = {}) {
  const tokens = String(text ?? '').split(/\s+/).filter(Boolean)
  const wide = []
  for (const token of tokens) {
    if (token === 'atproto') continue
    const kind = /^[a-z]+/.exec(token)?.[0]
    if (kind === 'transition') {
      if (!TRANSITIONS.includes(token)) throw invalidScope(token)
      if (token !== 'transition:email') wide.push(token)
      continue
    }
    if (kind === 'account' || kind === 'identity') {
      throw new AtagentError(
        'AccountLevel',
        `${token} is a permission over the account itself: its email, handle, keys or its whole repository.`,
        'atagent never asks for that. Changes to the account are for the person to make themselves, in their app or with their hosting provider.',
      )
    }
    if (!KINDS.includes(kind) || !/^[a-z]+([:?]|$)/.test(token)) throw invalidScope(token)
    const params = new URLSearchParams(token.includes('?') ? token.slice(token.indexOf('?') + 1) : '')
    if (kind === 'repo') {
      const repo = parseRepoScope(token)
      if (!repo.collections.length || !repo.collections.every((c) => c === '*' || isNsid(c))) throw invalidScope(token, 'the collection is not a name like com.example.thing')
      const bad = params.getAll('action').find((a) => !ALL_ACTIONS.includes(a))
      if (bad) throw invalidScope(token, `"${bad}" is not create, update or delete`)
      if (repo.collections.includes('*')) wide.push(token)
    } else if (kind === 'rpc') {
      const rpc = parseRpcScope(token)
      const aud = rpc.auds[0]
      if (!rpc.methods.length || !rpc.methods.every((m) => m === '*' || isNsid(m))) throw invalidScope(token, 'the method is not a name like app.example.getThings')
      if (rpc.auds.length !== 1 || (aud !== '*' && !isServiceRef(aud))) throw invalidScope(token, 'it must name one service: ?aud=<did>%23<service id>')
      if (rpc.methods.includes('*') && aud === '*') throw invalidScope(token, 'every method on every service is never granted')
      if (rpc.methods.includes('*') || aud === '*') wide.push(token)
    } else if (kind === 'blob') {
      const accepts = parseBlobScope(token)
      if (!accepts.length || !accepts.every((a) => MIME.test(a))) throw invalidScope(token, 'it takes a media type such as image/*')
    } else if (kind === 'space') {
      const space = parseSpaceScope(token)
      if (!space || !(space.type === '*' || isNsid(space.type))) throw invalidScope(token, 'the Space type is not a name like com.example.lists.list')
      const badAction = params.getAll('action').find((a) => !SPACE_ACTIONS.includes(a))
      const badManage = params.getAll('manage').find((m) => !MANAGE_OPS.includes(m))
      if (badAction || badManage) throw invalidScope(token, `"${badAction ?? badManage}" is not something a Space permission allows`)
      if (space.type === '*') wide.push(token)
    } else if (!isNsid(token.slice('include:'.length).split('?')[0])) {
      throw invalidScope(token, 'include: takes the name of a permission set')
    }
  }
  if (wide.length && !broad) {
    throw new AtagentError(
      'BroadScope',
      `This asks for wide access: ${wide.join(', ')}. It covers far more than one job.`,
      'Ask for the narrow permission instead (atagent help scope). If the person has said they want this much, add --broad.',
    )
  }
  const rest = tokens.filter((t) => t !== 'atproto')
  return ['atproto', ...rest].join(' ')
}
