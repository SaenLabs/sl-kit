/**
 * process-kit-release-report.test.mjs — story 101.13: the release report, `kit/core/.saen/release-report.mjs`.
 *
 * Each test makes a throwaway git repo (an empty home folder, so no real git config is read) with the kit's template
 * at docs/epics/_release-report-template.md, committed `.saen/process.json` (and `.saen/known-failures.json` where a
 * test needs it), and each epic's `_evidence/agent-runs.jsonl` on disk. Transcripts are synthetic. A fake `gh` (a
 * small Node script) answers from a per-test table keyed by the request path and records each argument list; PATH
 * holds only that folder and a folder with a link to git, so no test can start the real gh or reach GitHub.
 *
 * KIT_RELEASE_REPORT_SCRIPT can name another copy of the script (to show these tests failing on a missing one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const KIT_SAEN = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = process.env.KIT_RELEASE_REPORT_SCRIPT ?? join(KIT_SAEN, 'release-report.mjs')
const KIT_TEMPLATE = join(REPO, 'kit', 'core', 'docs', 'epics', '_release-report-template.md')
const OWNER_REPO = 'acme/widgets'
const RUNS_PATH = (branch) => `repos/${OWNER_REPO}/actions/runs?branch=${encodeURIComponent(branch)}&per_page=100`
const JOBS_PATH = (id) => `repos/${OWNER_REPO}/actions/runs/${id}/jobs?per_page=100`

// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-release-report-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

const HOME = temp('kit-release-report-home-')
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']
const GIT_PATH = (() => {
  const found = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
  if (!found) throw new Error('git is not on PATH')
  return found
})()
const GIT_BIN = temp('kit-release-report-git-')
symlinkSync(GIT_PATH, join(GIT_BIN, 'git'))
const BASE_ENV = { HOME, XDG_CONFIG_HOME: HOME, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' }

function git(dir, ...args) {
  const r = spawnSync('git', [...IDENTITY, '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: { PATH: GIT_BIN, ...BASE_ENV } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

/** A fake gh: records its arguments, answers from the table by the last argument (pages printed back to back). */
const FAKE_GH = `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(['gh', ...args]) + '\\n')
const table = JSON.parse(fs.readFileSync(process.env.FAKE_GH_TABLE, 'utf8'))
const reply = Object.hasOwn(table, args[args.length - 1]) ? table[args[args.length - 1]] : null
if (reply === null) {
  process.stderr.write('gh: Not Found (HTTP 404)\\n')
  process.exit(1)
}
if (reply.stderr) process.stderr.write(reply.stderr)
if (typeof reply.raw === 'string') process.stdout.write(reply.raw)
else for (const page of reply.pages) process.stdout.write(JSON.stringify(page))
process.exit(reply.code ?? 0)
`
/** A recording stand-in for git: records the program and runs the real one. */
const FAKE_GIT = `#!${process.execPath}
const fs = require('node:fs')
const { spawnSync } = require('node:child_process')
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(['git']) + '\\n')
const r = spawnSync(${JSON.stringify(GIT_PATH)}, process.argv.slice(2), { stdio: 'inherit' })
process.exit(r.status ?? 1)
`

/** One log line, as the contract shapes it; `over` replaces fields. */
const logLine = (over = {}) => ({ date: '2026-12-01', story: '101.1', stage: 'build', model: 'sonnet', tokens: 100, minutes: 5, kind: 'agent', note: 'n', ...over })
const jsonl = (lines) => lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n'

class Lab {
  /** `settings` are HEAD's committed settings; `files` more committed files ({ path: text }). */
  constructor({ settings = {}, files = {}, template } = {}) {
    this.dir = temp()
    this.repo = join(this.dir, 'repo')
    this.bin = join(this.dir, 'bin')
    mkdirSync(join(this.repo, '.saen'), { recursive: true })
    mkdirSync(join(this.repo, 'docs', 'epics'), { recursive: true })
    mkdirSync(this.bin)
    writeFileSync(join(this.bin, 'gh'), FAKE_GH, { mode: 0o755 })
    this.log = join(this.dir, 'calls.log')
    this.tableFile = join(this.dir, 'gh.json')
    this.replies({})
    git(this.repo, 'init', '-q', '-b', 'main')
    git(this.repo, 'remote', 'add', 'origin', `https://github.com/${OWNER_REPO}.git`)
    writeFileSync(join(this.repo, 'docs', 'epics', '_release-report-template.md'), template ?? readFileSync(KIT_TEMPLATE, 'utf8'))
    this.writeSettings(settings)
    for (const [path, text] of Object.entries(files)) this.write(path, text)
    this.head = this.commit('first')
  }

  write(path, text) {
    mkdirSync(dirname(join(this.repo, path)), { recursive: true })
    writeFileSync(join(this.repo, path), text)
  }

  writeSettings(value) {
    this.write('.saen/process.json', `${JSON.stringify({ schemaVersion: 1, ...value }, null, 2)}\n`)
  }

  commit(message) {
    git(this.repo, 'add', '-A')
    git(this.repo, 'commit', '-q', '--allow-empty', '-m', message)
    this.head = git(this.repo, 'rev-parse', 'HEAD')
    return this.head
  }

  /** Writes an epic's log (on disk only: the script reads the work tree's). */
  epic(name, lines) {
    const folder = join(this.repo, 'docs', 'epics', name, '_evidence')
    mkdirSync(folder, { recursive: true })
    if (lines !== undefined) writeFileSync(join(folder, 'agent-runs.jsonl'), typeof lines === 'string' || Buffer.isBuffer(lines) ? lines : jsonl(lines))
    return join(folder, 'agent-runs.jsonl')
  }

  replies(table) {
    writeFileSync(this.tableFile, JSON.stringify(table))
  }

  reportPath(version = '1.5.0') {
    return join(this.repo, 'docs', 'releases', `${version}.md`)
  }

  /** Runs the script with node, no shell, in the repo. `path` replaces PATH. */
  run(args, { gh = true, path, env = {} } = {}) {
    rmSync(this.log, { force: true })
    const r = spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd: this.repo,
      encoding: 'utf8',
      env: { PATH: path ?? (gh ? `${this.bin}:${GIT_BIN}` : GIT_BIN), ...BASE_ENV, FAKE_GH_LOG: this.log, FAKE_GH_TABLE: this.tableFile, ...env },
      timeout: 60_000,
    })
    expect(r.error, 'the script ended on its own').toBeUndefined()
    expect(r.stderr, 'the script loads').not.toMatch(/Cannot find module|ERR_MODULE_NOT_FOUND|SyntaxError: /)
    const calls = existsSync(this.log) ? readFileSync(this.log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
    const version = args[args.indexOf('--version') + 1]
    const report = existsSync(this.reportPath(version)) ? readFileSync(this.reportPath(version), 'utf8') : null
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls, report }
  }
}

/** The text of a `## ` section (up to the next `## `). */
function section(report, heading) {
  const lines = report.split('\n')
  const from = lines.findIndex((l) => l === `## ${heading}` || l === `### ${heading}`)
  if (from === -1) return ''
  const level = lines[from].split(' ')[0]
  const rest = lines.slice(from + 1)
  const to = rest.findIndex((l) => /^#{2,3} /.test(l) && l.split(' ')[0].length <= level.length)
  return (to === -1 ? rest : rest.slice(0, to)).join('\n')
}
/** The table rows (cells trimmed) of a text that start with `first`. */
const rows = (text, ...first) =>
  text
    .split('\n')
    .filter((l) => l.startsWith('| '))
    .map((l) => l.slice(2, -2).split(/ (?<!\\)\| /).map((c) => c.trim()))
    .filter((cells) => first.every((f, i) => cells[i] === f))
const proposalRows = (report) => rows(section(report, 'Proposed changes')).filter((cells) => /^\d+$/.test(cells[0]))
const ruleRows = (report, n) => proposalRows(report).filter((cells) => cells[1].startsWith(`(rule ${n})`))

// ── DW-1: tokens ─────────────────────────────────────────────────────────────

describe('DW-1: tokens per epic, stage and model, and per release', () => {
  it('gives the exact sums; null is "not reported" and left out of the sums', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [
      logLine({ tokens: 100 }),
      logLine({ tokens: 250 }),
      logLine({ tokens: null }),
      logLine({ stage: 'research', model: 'opus', tokens: 1000, minutes: 12 }),
    ])
    lab.epic('102-beta', [logLine({ tokens: 50, minutes: null }), logLine({ stage: 'tests', model: 'opus', tokens: null, minutes: null })])
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--epic', '102-beta'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toBe('release-report: wrote docs/releases/1.5.0.md\n')
    const tokens = section(r.report, 'Where the tokens went')
    expect(rows(tokens, '101-alpha', 'build', 'sonnet')).toEqual([['101-alpha', 'build', 'sonnet', '3', '350', '1', '15']])
    expect(rows(tokens, '101-alpha', 'research', 'opus')).toEqual([['101-alpha', 'research', 'opus', '1', '1000', '0', '12']])
    expect(rows(tokens, '101-alpha', '**all**')).toEqual([['101-alpha', '**all**', '**all**', '4', '**1350**', '1', '27']])
    expect(rows(tokens, '102-beta', 'build', 'sonnet')).toEqual([['102-beta', 'build', 'sonnet', '1', '50', '0', 'not reported']])
    expect(rows(tokens, '102-beta', 'tests', 'opus')).toEqual([['102-beta', 'tests', 'opus', '1', 'not reported', '1', 'not reported']])
    expect(rows(tokens, '102-beta', '**all**')).toEqual([['102-beta', '**all**', '**all**', '2', '**50**', '1', 'not reported']])
    // the release, by stage and model; by stage; by model
    expect(rows(tokens, 'build', 'sonnet')).toEqual([['build', 'sonnet', '4', '400', '1', '28.6%']])
    expect(rows(tokens, 'research', 'opus')).toEqual([['research', 'opus', '1', '1000', '0', '71.4%']])
    expect(rows(tokens, 'tests', 'opus')).toEqual([['tests', 'opus', '1', 'not reported', '1', '0.0%']])
    expect(rows(tokens, 'build')).toContainEqual(['build', '4', '400', '1', '28.6%'])
    expect(rows(tokens, 'opus')).toEqual([['opus', '2', '1000', '1', '71.4%']])
    expect(tokens).toContain('Release total: **1400** tokens reported on 4 lines; 2 lines not reported (left out of the sums).')
    expect(r.report).toContain('**Epics in this release:** `101-alpha`, `102-beta`')
    expect(section(r.report, 'What could not be read').trim()).toBe('Nothing: every input was read.')
  })
})

// ── DW-2: bad log lines ──────────────────────────────────────────────────────

describe('DW-2: a bad log line is skipped and named; a bad log is not read', () => {
  const raw = (text) => text
  const bad = [
    ['tokens -5', logLine({ tokens: -5 })],
    ['tokens "12"', logLine({ tokens: '12' })],
    ['tokens 1e400', raw(JSON.stringify(logLine()).replace('"tokens":100', '"tokens":1e400'))],
    ['an unknown stage', logLine({ stage: 'lunch' })],
    ['an unknown kind', logLine({ kind: 'nap' })],
    ['a ninth key', { ...logLine(), extra: 1 }],
    ['__proto__', raw(JSON.stringify(logLine()).replace('{', '{"__proto__":{"x":1},'))],
    ['a missing key', (() => { const l = logLine(); delete l.note; return l })()], // prettier-ignore
    ['a line over 64 KiB', logLine({ note: 'x'.repeat(70 * 1024) })],
    ['a model with |', logLine({ model: 'a|b' })],
    ['a model with a newline', logLine({ model: 'a\nb' })],
    ['a model <script>', logLine({ model: '<script>' })],
    ['a model ](javascript:', logLine({ model: '](javascript:x' })],
    ['not JSON', raw('{not json')],
  ]
  it.each(bad)('%s → skipped, named with its epic and line number, exit 1, the report written', (_, line) => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine({ tokens: 7 }), line, logLine({ tokens: 8 })])
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha'])
    expect(r.status, r.stderr).toBe(1)
    expect(r.stderr).toMatch(/release-report: could not read: docs\/epics\/101-alpha\/_evidence\/agent-runs\.jsonl line 2: .*: skipped/)
    expect(section(r.report, 'What could not be read')).toMatch(/- docs\/epics\/101-alpha\/_evidence\/agent-runs\.jsonl line 2: /)
    expect(section(r.report, 'Where the tokens went')).toContain('Release total: **15** tokens reported on 2 lines')
    expect(r.report).not.toMatch(/<script>|javascript:|a\|b/)
  })

  it('a note holding | , a newline, <script> or ](javascript: is never printed', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine({ note: 'NOTE-MARKER | x\n<script>](javascript:alert(1))' })])
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.report).not.toMatch(/NOTE-MARKER|<script>|javascript:/)
  })

  it('a log that is a link, or of 5 MiB plus one byte, is not read and is named', () => {
    const lab = new Lab()
    const elsewhere = join(lab.dir, 'elsewhere.jsonl')
    writeFileSync(elsewhere, jsonl([logLine()]))
    symlinkSync(elsewhere, lab.epic('101-alpha'))
    lab.epic('102-beta', Buffer.alloc(5 * 1024 * 1024 + 1, 0x20))
    lab.epic('103-gamma', `${JSON.stringify(logLine({ note: 'y'.repeat(10 * 1024 * 1024) }))}\n`) // one 10 MB line
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--epic', '102-beta', '--epic', '103-gamma'])
    expect(r.status, r.stderr).toBe(1)
    const unread = section(r.report, 'What could not be read')
    expect(unread).toContain('- docs/epics/101-alpha/_evidence/agent-runs.jsonl is a symbolic link: not read')
    expect(unread).toContain(`- docs/epics/102-beta/_evidence/agent-runs.jsonl is larger than ${5 * 1024 * 1024} bytes: not read`)
    expect(unread).toContain(`- docs/epics/103-gamma/_evidence/agent-runs.jsonl is larger than ${5 * 1024 * 1024} bytes: not read`)
    expect(r.stderr).toContain('could not read: docs/epics/101-alpha/_evidence/agent-runs.jsonl is a symbolic link')
  })

  it('a log of exactly 5 MiB is read', () => {
    const lab = new Lab()
    const line = `${JSON.stringify(logLine({ tokens: 3 }))}\n`
    // the token collector ends the log with one newline, so it is 5 MiB when it is read (111.11)
    lab.epic('101-alpha', line + ' '.repeat(5 * 1024 * 1024 - line.length - 1))
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.report).toContain('Release total: **3** tokens reported on 1 line;')
  })
})

// ── DW-3: the main session ───────────────────────────────────────────────────

const assistant = (id, model, usage, more = {}) => ({
  type: 'assistant',
  isSidechain: false,
  message: { id, model, role: 'assistant', content: [{ type: 'text', text: 'TRANSCRIPT-MARKER sk-ant-api03-FAKEFAKEFAKE' }], usage },
  ...more,
})
const usage = (input, output, write, read) => ({ input_tokens: input, output_tokens: output, cache_creation_input_tokens: write, cache_read_input_tokens: read })

describe('DW-3: the main session', () => {
  function transcript(lab, lines, name = 'PATH-MARKER-session') {
    const folder = join(lab.dir, name)
    mkdirSync(folder, { recursive: true })
    const path = join(folder, 'transcript.jsonl')
    writeFileSync(path, jsonl(lines))
    return path
  }

  it('counts each message id once, leaves out sidechain lines and non-JSON lines; no text or path reaches the report', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine({ tokens: 10 })])
    const one = Array.from({ length: 9 }, () => assistant('msg_1', 'claude-opus-5-5', usage(10, 5, 100, 1000)))
    const path = transcript(lab, [
      { type: 'user', message: { role: 'user', content: 'TRANSCRIPT-MARKER' } },
      ...one,
      assistant('msg_2', 'claude-sonnet-4-6', usage(1, 2, 3, 4)),
      assistant('msg_3', 'claude-opus-5-5', usage(1_000_000, 1, 1, 1), { isSidechain: true }),
      '{this is not json TRANSCRIPT-MARKER',
      assistant('msg_4', '<synthetic>', usage(0, 7, 0, 0)),
    ])
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--session', path])
    expect(r.status, r.stderr).toBe(0)
    const main = section(r.report, 'The main session')
    expect(rows(main, 'session 1', 'claude-opus-5-5')).toEqual([['session 1', 'claude-opus-5-5', '1', '10', '5', '100', '115']])
    expect(rows(main, 'session 1', 'claude-sonnet-4-6')).toEqual([['session 1', 'claude-sonnet-4-6', '1', '1', '2', '3', '6']])
    expect(rows(main, 'session 1', 'other')).toEqual([['session 1', 'other', '1', '0', '7', '0', '7']])
    expect(rows(main, '**all**')).toEqual([['**all**', '**all**', '3', '11', '14', '103', '**128**']])
    expect(main).toContain('Cache reads, left out of the count and of rule 6: **1004** (session 1 claude-opus-5-5: 1000; session 1 claude-sonnet-4-6: 4; session 1 other: 0)')
    expect(main).toContain('comparable only roughly')
    expect(main).toContain('session 1: 1 line that could not be read as JSON passed over')
    for (const text of [r.report, r.stdout, r.stderr]) {
      expect(text).not.toMatch(/TRANSCRIPT-MARKER|PATH-MARKER|sk-ant|msg_1|transcript\.jsonl/)
    }
  })

  it('lines longer than the 1 MiB read buffer, and a last line without a line break, are read whole', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    const big = (id) => {
      const line = assistant(id, 'claude-opus-5-5', usage(1, 1, 0, 0))
      line.message.content[0].text = 'z'.repeat(1536 * 1024)
      return JSON.stringify(line)
    }
    const path = join(lab.dir, 'big.jsonl')
    writeFileSync(path, `${'p'.repeat(700 * 1024)}\n${big('a')}\n${big('b')}\n${big('a')}\n${JSON.stringify(assistant('c', 'claude-opus-5-5', usage(1, 1, 0, 0)))}`)
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--session', path])
    expect(r.status, r.stderr).toBe(0)
    expect(rows(section(r.report, 'The main session'), 'session 1', 'claude-opus-5-5')).toEqual([['session 1', 'claude-opus-5-5', '3', '3', '3', '0', '6']])
  })

  it('a transcript with no line of the known shape: "format not recognised: not counted", exit 1', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    const path = transcript(lab, [{ type: 'user', message: { content: 'hi' } }, { type: 'assistant', message: { id: 'x', content: 'no usage' } }])
    const good = transcript(lab, [assistant('m', 'claude-opus-5-5', usage(1, 1, 0, 0))], 'other')
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--session', good, '--session', path])
    expect(r.status, r.stderr).toBe(1)
    expect(section(r.report, 'The main session')).toContain('- session 2: format not recognised: not counted')
    expect(section(r.report, 'What could not be read')).toContain('- session 2: format not recognised: not counted')
    expect(r.stderr).toContain('could not read: session 2: format not recognised: not counted')
    expect(rows(section(r.report, 'The main session'), 'session 1', 'claude-opus-5-5')).toHaveLength(1)
  })

  it('a session that is a link, a folder, a pipe or /dev/zero is refused and named, never waited on', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    const real = transcript(lab, [assistant('m', 'claude-opus-5-5', usage(1, 1, 0, 0))])
    const link = join(lab.dir, 'link.jsonl')
    symlinkSync(real, link)
    const pipe = join(lab.dir, 'pipe')
    expect(spawnSync('mkfifo', [pipe]).status).toBe(0)
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--session', link, '--session', lab.dir, '--session', pipe, '--session', '/dev/zero'])
    expect(r.status, r.stderr).toBe(1)
    const unread = section(r.report, 'What could not be read')
    expect(unread).toContain('- session 1: is a symbolic link: not counted')
    expect(unread).toContain('- session 2: is not a regular file: not counted')
    expect(unread).toContain('- session 3: is not a regular file: not counted')
    expect(unread).toContain('- session 4: is not a regular file: not counted')
  })

  it('without --session the section says "Not asked"', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha'])
    expect(section(r.report, 'The main session')).toContain('Not asked: give `--session <transcript>`')
  })
})

// ── DW-4: loops ──────────────────────────────────────────────────────────────

describe('DW-4: loops', () => {
  it('counts the loop lines per epic and stage', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine(), ...Array.from({ length: 3 }, () => logLine({ kind: 'loop' })), logLine({ kind: 'loop', stage: 'fix' })])
    lab.epic('102-beta', [logLine({ kind: 'loop' }), logLine({ kind: 'loop' }), logLine({ kind: 'run', stage: 'checks', model: 'script' })])
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--epic', '102-beta'])
    expect(r.status, r.stderr).toBe(0)
    const loops = rows(section(r.report, 'How often each loop ran'))
    expect(loops).toEqual([
      ['Epic', 'Stage', 'Loops'],
      ['101-alpha', 'build', '3'],
      ['101-alpha', 'fix', '1'],
      ['102-beta', 'build', '2'],
    ])
  })
})

// ── DW-5: full runs ──────────────────────────────────────────────────────────

describe('DW-5: full runs from the log and from the pass records, shown apart', () => {
  it('reads the records of the commits in <from>..HEAD only; a link or a record that is not JSON with minutes is named', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine({ kind: 'run', stage: 'checks', model: 'script', tokens: null, minutes: 7 })])
    const from = lab.head
    const c2 = lab.commit('two')
    const c3 = lab.commit('three')
    const c4 = lab.commit('four')
    const c5 = lab.commit('five')
    const passed = join(lab.repo, '.git', 'saen-local-gate', 'passed')
    mkdirSync(passed, { recursive: true })
    writeFileSync(join(passed, from), JSON.stringify({ commit: from, minutes: 99 }))
    writeFileSync(join(passed, c2), JSON.stringify({ commit: c2, minutes: 12.5 }))
    writeFileSync(join(lab.dir, 'target'), JSON.stringify({ minutes: 1 }))
    symlinkSync(join(lab.dir, 'target'), join(passed, c3))
    writeFileSync(join(passed, c4), 'not json')
    writeFileSync(join(passed, c5), JSON.stringify({ commit: c5 }))
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--from', from])
    expect(r.status, r.stderr).toBe(1)
    const runs = section(r.report, 'Full runs')
    const [logPart, recordPart] = runs.split("#### The local gate's pass records")
    expect(rows(logPart, '101-alpha')).toEqual([['101-alpha', '1', '2026-12-01', '101.1', 'checks', '7']])
    expect(rows(recordPart, `\`${c2.slice(0, 12)}\``)).toEqual([[`\`${c2.slice(0, 12)}\``, '12.5']])
    // The <from> commit's own record (99 minutes) is left out. Checked by row, not by text: a commit id may hold "99".
    expect(rows(recordPart).filter((c) => c[0] === `\`${from.slice(0, 12)}\`` || c[1] === '99')).toEqual([])
    expect(rows(recordPart).filter((c) => c[0].startsWith('`'))).toHaveLength(1)
    expect(runs).toContain('never added together')
    const unread = section(r.report, 'What could not be read')
    expect(unread).toContain(`- the pass record of ${c3.slice(0, 12)} is a symbolic link: skipped`)
    expect(unread).toContain(`- the pass record of ${c4.slice(0, 12)} is not JSON with minutes: skipped`)
    expect(unread).toContain(`- the pass record of ${c5.slice(0, 12)} is not JSON with minutes: skipped`)
  })

  it('final review #9: the --no-review runs of the epics, with their reasons, from the review store', async () => {
    const REC = await import(pathToFileURL(join(KIT_SAEN, 'review-record.mjs')).href)
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    const state = temp('kit-release-report-state-')
    chmodSync(state, 0o700)
    const own = { ...REC.SYSTEM, stateDir: () => state, cwd: () => lab.repo }
    const none = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--print'], { env: { SAEN_STATE_DIR: state } })
    expect(none.stdout).toContain('#### Full runs started with --no-review\n\nNone.')
    REC.recordNoReview({ epic: '101-alpha', commit: lab.head, run: 'w000000000000-20261221T000000000-00000000', reason: 'the reviewer is away | [x](y)' }, own)
    REC.recordNoReview({ epic: '102-beta', commit: lab.head, run: 'w000000000000-20261221T000000000-00000001', reason: 'another epic, not asked' }, own)
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha'], { env: { SAEN_STATE_DIR: state } })
    expect(r.status, r.stderr).toBe(0)
    const runs = section(r.report, 'Full runs')
    expect(runs).toMatch(new RegExp(`#### Full runs started with --no-review\\n\\n- \`w000000000000-20261221T000000000-00000000\` on \`${lab.head.slice(0, 12)}\` \\(101-alpha\\), \\S+Z: the reviewer is away \\\\\\| \\\\\\[x\\\\\\]\\(y\\)`))
    expect(runs).not.toContain('another epic')
  })

  it('119.20 DW-9: per epic, the carried approvals (carriedCount) and the fix-review fix lines not reviewed', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    lab.epic('102-beta', [logLine()])
    const state = temp('kit-release-report-state-')
    chmodSync(state, 0o700)
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--epic', '102-beta', '--print'], { env: { SAEN_STATE_DIR: state } })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain(['#### Carried approvals and fix-review fixes', '', '- `101-alpha`: carried approvals: 0',
      '- `101-alpha`: fix-review fix lines not reviewed: 0', '- `102-beta`: carried approvals: 0', '- `102-beta`: fix-review fix lines not reviewed: 0'].join('\n'))
  })

  it('without --from the pass records are "Not asked"', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha'])
    expect(r.status).toBe(0)
    expect(section(r.report, 'Full runs')).toContain('Not asked: give `--from')
  })

  it('a --from that is not a commit here: exit 2, nothing written', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--from', 'no-such-branch'])
    expect(r.status).toBe(2)
    expect(r.report).toBeNull()
  })
})

// ── DW-6: CI minutes ─────────────────────────────────────────────────────────

describe('DW-6: CI minutes through gh api GETs only', () => {
  const at = (m, s = 0) => `2026-12-01T10:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}Z`
  const job = (start, end) => ({ id: 1, name: 'job', started_at: start, completed_at: end })
  function ciLab() {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    lab.replies({
      [RUNS_PATH('feature/epic-101')]: {
        pages: [
          { total_count: 2, workflow_runs: [{ id: 11, name: 'CI' }] },
          { total_count: 2, workflow_runs: [{ id: 12, name: 'Bad|Name\u001b[31m<b>' }] },
        ],
      },
      [JOBS_PATH(11)]: { pages: [{ total_count: 2, jobs: [job(at(0), at(1, 1)), job(at(0), at(0, 30))] }] },
      [JOBS_PATH(12)]: { pages: [{ total_count: 1, jobs: [job(at(0), at(10)), job(at(0), null)] }] },
    })
    return lab
  }
  const ARGS = ['--version', '1.5.0', '--epic', '101-alpha', '--ci-branch', 'feature/epic-101']

  it('makes exactly the GET calls, none with a method or field flag; rounds each job up; escapes names', () => {
    const lab = ciLab()
    const r = lab.run(ARGS, { env: { GH_HOST: 'evil.example.com' } })
    expect(r.status, r.stderr).toBe(0)
    const gh = r.calls.filter((c) => c[0] === 'gh').map((c) => c.slice(1))
    expect(gh).toEqual([
      ['api', '--hostname', 'github.com', '--paginate', RUNS_PATH('feature/epic-101')],
      ['api', '--hostname', 'github.com', '--paginate', JOBS_PATH(11)],
      ['api', '--hostname', 'github.com', '--paginate', JOBS_PATH(12)],
    ])
    for (const call of gh) {
      expect(call.some((a) => /^(?:-X|--method|-f|-F|--field|--raw-field|--input)(?:=|$)/.test(a))).toBe(false)
    }
    const ci = section(r.report, 'CI minutes')
    expect(rows(ci, 'feature/epic-101', 'CI')).toEqual([['feature/epic-101', 'CI', '1', '2', '3']])
    expect(rows(ci, 'feature/epic-101', 'Bad\\|Name\\x1b\\[31m&lt;b&gt;')).toEqual([['feature/epic-101', 'Bad\\|Name\\x1b\\[31m&lt;b&gt;', '1', '1', '10']])
    expect(ci).toContain('Total: **13** job minutes (an estimate; the GitHub billing page is the record).')
    expect(ci).toContain('1 job without a start and an end time not counted.')
    expect(r.report).not.toContain('\u001b')
  })

  it('gh missing: named, exit 1, the report written', () => {
    const lab = ciLab()
    const r = lab.run(ARGS, { gh: false })
    expect(r.status).toBe(1)
    expect(r.report).not.toBeNull()
    expect(section(r.report, 'What could not be read')).toContain('gh (the GitHub CLI) is not installed or not on PATH')
  })

  it.each([
    ['failing', { raw: '', stderr: 'HTTP 401: Bad credentials\n', code: 1 }, /failed \(exit 1\): HTTP 401: Bad credentials/],
    ['printing invalid JSON', { raw: '{"workflow_runs": [' }, /printed no JSON/],
    ['printing nothing', { raw: '' }, /printed nothing/],
  ])('gh %s: named, exit 1, the report written', (_, reply, expected) => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    lab.replies({ [RUNS_PATH('feature/epic-101')]: reply })
    const r = lab.run(ARGS)
    expect(r.status).toBe(1)
    expect(r.report).not.toBeNull()
    expect(section(r.report, 'What could not be read')).toMatch(expected)
  })

  it('without --ci-branch, gh never runs and the section says "Not asked"', () => {
    const lab = ciLab()
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha'])
    expect(r.status).toBe(0)
    expect(r.calls.filter((c) => c[0] === 'gh')).toEqual([])
    expect(section(r.report, 'CI minutes')).toContain('Not asked')
  })

  it('a remote that is not github.com: named, gh never runs', () => {
    const lab = ciLab()
    git(lab.repo, 'remote', 'set-url', 'origin', 'https://example.com/acme/widgets.git')
    const r = lab.run(ARGS)
    expect(r.status).toBe(1)
    expect(r.calls.filter((c) => c[0] === 'gh')).toEqual([])
    expect(section(r.report, 'What could not be read')).toContain('the remote origin is not a github.com repo')
  })
})

// ── DW-7: known failures and exceptions from HEAD ────────────────────────────

const exception = (reviewBy, approvedBy = 'the owner') => ({ reason: 'no linter yet', approvedBy, date: '2000-01-01', reviewBy })
const entry = (id, ruling) => ({ id, check: 'e2e', line: `FAIL ${id}`, firstSeen: { date: '2026-11-30', commit: 'abc1234' }, batch: 1, ruling, by: 'the owner', story: 'STORY-1.2' })

describe('DW-7: known failures and exceptions come from HEAD, not the work tree', () => {
  it('an uncommitted entry or exception does not appear; a past reviewBy is overdue', () => {
    const settings = { qualityFloor: { exceptions: { lint: exception('2000-06-01'), deps: exception('2999-12-31') } } }
    const register = { batch: 1, entries: [entry('e1-fix', 'fix'), entry('e2-acc', 'accepted')] }
    const lab = new Lab({ settings, files: { '.saen/known-failures.json': JSON.stringify(register) } })
    lab.epic('101-alpha', [logLine()])
    lab.writeSettings({ qualityFloor: { exceptions: { ...settings.qualityFloor.exceptions, typecheck: exception('2999-12-31') } } })
    lab.write('.saen/known-failures.json', JSON.stringify({ ...register, entries: [...register.entries, entry('e3-disk', 'fix')] }))
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha'])
    expect(r.status, r.stderr).toBe(0)
    const known = section(r.report, 'Open known failures')
    expect(rows(known, 'e1-fix')).toEqual([['e1-fix', 'e2e', 'fix', 'the owner', 'STORY-1.2', '2026-11-30']])
    expect(rows(known, 'e2-acc')).toHaveLength(1)
    expect(r.report).not.toContain('e3-disk')
    const exceptions = section(r.report, "The quality floor's exceptions")
    expect(rows(exceptions, 'lint')).toEqual([['lint', 'no linter yet', 'the owner', '2000-01-01', '2000-06-01', '**overdue**']])
    expect(rows(exceptions, 'deps')).toEqual([['deps', 'no linter yet', 'the owner', '2000-01-01', '2999-12-31', 'not yet']])
    expect(rows(exceptions, 'typecheck')).toEqual([])
  })

  it("HEAD's settings in error: exit 3, nothing written", () => {
    const lab = new Lab({ settings: { optIn: { checksRan: 'yes' } } })
    lab.epic('101-alpha', [logLine()])
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha'])
    expect(r.status).toBe(3)
    expect(r.stderr).toContain('nothing written')
    expect(existsSync(join(lab.repo, 'docs', 'releases'))).toBe(false)
  })

  it('a register that HEAD has as a link is named, not followed', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    symlinkSync('../elsewhere.json', join(lab.repo, '.saen', 'known-failures.json'))
    lab.commit('link')
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha'])
    expect(r.status).toBe(1)
    expect(section(r.report, 'What could not be read')).toContain("HEAD's .saen/known-failures.json is a symbolic link: not read")
  })
})

// ── DW-8: the seven rules ────────────────────────────────────────────────────

describe('DW-8: each rule adds its row just over its limit and none at it; every Answer is empty', () => {
  const report = (lab, args = []) => {
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', ...args])
    expect(r.report, r.stderr).not.toBeNull()
    for (const cells of proposalRows(r.report)) expect(cells[4]).toBe('')
    return r.report
  }
  const stages = (build, research, tests) => [logLine({ tokens: build }), logLine({ stage: 'research', tokens: research }), logLine({ stage: 'tests', tokens: tests })]

  it('rule 1: a stage over 40% of the agent tokens', () => {
    const over = new Lab()
    over.epic('101-alpha', stages(41, 40, 19))
    expect(ruleRows(report(over), 1)).toEqual([[expect.any(String), expect.stringContaining('The build stage'), '41 of 100 tokens (41.0%; the limit is 40%)', 'repo workflow', '']])
    const at = new Lab()
    at.epic('101-alpha', stages(40, 40, 20))
    expect(ruleRows(report(at), 1)).toEqual([])
  })

  it('rule 2: a stage with 3 or more loop lines in one epic', () => {
    const over = new Lab()
    over.epic('101-alpha', Array.from({ length: 3 }, () => logLine({ kind: 'loop', stage: 'fix' })))
    const rule = ruleRows(report(over), 2)
    expect(rule).toHaveLength(1)
    expect(rule[0][1]).toContain('The fix stage repeated in 101-alpha')
    expect(rule[0][2]).toBe('3 loop lines (the limit is 3)')
    const at = new Lab()
    at.epic('101-alpha', Array.from({ length: 2 }, () => logLine({ kind: 'loop', stage: 'fix' })))
    expect(ruleRows(report(at), 2)).toEqual([])
  })

  it('rule 3: a full run over 30 minutes, from the log or a pass record', () => {
    const run = (minutes) => logLine({ kind: 'run', stage: 'checks', model: 'script', tokens: null, minutes })
    const over = new Lab()
    over.epic('101-alpha', [run(31)])
    const rule = ruleRows(report(over), 3)
    expect(rule).toHaveLength(1)
    expect(rule[0][1]).toContain('sl-fast-checks')
    expect(rule[0][2]).toBe('1 run over 30 minutes; the longest 31 minutes (101-alpha line 1)')
    const at = new Lab()
    at.epic('101-alpha', [run(30)])
    expect(ruleRows(report(at), 3)).toEqual([])
    const record = new Lab()
    record.epic('101-alpha', [run(30)])
    const from = record.head
    const next = record.commit('next')
    mkdirSync(join(record.repo, '.git', 'saen-local-gate', 'passed'), { recursive: true })
    writeFileSync(join(record.repo, '.git', 'saen-local-gate', 'passed', next), JSON.stringify({ minutes: 30.5 }))
    expect(ruleRows(report(record, ['--from', from]), 3)[0][2]).toBe(`1 run over 30 minutes; the longest 30.5 minutes (the pass record of ${next.slice(0, 12)})`)
  })

  it('rule 4: a known failure still ruled fix', () => {
    const fix = new Lab({ files: { '.saen/known-failures.json': JSON.stringify({ batch: 1, entries: [entry('flaky-login', 'fix')] }) } })
    fix.epic('101-alpha', [logLine()])
    const rule = ruleRows(report(fix), 4)
    expect(rule).toHaveLength(1)
    expect(rule[0][1]).toContain('flaky-login')
    const accepted = new Lab({ files: { '.saen/known-failures.json': JSON.stringify({ batch: 1, entries: [entry('flaky-login', 'accepted')] }) } })
    accepted.epic('101-alpha', [logLine()])
    expect(ruleRows(report(accepted), 4)).toEqual([])
  })

  it('rule 5: each quality-floor exception, overdue when its reviewBy has passed', () => {
    const lab = new Lab({ settings: { qualityFloor: { exceptions: { secrets: exception('2000-02-02'), deps: exception('2999-01-01') } } } })
    lab.epic('101-alpha', [logLine()])
    const rule = ruleRows(report(lab), 5)
    expect(rule.map((cells) => cells[2])).toEqual([
      'approved by the owner on 2000-01-01; review by 2000-02-02 (**overdue**)',
      'approved by the owner on 2000-01-01; review by 2999-01-01',
    ])
    const none = new Lab()
    none.epic('101-alpha', [logLine()])
    expect(ruleRows(report(none), 5)).toEqual([])
  })

  it('rule 6: the main sessions above all agents together', () => {
    const session = (lab, figures = usage(40, 30, 30, 0)) => {
      const path = join(lab.dir, 's.jsonl')
      writeFileSync(path, jsonl([assistant('m', 'claude-opus-5-5', figures)]))
      return ['--session', path]
    }
    const over = new Lab()
    over.epic('101-alpha', [logLine({ tokens: 99 })])
    expect(ruleRows(report(over, session(over)), 6)[0][2]).toBe('the main sessions counted 100 tokens (no cache reads); all agents together 99')
    const at = new Lab()
    at.epic('101-alpha', [logLine({ tokens: 100 })])
    expect(ruleRows(report(at, session(at)), 6)).toEqual([])
  })

  it('rule 6: a large cache-read count alone does not fire it', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine({ tokens: 100 })])
    const path = join(lab.dir, 's.jsonl')
    writeFileSync(path, jsonl([assistant('m', 'claude-opus-5-5', usage(40, 30, 30, 50_000_000))]))
    const text = report(lab, ['--session', path])
    expect(ruleRows(text, 6)).toEqual([])
    expect(section(text, 'The main session')).toContain('Cache reads, left out of the count and of rule 6: **50000000**')
  })

  it('rule 7: a floor command that neither commands.verifyPr nor a workflow names', () => {
    const lint = 'npm run lint:all'
    const none = new Lab({ settings: { commands: { lint, verifyPr: 'npm test' } } })
    none.epic('101-alpha', [logLine()])
    const rule = ruleRows(report(none), 7)
    expect(rule).toHaveLength(1)
    expect(rule[0][1]).toContain('commands.lint')
    const inVerifyPr = new Lab({ settings: { commands: { lint, verifyPr: `npm test && ${lint}` } } })
    inVerifyPr.epic('101-alpha', [logLine()])
    expect(ruleRows(report(inVerifyPr), 7)).toEqual([])
    const inWorkflow = new Lab({ settings: { commands: { lint, verifyPr: 'npm test' } }, files: { '.github/workflows/ci.yml': `jobs:\n  lint:\n    steps:\n      - run: ${lint}\n` } })
    inWorkflow.epic('101-alpha', [logLine()])
    expect(ruleRows(report(inWorkflow), 7)).toEqual([])
    const byKey = new Lab({ settings: { commands: { lint, verifyPr: 'npm test' } }, files: { '.github/workflows/ci.yml': 'run: node .saen/read-process.mjs commands.lint\n' } })
    byKey.epic('101-alpha', [logLine()])
    expect(ruleRows(report(byKey), 7)).toEqual([])
    // only in the work tree: does not count
    const disk = new Lab({ settings: { commands: { lint, verifyPr: 'npm test' } } })
    disk.epic('101-alpha', [logLine()])
    disk.write('.github/workflows/ci.yml', `run: ${lint}\n`)
    expect(ruleRows(report(disk), 7)).toHaveLength(1)
  })

  it('rule 7 and F5: a floor command run by the script file commands.verifyPr names counts; an unreadable one is "not seen"', () => {
    const floorRow = (text, key) => rows(section(text, "The quality floor's exceptions"), `commands.${key}`)[0]
    const commands = { lint: 'npx eslint .', secrets: 'gitleaks git', verifyPr: 'bash scripts/verify-pr.sh' }
    // the kit's recommended shape: a script that runs each floor command in a loop over "commands.$key"
    const loop = 'for key in lint secrets; do cmd=$(node -e "...commands.$key...")\nnpx eslint .\ndone\n'
    const viaScript = new Lab({ settings: { commands }, files: { 'scripts/verify-pr.sh': loop } })
    viaScript.epic('101-alpha', [logLine()])
    let text = report(viaScript)
    expect(floorRow(text, 'lint')).toEqual(['commands.lint', 'yes', 'yes', 'no'])
    expect(floorRow(text, 'secrets')).toEqual(['commands.secrets', 'yes', 'no', 'no'])
    expect(ruleRows(text, 7).map((cells) => cells[1])).toEqual(['(rule 7) Call commands.secrets from commands.verifyPr and from CI (`sl-quality`)'])
    // only in the work tree, not at HEAD: not seen
    const missing = new Lab({ settings: { commands } })
    missing.epic('101-alpha', [logLine()])
    missing.write('scripts/verify-pr.sh', 'npx eslint .\ngitleaks git\n')
    text = report(missing)
    expect(floorRow(text, 'lint')).toEqual(['commands.lint', 'yes', 'not seen', 'no'])
    const rule = ruleRows(text, 7)
    expect(rule).toHaveLength(2)
    expect(rule[0][2]).toBe('commands.lint is set, but no workflow file names it, and a script commands.verifyPr names cannot be read (not seen)')
    // a verifyPr that names no script file stays "no"
    const plain = new Lab({ settings: { commands: { ...commands, verifyPr: 'npm test' } } })
    plain.epic('101-alpha', [logLine()])
    expect(floorRow(report(plain), 'lint')).toEqual(['commands.lint', 'yes', 'no', 'no'])
  })

  it('L4: Markdown in a cell from data is escaped: no link, image, code span or new cell', () => {
    const approvedBy = '![s](https://host/p.png) [approve](https://host/x) `code` a|b c\\|d'
    const lab = new Lab({ settings: { qualityFloor: { exceptions: { lint: exception('2999-01-01', approvedBy) } } } })
    lab.epic('101-alpha', [logLine()])
    const text = report(lab)
    const line = section(text, "The quality floor's exceptions").split('\n').find((l) => l.startsWith('| lint |'))
    expect(line).toContain('!\\[s\\](https://host/p.png) \\[approve\\](https://host/x) \\`code\\` a\\|b c\\\\\\|d')
    expect(rows(section(text, "The quality floor's exceptions"), 'lint')[0]).toHaveLength(6)
    expect(text).not.toMatch(/(?<!\\)\[approve(?<!\\)\]/)
    expect(text).not.toMatch(/(?<!\\)`code/)
  })

  it('with no rule firing the table has no row and says so', () => {
    const lab = new Lab()
    lab.epic('101-alpha', stages(30, 30, 40))
    const text = report(lab)
    expect(proposalRows(text)).toEqual([])
    expect(section(text, 'Proposed changes')).toContain('No fixed rule fired.')
  })
})

// ── DW-9: writing ────────────────────────────────────────────────────────────

describe('DW-9: writing the one file', () => {
  it('creates docs/releases/<version>.md, mode 0644; a second run is refused and the bytes stay', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    const first = lab.run(['--version', '1.5.0', '--epic', '101-alpha'])
    expect(first.status).toBe(0)
    expect(statSync(lab.reportPath()).mode & 0o777).toBe(0o644)
    writeFileSync(lab.reportPath(), 'owner answers\n')
    const second = lab.run(['--version', '1.5.0', '--epic', '101-alpha'])
    expect(second.status).toBe(1)
    expect(second.stderr).toMatch(/refused: a report for 1\.5\.0 is already there.*nothing written/)
    expect(readFileSync(lab.reportPath(), 'utf8')).toBe('owner answers\n')
  })

  it('docs as a link is refused (exit 1)', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    const outside = join(lab.dir, 'outside-docs')
    renameSync(join(lab.repo, 'docs'), outside)
    symlinkSync(outside, join(lab.repo, 'docs'))
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha'])
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('refused: docs is a symbolic link; nothing written')
    expect(existsSync(join(outside, 'releases'))).toBe(false)
  })

  it('docs/releases as a link to a folder outside the repo is refused (exit 1), nothing written there', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    const outside = join(lab.dir, 'outside-releases')
    mkdirSync(outside)
    symlinkSync(outside, join(lab.repo, 'docs', 'releases'))
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha'])
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('refused: docs/releases is a symbolic link; nothing written')
    expect(existsSync(join(outside, '1.5.0.md'))).toBe(false)
  })

  it.each([
    ['--version ../x', ['--version', '../x', '--epic', '101-alpha']],
    ['--version ../../x', ['--version', '../../x', '--epic', '101-alpha']],
    ['--version 1.5', ['--version', '1.5', '--epic', '101-alpha']],
    ['--version -1.0.0', ['--version', '-1.0.0', '--epic', '101-alpha']],
    ['--epic ../..', ['--version', '1.5.0', '--epic', '../..']],
    ['--epic ../../etc', ['--version', '1.5.0', '--epic', '../../etc']],
    ['--epic 101-x/../..', ['--version', '1.5.0', '--epic', '101-x/../..']],
    ['--epic that is not a folder', ['--version', '1.5.0', '--epic', '109-missing']],
    ['no --epic', ['--version', '1.5.0']],
    ['an unknown flag', ['--version', '1.5.0', '--epic', '101-alpha', '--post']],
    ['--ci-branch with *', ['--version', '1.5.0', '--epic', '101-alpha', '--ci-branch', 'feature/*']],
  ])('%s → exit 2, nothing written', (_, args) => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    const r = lab.run(args)
    expect(r.status).toBe(2)
    expect(existsSync(join(lab.repo, 'docs', 'releases'))).toBe(false)
    expect(r.stderr).toContain('usage: node .saen/release-report.mjs')
  })

  it('an epic folder that is a link → exit 2', () => {
    const lab = new Lab()
    const real = join(lab.dir, 'real-epic')
    mkdirSync(join(real, '_evidence'), { recursive: true })
    writeFileSync(join(real, '_evidence', 'agent-runs.jsonl'), jsonl([logLine()]))
    symlinkSync(real, join(lab.repo, 'docs', 'epics', '101-alpha'))
    expect(lab.run(['--version', '1.5.0', '--epic', '101-alpha']).status).toBe(2)
  })

  it('--print writes the report to stdout and no file', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--print'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toMatch(/^# Release report: 1\.5\.0\n/)
    expect(existsSync(join(lab.repo, 'docs', 'releases'))).toBe(false)
  })
})

// ── DW-10: nothing is sent ───────────────────────────────────────────────────

describe('DW-10: nothing is sent', () => {
  function standIns(lab) {
    const bin = join(lab.dir, 'stand-ins')
    mkdirSync(bin)
    writeFileSync(join(bin, 'git'), FAKE_GIT, { mode: 0o755 })
    copyFileSync(join(lab.bin, 'gh'), join(bin, 'gh'))
    return bin
  }

  it('the programs started are git, and gh api GETs only with --ci-branch', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [logLine()])
    lab.replies({ [RUNS_PATH('main')]: { pages: [{ total_count: 1, workflow_runs: [{ id: 5, name: 'CI' }] }] }, [JOBS_PATH(5)]: { pages: [{ jobs: [] }] } })
    const bin = standIns(lab)
    const without = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--from', lab.head], { path: bin })
    expect(without.status, without.stderr).toBe(0)
    expect(new Set(without.calls.map((c) => c[0]))).toEqual(new Set(['git']))
    rmSync(lab.reportPath())
    const withCi = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--ci-branch', 'main'], { path: bin })
    expect(withCi.status, withCi.stderr).toBe(0)
    expect(new Set(withCi.calls.map((c) => c[0]))).toEqual(new Set(['git', 'gh']))
    for (const call of withCi.calls.filter((c) => c[0] === 'gh')) {
      expect(call.slice(1, 5)).toEqual(['api', '--hostname', 'github.com', '--paginate'])
      expect(call).toHaveLength(6)
    }
  })

  it('the script names no network module and no fetch', () => {
    const r = spawnSync('grep', ['-nE', 'node:(http|https|net|dgram|tls)|fetch\\(', SCRIPT], { encoding: 'utf8' })
    expect(r.status, 'grep ran on an existing file and found nothing').toBe(1)
    expect(r.stdout).toBe('')
    expect(existsSync(SCRIPT)).toBe(true)
  })
})

// ── DW-11: the template ──────────────────────────────────────────────────────

// 106.22 DW-6 adds per-story; 108.3 DW-6 adds usage
const PLACEHOLDERS = ['version', 'date', 'epics', 'tokens', 'main-session', 'loops', 'runs', 'ci', 'per-story', 'known-failures', 'exceptions', 'unread', 'proposals', 'usage']

describe('DW-11: the template', () => {
  it('holds each placeholder exactly once and names the seven rules and their default limits', () => {
    const text = readFileSync(KIT_TEMPLATE, 'utf8')
    for (const name of PLACEHOLDERS) expect(text.split(`{{${name}}}`).length - 1, name).toBe(1)
    expect(text.match(/\{\{[^}]*\}\}/g)).toHaveLength(PLACEHOLDERS.length)
    const rules = section(text, 'Proposed changes')
    for (let n = 1; n <= 7; n++) expect(rules, `rule ${n}`).toMatch(new RegExp(`^${n}\\. `, 'm'))
    expect(rules).toContain('Limits: stage share 40%, loops 3, run minutes 30.')
    expect(rules).toContain('sl-fast-checks')
    expect(rules).toContain('sl-quality')
  })

  it.each([
    ['a missing placeholder', (t) => t.replace('{{ci}}', '')],
    ['a placeholder twice', (t) => `${t}\n{{tokens}}\n`],
    ['an unknown placeholder', (t) => `${t}\n{{secret}}\n`],
    ['no Limits line', (t) => t.replace(/^Limits: .*$/m, '')],
  ])('%s is refused: exit 1, nothing written', (_, change) => {
    const lab = new Lab({ template: change(readFileSync(KIT_TEMPLATE, 'utf8')) })
    lab.epic('101-alpha', [logLine()])
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha'])
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/refused: the template docs\/epics\/_release-report-template\.md .*nothing written/)
    expect(existsSync(join(lab.repo, 'docs', 'releases'))).toBe(false)
  })

  it("the template's limits are the ones used", () => {
    const lab = new Lab({ template: readFileSync(KIT_TEMPLATE, 'utf8').replace('loops 3,', 'loops 2,') })
    lab.epic('101-alpha', [logLine({ kind: 'loop' }), logLine({ kind: 'loop' })])
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha'])
    expect(ruleRows(r.report, 2)[0][2]).toBe('2 loop lines (the limit is 2)')
  })
})

// ── DW-12: the script conventions ────────────────────────────────────────────

describe('DW-12: the script conventions', () => {
  const source = () => readFileSync(SCRIPT, 'utf8')

  it('imports only Node built-ins and the kit scripts beside it (110.5; 111.11 adds usage.mjs, story-ready-records.mjs and chain-links.mjs; the check reads stricter-tests.mjs; 112.10 adds approvals-after-ready.mjs)', () => {
    const from = [...source().matchAll(/(?:^|; )import\s[^;]*?from\s+'([^']+)'/gms)].map((m) => m[1]) // 119.20: a second import on a line counts too
    expect(from.length).toBeGreaterThan(0)
    expect(from).toContain('./rereview-gate.mjs')
    for (const name of from) expect(name, name).toMatch(/^(?:node:[a-z_/]+|\.\/opt-in\.mjs|\.\/local-gate\.mjs|\.\/usage-lines\.mjs|\.\/usage\.mjs|\.\/story-ready-records\.mjs|\.\/chain-links\.mjs|\.\/stricter-tests\.mjs|\.\/approvals-after-ready\.mjs|\.\/release-speed\.mjs|\.\/release-end-list\.mjs|\.\/review-store\.mjs|\.\/epic-pr-rules\.mjs|\.\/rereview-gate\.mjs)$/) // 115.4 adds release-end-list.mjs; 118 final review #9 review-record.mjs (review-store.mjs since the 119.20 fix pass, row 41); 119.3 epic-pr-rules.mjs; 119.20 rereview-gate.mjs
    expect(source()).not.toMatch(/\bimport\(|\brequire\(/)
  })

  it('every git command has SAFE_GIT and gitEnv()', () => {
    const text = source()
    const spawns = [...text.matchAll(/spawnSync\('git', \[([^\]]*)\], \{[^}]*?env: ([a-zA-Z]+)\(/gs)]
    expect(spawns).toHaveLength(1)
    expect(spawns[0][1]).toContain('...SAFE_GIT')
    expect(spawns[0][2]).toBe('gitEnv')
    expect(text.match(/spawnSync\(/g)).toHaveLength(3) // git, gh, and node for model-check.mjs (106.22 DW-4)
    expect(text).not.toMatch(/\bexecSync|\bexecFile|\bspawn\(|shell: true/)
  })

  const NOT_ITS_FILE = 'release-report: start this script from its file, by its full name, not from a folder, through stdin or with -e'
  it('started through stdin or with -e: exit 2, nothing done', () => {
    const text = source()
    for (const [args, input] of [[['--input-type=module', '-'], text], [['--input-type=module', '-e', text], '']]) {
      const r = spawnSync(process.execPath, args, { cwd: KIT_SAEN, encoding: 'utf8', env: { PATH: GIT_BIN, ...BASE_ENV }, input, timeout: 30_000 })
      expect({ status: r.status, stderr: r.stderr.split('\n')[0] }).toEqual({ status: 2, stderr: NOT_ITS_FILE })
    }
  })

  it('started as a folder: exit 2, nothing done', () => {
    const folder = temp('kit-release-report-folder-')
    for (const name of readdirSync(KIT_SAEN).filter((n) => n.endsWith('.mjs'))) copyFileSync(name === 'release-report.mjs' ? SCRIPT : join(KIT_SAEN, name), join(folder, name))
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ type: 'module', main: 'release-report.mjs' }))
    const r = spawnSync(process.execPath, [folder, '--version', '1.5.0', '--epic', '101-alpha'], { cwd: folder, encoding: 'utf8', env: { PATH: GIT_BIN, ...BASE_ENV }, timeout: 30_000 })
    expect({ status: r.status, stderr: r.stderr.split('\n')[0] }).toEqual({ status: 2, stderr: NOT_ITS_FILE })
    expect(lstatSync(folder).isDirectory()).toBe(true)
  })
})

// ── walk W32: the report's date is the local date ────────────────────────────

describe('W32: the date and overdue use the local date, not UTC', () => {
  it('19:25 on 2026-12-04 in UTC-5 (00:25 UTC on 12-05): dated 2026-12-04, and a reviewBy of 2026-12-04 is not yet overdue', () => {
    const lab = new Lab({ settings: { qualityFloor: { exceptions: { lint: exception('2026-12-04'), deps: exception('2026-12-03') } } } })
    lab.epic('101-alpha', [logLine()])
    const wrapper = join(lab.dir, 'wrapper.mjs')
    writeFileSync(
      wrapper,
      `import { pathToFileURL } from 'node:url'\nconst { main, SYSTEM } = await import(pathToFileURL(${JSON.stringify(SCRIPT)}).href)\n` +
        `process.exitCode = await main(process.argv.slice(2), { ...SYSTEM, now: () => Date.parse('2026-12-05T00:25:00Z') })\n`,
    )
    const r = spawnSync(process.execPath, [wrapper, '--version', '1.5.0', '--epic', '101-alpha', '--print'], {
      cwd: lab.repo,
      encoding: 'utf8',
      env: { PATH: GIT_BIN, ...BASE_ENV, TZ: 'Etc/GMT+5' },
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('on 2026-12-04 (the computer')
    const exceptions = section(r.stdout, "The quality floor's exceptions")
    expect(rows(exceptions, 'lint')[0][5]).toBe('not yet')
    expect(rows(exceptions, 'deps')[0][5]).toBe('**overdue**')
  })
})

// ── 108.3 DW-6: usage by stage ───────────────────────────────────────────────

describe('108.3 DW-6: the report carries ## Usage by stage, from usage.mjs', () => {
  /** A hook line as agent-runs.mjs 1.8.2 writes it, with start and end. */
  const hook = (over = {}) => ({
    time: '2026-12-09T10:00:00.000Z', agentId: 'a1', agentType: 'general-purpose', stage: 'build', story: '101.1', model: 'sonnet',
    inTokens: 10, outTokens: 20, cacheRead: 30, cacheWrite: 40, minutes: 5, start: '2026-12-09T09:55:00.000Z', end: '2026-12-09T10:00:00.000Z', ...over,
  })
  const withUsage = () => {
    const lab = new Lab()
    copyFileSync(join(KIT_SAEN, 'usage.mjs'), join(lab.repo, '.saen', 'usage.mjs'))
    copyFileSync(join(KIT_SAEN, 'usage-lines.mjs'), join(lab.repo, '.saen', 'usage-lines.mjs')) // its reader (110.5)
    return lab
  }

  it('writes the By stage, By story and Check runs tables for each --epic, and reads a line with start and end', () => {
    const lab = withUsage()
    lab.epic('101-alpha', [hook(), hook({ agentId: 'p', stage: 'plan', model: 'opus' })])
    lab.epic('102-beta', [hook({ story: '102.1', stage: 'release' })])
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--epic', '102-beta'])
    expect(r.status, r.stderr).toBe(0)
    const usage = section(r.report, 'Usage by stage')
    expect(usage).toContain('### 101-alpha')
    expect(usage).toContain('### 102-beta')
    expect(usage).toContain('#### By stage')
    expect(usage).toContain('#### By story')
    expect(usage).toContain('#### Check runs')
    expect(usage).not.toMatch(/^## /m)
    expect(usage).toContain('| build | 1 | 5 | 2026-12-09 09:55 | 2026-12-09 10:00 | 20 | 50 | 30 | sonnet |')
    expect(usage).toContain('| plan | 1 | 5 |')
    expect(usage).toContain('| release | 1 | 5 |')
    expect(usage).toContain('| 101.1 | build | sonnet | 2026-12-09 09:55 | 2026-12-09 10:00 | 5 | 20 | 50 | 30 |')
    expect(section(r.report, 'What could not be read')).toContain('Nothing: every input was read.')
    expect(r.report).not.toContain('{{usage}}')
  })

  it('says why for an epic whose log cannot be read, and when usage.mjs is not in the repo', () => {
    const lab = withUsage()
    lab.epic('101-alpha', [hook()])
    lab.epic('102-beta')
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--epic', '102-beta', '--print'])
    const usage = section(r.stdout, 'Usage by stage')
    expect(usage).toContain('Not read: no token log for 102-beta (turn the hook on: node .saen/watchman.mjs hooks --print)')
    expect(usage).toContain('| build | 1 | 5 |')

    const bare = new Lab()
    bare.epic('101-alpha', [hook()])
    const b = bare.run(['--version', '1.5.0', '--epic', '101-alpha', '--print'])
    expect(b.status, b.stderr).toBe(0)
    expect(section(b.stdout, 'Usage by stage')).toContain('Not written: `.saen/usage.mjs` is not in this repo as a regular file.')
  })

  it('prGate and check never run usage.mjs', async () => {
    const lab = new Lab()
    const marker = join(lab.dir, 'usage-ran')
    lab.write('.saen/usage.mjs', `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, 'x')\n`)
    lab.epic('101-alpha', [hook()])
    lab.run(['check', '--epic', '101-alpha'])
    const { prGate } = await import(pathToFileURL(SCRIPT).href)
    prGate(undefined, { cwd: lab.repo, branch: 'feature/epic-101-alpha' })
    expect(existsSync(marker)).toBe(false)
    lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--print'])
    expect(existsSync(marker)).toBe(true) // the report itself does run it
  })
})

// ── 110.5: the main session's lines through the one reader ──────────────────

describe('110.5: the main lines of one session are read by usage-lines.mjs; the other lines count as they are', () => {
  const line = (over = {}) => ({
    time: '2026-12-09T10:00:00.000Z', agentId: 's1', agentType: 'main', stage: null, model: 'opus', inTokens: 10, outTokens: 20,
    cacheRead: 30, cacheWrite: 40, minutes: 5, start: '2026-12-09T09:55:00.000Z', end: '2026-12-09T10:00:00.000Z', ...over,
  })
  /** The `From the token log` rows of the report: [model, lines, tokens, cache read]. */
  const mainRows = (report) => (report.split('#### From the token log (`agentType: main` lines)')[1] ?? '').split('\n## ')[0]
    .split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Model ')).map((l) => l.slice(2, -2).split(' | '))

  it('DW-4: a session logged again in full (1.8.3, resumed) is counted once, the later line\'s figures', () => {
    const lab = new Lab()
    lab.epic('101-alpha', [line(), line({ inTokens: 11, outTokens: 22, cacheRead: 33, cacheWrite: 44, minutes: 6 })])
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--print'])
    expect(r.status, r.stderr).toBe(0)
    expect(mainRows(r.stdout)).toEqual([['opus', '1', '77', '33'], ['**all**', '1', '77', '33']])
  })

  it('a line with `after` adds to the session\'s line before it, per model; another session and epic stay apart', () => {
    const lab = new Lab()
    const after = '2026-12-09T10:00:00.000Z'
    lab.epic('101-alpha', [line(), line({ after, inTokens: 1, outTokens: 2, cacheRead: 3, cacheWrite: 4 }), line({ after, model: 'sonnet', inTokens: 1, outTokens: 1, cacheRead: 1, cacheWrite: 1 }), line({ agentId: 's2' })])
    lab.epic('102-beta', [line({ after })])
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--epic', '102-beta', '--print'])
    expect(r.status, r.stderr).toBe(0)
    expect(mainRows(r.stdout)).toEqual([['opus', '3', String(70 + 7 + 70 + 70), String(33 + 30 + 30)], ['sonnet', '1', '3', '1'], ['**all**', '4', '220', '94']])
    expect(section(r.stdout, 'What could not be read')).toContain('Nothing: every input was read.')
  })

  it('DW-7: two lines of one subagent id still count as two lines, as before', () => {
    const lab = new Lab()
    const agent = (over) => line({ agentType: 'general-purpose', agentId: 'a1', stage: 'build', story: '101.1', ...over })
    lab.epic('101-alpha', [agent(), agent({ inTokens: 1, outTokens: 1, cacheWrite: 1 })])
    const r = lab.run(['--version', '1.5.0', '--epic', '101-alpha', '--print'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('Release total: **73** tokens reported on 2 lines')
  })
})

// ── 112.42 (kit 1.9.1): the stories after a new Ready answer ────────────────

describe('112.42 DW-3: "Stories changed after Ready" reads the commit of the Ready record HEAD holds', () => {
  const EPIC = 'docs/epics/12-demo'
  const SESSION = 'ccccccc1-0000-4000-8000-000000000001'
  const story = (id) => `# Story ${id}: x\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\nNo UI\n\n## Done When\n\n- [ ] **DW-1** one\n`
  const readyLine = (date, words) => `- **Ready to implement**: ${date}, the owner: "${words}" (session ${SESSION})`
  const readme = (ready) => ['# Epic 12', '', '## Approvals', '', `- **Plan approved**: 2026-12-08, the owner: "approve the demo plan" (brief 0123abcd) (session ${SESSION})`,
    '- **UI approved**: not needed: no screens', ready, ''].join('\n')
  const OLD = readyLine('2026-12-08', 'ready to implement it now')
  const NEW = readyLine('2026-12-09', 'ready to implement the split stories')
  const stories = (lab) => section(lab.run(['--version', '1.5.0', '--epic', '12-demo', '--print']).stdout, 'Stories changed after Ready').trim()

  /** A: the Ready record; B: story 12.2 removed, 12.3 and 12.4 added. */
  function split() {
    const lab = new Lab({
      settings: { approvals: { since: '2026-12-01' } },
      files: {
        '.saen/process-kit.lock.json': JSON.stringify({ schemaVersion: 1, kitVersion: '1.8.4', layers: ['core'], files: {} }),
        [`${EPIC}/README.md`]: readme(OLD), [`${EPIC}/stories/STORY-12.1-a.md`]: story('12.1'), [`${EPIC}/stories/STORY-12.2-b.md`]: story('12.2'),
      },
    })
    rmSync(join(lab.repo, EPIC, 'stories', 'STORY-12.2-b.md'))
    lab.write(`${EPIC}/stories/STORY-12.3-c.md`, story('12.3'))
    lab.write(`${EPIC}/stories/STORY-12.4-d.md`, story('12.4'))
    lab.commit('split')
    return lab
  }

  it('at C, the Ready line replaced with a newer answer: no story is listed as removed', () => {
    const lab = split()
    expect(stories(lab).split('\n')).toEqual([
      '- story 12.3: added after Ready: needs a new plan answer',
      '- story 12.4: added after Ready: needs a new plan answer',
      '- story 12.2: removed after Ready: needs a new plan answer',
    ])
    lab.write(`${EPIC}/README.md`, readme(NEW))
    lab.commit('ready again')
    expect(stories(lab)).toBe('No story changed after Ready.')
  })

  it('a story removed after C is listed; the old Ready line put back is read at A again', () => {
    const lab = split()
    lab.write(`${EPIC}/README.md`, readme(NEW))
    lab.commit('ready again')
    rmSync(join(lab.repo, EPIC, 'stories', 'STORY-12.3-c.md'))
    lab.commit('a story removed')
    expect(stories(lab)).toBe('- story 12.3: removed after Ready: needs a new plan answer')
    lab.write(`${EPIC}/README.md`, readme(OLD))
    lab.commit('the old line back')
    expect(stories(lab).split('\n')).toEqual([
      '- story 12.4: added after Ready: needs a new plan answer',
      '- story 12.2: removed after Ready: needs a new plan answer',
    ])
  })
})
