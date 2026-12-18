/**
 * process-kit-release-report-check.test.mjs — story 106.22: the release report and the token log as gates before the
 * epic PR (`release-report.mjs check`), the hook's token-log schema beside the 1.7.0 lines, the per-story table and
 * the cost-weighted column.
 *
 * Each test makes a throwaway git repo (an empty home folder, so no real git config is read) with the kit's template,
 * committed `.saen/process.json` and `.claude/settings.json`, and each epic's files on disk. A stub `model-check.mjs`
 * stands in for the real one where a test needs it. The broker's event log is written to a state folder of the test's.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_RELEASE_REPORT_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'release-report.mjs')
const KIT_TEMPLATE = join(REPO, 'kit', 'core', 'docs', 'epics', '_release-report-template.md')
const EPIC = '106-kit'

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-release-check-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}
const HOME = temp('kit-release-check-home-')
const GIT_PATH = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
const GIT_BIN = temp('kit-release-check-git-')
symlinkSync(GIT_PATH, join(GIT_BIN, 'git'))
const BASE_ENV = { HOME, XDG_CONFIG_HOME: HOME, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' }
function git(dir, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: GIT_BIN, ...BASE_ENV },
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

const RUNS = 'd="${CLAUDE_PROJECT_DIR:-$PWD}"; test -f "$d/.saen/agent-runs.mjs" || exit 0; exec node "$d/.saen/agent-runs.mjs"'
const HOOKS = { hooks: { SubagentStop: [{ hooks: [{ type: 'command', command: RUNS, timeout: 30 }] }], SessionEnd: [{ hooks: [{ type: 'command', command: RUNS, timeout: 30 }] }] } }
/** A hook line (agent-runs.mjs, 106.12); `over` replaces fields. */
const hookLine = (over = {}) => ({
  time: '2026-12-08T10:00:00.000Z', agentId: 'a1', agentType: 'sl-builder', stage: 'build', story: '106.1', model: 'claude-sonnet-4',
  inTokens: 10, outTokens: 20, cacheRead: 1000, cacheWrite: 5, minutes: 3, ...over,
})
const mainLine = (over = {}) => hookLine({ agentId: 's1', agentType: 'main', stage: null, story: undefined, model: 'claude-opus-4', inTokens: 7, outTokens: 3, cacheRead: 500, cacheWrite: 0, ...over })
/** A 1.7.0 line of exactly the 8 keys. */
const oldLine = (over = {}) => ({ date: '2026-12-01', story: '106.2', stage: 'build', model: 'sonnet', tokens: 100, minutes: 5, kind: 'agent', note: null, ...over })
const jsonl = (lines) => lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n'
const STUB_PASS = "process.stdout.write('model-check: 2 lines read, 0 skipped, 0 findings, 0 stage unknown, 0 on fable outside its stages\\n')\n"
const STUB_FAIL =
  "process.stdout.write('model-check: 1 lines read, 0 skipped, 1 findings, 0 stage unknown, 1 on fable outside its stages\\n" +
  "model-check: a9 ran build on fable: fable runs only the design attack, the security review and the final review\\n'); process.exitCode = 1\n"

class Lab {
  constructor({ settings = {}, claude = HOOKS, stub = STUB_PASS } = {}) {
    this.dir = temp()
    this.repo = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    this.home = join(this.dir, 'home')
    mkdirSync(this.home)
    mkdirSync(join(this.state, 'leases'), { recursive: true, mode: 0o700 })
    mkdirSync(join(this.repo, 'docs', 'epics', EPIC, 'stories'), { recursive: true })
    git(this.repo, 'init', '-q', '-b', 'main')
    this.write('docs/epics/_release-report-template.md', readFileSync(KIT_TEMPLATE, 'utf8'))
    this.write('.saen/process.json', `${JSON.stringify({ schemaVersion: 1, ...settings }, null, 2)}\n`)
    if (claude !== null) this.write('.claude/settings.json', JSON.stringify(claude))
    if (stub !== null) this.write('.saen/model-check.mjs', stub)
    this.commit()
  }
  write(path, text) {
    mkdirSync(dirname(join(this.repo, path)), { recursive: true })
    writeFileSync(join(this.repo, path), text)
  }
  commit() {
    git(this.repo, 'add', '-A')
    git(this.repo, 'commit', '-q', '--allow-empty', '-m', 'x')
  }
  log(lines, epic = EPIC) {
    this.write(`docs/epics/${epic}/_evidence/agent-runs.jsonl`, typeof lines === 'string' ? lines : jsonl(lines))
  }
  story(id, status = 'Done', epic = EPIC) {
    this.write(`docs/epics/${epic}/stories/STORY-${id}-thing.md`, `# Story ${id}: thing\n\n**Status**: ${status}\n**Model**: sonnet\n`)
  }
  events(lines, name = 'events.jsonl') {
    writeFileSync(join(this.state, 'leases', name), jsonl(lines), { mode: 0o600 })
  }
  /** A report at docs/releases/<v>.md: a proposals table of [proposal, answer] rows. */
  report(version, rows, extra = '') {
    const body = rows.map(([proposal, answer], i) => `| ${i + 1} | ${proposal} | e | repo workflow | ${answer} |`).join('\n')
    this.write(`docs/releases/${version}.md`, `# Release report: ${version}\n\n**Epics in this release:** \`${EPIC}\`\n\n${extra}## Proposed changes\n\n| # | Proposal | Evidence | Where (kit, repo workflow, skill, check) | Answer |\n|---|---|---|---|---|\n${body}\n`)
  }
  run(args, env = {}) {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd: this.repo,
      encoding: 'utf8',
      env: { PATH: GIT_BIN, ...BASE_ENV, HOME: this.home, XDG_CONFIG_HOME: this.home, SAEN_STATE_DIR: this.state, ...env },
      timeout: 60_000,
    })
    expect(r.error).toBeUndefined()
    return { status: r.status, stdout: r.stdout, stderr: r.stderr }
  }
  check(version = '1.8.0') {
    return this.run(['check', ...(version === null ? [] : ['--version', version]), '--epic', EPIC])
  }
  write1(version = '1.8.0') {
    const r = this.run(['--version', version, '--epic', EPIC, '--print'])
    return { ...r, report: r.stdout }
  }
}
/** A lab whose check passes: a report with every row answered, a build line for each Done story, a main line, the hooks. */
function readyLab(options) {
  const lab = new Lab(options)
  lab.story('106.1')
  lab.log([hookLine(), mainLine()])
  lab.report('1.8.0', [['a', 'approve STORY-106.1'], ['b', 'refuse']])
  return lab
}
const lines = (r) => r.stdout.split('\n').filter(Boolean)
// R53: the ready line names the file that held the hook entries
const READY = 'release-report: ready (hook entries in .claude/settings.json at HEAD)\n'
const WHERE = '.claude/settings.json at HEAD, .claude/settings.local.json or ~/.claude/settings.json'
function section(report, heading) {
  const all = report.split('\n')
  const from = all.findIndex((l) => l === `## ${heading}` || l === `### ${heading}` || l === `#### ${heading}`)
  if (from === -1) return ''
  const level = all[from].split(' ')[0]
  const rest = all.slice(from + 1)
  const to = rest.findIndex((l) => /^#{2,4} /.test(l) && l.split(' ')[0].length <= level.length)
  return (to === -1 ? rest : rest.slice(0, to)).join('\n')
}
const rows = (text, ...first) =>
  text
    .split('\n')
    .filter((l) => l.startsWith('| '))
    .map((l) => l.slice(2, -2).split(/ (?<!\\)\| /).map((c) => c.trim()))
    .filter((cells) => first.every((f, i) => cells[i] === f))

// ── DW-1 ─────────────────────────────────────────────────────────────────────

describe('1.9.5: --open-proposals-end-list (only the epic driver passes it) and the unreleased version', () => {
  const FLAG = '--open-proposals-end-list'
  it('without the flag the check is as before: an open proposal row is refused', () => {
    const lab = readyLab()
    lab.report('1.8.0', [['a', 'approve STORY-106.1'], ['b', '']])
    const r = lab.check()
    expect([r.status, lines(r)]).toEqual([1, ['release-report: row 2 has no owner answer']])
  })
  it('with the flag an open proposal row is printed and counted, never silent; any other open Answer still refuses', () => {
    const lab = readyLab()
    lab.report('1.8.0', [['a', 'approve STORY-106.1'], ['b grows', '']])
    const r = lab.run(['check', '--version', '1.8.0', '--epic', EPIC, FLAG])
    expect([r.status, r.stdout]).toEqual([0, 'release-report: ready (hook entries in .claude/settings.json at HEAD; open proposals: 1)\n'])
    expect(r.stderr).toBe('release-report: open proposal: row 2: b grows\n')
    lab.report('1.8.0', [['a', 'approve STORY-106.1']], '## Tests made stricter\n\n| Test | Answer |\n|---|---|\n| t.test.mjs |  |\n\n')
    expect(lines(lab.run(['check', '--version', '1.8.0', '--epic', EPIC, FLAG]))).toEqual(['release-report: row 1 has no owner answer'])
  })
  it('no setting or variable turns it on: only the argument does', () => {
    const lab = readyLab()
    lab.report('1.8.0', [['b', '']])
    for (const env of [{ SAEN_READY_DRIVEN: '1-x' }, { SAEN_DRIVE_SESSION: '11111111-1111-4111-8111-111111111111' }, { OPEN_PROPOSALS_END_LIST: '1' }]) {
      expect(lab.run(['check', '--version', '1.8.0', '--epic', EPIC], env).status).toBe(1)
    }
  })
  it('the version unreleased-<epic folder> is a report name; a version that is not a safe name is refused', () => {
    const lab = readyLab()
    rmSync(join(lab.repo, 'docs', 'releases', '1.8.0.md'))
    lab.report(`unreleased-${EPIC}`, [['a', 'refuse']])
    expect(lab.check(`unreleased-${EPIC}`).stdout).toBe(READY)
    for (const bad of ['unreleased-../x', 'unreleased-x', '../1.8.0', 'unreleased-1-a/b']) expect(lab.check(bad).status).toBe(2)
  })
  it('the report says the open proposals in its end list', () => {
    const lab = readyLab()
    const r = lab.write1('1.9.0')
    expect(section(r.report, "Owner's end list")).toMatch(/^Open proposals: \d+ \(rows of "Proposed changes" the owner answers/m)
  })
})

describe('DW-1: check: the report and every Answer cell', () => {
  it('a ready repo: `release-report: ready`, exit 0', () => {
    const r = readyLab().check()
    expect([r.status, r.stdout, r.stderr]).toEqual([0, READY, ''])
  })
  it('no report for the version: exit 1, one line', () => {
    const lab = readyLab()
    rmSync(join(lab.repo, 'docs', 'releases', '1.8.0.md'))
    const r = lab.check()
    expect([r.status, lines(r)]).toEqual([1, ['release-report: no report for 1.8.0: run release-report.mjs first']])
  })
  it('break-it: a report for another version present, none for this one: fails', () => {
    const lab = readyLab()
    rmSync(join(lab.repo, 'docs', 'releases', '1.8.0.md'))
    lab.report('1.9.0', [['a', 'approve STORY-106.1']])
    const r = lab.check()
    expect([r.status, lines(r)]).toEqual([1, ['release-report: no report for 1.8.0: run release-report.mjs first']])
  })
  it('a row with an empty Answer, or only spaces or a dash: one line each with its number', () => {
    const lab = readyLab()
    lab.report('1.8.0', [['a', 'approve STORY-106.1'], ['b', ''], ['c', '   '], ['d', '-'], ['e', '—'], ['f', 'refuse']])
    const r = lab.check()
    expect([r.status, lines(r)]).toEqual([1, [2, 3, 4, 5].map((n) => `release-report: row ${n} has no owner answer`)])
  })
  it("a row of the epic's RETRO.md with an empty Answer does not block: the owner answers the retro after the PR (owner, 2026-12-08)", () => {
    const lab = readyLab()
    lab.write(
      `docs/epics/${EPIC}/RETRO.md`,
      '# retro\n\n| Lesson | Source | Action | Where / why | Answer |\n|---|---|---|---|---|\n| l1 | s | check | p | approve |\n| l2 | s | check | p | |\n\n' +
        '## Cost\n\n| Stage | Model | Agents | Tokens | Minutes | Answer |\n|---|---|---|---|---|---|\n| build | sonnet | 1 | 10 | 1 | - |\n\n' +
        '| Rule | Keep | Why |\n|---|---|---|\n| x | keep | y |\n',
    )
    const r = lab.check()
    expect([r.status, r.stdout]).toEqual([0, READY])
  })
  it('without --version: the newest report naming the epic is the one checked; none: one line naming the epic', () => {
    const lab = readyLab()
    expect(lab.check(null).stdout).toBe(READY)
    rmSync(join(lab.repo, 'docs', 'releases', '1.8.0.md'))
    const r = lab.check(null)
    expect([r.status, lines(r)]).toEqual([1, [`release-report: no report for ${EPIC}: run release-report.mjs first`]])
  })
  it('bad arguments: exit 2', () => {
    const lab = readyLab()
    for (const args of [['check'], ['check', '--epic', EPIC, '--print'], ['check', '--version', 'x', '--epic', EPIC], ['check', '--epic', EPIC, '--session', 'a']]) {
      expect(lab.run(args).status, args.join(' ')).toBe(2)
    }
  })
  it('the check reads only: the repo and the state folder are unchanged', () => {
    const lab = readyLab()
    const before = git(lab.repo, 'status', '--porcelain', '--ignored')
    lab.check()
    expect(git(lab.repo, 'status', '--porcelain', '--ignored')).toBe(before)
  })
})

// ── DW-2 ─────────────────────────────────────────────────────────────────────

describe('DW-2: the hook lines and the 1.7.0 lines', () => {
  it('a file mixing both schemas gives the hand sums; cache reads are never in the total; the main line is not a stage', () => {
    const lab = new Lab()
    lab.log([
      hookLine(), // 10 + 20 + 5 = 35, cache read 1000
      hookLine({ agentId: 'a2', inTokens: 100, outTokens: 200, cacheRead: 9000, cacheWrite: 50, story: '106.3' }), // 350
      oldLine(), // 100
      oldLine({ stage: 'research', model: 'opus', tokens: 40 }),
      mainLine(), // 7 + 3 + 0 = 10, main session
    ])
    const r = lab.write1()
    expect(r.status, r.stderr).toBe(0)
    const tokens = section(r.report, 'Where the tokens went')
    expect(rows(tokens, EPIC, 'build', 'claude-sonnet-4')).toEqual([[EPIC, 'build', 'claude-sonnet-4', '2', '385', '0', '6']])
    expect(rows(tokens, EPIC, 'build', 'sonnet')).toEqual([[EPIC, 'build', 'sonnet', '1', '100', '0', '5']])
    expect(tokens).toContain('Release total: **525** tokens reported on 4 lines; 0 lines not reported (left out of the sums).')
    expect(rows(tokens, 'build', 'claude-sonnet-4', '10000')).toHaveLength(1) // its own column
    expect(rows(tokens, EPIC).some((cells) => cells[1] === 'other')).toBe(false)
    const main = section(r.report, 'The main session')
    expect(rows(main, '**all**')).toContainEqual(['**all**', '1', '10', '500'])
  })
  it('a hook line with an unknown stage counts under other; a null stage too', () => {
    const lab = new Lab()
    lab.log([hookLine({ stage: 'lunch' }), hookLine({ stage: null })])
    const r = lab.write1()
    expect(rows(section(r.report, 'Where the tokens went'), EPIC, 'other', 'claude-sonnet-4')).toEqual([[EPIC, 'other', 'claude-sonnet-4', '2', '70', '0', '6']])
  })
  it('design-attack is a known stage, for both schemas', () => {
    const lab = new Lab()
    lab.log([hookLine({ stage: 'design-attack', model: 'fable' }), oldLine({ stage: 'design-attack', model: 'fable' })])
    const r = lab.write1()
    expect(r.status, r.stderr).toBe(0)
    expect(rows(section(r.report, 'Where the tokens went'), EPIC, 'design-attack', 'fable')).toEqual([[EPIC, 'design-attack', 'fable', '2', '135', '0', '8']])
  })
  it('break-it: a model id with upper case, a ninth 1.7.0 key, a hook line with a token count not a whole number: skipped and named', () => {
    const lab = new Lab()
    lab.log([hookLine(), hookLine({ model: 'Claude-Opus' }), { ...oldLine(), extra: 1 }, hookLine({ inTokens: -1 }), hookLine({ extra: 1 })])
    const r = lab.write1()
    expect(r.status).toBe(1)
    const unread = section(r.report, 'What could not be read')
    for (const n of [2, 3, 4, 5]) expect(unread).toContain(`agent-runs.jsonl line ${n}: `)
    expect(section(r.report, 'Where the tokens went')).toContain('Release total: **35** tokens')
  })
})

// ── DW-3 ─────────────────────────────────────────────────────────────────────

describe('DW-3: check: the token lines and the hook entries', () => {
  it('no token log, or an empty one: one line', () => {
    const lab = readyLab()
    rmSync(join(lab.repo, 'docs', 'epics', EPIC, '_evidence', 'agent-runs.jsonl'))
    expect(lines(lab.check())).toEqual([`release-report: no token lines for ${EPIC}`])
    lab.log('\n')
    const r = lab.check()
    expect([r.status, lines(r)]).toEqual([1, [`release-report: no token lines for ${EPIC}`]])
  })
  it('break-it: one line for a ten-story epic names each Done story with no build line', () => {
    const lab = readyLab()
    for (let n = 1; n <= 10; n++) lab.story(`106.${n}`, n === 10 ? 'In Progress' : 'Done')
    lab.log([hookLine({ agentType: 'main', stage: null, story: undefined })])
    const r = lab.check()
    expect([r.status, lines(r)]).toEqual([1, [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `release-report: 106.${n} has no build line`)])
  })
  it('a build line of a 1.7.0 line counts; a line of another stage does not', () => {
    const lab = readyLab()
    lab.story('106.2')
    lab.story('106.4')
    lab.log([hookLine(), mainLine(), oldLine({ story: '106.2', note: 'x' }), hookLine({ story: '106.4', stage: 'walk' })])
    expect(lines(lab.check())).toEqual(['release-report: 106.4 has no build line'])
  })
  it('no main-session line: one line', () => {
    const lab = readyLab()
    lab.log([hookLine()])
    expect(lines(lab.check())).toEqual([`release-report: no main-session line for ${EPIC}`])
  })
  it('a 1.7.0 line with null tokens and a null note fails; with a note it passes', () => {
    const lab = readyLab()
    lab.log([hookLine(), mainLine(), oldLine({ tokens: null, note: null }), oldLine({ tokens: null, note: 'not reported by the tool' })])
    expect(lines(lab.check())).toEqual(['release-report: line 3 has no tokens and no note'])
  })
  const missing = (event) => `release-report: hook entry missing: ${event} (not in ${WHERE}); see node .saen/watchman.mjs hooks --print`
  it("in none of the three files: one line per event naming all three; HEAD's settings.json uncommitted does not count", () => {
    const lab = readyLab({ claude: { hooks: { SubagentStop: HOOKS.hooks.SubagentStop, SessionEnd: [{ hooks: [{ type: 'command', command: 'node other.mjs' }] }] } } })
    expect(lines(lab.check())).toEqual([missing('SessionEnd')])
    lab.write('.claude/settings.json', JSON.stringify(HOOKS)) // uncommitted
    expect(lines(lab.check())).toEqual([missing('SessionEnd')])
    const none = readyLab({ claude: null })
    expect(lines(none.check())).toEqual([missing('SubagentStop'), missing('SessionEnd')])
  })
  it('R53: the repo\'s .claude/settings.local.json holds them: ready, naming it', () => {
    const lab = readyLab({ claude: null })
    lab.write('.claude/settings.local.json', JSON.stringify(HOOKS))
    expect(lab.check().stdout).toBe('release-report: ready (hook entries in .claude/settings.local.json)\n')
  })
  it("R53: the user's ~/.claude/settings.json holds them: ready, naming it", () => {
    const lab = readyLab({ claude: null })
    mkdirSync(join(lab.home, '.claude'))
    writeFileSync(join(lab.home, '.claude', 'settings.json'), JSON.stringify(HOOKS))
    expect(lab.check().stdout).toBe('release-report: ready (hook entries in ~/.claude/settings.json)\n')
  })
  it('R53: each event in a different file: ready, naming each; HEAD comes first', () => {
    const lab = readyLab({ claude: { hooks: { SubagentStop: HOOKS.hooks.SubagentStop } } })
    lab.write('.claude/settings.local.json', JSON.stringify(HOOKS))
    expect(lab.check().stdout).toBe('release-report: ready (SubagentStop in .claude/settings.json at HEAD; SessionEnd in .claude/settings.local.json)\n')
  })
})

// ── DW-4 ─────────────────────────────────────────────────────────────────────

describe('DW-4: check runs model-check.mjs', () => {
  it('a model check that exits 1 fails the check with its lines; one that exits 0 passes; no file: not run', () => {
    const failing = readyLab({ stub: STUB_FAIL })
    const r = failing.check()
    expect(r.status).toBe(1)
    expect(lines(r)).toEqual([
      'model-check: 1 lines read, 0 skipped, 1 findings, 0 stage unknown, 1 on fable outside its stages',
      'model-check: a9 ran build on fable: fable runs only the design attack, the security review and the final review',
    ])
    expect(readyLab({ stub: STUB_PASS }).check().stdout).toBe(READY)
    expect(readyLab({ stub: null }).check().stdout).toBe(READY)
  })
  it('it is given --epic <folder>, in the top folder', () => {
    const lab = readyLab({ stub: "process.stdout.write(JSON.stringify([process.argv.slice(2), process.cwd()]) + '\\n'); process.exitCode = 1\n" })
    expect(lines(lab.check())).toEqual([JSON.stringify([['--epic', EPIC], lab.repo])])
  })
})

// ── DW-5 ─────────────────────────────────────────────────────────────────────

describe('DW-5: approved rows of the previous report name a story file', () => {
  it('an approved row of the newest report below --version with no story file fails; a refused one does not', () => {
    const lab = readyLab()
    lab.report('1.7.0', [['x', 'approve'], ['y', 'refuse'], ['z STORY-106.1', 'approve'], ['w', 'approve STORY-999.9']])
    lab.report('1.6.0', [['old', 'approve']]) // not the previous one
    lab.report('1.10.0', [['later', 'approve']]) // above the version
    const r = lab.check()
    expect([r.status, lines(r)]).toEqual([1, ['release-report: row 1 of 1.7.0 approved with no story', 'release-report: row 4 of 1.7.0 approved with no story']])
  })
  it('version order, not text order: 1.7.10 is above 1.7.9; a label is below its release', () => {
    const lab = readyLab()
    lab.report('1.7.9', [['x', 'approve']])
    lab.report('1.7.10', [['y', 'approve STORY-106.1']])
    lab.report('1.8.0-rc.1', [['z', 'approve']])
    expect(lines(lab.check())).toEqual(['release-report: row 1 of 1.8.0-rc.1 approved with no story'])
  })
  it('no previous report: nothing to check', () => {
    expect(readyLab().check().stdout).toBe(READY)
  })
})

// ── DW-6 ─────────────────────────────────────────────────────────────────────

describe('DW-6: per story: wait minutes, builder stops and tokens, this release and the previous', () => {
  it('sums waitedS of grant events whose what holds the story id, counts stop events, both files, a lease once', () => {
    const lab = new Lab()
    lab.story('106.2')
    lab.log([hookLine({ story: '106.2' }), hookLine({ story: '106.22', agentId: 'b' })])
    lab.events([{ time: 't', type: 'grant', lease: 'L1', what: '106.2-test', waitedS: 120 }, { time: 't', type: 'stop', lease: 'L1', what: '106.2-test' }], 'events.jsonl.1')
    lab.events([
      { time: 't', type: 'grant', lease: 'L1', what: '106.2-test', waitedS: 120 }, // the same lease again: counted once
      { time: 't', type: 'grant', lease: 'L2', what: 'final 106.2', waitedS: 60 },
      { time: 't', type: 'grant', lease: 'L3', what: '106.22-test', waitedS: 600 },
      { time: 't', type: 'wait', lease: 'L4', what: '106.2-test', waitedS: 999 },
      { time: 't', type: 'stop', lease: 'L3', what: '106.22-test' },
    ])
    const r = lab.write1()
    expect(r.status, r.stderr).toBe(0)
    const part = section(r.report, 'Per story')
    expect(rows(part, '106.2')).toEqual([['106.2', '3', '1', '35', 'not recorded', 'not recorded', 'not recorded']])
    expect(rows(part, '106.22')).toEqual([['106.22', '10', '1', '35', 'not recorded', 'not recorded', 'not recorded']])
  })
  it("the previous report's table gives the before figures", () => {
    const lab = new Lab()
    lab.log([hookLine({ story: '106.2' })])
    lab.report('1.7.0', [], '## Per story\n\n| Story | Wait minutes | Builder stops | Tokens | Before: wait minutes | Before: builder stops | Before: tokens |\n|---|---|---|---|---|---|---|\n| 106.2 | 4 | 2 | 900 | not recorded | not recorded | not recorded |\n\n')
    const r = lab.write1()
    expect(rows(section(r.report, 'Per story'), '106.2')).toEqual([['106.2', '0', '0', '35', '4', '2', '900']])
  })
  it('the template holds {{per-story}} once', () => {
    expect(readFileSync(KIT_TEMPLATE, 'utf8').split('{{per-story}}').length - 1).toBe(1)
  })
})

// ── DW-7 ─────────────────────────────────────────────────────────────────────

describe('DW-7: the cost-weighted column', () => {
  const weights = { sonnet: { in: 3, out: 15, cacheRead: 0.3, cacheWrite: 3.75 }, 'claude-sonnet': { in: 1, out: 2, cacheRead: 0, cacheWrite: 4 } }
  it('tokens x the weight of the longest model name part; a model with no weight says weights not set, never 0', () => {
    const lab = new Lab({ settings: { tokenWeights: weights } })
    lab.log([hookLine(), hookLine({ model: 'gpt-x' })])
    const r = lab.write1()
    expect(r.status, r.stderr).toBe(0)
    const part = section(r.report, 'Cost-weighted, by model and token type')
    expect(rows(part, 'claude-sonnet-4')).toEqual([
      ['claude-sonnet-4', 'in', '10', '1', '10'],
      ['claude-sonnet-4', 'out', '20', '2', '40'],
      ['claude-sonnet-4', 'cacheRead', '1000', '0', '0'],
      ['claude-sonnet-4', 'cacheWrite', '5', '4', '20'],
    ])
    expect(rows(part, 'gpt-x').map((cells) => cells.slice(3))).toEqual(Array(4).fill(['weights not set', 'weights not set']))
  })
  it('with tokenWeights {} the column says weights not set once', () => {
    const lab = new Lab()
    lab.log([hookLine(), hookLine({ model: 'gpt-x' })])
    const r = lab.write1()
    expect(r.report.split('weights not set').length - 1).toBe(1)
    expect(section(r.report, 'Cost-weighted, by model and token type')).toContain('weights not set')
  })
})

// ── 108.5 DW-4: the PR rule's lines (check-gate.mjs) ─────────────────────────

describe('108.5 DW-4: with checks.pr on, check prints the PR rule\'s lines before its own', () => {
  const CORE = dirname(SCRIPT)
  const sha256 = (text) => createHash('sha256').update(text).digest('hex')
  /** A ready lab with the guard layer named, so checks.pr is on by default. */
  const guardLab = () => readyLab({ settings: { layers: ['core', 'guard'] } })
  const system = async (lab) => {
    const { SYSTEM: GATE_SYSTEM } = await import(join(CORE, 'check-gate.mjs'))
    return { ...GATE_SYSTEM, stateDir: () => lab.state, cwd: () => lab.repo }
  }
  const record = async (lab, over) => {
    const { append } = await import(join(CORE, 'check-records.mjs'))
    const commit = git(lab.repo, 'rev-parse', 'HEAD')
    const one = { v: 1, time: '2026-12-10T00:00:00.000Z', kind: 'fail-before', story: null, epic: EPIC, commit,
      clean: false, files: [], exit: 1, signal: null, ranS: 1, lease: null, what: 'fail-before', argv: '0'.repeat(64),
      ...over }
    append(one, await system(lab))
  }
  /** fix pass A (FR-H1, SR-M3): the epic adds a test file after the default branch's tip, and the probe's record of
   * it failing on that base; a record with no test file is never a pass. */
  const provenTest = async (lab) => {
    const base = git(lab.repo, 'rev-parse', 'HEAD')
    git(lab.repo, 'update-ref', 'refs/remotes/origin/main', base)
    lab.write('tests/a.test.mjs', 'test a\n')
    lab.commit()
    const { PROBED } = await import(join(CORE, 'check-records.mjs'))
    await record(lab, { commit: base, files: [{ path: 'tests/a.test.mjs', sha256: sha256('test a\n') }], what: PROBED })
    await record(lab, { kind: 'light-check', clean: true, exit: 0, what: 'light' }) // the batch rule for that commit
  }
  const noTest = (sha) => `checks: no test file added or changed since ${sha}: a fail-before run needs one`
  /** A full run as full-check.mjs's runner records it (review A M2: a full-run record, never a run folder). */
  const fullRun = async (lab, what) => record(lab, { kind: 'full-run', what, clean: true, exit: what === 'pass' ? 0 : 1 })
  it('no fail-before record and no full run: the two checks lines, then nothing else of a ready repo', () => {
    const lab = guardLab()
    const head = git(lab.repo, 'rev-parse', 'HEAD').slice(0, 12)
    const r = lab.check()
    const noRun = `checks: no full run covering ${head} (node .saen/full-check.mjs start)`
    expect([r.status, lines(r)]).toEqual([1, [noTest(head), noRun]])
  })
  it('the checks lines come before the release check\'s own lines', () => {
    const lab = guardLab()
    rmSync(join(lab.repo, 'docs', 'releases', '1.8.0.md'))
    const r = lab.check()
    expect(lines(r).map((l) => l.split(':')[0])).toEqual(['checks', 'checks', 'release-report'])
  })
  it('a failed full run is named; with a fail-before record and a passed run the check decides as before', async () => {
    const lab = guardLab()
    await provenTest(lab)
    await fullRun(lab, 'fail')
    const head = git(lab.repo, 'rev-parse', 'HEAD').slice(0, 12)
    expect(lines(lab.check())).toEqual([`checks: the full run on ${head} is fail`])
    const ready = guardLab()
    await provenTest(ready)
    await fullRun(ready, 'pass')
    const r = ready.check()
    expect([r.status, r.stdout]).toEqual([0, READY])
  })
  it('story 110.2 DW-11: a green full run and a passing re-run: the check and check-gate.mjs pr agree', async () => {
    const commands = { failureList: 'node f.mjs', checksForChange: 'node c.mjs', runChecks: 'node r.mjs' }
    const lab = readyLab({ settings: { layers: ['core', 'guard'], commands } })
    await provenTest(lab)
    const F = git(lab.repo, 'rev-parse', 'HEAD')
    await fullRun(lab, 'pass')
    lab.write('src/fix.js', 'fix\n')
    lab.commit()
    const gate = () => spawnSync(process.execPath, [join(CORE, 'check-gate.mjs'), 'pr', '--epic', EPIC], {
      cwd: lab.repo, encoding: 'utf8', env: { PATH: GIT_BIN, ...BASE_ENV, HOME: lab.home, SAEN_STATE_DIR: lab.state } })
    const refused = gate()
    expect([refused.status, lab.check().status]).toEqual([1, 1])
    expect(lines(lab.check()).slice(0, lines(refused).length)).toEqual(lines(refused))
    const { appendRerun, commandHashes } = await import(join(CORE, 'rerun-records.mjs'))
    appendRerun({ v: 1, time: '2026-12-10T01:00:00.000Z', kind: 'rerun', epic: EPIC, since: F,
      commit: git(lab.repo, 'rev-parse', 'HEAD'), clean: true, verdict: 'pass', failed: 0, touched: 1,
      commands: commandHashes(commands), exit: 0, signal: null, ranS: 1 }, await system(lab))
    expect([gate().status, gate().stdout]).toEqual([0, ''])
    const r = lab.check()
    expect([r.status, r.stdout]).toEqual([0, READY])
  })
  it('checks.pr false: the check decides as before', () => {
    const r = readyLab({ settings: { layers: ['core', 'guard'], checks: { pr: false } } }).check()
    expect([r.status, r.stdout]).toEqual([0, READY])
  })
  it('the default branch\'s settings in error: one checks line', () => {
    const r = readyLab({ settings: { checks: { pr: 'yes' } } }).check()
    const said = "checks: the default branch's .saen/process.json is in error: "
    expect([r.status, lines(r)[0].startsWith(said)]).toEqual([1, true])
  })
  it('R18: a branch that commits checks.pr false still gets the PR rule (the default branch\'s settings decide)', () => {
    const lab = guardLab()
    git(lab.repo, 'switch', '-q', '-c', 'feature/epic-106-x')
    lab.write('.saen/process.json', `${JSON.stringify({ schemaVersion: 1, layers: ['core', 'guard'], checks: { pr: false } })}\n`)
    lab.commit()
    const r = lab.check()
    expect(r.status).toBe(1)
    expect(lines(r).every((l) => l.startsWith('checks: '))).toBe(true)
    expect(lines(r)[0]).toMatch(/^checks: no test file added or changed since [0-9a-f]{12}: a fail-before run needs one$/)
  })
})

// ── the live gate: the report of the PR's --head branch, not of the work tree ─────────────────────────────────

describe('prGate with a head branch reads the report committed on that branch', () => {
  const HEAD_BRANCH = `feature/epic-${EPIC}`
  /** A ready lab on main, and the epic branch whose committed report has the rows `rows`; the work tree back on main. */
  function twoReports(onMain, onHead) {
    const lab = readyLab()
    lab.report('1.8.0', onMain)
    lab.commit()
    git(lab.repo, 'switch', '-q', '-c', HEAD_BRANCH)
    lab.report('1.8.0', onHead)
    lab.commit()
    git(lab.repo, 'switch', '-q', 'main')
    return lab
  }
  const gate = async (lab) => (await import(pathToFileURL(SCRIPT).href)).prGate(undefined, { cwd: lab.repo, branch: HEAD_BRANCH })

  it('the head branch has a row with no answer, the work tree has every row answered: refused, naming the row', async () => {
    const lab = twoReports([['a', 'approve STORY-106.1'], ['b', 'refuse']], [['a', 'approve STORY-106.1'], ['b', '']])
    const r = await gate(lab)
    expect(r.lines).toContain('release-report: row 2 has no owner answer')
    expect(r.refused).toBe(true)
  })
  it('the head branch has every row answered, the work tree has an empty one: no report line', async () => {
    const lab = twoReports([['a', 'approve STORY-106.1'], ['b', '']], [['a', 'approve STORY-106.1'], ['b', 'refuse']])
    const r = await gate(lab)
    expect(r.lines.filter((line) => /owner answer|no report/.test(line))).toEqual([])
  })
  it('the head branch has no report, the work tree has one: no report', async () => {
    const lab = readyLab()
    lab.commit()
    git(lab.repo, 'switch', '-q', '-c', HEAD_BRANCH)
    git(lab.repo, 'rm', '-q', 'docs/releases/1.8.0.md')
    lab.commit()
    git(lab.repo, 'switch', '-q', 'main')
    expect((await gate(lab)).lines).toContain(`release-report: no report for ${EPIC}: run release-report.mjs first`)
  })
})
