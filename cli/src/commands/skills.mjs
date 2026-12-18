// atagent skills: the skills that come with the tool, and one command that puts
// them where an agent without a plugin system looks for skills.

import { readdir, readFile, stat, lstat, realpath, mkdir, symlink, cp } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Where the repo's skills/ folder is from this file: from cli/dist/atagent.mjs
// when the tool runs as the bundle, from cli/src/commands/skills.mjs when it
// runs from the sources.
const PLACES = ['../../skills', '../../../skills']

async function isFile(path) {
  return Boolean(await stat(path).then((s) => s.isFile(), () => false))
}

/** Parse YAML-like `---` front matter fields from a `SKILL.md` document into a key-value map. */
export function frontMatter(text) {
  const block = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  const fields = {}
  if (!block) return fields
  const lines = block[1].split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const field = lines[i].match(/^([A-Za-z][\w-]*):\s*(.*)$/)
    if (!field) continue
    let value = field[2].trim()
    if (value === '' || /^[>|][+-]?$/.test(value)) {
      const more = []
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) more.push(lines[++i].trim())
      value = more.join(' ')
    }
    const quoted = value.match(/^(["'])(.*)\1$/)
    fields[field[1]] = quoted ? quoted[2] : value
  }
  return fields
}

// Each folder in `dir` that holds a SKILL.md, in name order.
async function skillsIn(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const skills = []
  for (const entry of entries.map((e) => e.name).sort()) {
    const path = join(dir, entry)
    if (!(await isFile(join(path, 'SKILL.md')))) continue
    const fields = frontMatter(await readFile(join(path, 'SKILL.md'), 'utf8'))
    skills.push({ folder: entry, name: fields.name || entry, description: fields.description ?? '', path })
  }
  return skills
}

async function skillsFolder(ctx) {
  for (const place of PLACES) {
    const dir = fileURLToPath(new URL(place, import.meta.url))
    if ((await skillsIn(dir)).length) return dir
  }
  throw new ctx.AtagentError(
    'SkillsNotFound',
    'There is no skills folder beside this copy of atagent.',
    'The skills are in the skills/ folder of the atproto-agent-skills repo, two levels above cli/dist/atagent.mjs. Run atagent from a full copy of the repo.',
  )
}

function folderFrom(given, env) {
  if (given === '~' || given.startsWith('~/')) return join(env.HOME || homedir(), given.slice(1))
  return resolve(given)
}

async function install(flags, ctx) {
  if (!flags.to) throw new ctx.UsageError('Usage: atagent skills install --to <folder> [--copy]   (for example --to ~/.agents/skills)')
  const to = folderFrom(flags.to, ctx.env)
  const from = await skillsFolder(ctx)
  const skills = await skillsIn(from)

  const taken = []
  const alreadyLinked = []
  for (const skill of skills) {
    const at = join(to, skill.folder)
    const there = await lstat(at).catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)))
    if (!there) continue
    // The whole destination can be a link, as in this repo's .agents/skills.
    const same = !flags.copy && (await realpath(at).catch(() => null)) === (await realpath(skill.path))
    ;(same ? alreadyLinked : taken).push(skill.folder)
  }
  if (taken.length) {
    throw new ctx.AtagentError(
      'SkillExists',
      `Already in ${to}: ${taken.join(', ')}. Nothing was changed.`,
      'This never replaces what is there. If those are older copies of these skills, ask the person before removing them, then run this again; or install into another folder with --to.',
    )
  }

  await mkdir(to, { recursive: true })
  const done = []
  for (const skill of skills) {
    if (alreadyLinked.includes(skill.folder)) continue
    const at = join(to, skill.folder)
    try {
      if (flags.copy) await cp(skill.path, at, { recursive: true, force: false, errorOnExist: true })
      else await symlink(skill.path, at, 'junction')
    } catch (err) {
      if (err.code !== 'EEXIST' && err.code !== 'ERR_FS_CP_EEXIST') throw err
      const before = done.length ? ` Installed before it: ${done.map((d) => d.name).join(', ')}.` : ''
      throw new ctx.AtagentError('SkillExists', `${at} appeared while installing, so it was left as it is.${before}`, 'Look at what is there, then run this again.')
    }
    done.push({ name: skill.folder, from: skill.path, at })
  }
  if (done.length) ctx.stderr('note: an agent reads its skills when a session starts, so start a new one to use these.\n')
  ctx.print(flags.copy ? { to, copied: done } : { to, linked: done, alreadyLinked })
  return 0
}

/** Command definition exported to `src/commands.mjs` for `atagent skills`. */
export const command = {
  name: 'skills',
  group: 'Skills',
  summary: { usage: 'atagent skills list|path|install', text: 'the skills for this tool; install adds them to an agent without plugins' },
  options: {
    to: { type: 'string' },
    copy: { type: 'boolean' },
  },
  maxArgs: { list: 0, path: 0, install: 0 },
  errors: {
    SkillExists: 'a skill\'s name is already taken in the folder given to "atagent skills install". Nothing was changed: it never replaces anything. Ask the person before removing what is there, or choose another --to.',
    SkillsNotFound: 'this copy of atagent has no skills/ folder beside it. Run it from a full copy of the repo.',
  },
  help: `atagent skills list|path|install

The skills that come with this tool: one folder each, with a SKILL.md that
tells an agent when and how to use atagent. Installing the plugin already
gives an agent these skills. This is for an agent without plugins.

  atagent skills list                    each skill: name, description, path
  atagent skills path                    the folder that holds them
  atagent skills install --to <folder> [--copy]
                                         put every skill into <folder>

install makes, in <folder>, a link to each skill's folder, so updating this
copy of the tool updates the skills. If this copy moves or is deleted, the
links break; --copy copies the folders instead. It makes <folder> if it is
missing and never replaces anything in it: when a skill's name is taken
there, it installs nothing (SkillExists). Links it made before are kept and
listed in "alreadyLinked".

Where agents look for skills (start a new session after installing):
  ~/.agents/skills        Codex, Gemini CLI, Antigravity, Copilot, Cursor and
                          others that read this shared folder
  ~/.claude/skills        Claude Code
  .agents/skills or .claude/skills inside a project, for that project only

Errors: SkillExists, SkillsNotFound (see "atagent help errors").`,

  async run(args, flags, ctx) {
    const [sub] = args
    if (sub !== 'install' && (flags.to !== undefined || flags.copy)) {
      throw new ctx.UsageError('--to and --copy are only for "atagent skills install".')
    }
    switch (sub) {
      case 'list': {
        const skills = await skillsIn(await skillsFolder(ctx))
        ctx.print(skills.map(({ name, description, path }) => ({ name, description, path })))
        return 0
      }
      case 'path':
        ctx.print(await skillsFolder(ctx))
        return 0
      case 'install':
        return install(flags, ctx)
      default:
        throw new ctx.UsageError('Usage: atagent skills list|path|install --to <folder> [--copy]')
    }
  },
}
