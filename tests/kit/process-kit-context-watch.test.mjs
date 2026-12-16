/**
 * process-kit-context-watch.test.mjs — story 112.8: `kit/checkpoint/.saen/context-watch.mjs`, the compaction reminder
 * (DW-2, DW-3, DW-4, DW-7), the PreCompact focus (DW-5) and the hook entries (DW-6).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HOOKS } from '../../kit/core/.saen/watchman-rules.mjs'
import { main as hooksMain, SYSTEM as HOOKS_SYSTEM } from '../../kit/core/.saen/hooks.mjs'
import { decide, epicFolder, focus, isCheckpoint, main, remindAtOf, tokensOf, words } from '../../kit/checkpoint/.saen/context-watch.mjs'

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0)
let dirs = []
let base
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'kit-ctx-watch-')); dirs.push(d); return d }
beforeEach(() => { base = join(temp(), 'state') })
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = [] })

const c4 = (session, value) => {
  mkdirSync(join(base, 'context'), { recursive: true })
  writeFileSync(join(base, 'context', `${session}.json`), typeof value === 'string' ? value : JSON.stringify(value))
}
const fresh = (tokens = 612000, over = {}) => ({ time: NOW - 60_000, tokens, percent: 61, ...over })
const merged = { stdout: "Merge made by the 'ort' strategy.\n a | 1 +\n" }
const bash = (command, response, over = {}) => ({
  hook_event_name: 'PostToolUse', session_id: 's1', cwd: '/x', tool_name: 'Bash', tool_use_id: 'tu1',
  tool_input: { command }, tool_response: response, ...over,
})
const onIntegration = () => 'feature/epic-112-kit'
const run = (payload, branch = onIntegration, remindAt) => decide(payload, { SAEN_STATE_DIR: base }, NOW, branch, remindAt)
const ask = (question, over = {}) => ({ hook_event_name: 'PostToolUse', session_id: 's1', tool_use_id: 'q', tool_name: 'AskUserQuestion',
  tool_input: { questions: [{ question, header: 'Plan', options: [{ label: 'Yes' }, { label: 'No' }] }] }, tool_response: { answers: { q: 'Yes' } }, ...over })

describe('the reminder (DW-2)', () => {
  it('says the words after a successful merge into the integration branch, past 500k, with a fresh file', () => {
    c4('s1', fresh())
    expect(run(bash('git merge --no-ff story/112.8-x', merged))).toBe(
      "Context is at 612k tokens. This is a checkpoint: write the state to the epic's files (README status, HANDOFF, BATCHES rulings), then run /compact.")
    expect(words(500000)).toContain('500k tokens')
  })

  it('also fires for a fast-forward, gh pr create with a link, and an answered question', () => {
    c4('s1', fresh())
    expect(run(bash('git merge story/a', { stdout: 'Updating 1a2b3c4..5d6e7f8\nFast-forward\n' }, { tool_use_id: 'a' }))).not.toBeNull()
    expect(run(bash('gh pr create --title x', { stdout: 'https://github.com/o/r/pull/12\n' }, { tool_use_id: 'b' }))).not.toBeNull()
    expect(run(ask('Ready to implement?', { tool_use_id: 'c' }))).not.toBeNull()
  })

  it('an answered question that is no approval question is not a checkpoint', () => {
    c4('s1', fresh())
    expect(run(ask('Which colour should the button be?', { tool_use_id: 'd' }))).toBeNull()
    expect(run({ ...ask('x', { tool_use_id: 'e' }), tool_input: {} })).toBeNull()
    expect(run(ask('Do you approve the epic plan?', { tool_use_id: 'f' }))).not.toBeNull()
  })

  it('reads context.remindAt: reminded at 150k with remindAt 150000, silent at 600k with remindAt 700000', () => {
    c4('s1', fresh(150000))
    expect(run(bash('git merge x', merged, { tool_use_id: 'r1' }), onIntegration, () => 150000)).toBe(words(150000))
    c4('s1', fresh(600000))
    expect(run(bash('git merge x', merged, { tool_use_id: 'r2' }), onIntegration, () => 700000)).toBeNull()
  })

  it('remindAtOf reads .saen/process.json at HEAD of the repo; 500000 when unset or out of range', () => {
    const top = temp()
    const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: top })
    git('init', '-q')
    mkdirSync(join(top, '.saen'))
    expect(remindAtOf(top)).toBe(500000)
    writeFileSync(join(top, '.saen', 'process.json'), JSON.stringify({ context: { remindAt: 150000 } }))
    git('add', '.'), git('commit', '-qm', 'a')
    expect(remindAtOf(top)).toBe(150000)
    writeFileSync(join(top, '.saen', 'process.json'), JSON.stringify({ context: { remindAt: 5 } }))
    expect(remindAtOf(top)).toBe(150000) // the working copy is not read
    git('commit', '-qam', 'b')
    expect(remindAtOf(top)).toBe(500000)
    expect(remindAtOf('relative')).toBe(500000)
  })

  it('the merge of a subagent is kept for the lead: the subagent is silent, the lead is reminded at its next call, once', () => {
    c4('s1', fresh())
    expect(run(bash('git merge story/a', merged, { tool_use_id: 'sub1', agent_id: 'a1', agent_type: 'merger' }))).toBeNull()
    expect(run(bash('ls', { stdout: '' }, { tool_use_id: 'sub2', agent_id: 'a1' }))).toBeNull()
    expect(run(bash('git status', { stdout: '' }, { tool_use_id: 'lead1' }))).toBe(words(612000))
    expect(run(bash('git status', { stdout: '' }, { tool_use_id: 'lead2' }))).toBeNull()
    expect(run(bash('git status', { stdout: '' }, { tool_use_id: 'lead3' }))).toBeNull()
  })

  it('a pending mark over 2 hours old is dropped', () => {
    c4('s1', fresh())
    decide(bash('git merge story/a', merged, { tool_use_id: 'old', agent_id: 'a1' }), { SAEN_STATE_DIR: base }, NOW - 3 * 3_600_000, onIntegration)
    expect(run(bash('git status', { stdout: '' }, { tool_use_id: 'lead1' }))).toBeNull()
  })

  it('git -C <folder> merge reads the branch of that folder, from the cwd; a quoted -C path is not followed', () => {
    c4('s1', fresh())
    const seen = []
    const branch = (folder) => (seen.push(folder), folder === '/int/wt' ? 'feature/epic-12-x' : 'main')
    expect(run(bash('git -C /int/wt merge story/a', merged, { tool_use_id: 'c1', cwd: '/srv/me' }), branch)).not.toBeNull()
    expect(run(bash('git -C ../int -C wt merge story/a', merged, { tool_use_id: 'c2', cwd: '/x/y' }), branch)).toBeNull()
    expect(run(bash('git -C "/int/wt" merge story/a', merged, { tool_use_id: 'c3', cwd: '/int/wt' }), branch)).toBeNull()
    expect(seen).toEqual(['/int/wt', '/x/int/wt'])
  })

  it('a merge after a cd and with git options still counts; a merge off the integration branch does not', () => {
    c4('s1', fresh())
    expect(run(bash('cd /x && git -C /x merge story/a', merged, { tool_use_id: 'a' }))).not.toBeNull()
    expect(run(bash('git merge story/a', merged, { tool_use_id: 'b' }), () => 'story/112.8')).toBeNull()
    expect(run(bash('git merge story/a', merged, { tool_use_id: 'c' }), () => '')).toBeNull()
  })
})

describe('when it stays silent (DW-3)', () => {
  it('no reminder mid-merge: a merge with conflicts', () => {
    c4('s1', fresh())
    expect(run(bash('git merge story/a', { stdout: 'CONFLICT (content): Merge conflict in a\nAutomatic merge failed; fix conflicts and then commit the result.\n' }))).toBeNull()
  })

  it('no reminder mid-fix: any other call, and a command that only prints the words', () => {
    c4('s1', fresh())
    expect(run(bash('npm test', { stdout: 'ok' }))).toBeNull()
    expect(run(bash('git status', { stdout: 'On branch x' }))).toBeNull()
    expect(run(bash('echo "git merge x"', { stdout: 'git merge x' }))).toBeNull()
    expect(run(bash("echo 'git merge x; Merge made by'", { stdout: "Merge made by the 'ort' strategy." }))).toBeNull()
    expect(run(bash('git merge-base a b', { stdout: 'abc' }))).toBeNull()
    expect(run(bash('git merge story/a', { stdout: 'Already up to date.\n' }))).toBeNull()
    expect(run(bash('gh pr create', { stdout: 'error: no commits' }))).toBeNull()
    expect(run({ hook_event_name: 'PostToolUse', session_id: 's1', tool_name: 'Edit', tool_input: {}, tool_response: {} })).toBeNull()
    expect(run(ask('Ready to implement?', { tool_use_id: undefined, tool_response: '' }))).toBeNull()
  })

  it('no reminder below 500k, or with the file missing, old, from another session or broken', () => {
    expect(run(bash('git merge x', merged))).toBeNull() // missing
    c4('s1', fresh(499999))
    expect(run(bash('git merge x', merged))).toBeNull()
    c4('s1', fresh(612000, { time: NOW - 11 * 60_000 }))
    expect(run(bash('git merge x', merged))).toBeNull() // old
    c4('s1', fresh(612000, { time: NOW + 3_600_000 }))
    expect(run(bash('git merge x', merged))).toBeNull() // from the future
    c4('s2', fresh())
    expect(run(bash('git merge x', merged))).toBeNull() // s1 has only the old file; s2's is never read
    for (const bad of [fresh(1e12), fresh('900000'), fresh(612000.5), 'not json', '[]', 'null']) {
      c4('s1', bad)
      expect(run(bash('git merge x', merged))).toBeNull()
    }
    expect(tokensOf(base, 's1', NOW)).toBeNull()
  })

  it('a link as the file is not read; a bad session id is silent', () => {
    mkdirSync(join(base, 'context'), { recursive: true })
    const real = join(temp(), 'real.json')
    writeFileSync(real, JSON.stringify(fresh()))
    symlinkSync(real, join(base, 'context', 's1.json'))
    expect(run(bash('git merge x', merged))).toBeNull()
    c4('..', fresh())
    expect(run(bash('git merge x', merged, { session_id: '../x' }))).toBeNull()
  })
})

describe('one reminder per checkpoint (DW-4)', () => {
  it('the same call twice gives one; 50 merges in a row give one each', () => {
    c4('s1', fresh())
    expect(run(bash('git merge x', merged))).not.toBeNull()
    expect(run(bash('git merge x', merged))).toBeNull()
    expect(run(bash('git status', { stdout: '' }, { tool_use_id: 'between' }))).toBeNull()
    expect(run(bash('git merge x', merged))).toBeNull()
    let said = 0
    for (let i = 0; i < 50; i += 1) {
      if (run(bash('git merge x', merged, { tool_use_id: `m${i}` })) !== null) said += 1
      expect(run(bash('git merge x', merged, { tool_use_id: `m${i}` }))).toBeNull()
      expect(run(bash('ls', { stdout: '' }, { tool_use_id: `other${i}` }))).toBeNull()
    }
    expect(said).toBe(50)
  })

  it('without a tool_use_id the key is the command and result', () => {
    c4('s1', fresh())
    const p = bash('git merge x', merged, { tool_use_id: undefined })
    expect(run(p)).not.toBeNull()
    expect(run(p)).toBeNull()
  })
})

describe('never blocks (DW-7)', () => {
  it('main prints the hook JSON, and nothing for bad input, with exit 0', async () => {
    c4('s1', fresh(612000, { time: Date.now() - 1000 }))
    const out = []
    const env = { SAEN_STATE_DIR: base }
    expect(await main(async () => JSON.stringify(bash('gh pr create', { stdout: 'https://h/o/r/pull/3' })), (t) => out.push(t), env)).toBe(0)
    expect(JSON.parse(out[0]).hookSpecificOutput).toEqual({ hookEventName: 'PostToolUse', additionalContext: words(612000) })
    for (const text of ['', 'not json', '[]', 'null', '{"hook_event_name":"PostToolUse"}']) {
      const none = []
      expect(await main(async () => text, (t) => none.push(t), env)).toBe(0)
      expect(none).toEqual([])
    }
    expect(await main(async () => { throw new Error('boom') }, () => {}, env)).toBe(0)
  })

  it('as a script, a broken C4 file prints nothing and exits 0; an unwritable reminder file is silent', () => {
    c4('s1', '{{{')
    const script = join(import.meta.dirname, '../../kit/checkpoint/.saen/context-watch.mjs')
    const r = spawnSync('node', [script], {
      input: JSON.stringify(bash('gh pr create', { stdout: 'https://h/o/r/pull/3' }, { cwd: tmpdir() })),
      env: { ...process.env, SAEN_STATE_DIR: base }, encoding: 'utf8',
    })
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
    c4('s1', fresh(612000, { time: NOW }))
    chmodSync(join(base, 'context'), 0o500)
    expect(run(bash('git merge x', merged))).toBeNull()
    chmodSync(join(base, 'context'), 0o700)
  })
})

describe('isCheckpoint', () => {
  it('needs the result to show the merge', () => {
    expect(isCheckpoint(bash('git merge x', { stdout: '' }), onIntegration)).toBe(false)
    expect(isCheckpoint(bash('git merge x', 'Fast-forward\n'), onIntegration)).toBe(true)
  })
})

describe('the PreCompact focus (DW-5)', () => {
  /** A git repo with one epic folder. */
  function repo() {
    const top = temp()
    spawnSync('git', ['init', '-q'], { cwd: top })
    const epic = join(top, 'docs', 'epics', '112-kit')
    mkdirSync(join(epic, 'stories'), { recursive: true })
    mkdirSync(join(top, 'docs', 'epics', '_template'), { recursive: true })
    writeFileSync(join(top, 'docs', 'epics', '_template', 'README.md'), 'x')
    writeFileSync(join(epic, 'README.md'), '# Epic 112\n\nStatus: Batch 2 building\n')
    writeFileSync(join(epic, 'HANDOFF.md'), 'Resume at batch 2, story 112.8.\n')
    writeFileSync(join(epic, 'BATCHES.md'), '- **R1 (112.8)**: first\n- **R2**: second ruling here\nother line\n')
    writeFileSync(join(epic, 'stories', 'STORY-112.8-compaction.md'), '# s\n\n**Status**: In progress\n')
    writeFileSync(join(epic, 'stories', 'STORY-112.1-slow.md'), '# s\n\n**Status**: Done\n')
    writeFileSync(join(epic, 'stories', 'STORY-112.9-x.md'), '# s\n\n**Status**: Planned\n')
    return { top, epic }
  }

  it('prints the epic, batch, open stories, state files and last ruling', async () => {
    const { top } = repo()
    const out = []
    expect(await main(async () => JSON.stringify({ hook_event_name: 'PreCompact', session_id: 's1', cwd: top, trigger: 'manual' }), (t) => out.push(t), { SAEN_STATE_DIR: base })).toBe(0)
    const text = out.join('')
    expect(text).toContain('112-kit')
    expect(text).toContain('Batch: Resume at batch 2, story 112.8.')
    expect(text).toContain('Open stories: 112.8-compaction, 112.9-x')
    expect(text).not.toContain('112.1-slow')
    expect(text).toContain('docs/epics/112-kit/README.md, docs/epics/112-kit/HANDOFF.md, docs/epics/112-kit/BATCHES.md')
    expect(text).toContain('Last ruling: - **R2**: second ruling here')
  })

  it('leaves out folders starting with _, and prints nothing without an epic or outside a repo', async () => {
    const { top } = repo()
    expect(epicFolder(top).name).toBe('112-kit')
    expect(focus(epicFolder(top).dir, '112-kit').split('\n')).toHaveLength(5)
    const empty = temp()
    spawnSync('git', ['init', '-q'], { cwd: empty })
    for (const cwd of [empty, tmpdir(), '/nonexistent-dir', 'relative']) {
      const out = []
      expect(await main(async () => JSON.stringify({ hook_event_name: 'PreCompact', cwd }), (t) => out.push(t), {})).toBe(0)
      expect(out).toEqual([])
    }
  })
})

describe('the hook entries and the status line (DW-6, DW-8)', () => {
  const world = (settings) => {
    const repo = temp()
    const home = temp()
    mkdirSync(join(repo, '.saen'))
    writeFileSync(join(repo, '.saen', 'process.json'), JSON.stringify({ layers: ['core', 'checkpoint'] }))
    writeFileSync(join(repo, '.saen', 'process-kit.lock.json'), JSON.stringify({ schemaVersion: 1, files: {
      '.saen/context-watch.mjs': 'x', '.saen/statusline-context.mjs': 'x' } }))
    mkdirSync(join(repo, '.claude'))
    if (settings !== undefined) writeFileSync(join(repo, '.claude', 'settings.json'), JSON.stringify(settings))
    return { repo, home }
  }
  const sysOf = (w, answer = 'yes') => {
    const lines = []
    return { lines, ...HOOKS_SYSTEM, cwd: () => w.repo, home: () => w.home, env: () => undefined, terminal: () => true,
      stateDir: () => base, out: (t) => lines.push(...t.split('\n').filter(Boolean)), ask: async () => answer }
  }

  it('HOOKS has a PostToolUse and a PreCompact row for context-watch.mjs in the checkpoint layer; check names both as missing', async () => {
    const rows = HOOKS.filter((r) => r.script === 'context-watch.mjs')
    expect(rows.map((r) => [r.event, r.layer])).toEqual([['PostToolUse', 'checkpoint'], ['PreCompact', 'checkpoint']])
    const w = world()
    const s = sysOf(w)
    expect(await hooksMain(['check'], s)).toBe(1)
    expect(s.lines.filter((l) => l.includes('context-watch.mjs'))).toHaveLength(2)
    expect(s.lines.some((l) => l.includes('statusLine'))).toBe(true)
  })

  it('add writes a statusLine that runs statusline-context.mjs when none is set; check is then clean', async () => {
    const w = world({})
    const s = sysOf(w)
    s.terminal = () => true
    expect(await hooksMain(['add'], s)).toBe(0)
    const written = JSON.parse(readFileSync(join(w.repo, '.claude', 'settings.json'), 'utf8'))
    expect(written.statusLine.type).toBe('command')
    expect(written.statusLine.command).toMatch(/node "\$d\/\.saen\/statusline-context\.mjs"$/)
    expect(written.hooks.PreCompact).toHaveLength(1)
    const again = sysOf(w)
    expect(await hooksMain(['check'], again)).toBe(0)
  })

  it('an own status line is kept: add leaves it and prints the --quiet pipe line', async () => {
    const own = { type: 'command', command: 'my-status' }
    const w = world({ statusLine: own })
    const s = sysOf(w)
    await hooksMain(['add'], s)
    expect(JSON.parse(readFileSync(join(w.repo, '.claude', 'settings.json'), 'utf8')).statusLine).toEqual(own)
    expect(s.lines.some((l) => l.includes('statusline-context.mjs --quiet'))).toBe(true)
  })
})
