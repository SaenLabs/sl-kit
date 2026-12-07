/**
 * process-kit-checks-ran.test.mjs — story 101.3: every expected check ran, `kit/core/.saen/checks-ran.mjs`.
 *
 * Each test makes a throwaway git repo (an empty home folder, so no real git config is read) whose remote `origin`
 * is a github.com URL, commits the settings at a base commit and a head commit, and writes a fake `gh` (a small Node
 * script) into a `bin` folder. PATH holds only that folder and a folder with a link to git, so no test can start the
 * real gh or reach GitHub. The fake answers from a per-test table, keyed by the request path, and appends each
 * argument list to a log, one JSON line per call.
 *
 * KIT_CHECKS_RAN_SCRIPT can name another copy of the script (to show these tests failing on a missing or broken one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_CHECKS_RAN_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'checks-ran.mjs')
const OWNER_REPO = 'acme/widgets'
const ACTIONS = 15368
const OTHER_APP = 999

// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-checks-ran-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

const HOME = temp('kit-checks-ran-home-')
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']
const GIT_PATH = (() => {
  const found = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
  if (!found) throw new Error('git is not on PATH')
  return found
})()
// a folder with git only, so PATH never finds the real gh
const GIT_BIN = temp('kit-checks-ran-git-')
symlinkSync(GIT_PATH, join(GIT_BIN, 'git'))

function git(dir, ...args) {
  const r = spawnSync('git', [...IDENTITY, '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: GIT_BIN, HOME, XDG_CONFIG_HOME: HOME, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' },
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

const FAKE_GH = `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(args) + '\\n')
const table = JSON.parse(fs.readFileSync(process.env.FAKE_GH_TABLE, 'utf8'))
const reply = Object.hasOwn(table, args[args.length - 1]) ? table[args[args.length - 1]] : null
if (reply === null) {
  process.stderr.write('gh: Not Found (HTTP 404)\\n')
  process.exit(1)
}
if (reply.stderr) process.stderr.write(reply.stderr)
process.stdout.write(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body))
process.exit(reply.code ?? 0)
`

const settings = (expectedChecks, optIn = { checksRan: true }) => ({ optIn, ...(expectedChecks === undefined ? {} : { ci: { expectedChecks } }) })
const THREE = ['build', { name: 'test', appId: ACTIONS }, { context: 'local-verify' }]

let nextId = 1000
/** A check run as GitHub's REST API gives it (the fields the script reads, and a few it does not). */
function run(name, { status = 'completed', conclusion = 'success', suite = 1, app = ACTIONS, id, started = '2026-12-01T10:00:00Z' } = {}) {
  nextId += 1
  return {
    id: id ?? nextId,
    name,
    head_sha: 'x',
    status,
    conclusion: status === 'completed' ? conclusion : null,
    started_at: started,
    completed_at: status === 'completed' ? started : null,
    check_suite: { id: suite },
    app: { id: app, slug: app === ACTIONS ? 'github-actions' : 'other' },
  }
}
const status = (context, state = 'success', { id, updated = '2026-12-01T10:00:00Z' } = {}) => {
  nextId += 1
  return { id: id ?? nextId, context, state, description: 'x', updated_at: updated, created_at: updated }
}

class Lab {
  /** `base` are the base commit's settings; `head` the head commit's (the base's when not given). */
  constructor({ base = settings(THREE), head, rawBase } = {}) {
    this.dir = temp()
    this.repo = join(this.dir, 'repo')
    this.bin = join(this.dir, 'bin')
    mkdirSync(join(this.repo, '.saen'), { recursive: true })
    mkdirSync(this.bin)
    writeFileSync(join(this.bin, 'gh'), FAKE_GH, { mode: 0o755 })
    this.log = join(this.dir, 'gh.log')
    this.tableFile = join(this.dir, 'gh.json')
    this.replies({})
    git(this.repo, 'init', '-q', '-b', 'main')
    git(this.repo, 'remote', 'add', 'origin', `https://github.com/${OWNER_REPO}.git`)
    writeFileSync(join(this.repo, '.saen', 'process.json'), rawBase ?? this.settingsText(base))
    this.base = this.commit('base')
    // the default branch as last fetched: refs/remotes/origin/main at the base
    git(this.repo, 'update-ref', 'refs/remotes/origin/main', this.base)
    if (head !== undefined) this.writeSettings(head)
    this.head = this.commit('head')
  }

  settingsText(value) {
    return `${JSON.stringify({ schemaVersion: 1, ...value }, null, 2)}\n`
  }

  writeSettings(value) {
    writeFileSync(join(this.repo, '.saen', 'process.json'), this.settingsText(value))
  }

  commit(message) {
    git(this.repo, 'add', '-A')
    git(this.repo, 'commit', '-q', '--allow-empty', '-m', message)
    return git(this.repo, 'rev-parse', 'HEAD')
  }

  /** Raw replies by request path. */
  replies(table) {
    writeFileSync(this.tableFile, JSON.stringify(table))
  }

  /**
   * Replies for `runs` and `statuses` on the head commit, 100 to a page as GitHub gives them. `runsTotal` and
   * `statusesTotal` replace the true total_count.
   */
  github({ runs = [], statuses = [], runsTotal, statusesTotal, commit = this.head, extra = {} } = {}) {
    const table = {}
    const where = `repos/${OWNER_REPO}/commits/${commit}`
    const pages = (items, key, total, pathOf) => {
      const count = Math.max(1, Math.ceil((items.length + 1) / 100))
      for (let page = 1; page <= count; page++) {
        table[pathOf(page)] = { body: { total_count: total ?? items.length, [key]: items.slice((page - 1) * 100, page * 100) } }
      }
    }
    pages(runs, 'check_runs', runsTotal, (page) => `${where}/check-runs?filter=all&per_page=100&page=${page}`)
    pages(statuses, 'statuses', statusesTotal, (page) => `${where}/status?per_page=100&page=${page}`)
    this.replies({ ...table, ...extra })
    return table
  }

  /** The three expected checks, all passed. */
  allGreen(more = {}) {
    return this.github({ runs: [run('build'), run('test')], statuses: [status('local-verify')], ...more })
  }

  /** Runs the script with node, no shell, in the repo. `gh: false` leaves the fake gh off PATH. */
  run(args = ['--commit', this.head, '--base', this.base], { gh = true, cwd = this.repo } = {}) {
    rmSync(this.log, { force: true })
    const r = spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: gh ? `${this.bin}:${GIT_BIN}` : GIT_BIN,
        HOME,
        XDG_CONFIG_HOME: HOME,
        GIT_CONFIG_NOSYSTEM: '1',
        LC_ALL: 'C',
        FAKE_GH_LOG: this.log,
        FAKE_GH_TABLE: this.tableFile,
      },
      timeout: 60_000,
    })
    expect(r.error, 'the script ended on its own').toBeUndefined()
    expect(r.stderr, 'the script loads').not.toMatch(/Cannot find module|ERR_MODULE_NOT_FOUND|SyntaxError: /)
    const calls = existsSync(this.log) ? readFileSync(this.log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls }
  }
}

/** The table's row for `name` (the first column), or undefined. */
const row = (stdout, name) => stdout.split('\n').find((line) => line.startsWith(`${name} `))

// ── DW-1: every expected check passed ────────────────────────────────────────

describe('DW-1: every expected check completed with success', () => {
  it('exits 0, prints one row per entry and the summary line', () => {
    const lab = new Lab()
    lab.allGreen()
    const r = lab.run()
    expect(r.status, r.stderr).toBe(0)
    const lines = r.stdout.trim().split('\n')
    expect(lines).toHaveLength(5) // the header, three rows, the summary
    expect(lines[0]).toMatch(/^check\s+source\s+suites\s+state\s+conclusion\s+verdict\s+note$/)
    expect(row(r.stdout, 'build')).toMatch(/^build\s+app 15368\s+1 suite\s+completed\s+success\s+passed\s+-$/)
    expect(row(r.stdout, 'test')).toMatch(/^test\s+app 15368\s+1 suite\s+completed\s+success\s+passed\s+-$/)
    expect(row(r.stdout, 'local-verify')).toMatch(/^local-verify\s+status\s+-\s+success\s+-\s+passed\s+-$/)
    expect(lines[4]).toBe(`checks-ran: 3 of 3 expected checks passed on ${lab.head} (the list from the base ${lab.base})`)
    expect(r.stderr).toBe('')
  })
})

// ── DW-2: every state that is not a pass ─────────────────────────────────────

describe('DW-2: a check that is missing, not finished or not a success fails the run', () => {
  const cases = [
    ['missing', null, /^build\s+any app\s+-\s+-\s+-\s+missing/],
    ['queued', { status: 'queued' }, /\bqueued\s+-\s+not passed: queued/],
    ['in_progress', { status: 'in_progress' }, /\bin_progress\s+-\s+not passed: in_progress/],
    ['waiting', { status: 'waiting' }, /\bwaiting\s+-\s+not passed: waiting/],
    ...['cancelled', 'skipped', 'timed_out', 'neutral', 'stale', 'action_required', 'startup_failure', 'failure'].map((conclusion) => [
      conclusion,
      { conclusion },
      new RegExp(`\\bcompleted\\s+${conclusion}\\s+not passed: ${conclusion}`),
    ]),
  ]
  it.each(cases)('build %s → exit 1, its row names the state', (_, shape, expected) => {
    const lab = new Lab({ base: settings(['build', 'lint']) })
    lab.github({ runs: [run('lint'), ...(shape === null ? [] : [run('build', shape)])] })
    const r = lab.run()
    expect(r.status, r.stderr).toBe(1)
    expect(row(r.stdout, 'build')).toMatch(expected)
    expect(row(r.stdout, 'lint')).toMatch(/\bpassed\s+-$/)
    expect(r.stdout).toContain(`checks-ran: 1 of 2 expected checks passed on ${lab.head}`)
  })

  it.each(['pending', 'error', 'failure'])('a commit status %s for a status entry → exit 1', (state) => {
    const lab = new Lab()
    lab.github({ runs: [run('build'), run('test')], statuses: [status('local-verify', state)] })
    const r = lab.run()
    expect(r.status, r.stderr).toBe(1)
    expect(row(r.stdout, 'local-verify')).toMatch(new RegExp(`^local-verify\\s+status\\s+-\\s+${state}\\s+-\\s+not passed: ${state}`))
    expect(r.stdout).toContain(`checks-ran: 2 of 3 expected checks passed on ${lab.head}`)
  })
})

// ── DW-3: re-runs, the latest attempt wins ───────────────────────────────────

describe('DW-3: in one suite, the latest attempt decides', () => {
  it('an older cancelled and a newer success → passes', () => {
    const lab = new Lab({ base: settings(['build']) })
    lab.github({
      runs: [
        run('build', { conclusion: 'success', started: '2026-12-01T11:00:00Z', id: 20 }),
        run('build', { conclusion: 'cancelled', started: '2026-12-01T10:00:00Z', id: 10 }),
      ],
    })
    const r = lab.run()
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(row(r.stdout, 'build')).toMatch(/1 suite\s+completed\s+success\s+passed/)
  })

  it('an older success and a newer in_progress → exit 1', () => {
    const lab = new Lab({ base: settings(['build']) })
    lab.github({
      runs: [
        run('build', { conclusion: 'success', started: '2026-12-01T10:00:00Z', id: 30 }),
        run('build', { status: 'in_progress', started: '2026-12-01T11:00:00Z', id: 31 }),
      ],
    })
    const r = lab.run()
    expect(r.status, r.stdout + r.stderr).toBe(1)
    expect(row(r.stdout, 'build')).toMatch(/1 suite\s+in_progress\s+-\s+not passed: in_progress/)
  })

  it('the same started_at: the higher id is the later attempt', () => {
    const lab = new Lab({ base: settings(['build']) })
    lab.github({ runs: [run('build', { id: 41, conclusion: 'failure' }), run('build', { id: 40 })] })
    expect(lab.run().status).toBe(1)
  })

  it('a re-run still queued with no started_at counts as the latest → exit 1', () => {
    const lab = new Lab({ base: settings(['build']) })
    lab.github({ runs: [run('build'), run('build', { status: 'queued', started: null })] })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(row(r.stdout, 'build')).toMatch(/not passed: queued/)
  })
})

// ── DW-4: spoofing ───────────────────────────────────────────────────────────

describe('DW-4: one kind never stands in for another', () => {
  it('a commit status named like a check-run entry, with no such check run → exit 1, missing', () => {
    const lab = new Lab({ base: settings(['ci-ok']) })
    lab.github({ runs: [run('other')], statuses: [status('ci-ok')] })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(row(r.stdout, 'ci-ok')).toMatch(/\bmissing\s+a commit status of this name does not count$/)
  })

  it('a commit status ci-ok: success does not hide the real ci-ok check run that was cancelled', () => {
    const lab = new Lab({ base: settings(['ci-ok']) })
    lab.github({ runs: [run('ci-ok', { conclusion: 'cancelled' })], statuses: [status('ci-ok')] })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(row(r.stdout, 'ci-ok')).toMatch(/not passed: cancelled/)
  })

  it('{ name, appId }: a same-named check run from another app is not counted, and the row says so', () => {
    const lab = new Lab({ base: settings([{ name: 'test', appId: ACTIONS }]) })
    lab.github({ runs: [run('test', { app: OTHER_APP, suite: 7 })] })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(row(r.stdout, 'test')).toMatch(/^test\s+app 15368\s+-\s+-\s+-\s+missing\s+1 run of this name from another app not counted$/)
  })

  it('{ name, appId }: the right app passes while another app has a failing run of that name', () => {
    const lab = new Lab({ base: settings([{ name: 'test', appId: ACTIONS }]) })
    lab.github({ runs: [run('test'), run('test', { app: OTHER_APP, suite: 7, conclusion: 'failure' })] })
    const r = lab.run()
    expect(r.status, r.stdout).toBe(0)
    expect(row(r.stdout, 'test')).toMatch(/passed\s+1 run of this name from another app not counted$/)
  })

  it('a { context } entry with only a same-named check run → exit 1, missing', () => {
    const lab = new Lab({ base: settings([{ context: 'local-verify' }]) })
    lab.github({ runs: [run('local-verify')] })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(row(r.stdout, 'local-verify')).toMatch(/^local-verify\s+status\s+-\s+-\s+-\s+missing\s+a check run of this name does not count$/)
  })
})

// ── DW-5: one name in two suites ─────────────────────────────────────────────

describe('DW-5: one name in two suites (two workflows)', () => {
  it('both latest success → passes and the row shows 2 suites', () => {
    const lab = new Lab({ base: settings(['build']) })
    lab.github({ runs: [run('build', { suite: 1 }), run('build', { suite: 2 })] })
    const r = lab.run()
    expect(r.status, r.stdout).toBe(0)
    expect(row(r.stdout, 'build')).toMatch(/^build\s+app 15368\s+2 suites\s+completed\s+success\s+passed/)
  })

  it('one success and one failure → exit 1', () => {
    const lab = new Lab({ base: settings(['build']) })
    lab.github({ runs: [run('build', { suite: 1 }), run('build', { suite: 2, conclusion: 'failure' })] })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(row(r.stdout, 'build')).toMatch(/2 suites\s+completed\s+failure\s+not passed: failure/)
  })

  it('the failing suite listed first, the passing one after → exit 1 (every suite counts, not one)', () => {
    const lab = new Lab({ base: settings(['build']) })
    lab.github({ runs: [run('build', { suite: 2, conclusion: 'failure' }), run('build', { suite: 1 })] })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(row(r.stdout, 'build')).toMatch(/2 suites\s+completed\s+failure\s+not passed: failure/)
  })
})

// ── DW-6: pagination ─────────────────────────────────────────────────────────

describe('DW-6: every page is read, and the items must add up to total_count', () => {
  const many = () => [...Array.from({ length: 249 }, (_, i) => run(`job-${i}`)), run('build')]

  it('250 check runs over three pages → pages 1 to 3 read, passes', () => {
    const lab = new Lab({ base: settings(['build']) })
    lab.github({ runs: many() })
    const r = lab.run()
    expect(r.status, r.stdout + r.stderr).toBe(0)
    const pages = r.calls.map((args) => args.at(-1)).filter((path) => path.includes('/check-runs?')).map((path) => path.match(/page=(\d+)$/)[1])
    expect(pages).toEqual(['1', '2', '3'])
    expect(r.calls.every((args) => /[?&]per_page=100&/.test(args.at(-1)))).toBe(true)
  })

  it.each([
    ['more than the items', 300],
    ['fewer than the items', 200],
  ])('a total_count %s → exit 1, not proven', (_, total) => {
    const lab = new Lab({ base: settings(['build']) })
    lab.github({ runs: many(), runsTotal: total })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/do not add up: 250 read, total_count says \d+: not proven/)
    expect(r.stdout).toBe('')
  })

  it('a status reply whose items do not add up → exit 1', () => {
    const lab = new Lab()
    lab.allGreen({ statusesTotal: 2 })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/commit statuses do not add up/)
  })

  it('a total_count that changes between pages → exit 1', () => {
    const lab = new Lab({ base: settings(['build']) })
    const table = lab.github({ runs: many() })
    const second = `repos/${OWNER_REPO}/commits/${lab.head}/check-runs?filter=all&per_page=100&page=2`
    lab.replies({ ...table, [second]: { body: { ...table[second].body, total_count: 251 } } })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/changed total_count between pages/)
  })
})

// ── DW-7: the settings come from the base ────────────────────────────────────

describe('DW-7: the settings are the base commit’s', () => {
  it('the head commit and the work tree drop a check and turn the switch off; the base keeps it → still required', () => {
    const lab = new Lab({ base: settings(['build', 'lint']), head: settings(['lint'], { checksRan: false }) })
    lab.writeSettings({ optIn: { checksRan: false } }) // the work tree too, not committed
    lab.github({ runs: [run('lint')] })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(row(r.stdout, 'build')).toMatch(/\bmissing\b/)
    expect(r.stdout).toContain(`checks-ran: 1 of 2 expected checks passed on ${lab.head}`)
  })

  it('the switch off at the base → one line, exit 0, gh never started', () => {
    const lab = new Lab({ base: settings(['build'], { checksRan: false }), head: settings(['build']) })
    const r = lab.run()
    expect(r.status).toBe(0)
    expect(r.stdout).toBe(`checks-ran: optIn.checksRan is off at the base ${lab.base}, so nothing was checked\n`)
    expect(r.calls).toEqual([])
  })

  it('settings in error at the base (the switch on, no expected checks) → exit 3, gh never started', () => {
    const lab = new Lab({ base: settings(undefined), head: settings(['build']) })
    const r = lab.run()
    expect(r.status).toBe(3)
    expect(r.stderr).toMatch(/^checks-ran: refused: the base's \.saen\/process\.json is in error: .*ci\.expectedChecks/)
    expect(r.calls).toEqual([])
  })

  it('base settings that are not JSON → exit 3, gh never started', () => {
    const lab = new Lab({ rawBase: '{ not json', head: settings(['build']) })
    const r = lab.run()
    expect(r.status).toBe(3)
    expect(r.calls).toEqual([])
  })
})

// ── security M2: the base must be on the default branch ──────────────────────

describe('the base must be on the default branch, as judge-check.mjs proves it (security M2)', () => {
  it('--base the pull request head, whose settings shorten the list: exit 1, "fetch the default branch, or pass a commit on it", gh never started', () => {
    const lab = new Lab({ base: settings(['ci-ok', 'lint', 'test']), head: settings(['lint']) })
    lab.github({ runs: [run('lint'), run('test', { conclusion: 'failure' })] })
    const honest = lab.run()
    expect(honest.status).toBe(1)
    expect(honest.stdout).toContain(`checks-ran: 1 of 3 expected checks passed on ${lab.head} (the list from the base ${lab.base})`)
    const r = lab.run(['--commit', lab.head, '--base', lab.head])
    expect(r.status).toBe(1)
    expect(r.stderr).toBe(
      `checks-ran: refused: --base ${lab.head} is not on the default branch (refs/remotes/origin/main): fetch the default branch, or pass a commit on it\n`,
    )
    expect(r.stdout).toBe('')
    expect(r.calls).toEqual([])
  })

  it('a base only the branch has, with the switch turned off there: still refused, not "off at the base"', () => {
    const lab = new Lab({ base: settings(['build']), head: settings(['build'], { checksRan: false }) })
    const r = lab.run(['--commit', lab.head, '--base', 'HEAD'])
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/is not on the default branch .*: fetch the default branch, or pass a commit on it\n$/)
    expect(r.stdout).toBe('')
    expect(r.calls).toEqual([])
  })

  it('no default ref (nothing fetched): exit 1, gh never started', () => {
    const lab = new Lab()
    git(lab.repo, 'update-ref', '-d', 'refs/remotes/origin/main')
    lab.allGreen()
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('the default branch (refs/remotes/origin/main) is not in this repo: fetch the default branch, or pass a commit on it')
    expect(r.calls).toEqual([])
  })

  it('the default branch named by refs/remotes/origin/HEAD (trunk) is the one used', () => {
    const lab = new Lab()
    git(lab.repo, 'update-ref', '-d', 'refs/remotes/origin/main')
    git(lab.repo, 'update-ref', 'refs/remotes/origin/trunk', lab.head)
    git(lab.repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk')
    lab.allGreen()
    expect(lab.run().status).toBe(0)
  })

  it('a shallow clone is refused', () => {
    const lab = new Lab()
    const shallow = join(lab.dir, 'shallow')
    git(lab.dir, 'clone', '-q', '--depth', '1', `file://${lab.repo}`, shallow)
    git(shallow, 'remote', 'set-url', 'origin', `https://github.com/${OWNER_REPO}.git`)
    git(shallow, 'update-ref', 'refs/remotes/origin/main', lab.head)
    lab.allGreen()
    const r = lab.run(['--commit', lab.head, '--base', lab.head], { cwd: shallow })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('this clone is shallow')
    expect(r.calls).toEqual([])
  })
})

// ── DW-8: gh failures and the commit names ───────────────────────────────────

describe('DW-8: a GitHub read that fails is never 0; a name never reaches GitHub', () => {
  it('gh missing → exit 1 with one line', () => {
    const lab = new Lab()
    const r = lab.run(undefined, { gh: false })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/^checks-ran: refused: gh \(the GitHub CLI\) is not installed or not on PATH.*not proven\n$/)
    expect(r.stdout).toBe('')
  })

  it('gh exiting 1 (a 404, a rate limit) → exit 1 with one line, a token hidden', () => {
    const lab = new Lab()
    const table = lab.allGreen()
    const first = Object.keys(table)[0]
    lab.replies({ ...table, [first]: { code: 1, body: '', stderr: 'gh: API rate limit exceeded ghp_abcdef123456\nsecond line\n' } })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/^checks-ran: refused: gh api .* failed \(exit 1\): gh: API rate limit exceeded \[token hidden\]: not proven\n$/)
    expect(r.stderr).not.toContain('ghp_')
  })

  it.each([
    ['HTML', '<html>error</html>'],
    ['nothing', ''],
    ['a list', '[]'],
    ['an object without total_count', '{"check_runs": []}'],
  ])('gh printing %s → exit 1 with one line', (_, body) => {
    const lab = new Lab()
    const table = lab.allGreen()
    lab.replies({ ...table, [Object.keys(table)[0]]: { body } })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.stderr.trim().split('\n')).toHaveLength(1)
    expect(r.stderr).toMatch(/not proven/)
  })

  it('a check run that is badly shaped → exit 1', () => {
    const lab = new Lab()
    lab.github({ runs: [run('build'), run('test'), { id: 'x', name: 5 }], statuses: [status('local-verify')] })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/badly shaped: not proven/)
  })

  it.each([['$(id)'], ['-x'], ['no-such-commit'], ['`id`'], ['a b']])('--commit %s → exit 2, gh never started', (name) => {
    const lab = new Lab()
    lab.allGreen()
    const r = lab.run(['--commit', name, '--base', lab.base])
    expect(r.status).toBe(2)
    expect(r.calls).toEqual([])
  })

  it.each([
    [[]],
    [['--commit', 'HEAD']],
    [['--commit', 'HEAD', '--base', 'main', '--base', 'main']],
    [['--commit', 'HEAD', '--base', 'main', '--remote', '-x']],
    [['--commit', 'HEAD', '--base', 'main', '--other', 'x']],
  ])('bad arguments %j → exit 2', (args) => {
    const lab = new Lab()
    const r = lab.run(args)
    expect(r.status).toBe(2)
    expect(r.calls).toEqual([])
  })

  it('--commit and --base as branch names → resolved to full ids before any gh call; GET only', () => {
    const lab = new Lab()
    lab.allGreen()
    const r = lab.run(['--commit', 'main', '--base', 'HEAD~1'])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain(`checks-ran: 3 of 3 expected checks passed on ${lab.head}`)
    expect(r.calls.length).toBeGreaterThan(0)
    for (const args of r.calls) {
      expect(args.slice(0, 3)).toEqual(['api', '--hostname', 'github.com'])
      expect(args).toHaveLength(4)
      expect(args[3]).toMatch(new RegExp(`^repos/${OWNER_REPO}/commits/[0-9a-f]{40}/(check-runs\\?filter=all&|status\\?)per_page=100&page=\\d+$`))
      expect(args[3]).toContain(lab.head)
    }
  })

  it('a remote that is not github.com → exit 1, gh never started', () => {
    const lab = new Lab()
    git(lab.repo, 'remote', 'set-url', 'origin', 'https://example.com/acme/widgets.git')
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/is not a github\.com repo/)
    expect(r.calls).toEqual([])
  })

  it('--remote names the remote to read', () => {
    const lab = new Lab()
    git(lab.repo, 'remote', 'set-url', 'origin', 'https://example.com/acme/widgets.git')
    git(lab.repo, 'remote', 'add', 'upstream', `git@github.com:${OWNER_REPO}.git`)
    git(lab.repo, 'update-ref', 'refs/remotes/upstream/main', lab.base)
    lab.allGreen()
    const r = lab.run(['--commit', lab.head, '--base', lab.base, '--remote', 'upstream'])
    expect(r.status, r.stderr).toBe(0)
  })
})

// ── DW-9: text from GitHub is printed escaped ────────────────────────────────

describe('DW-9: a newline, ANSI colour or right-to-left override from GitHub is printed escaped, on one row', () => {
  const NASTY = 'failure\n\u001b[31mbuild  app 15368  1 suite  completed  success  passed\u202e'
  it('the text stays on one row, escaped, and the run fails', () => {
    const lab = new Lab({ base: settings(['build']) })
    lab.github({ runs: [run('build', { conclusion: NASTY }), run(`build\n\u001b[32mok\u202e`)] })
    const r = lab.run()
    expect(r.status).toBe(1)
    const lines = r.stdout.trim().split('\n')
    expect(lines).toHaveLength(3) // the header, one row, the summary
    expect(lines[1]).toContain('failure\\x0a\\x1b[31mbuild')
    expect(lines[1]).toContain('passed\\u202e')
    expect(r.stdout).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u202a-\u202e]/) // eslint-disable-line no-control-regex
  })

  it('a status state from GitHub with control characters is escaped too', () => {
    const lab = new Lab({ base: settings([{ context: 'local-verify' }]) })
    lab.github({ statuses: [status('local-verify', 'success\n\u001b[0m')] })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(row(r.stdout, 'local-verify')).toContain('success\\x0a\\x1b[0m')
  })
})
