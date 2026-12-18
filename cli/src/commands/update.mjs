// atagent update: bring this copy of the tool and its skills up to date. The
// tool and the skills come as one git repository, so updating a checkout is a
// fast-forward pull, and only that: local work is never merged or thrown away.

import { execFile } from 'node:child_process'
import { readdir, readFile, lstat, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// The top of the repo from this file: from cli/dist/atagent.mjs when the tool
// runs as the bundle, from cli/src/commands/update.mjs when it runs from the
// sources.
const PLACES = ['../..', '../../..']

const FETCH_TIMEOUT_MS = 60_000

async function rootOfThisCopy() {
  for (const place of PLACES) {
    const dir = fileURLToPath(new URL(place, import.meta.url))
    if (await stat(join(dir, 'cli', 'dist', 'atagent.mjs')).then((s) => s.isFile(), () => false)) return dir
  }
  return fileURLToPath(new URL(PLACES[0], import.meta.url))
}

// One git command in `root`. Never asks for a password: with nobody to answer,
// a prompt would hang until the timeout.
function gitIn(root) {
  return (args, { timeout = 15_000 } = {}) =>
    new Promise((resolve) => {
      execFile('git', ['-C', root, ...args], { timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
        resolve({ ok: !err, missing: err?.code === 'ENOENT', out: String(stdout).trim(), err: String(stderr).trim() })
      })
    })
}

// A remote's address can carry a token (https://token@host/...). Keep it out
// of what is printed.
const withoutSecrets = (text) => text.replace(/\/\/[^@/\s]*@/g, '//')

const firstLine = (text) => withoutSecrets(text).split('\n').find((l) => l.trim())?.trim() ?? ''

async function versionAt(git, rev) {
  const shown = await git(['show', `${rev}:plugin.json`])
  if (!shown.ok) return null
  try {
    return JSON.parse(shown.out).version ?? null
  } catch {
    return null
  }
}

async function pointAt(git, rev) {
  return { version: await versionAt(git, rev), commit: (await git(['rev-parse', '--short', rev])).out }
}

const same = async (a, b) => {
  const [x, y] = await Promise.all([realpath(a).catch(() => null), realpath(b).catch(() => null)])
  return Boolean(x) && x === y
}

// Skills put into an agent's folder with "atagent skills install". A link
// follows this copy; a copied folder does not, and a link breaks when the copy
// it pointed at moves. Only looked at, never changed: a folder of the same
// name may be someone else's skill.
async function skillsElsewhere(root, folders) {
  const ours = join(root, 'skills')
  const names = []
  for (const entry of await readdir(ours, { withFileTypes: true }).catch(() => [])) {
    if (await stat(join(ours, entry.name, 'SKILL.md')).then((s) => s.isFile(), () => false)) names.push(entry.name)
  }
  const found = []
  for (const folder of folders) {
    if (await same(folder, ours)) continue
    const differs = []
    const brokenLinks = []
    for (const name of names.sort()) {
      const at = join(folder, name)
      const there = await lstat(at).catch(() => null)
      if (!there) continue
      if (await same(at, join(ours, name))) continue
      if (there.isSymbolicLink() && !(await realpath(at).catch(() => null))) {
        brokenLinks.push(name)
        continue
      }
      const [theirs, mine] = await Promise.all([
        readFile(join(at, 'SKILL.md'), 'utf8').catch(() => null),
        readFile(join(ours, name, 'SKILL.md'), 'utf8').catch(() => null),
      ])
      if (theirs !== mine) differs.push(name)
    }
    if (differs.length || brokenLinks.length) {
      found.push({ folder, ...(differs.length ? { differs } : {}), ...(brokenLinks.length ? { brokenLinks } : {}) })
    }
  }
  return found
}

/** Fast-forward update a git checkout of `atagent` at `given`, reporting installed skills elsewhere. */
export async function updateIn(given, { dryRun = false, skillFolders } = {}, ctx) {
  const root = resolve(given)
  const git = gitIn(root)
  const blocked = (message, hint) => new ctx.AtagentError('UpdateBlocked', `${message} Nothing was changed.`, hint)

  const top = await git(['rev-parse', '--show-toplevel'])
  if (top.missing || !top.ok || !(await same(top.out, root))) {
    throw new ctx.AtagentError(
      'NotACheckout',
      top.missing
        ? 'git is not installed, so this copy cannot update itself. Nothing was changed.'
        : `${root} is not a git checkout of this tool, so it cannot update itself. Nothing was changed.`,
      'Whatever put this copy here updates it: an agent host\'s plugin command, or a fresh copy of the repo. "atagent help update" lists the command for each host.',
    )
  }

  const changed = await git(['status', '--porcelain', '--untracked-files=no'])
  if (changed.out) {
    const files = changed.out.split('\n').map((l) => l.trim().replace(/^\S+\s+/, ''))
    const list = files.slice(0, 5).join(', ') + (files.length > 5 ? `, and ${files.length - 5} more` : '')
    throw blocked(`This checkout has changed files: ${list}.`, `Ask the person what to do with those changes (commit them, or "git -C ${root} stash"), then run this again.`)
  }

  const branch = await git(['symbolic-ref', '-q', '--short', 'HEAD'])
  if (!branch.ok) {
    const tag = await git(['describe', '--tags', '--exact-match'])
    const pin = tag.ok ? tag.out : (await git(['rev-parse', '--short', 'HEAD'])).out
    throw blocked(
      `This checkout is pinned to ${pin}, not following a branch.`,
      `A pin is somebody's choice: ask the person. To follow new versions: git -C ${root} checkout main. To move the pin: git -C ${root} fetch --tags, then git -C ${root} checkout <tag>.`,
    )
  }
  const upstream = await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
  if (!upstream.ok) {
    throw blocked(`The branch "${branch.out}" follows no branch of a remote.`, `Switch to the branch that came with the copy: git -C ${root} checkout main.`)
  }

  const fetched = await git(['fetch', '--quiet', '--tags'], { timeout: FETCH_TIMEOUT_MS })
  if (!fetched.ok) {
    throw new ctx.AtagentError(
      'UpdateFailed',
      `Could not fetch from where this checkout came from (${firstLine(fetched.err) || 'no answer'}). Nothing was changed.`,
      `Check the network, and that "git -C ${root} fetch" works in a terminal: a private repository needs git to be signed in. Then run this again.`,
    )
  }

  const counts = await git(['rev-list', '--left-right', '--count', 'HEAD...@{u}'])
  const [ahead, behind] = counts.out.split(/\s+/).map(Number)
  const from = await pointAt(git, 'HEAD')
  const folders = skillFolders ?? ['.agents/skills', '.claude/skills'].map((f) => join(ctx.env.HOME || homedir(), f))
  const report = async (result) => {
    const skills = await skillsElsewhere(root, folders)
    if (skills.length) {
      ctx.stderr('note: some skills installed elsewhere do not follow this copy: see "skills" in the result and "atagent help update".\n')
    }
    ctx.print({ root, ...result, ...(skills.length ? { skills } : {}) })
    return 0
  }

  if (!behind) return report({ updated: false, upToDate: true, version: from.version, commit: from.commit, ...(ahead ? { ahead } : {}) })
  if (ahead) {
    throw blocked(
      `This checkout has ${ahead} commit${ahead === 1 ? '' : 's'} of its own that ${upstream.out} lacks, and is ${behind} behind it.`,
      `Updating would mean a merge or a rebase, which is the person's to decide: git -C ${root} status shows both sides.`,
    )
  }

  const to = await pointAt(git, '@{u}')
  if (dryRun) return report({ dryRun: true, updated: false, from, to, commits: behind })

  const merged = await git(['merge', '--ff-only', '--quiet', '@{u}'])
  if (!merged.ok) {
    throw new ctx.AtagentError(
      'UpdateFailed',
      `git could not move this checkout forward (${firstLine(merged.err) || 'no reason given'}). Nothing was changed.`,
      `Run "git -C ${root} status" to see what is in the way, then run this again.`,
    )
  }
  ctx.stderr('note: this run still used the old version. Start a new session so the agent reads the new skills, and restart an MCP server that runs this copy.\n')
  return report({ updated: true, from, to, commits: behind })
}

/** Command definition exported to `src/commands.mjs` for `atagent update`. */
export const command = {
  name: 'update',
  group: 'Keep it current',
  summary: { usage: 'atagent update [--dry-run]', text: 'bring this copy of the tool and its skills up to date' },
  maxArgs: 0,
  dryRun: true,
  errors: {
    NotACheckout: 'this copy of atagent is not a git checkout, so "atagent update" cannot update it. Whatever installed it does: "atagent help update" has the command for each agent host.',
    UpdateBlocked: 'the checkout has changed files, commits of its own, or is pinned to a tag, so "atagent update" left it alone. Those are someone\'s choices: ask the person, and follow the hint.',
    UpdateFailed: 'git could not fetch the new version or move the checkout forward. Nothing was changed. Check the network and that git can reach the repository, then run it again.',
  },
  help: `atagent update [--dry-run]

Brings this copy of the tool and its skills up to date. They come as one git
repository, so there is one thing to update. In a checkout it fetches from
where the checkout came from and moves forward to it, as "git pull
--ff-only" would. It takes whatever that remote serves.

  updated    true when it moved forward. "from" and "to" give the version
             and commit on each side, "commits" how many came in.
  upToDate   true when there was nothing new.
  skills     folders where skills from "atagent skills install" no longer
             follow this copy (see below). Left out when all is well.

--dry-run fetches and says what would come, and changes no file.

It only ever moves forward. It leaves the checkout alone (UpdateBlocked)
when it has changed files or commits of its own, or is pinned to a tag:
those are someone's choices. It never stashes, merges or resets.

After an update the run that did it is still the old version. Start a new
session so the agent reads the new skills, and restart an MCP server that
runs this copy. "atagent --version" then shows the new version.

Skills installed elsewhere. Links made by "atagent skills install" follow
this copy, so they are current as soon as it is. Two cases do not follow,
and are reported for ~/.agents/skills and ~/.claude/skills, never changed:
  differs      a folder of the same name with other text: an older copy
               made with --copy, or someone else's skill of that name. Ask
               the person before removing it; then install again.
  brokenLinks  a link to a copy of the tool that has moved or is gone.

A copy that is not a checkout (NotACheckout) was put there by an agent
host's plugin system, and the host updates it:
  Claude Code   claude plugin marketplace update, then
                claude plugin update atproto-agent-skills@atproto-agent-skills
  Codex         codex plugin marketplace upgrade
  OpenCode      opencode plugin update
  Gemini CLI    gemini extensions update atproto-agent-skills
  Zed           update the checkout, then rebuild the dev extension
A host that installed from a folder on this machine reads that folder:
update the checkout there first, with this command.

Not offered over MCP: it replaces the files the server is running from.

Errors: NotACheckout, UpdateBlocked, UpdateFailed (see "atagent help errors").`,

  async run(args, flags, ctx) {
    return updateIn(await rootOfThisCopy(), { dryRun: Boolean(flags['dry-run']) }, ctx)
  },
}
