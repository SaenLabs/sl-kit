/**
 * process-kit-agents.test.mjs: the four agent definitions of the skills layer, `kit/skills/.claude/agents/` (story
 * 106.23): Claude Code's subagent format, the model and the tools each role is pinned to, the stage each brief names
 * (the token log's map, R26), and that `saenlabs-kit sync` writes them into a repo that takes the skills layer.
 *
 * KIT_AGENTS_DIR can name another folder of agent files (to show these tests failing where there are none).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { parse as parseYaml } from 'yaml'
import { processCommand } from '../../src/commands/process.mjs'
import { baseConfig } from '../fixtures/cli/helpers.mjs'
import { exitCodeFor } from '../../src/lib/errors.mjs'

const REPO = join(__dirname, '..', '..')
const KIT = join(REPO, 'kit')
const AGENTS = process.env.KIT_AGENTS_DIR ?? join(KIT, 'skills', '.claude', 'agents')

// The contract (BATCHES.md "Agent roles", R26; story 106.23 DW-1, DW-2): model, stage, and whether it may edit.
const ROLES = {
  'sl-builder': { model: 'sonnet', stage: 'build', edits: true },
  'sl-reviewer': { model: 'opus', stage: 'final-review', edits: false },
  'sl-walker': { model: 'sonnet', stage: 'walk', edits: false },
  'sl-merger': { model: 'sonnet', stage: 'merge', edits: true },
}
const EDIT_TOOLS = ['Edit', 'Write', 'NotebookEdit']
const SPAWN_TOOLS = ['Agent', 'Task']

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})

/** A tools value as a list: a comma-separated text or a YAML flow list `[a, b]`. */
const listOf = (value) =>
  value === undefined
    ? undefined
    : value
        .replace(/^\[|\]$/g, '')
        .split(',')
        .map((name) => name.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean)

/** { fields, body } of an agent file: the YAML front matter's `key: value` lines, and the text after it. */
function agent(name, dir = AGENTS) {
  const text = readFileSync(join(dir, `${name}.md`), 'utf8')
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)
  expect(match, `${name}.md starts with a YAML front matter block`).not.toBeNull()
  const fields = {}
  for (const line of match[1].split('\n')) {
    const field = /^([A-Za-z]+):[ \t]*(.*)$/.exec(line)
    expect(field, `${name}.md front matter line "${line}" is key: value`).not.toBeNull()
    fields[field[1]] = field[2].trim()
  }
  expect(parseYaml(match[1]), `${name}.md front matter is YAML of plain text values`).toEqual(fields)
  return { fields, body: match[2], text }
}

describe('DW-1: four agent files in the subagent format', () => {
  it('the folder holds exactly the four files', () => {
    expect(readdirSync(AGENTS).sort()).toEqual(Object.keys(ROLES).map((name) => `${name}.md`).sort())
  })

  it.each(Object.entries(ROLES))('%s: name, a one-sentence description, model and tools, then a brief', (name, role) => {
    const { fields, body } = agent(name)
    expect(fields.name).toBe(name)
    expect(fields.description).toMatch(/^The lead starts it [^.]+\.$/)
    expect(fields.model).toBe(role.model)
    expect(listOf(fields.tools).length).toBeGreaterThan(0)
    for (const key of Object.keys(fields)) expect(['name', 'description', 'model', 'tools', 'disallowedTools']).toContain(key)
    expect(body.trim().length).toBeGreaterThan(200)
    expect(body.replace(/\s+/g, ' ')).toMatch(/the lead's choice wins/)
  })
})

/** What is wrong with an agent file's tools, stage and trailer rule, against its role: [] when nothing. */
function roleProblems(name, role, dir = AGENTS) {
  const { fields, body: text } = agent(name, dir)
  const body = text.replace(/\s+/g, ' ') // the brief's lines are wrapped
  const tools = listOf(fields.tools) ?? []
  const denied = listOf(fields.disallowedTools) ?? []
  const problems = []
  const need = (ok, why) => ok || problems.push(why)
  for (const tool of SPAWN_TOOLS) need(!tools.includes(tool), `lists ${tool}`)
  if (role.edits) {
    for (const tool of ['Read', 'Bash', 'Edit', 'Write']) need(tools.includes(tool), `lacks ${tool}`)
    need(denied.includes('Agent'), 'does not deny Agent')
    need(/no `Agent` tool/.test(body), 'brief does not say it has no Agent tool')
  } else {
    for (const tool of EDIT_TOOLS) need(!tools.includes(tool), `lists ${tool}`)
    for (const tool of EDIT_TOOLS) need(denied.includes(tool), `does not deny ${tool}`)
    need(/never change files/.test(body), 'brief does not say it never changes files')
    need(/`Bash` can still write/.test(body), 'brief does not say Bash can still write')
  }
  need(new RegExp(`^Stage: ${role.stage}$`, 'm').test(text), `no line Stage: ${role.stage}`)
  need(body.includes(`the stage \`${role.stage}\``), `brief does not name the stage ${role.stage}`)
  need(/no AI trailer: no `Co-Authored-By` line of any kind/.test(body), 'brief does not say no AI trailer')
  return problems
}

describe('DW-2: tools pinned, the stage named, no AI trailer', () => {
  it.each(Object.entries(ROLES))('%s', (name, role) => {
    expect(roleProblems(name, role)).toEqual([])
  })

  it('the reviewer names security-review for a brief with that Stage line, and says it reports and never changes files', () => {
    const body = agent('sl-reviewer').body.replace(/\s+/g, ' ')
    expect(body).toContain('`Stage: security-review`')
    expect(body).toMatch(/You review a diff and report\. You never change a file\./)
  })

  it('an agent file whose front matter gains Edit for the reviewer fails this check (break-it)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kit-agents-tampered-'))
    scratch.push(dir)
    const text = readFileSync(join(AGENTS, 'sl-reviewer.md'), 'utf8')
    writeFileSync(join(dir, 'sl-reviewer.md'), text.replace(/^tools: (.*)$/m, 'tools: $1, Edit'))
    expect(roleProblems('sl-reviewer', ROLES['sl-reviewer'], dir)).toContain('lists Edit')
    writeFileSync(join(dir, 'sl-reviewer.md'), text.replace(/^disallowedTools: .*\n/m, ''))
    expect(roleProblems('sl-reviewer', ROLES['sl-reviewer'], dir)).toContain('does not deny Edit')
  })
})

describe('DW-7: sync writes the four files into a repo that takes the skills layer, and check passes', () => {
  it('sync and check on a fixture repo', () => {
    const work = mkdtempSync(join(tmpdir(), 'kit-agents-'))
    scratch.push(work)
    // The kit as the batch merge leaves it: kit.json lists the four files in `skills` (106.0's script adds them; R35).
    const kitDir = join(work, 'kit')
    cpSync(KIT, kitDir, { recursive: true })
    if (process.env.KIT_AGENTS_DIR !== undefined) {
      rmSync(join(kitDir, 'skills', '.claude', 'agents'), { recursive: true, force: true })
      if (existsSync(AGENTS)) cpSync(AGENTS, join(kitDir, 'skills', '.claude', 'agents'), { recursive: true })
    }
    const kit = JSON.parse(readFileSync(join(kitDir, 'kit.json'), 'utf8'))
    for (const name of Object.keys(ROLES)) {
      const path = `.claude/agents/${name}.md`
      if (!kit.layers.skills.files.includes(path)) kit.layers.skills.files.push(path)
    }
    writeFileSync(join(kitDir, 'kit.json'), JSON.stringify(kit, null, 2))

    // The quality floor (quality-floor.mjs, run by check) wants the four floor commands set.
    const settings = baseConfig(['core', 'checkpoint', 'skills'])
    Object.assign(settings.commands, { lint: 'run-lint', typecheck: 'run-typecheck', secrets: 'run-secrets', deps: 'run-deps' })
    const repo = join(work, 'repo')
    mkdirSync(join(repo, '.saen'), { recursive: true })
    writeFileSync(join(repo, '.saen', 'process.json'), `${JSON.stringify(settings, null, 2)}\n`)
    const git = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: work, GIT_CONFIG_NOSYSTEM: '1' } })
    expect(git.status, git.stderr).toBe(0)
    const run = (argv) => {
      const lines = []
      try {
        return { code: processCommand(argv, { cwd: repo, kitDir, out: (line) => lines.push(line) }), lines }
      } catch (error) {
        return { code: exitCodeFor(error), lines: [...lines, error.message] }
      }
    }
    const synced = run(['sync'])
    expect(synced.code, synced.lines.join('\n')).toBe(0)
    for (const name of Object.keys(ROLES)) {
      expect(readFileSync(join(repo, '.claude', 'agents', `${name}.md`), 'utf8')).toBe(readFileSync(join(AGENTS, `${name}.md`), 'utf8'))
    }
    const checked = run(['check'])
    expect(checked.code, checked.lines.join('\n')).toBe(0)
  })
})
