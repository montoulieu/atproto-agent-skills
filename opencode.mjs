// OpenCode 2 server plugin. Resolve everything from the installed package,
// even when OpenCode starts in a different project or a nested directory.
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { frontMatter } from './cli/src/commands/skills.mjs'

const root = fileURLToPath(new URL('./', import.meta.url))

async function loadSkills() {
  const entries = await readdir(join(root, 'skills'), { withFileTypes: true })
  return Promise.all(entries.filter(entry => entry.isDirectory() && entry.name.startsWith('atproto-')).map(async entry => {
    const path = join(root, 'skills', entry.name, 'SKILL.md')
    const text = await readFile(path, 'utf8')
    const { name, description } = frontMatter(text)
    if (name !== entry.name || !description) throw new Error('Invalid skill metadata in ' + path)
    const content = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
    return { id: name, name, description, content, path }
  }))
}

// The server plugin contract is a plain object. No runtime SDK or install step.
export default {
  id: 'atproto-agent-skills',
  async setup(ctx) {
    const skills = await loadSkills()
    await ctx.skill.transform(editor => {
      for (const skill of skills) {
        if (!editor.get(skill.id)) editor.add(skill)
      }
    })
    await ctx.mcp.transform(editor => {
      if (editor.get('atagent')) return
      editor.set('atagent', {
        type: 'local',
        command: ['node', join(root, 'cli/dist/atagent.mjs'), 'mcp'],
      })
    })
  },
}
