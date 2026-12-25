/**
 * process-kit-nightly.test.mjs — story 101.9: the nightly full run, `kit/core/.saen/nightly.mjs`.
 *
 * Each test makes a throwaway repo with a bare `origin`, pushes a `main` whose settings name stand-in commands, and
 * runs the script through a small wrapper (written to the test's temporary folder) that imports it and passes its own
 * system object to `main`: the clock, the load, the CPU count, the turn's gap and the time and memory units. The
 * script reads none of these from an option or a variable. Nothing here starts a real full run, reads the
 * computer's real load or clock, or fetches: `origin` is a local folder. Every process a command starts ends within
 * 30 seconds by itself; a test that leaves one (SIGKILL) stops its group itself.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, chmodSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const KIT = join(REPO, 'kit', 'core', '.saen')
// test-only: the fail-before run points this at a path where the script does not exist
const SCRIPT = process.env.KIT_NIGHTLY_SCRIPT ?? join(KIT, 'nightly.mjs')
const REAL_GIT = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()

const scratch = []
const temp = (prefix = 'kit-nightly-') => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(dir)
  return dir
}
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

const HOME = temp('kit-nightly-home-')
const WRAPPER = join(HOME, 'wrapper.mjs')
writeFileSync(
  WRAPPER,
  `import { pathToFileURL } from 'node:url'
const { main, SYSTEM } = await import(pathToFileURL(process.env.NIGHTLY_SCRIPT).href)
const fake = JSON.parse(process.env.NIGHTLY_FAKE)
let calls = 0
const system = {
  ...SYSTEM,
  turnGap: 0,
  tickMs: 100,
  date: () => new Date(fake.clock[Math.min(calls++, fake.clock.length - 1)]),
  loadavg: () => [fake.load, 0, 0],
  busyCores: () => null, // the machine as given: not this machine's busy cores
  cpus: () => fake.cpus,
  ...(fake.minuteMs ? { minuteMs: fake.minuteMs } : {}),
  ...(fake.gib ? { gib: fake.gib } : {}),
}
process.exit(await main(process.argv.slice(2), system))
`,
)
// story 102.4: turn.mjs writes a machine-wide hold into run-ledger.mjs's state folder; every run gets its own
const STATE = temp('kit-nightly-state-')
const BASE_ENV = { PATH: process.env.PATH ?? '', HOME, SAEN_STATE_DIR: STATE, TZ: 'UTC', LANG: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }

function git(dir, ...args) {
  const config = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
  const ran = spawnSync('git', [...config, ...args], { cwd: dir, encoding: 'utf8', env: BASE_ENV })
  if (ran.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${ran.stderr}`)
  return ran.stdout.trim()
}
const q = (text) => `'${text.replaceAll("'", "'\\''")}'`
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(check, ms = 20_000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await sleep(50)
  }
}
const alive = (pid) => spawnSync('/bin/kill', ['-0', String(pid)]).status === 0
const KIT_FILES = ['known-failures.mjs', 'opt-in.mjs', 'run-ledger.mjs', 'skips-by-platform.mjs', 'rules-198.mjs', 'approvals-records.mjs', 'approvals-transcript.mjs', 'sessions.mjs', 'session-roles.mjs', 'approvals-sessions.mjs'] // known-failures.mjs and its imports (119.16)
const kitFiles = () => Object.fromEntries(KIT_FILES.map((f) => [`.saen/${f}`, readFileSync(join(KIT, f), 'utf8')]))

class Lab {
  constructor(name = 'repo') {
    this.dir = temp()
    this.origin = join(this.dir, 'origin.git')
    this.repo = join(this.dir, name)
    this.calls = join(this.dir, 'calls')
    this.root = join(this.dir, 'wt')
    git(this.dir, 'init', '-q', '--bare', '-b', 'main', this.origin)
    mkdirSync(this.repo)
    git(this.repo, 'init', '-q', '-b', 'main')
    git(this.repo, 'remote', 'add', 'origin', this.origin)
  }

  /** The usual settings: on, a window around the test clock, and a verifyPr that writes down where it ran. */
  settings(extra = {}, commands = {}) {
    return {
      optIn: { nightly: true },
      nightly: { window: '22:00-05:00' },
      worktreeRoot: '../wt',
      ...extra,
      commands: { verifyPr: this.mark('verify'), ...commands },
    }
  }

  /** A command that appends `<word> <its folder>` to the calls file. */
  mark(word) {
    return `echo "${word} $PWD" >> ${q(this.calls)}`
  }

  commit(settings, { branch = 'main', files = {} } = {}) {
    if (git(this.repo, 'symbolic-ref', '--short', 'HEAD') !== branch) {
      git(this.repo, 'checkout', '-q', ...(git(this.repo, 'branch', '--list', branch) === '' ? ['-b'] : []), branch)
    }
    mkdirSync(join(this.repo, '.saen'), { recursive: true })
    if (settings !== null) writeFileSync(join(this.repo, '.saen', 'process.json'), `${JSON.stringify(settings, null, 2)}\n`)
    for (const [path, text] of Object.entries(files)) writeFileSync(join(this.repo, path), text)
    git(this.repo, 'add', '-A')
    git(this.repo, 'commit', '-q', '-m', `settings on ${branch}`)
    git(this.repo, 'push', '-q', 'origin', branch)
    git(this.repo, 'fetch', '-q', 'origin')
    return git(this.repo, 'rev-parse', 'HEAD')
  }

  callLines() {
    return existsSync(this.calls) ? readFileSync(this.calls, 'utf8').split('\n').filter(Boolean) : []
  }

  reports() {
    const folder = join(this.root, 'saen-nightly', 'reports')
    return existsSync(folder) ? readdirSync(folder).sort().map((name) => join(folder, name)) : []
  }

  lastReport() {
    const all = this.reports()
    return all.length === 0 ? '' : readFileSync(all.at(-1), 'utf8')
  }

  /** The user's checkout: HEAD and git status, to compare before and after a run. */
  checkout() {
    return [git(this.repo, 'rev-parse', 'HEAD'), git(this.repo, 'symbolic-ref', '-q', 'HEAD'), git(this.repo, 'status', '--porcelain=v2', '--untracked-files=all')]
  }

  nightlyWorktrees() {
    return git(this.repo, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ') && line.includes('saen-nightly'))
  }

  options(fake = {}, env = {}) {
    const all = { clock: ['2026-12-04T23:30:00'], load: 0, cpus: 16, ...fake }
    return { cwd: this.repo, env: { ...BASE_ENV, ...env, NIGHTLY_SCRIPT: SCRIPT, NIGHTLY_FAKE: JSON.stringify(all) } }
  }

  /** One run, waited for: { code, out, err }. */
  run(args = ['run'], fake, env) {
    const ran = spawnSync(process.execPath, [WRAPPER, ...args], { ...this.options(fake, env), encoding: 'utf8', timeout: 60_000 })
    return { code: ran.status, out: ran.stdout, err: ran.stderr }
  }

  /** One run in the background: { child, done } where done gives { code, signal }. */
  start(args = ['run'], fake, env) {
    const child = spawn(process.execPath, [WRAPPER, ...args], { ...this.options(fake, env), stdio: 'ignore' })
    const done = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
    return { child, done }
  }
}

/** A run that leaves the user's checkout as it was and no nightly worktree behind. */
function expectClean(lab, before) {
  expect(lab.nightlyWorktrees()).toEqual([])
  expect(existsSync(join(lab.root, 'saen-nightly', 'worktree'))).toBe(false)
  expect(lab.checkout()).toEqual(before)
}

describe('[DW-1] when: the window and the load', () => {
  it('a window that crosses midnight: 23:30 and 04:59 run, 05:00 and 12:00 skip; 22:00 to 23:00 does not cross', async () => {
    const { windowWhy } = await import(pathToFileURL(SCRIPT).href)
    const at = (time) => windowWhy('22:00-05:00', new Date(`2026-12-04T${time}:00`))
    expect(at('23:30')).toBeNull()
    expect(at('04:59')).toBeNull()
    expect(at('22:00')).toBeNull()
    expect(at('05:00')).toMatch(/^outside nightly.window 22:00-05:00 \(it is 05:00\)$/)
    expect(at('12:00')).toMatch(/outside/)
    expect(windowWhy('22:00-23:00', new Date('2026-12-04T23:30:00'))).toMatch(/outside/)
    expect(windowWhy('22:00-23:00', new Date('2026-12-04T22:59:00'))).toBeNull()
  })

  it('the load per CPU: 8.0 on 16 CPUs with 0.5 skips (at the limit); 7.9 runs', async () => {
    const { loadWhy } = await import(pathToFileURL(SCRIPT).href)
    const system = (load, cpus) => ({ loadavg: () => [load, 0, 0], cpus: () => cpus })
    expect(loadWhy(system(8.0, 16), 0.5)).toMatch(/0\.50 per CPU, at or over nightly.maxLoad 0.5/)
    expect(loadWhy(system(7.9, 16), 0.5)).toBeNull()
    expect(loadWhy(system(16, 32), 0.5)).not.toBeNull()
  })

  it('outside the window: a skipped report, exit 0, no command, no worktree', () => {
    const lab = new Lab()
    lab.commit(lab.settings())
    const before = lab.checkout()
    const ran = lab.run(['run'], { clock: ['2026-12-04T12:00:00'] })
    expect(ran.code).toBe(0)
    expect(lab.lastReport()).toMatch(/- result: skipped: outside nightly.window 22:00-05:00 \(it is 12:00\)/)
    expect(lab.callLines()).toEqual([])
    expectClean(lab, before)
  })

  it('at the load limit (8.0 on 16 CPUs): skipped, nothing runs; at 7.9 it runs', () => {
    const lab = new Lab()
    lab.commit(lab.settings())
    expect(lab.run(['run'], { load: 8.0, cpus: 16 }).code).toBe(0)
    expect(lab.lastReport()).toMatch(/- result: skipped: the load is 0.50 per CPU, at or over nightly.maxLoad 0.5/)
    expect(lab.callLines()).toEqual([])
    expect(lab.run(['run'], { load: 7.9, cpus: 16, clock: ['2026-12-04T23:31:00'] }).code).toBe(0)
    expect(lab.lastReport()).toMatch(/- result: passed/)
    expect(lab.callLines()).toHaveLength(1)
  })

  it('a clock moved back during the wait for the turn starts nothing outside the window', () => {
    const lab = new Lab()
    lab.commit(lab.settings())
    const ran = lab.run(['run'], { clock: ['2026-12-04T23:30:00', '2026-12-04T12:00:00'] })
    expect(ran.code).toBe(0)
    expect(lab.lastReport()).toMatch(/- result: skipped: outside .* \(after the wait for the turn\)/)
    expect(lab.callLines()).toEqual([])
  })
})

describe('[DW-2] a green run uses the default branch commit and its settings', () => {
  it('no origin/HEAD: main; worktreeSetup then verifyPr from the commit, not the work tree; the checkout untouched', () => {
    const lab = new Lab()
    const commit = lab.commit(lab.settings({}, { worktreeSetup: lab.mark('setup') }))
    // the user's checkout: another branch, a changed file, an untracked file, and settings that would run other words
    git(lab.repo, 'checkout', '-q', '-b', 'other')
    writeFileSync(join(lab.repo, '.saen', 'process.json'), JSON.stringify(lab.settings({}, { verifyPr: lab.mark('WORKTREE'), worktreeSetup: lab.mark('WORKTREE') })))
    writeFileSync(join(lab.repo, 'untracked.txt'), 'x')
    const before = lab.checkout()
    const ran = lab.run()
    expect(ran.code).toBe(0)
    const nightlyTree = join(realpathSync(lab.root), 'saen-nightly', 'worktree')
    expect(lab.callLines()).toEqual([`setup ${nightlyTree}`, `verify ${nightlyTree}`])
    const report = lab.lastReport()
    expect(report).toMatch(/- result: passed/)
    expect(report).toContain(`- commit: ${commit} (main, committed `)
    expect(report).toMatch(/- worktree removed: yes/)
    expectClean(lab, before)
  })

  it("origin/HEAD names trunk: trunk's commit and commands run, not main's", () => {
    const lab = new Lab()
    lab.commit(lab.settings({}, { verifyPr: lab.mark('main') }))
    const trunk = lab.commit(lab.settings({}, { verifyPr: lab.mark('trunk') }), { branch: 'trunk' })
    git(lab.repo, 'remote', 'set-head', 'origin', 'trunk')
    expect(lab.run().code).toBe(0)
    expect(lab.callLines().map((line) => line.split(' ')[0])).toEqual(['trunk'])
    expect(lab.lastReport()).toContain(`- commit: ${trunk} (trunk, `)
  })

  it("nightly.branch in the default branch's commit picks that branch, with its own settings", () => {
    const lab = new Lab()
    lab.commit(lab.settings({ nightly: { window: '22:00-05:00', branch: 'release' } }, { verifyPr: lab.mark('main') }))
    const release = lab.commit(lab.settings({}, { verifyPr: lab.mark('release') }), { branch: 'release' })
    expect(lab.run().code).toBe(0)
    expect(lab.callLines().map((line) => line.split(' ')[0])).toEqual(['release'])
    expect(lab.lastReport()).toContain(`- commit: ${release} (release, `)
  })
})

describe('[DW-3] a red run', () => {
  const failing = (lab, lines) => `printf ${q(lines)} > "$SAEN_RUN_DIR/failures"; exit 1`
  const register = (entries) => `${JSON.stringify({ batch: 1, entries }, null, 2)}\n`
  const entry = { id: 'old-flake', check: 'unit', line: 'FAIL a', firstSeen: { date: '2026-12-01', commit: 'abc1234' }, batch: 1, ruling: 'fix', by: 'the owner', story: 'STORY-1.1' }

  it('exits 1 and marks each failure line known (with its id) or new, from known-failures.mjs check', () => {
    const lab = new Lab()
    const settings = lab.settings({}, { verifyPr: failing(lab, 'unit\tFAIL a\nunit\tFAIL b\n'), failureList: 'cat "$SAEN_RUN_DIR/failures"' })
    lab.commit(settings, { files: { ...kitFiles(), '.saen/known-failures.json': register([entry]) } })
    const before = lab.checkout()
    const ran = lab.run()
    expect(ran.code).toBe(1)
    const report = lab.lastReport()
    expect(report).toMatch(/- result: failed/)
    expect(report).toMatch(/- step: commands.verifyPr \(exit code 1\)/)
    expect(report).toContain('- known (old-flake): unit: FAIL a')
    expect(report).toContain('- new: unit: FAIL b')
    expect(report).toContain('known-failures: unmatched failure: unit: FAIL b')
    expectClean(lab, before)
  })

  it('a red chain whose failure list is empty is reported red, never passed', () => {
    const lab = new Lab()
    lab.commit(lab.settings({}, { verifyPr: 'exit 1', failureList: 'true' }), { files: kitFiles() })
    const ran = lab.run()
    expect(ran.code).toBe(1)
    const report = lab.lastReport()
    expect(report).toMatch(/- result: failed/)
    expect(report).toContain('- none named: the chain failed, but commands.failureList names no failure')
    expect(report).toMatch(/the chain failed, but commands.failureList names no failure \(chain exit 1\)/)
    expect(report).not.toMatch(/- result: passed/)
  })
})

describe('[DW-4] the limits stop the whole group', () => {
  it('over fullCheck.timeoutMinutes: timed-out, the group stopped', () => {
    const lab = new Lab()
    const pid = join(lab.dir, 'pid')
    lab.commit(lab.settings({ fullCheck: { timeoutMinutes: 1 } }, { verifyPr: `echo $$ > ${q(pid)}; sleep 30 & sleep 30` }))
    const ran = lab.run(['run'], { minuteMs: 500 })
    expect(ran.code).toBe(1)
    expect(lab.lastReport()).toMatch(/- result: timed-out/)
    expect(alive(Number(readFileSync(pid, 'utf8')))).toBe(false)
    expect(spawnSync('/bin/ps', ['-A', '-o', 'pgid=']).stdout.toString().split('\n').map(Number)).not.toContain(Number(readFileSync(pid, 'utf8')))
    expectClean(lab, lab.checkout())
  })

  it('over the memory limit: over-memory, the group stopped', () => {
    const lab = new Lab()
    const pid = join(lab.dir, 'pid')
    // a limit of 30 units, each 1 MiB here, and a stand-in that holds about 100 MiB
    const hog = `node -e "globalThis.held = Buffer.alloc(100 * 1024 * 1024, 1); setTimeout(() => {}, 30000)"`
    lab.commit(lab.settings({ fullCheck: { memoryMaxGb: 30 } }, { verifyPr: `echo $$ > ${q(pid)}; ${hog}` }))
    const ran = lab.run(['run'], { gib: 1024 * 1024 })
    expect(ran.code).toBe(1)
    expect(lab.lastReport()).toMatch(/- result: over-memory/)
    expect(spawnSync('/bin/ps', ['-A', '-o', 'pgid=']).stdout.toString().split('\n').map(Number)).not.toContain(Number(readFileSync(pid, 'utf8')))
  })

  it('a command that leaves a child running: incomplete, and the child is stopped', () => {
    const lab = new Lab()
    const pid = join(lab.dir, 'pid')
    lab.commit(lab.settings({}, { verifyPr: `sleep 30 & echo $! > ${q(pid)}; exit 0` }))
    const ran = lab.run()
    expect(ran.code).toBe(1)
    expect(lab.lastReport()).toMatch(/- result: incomplete/)
    expect(lab.lastReport()).toMatch(/- why: left running: \d+ \(stopped\)/)
    expect(alive(Number(readFileSync(pid, 'utf8')))).toBe(false)
  })
})

describe('[DW-5] the worktree is removed; the checkout untouched', () => {
  it('SIGTERM during the check: cancelled, the group stopped, no worktree left', async () => {
    const lab = new Lab()
    const [pid, started] = [join(lab.dir, 'pid'), join(lab.dir, 'started')]
    lab.commit(lab.settings({}, { verifyPr: `echo $$ > ${q(pid)}; touch ${q(started)}; sleep 30` }))
    const before = lab.checkout()
    const { child, done } = lab.start()
    await until(() => existsSync(started) && existsSync(pid) && readFileSync(pid, 'utf8').trim() !== '')
    child.kill('SIGTERM')
    expect((await done).code).toBe(1)
    expect(lab.lastReport()).toMatch(/- result: cancelled/)
    expect(alive(Number(readFileSync(pid, 'utf8')))).toBe(false)
    expectClean(lab, before)
  }, 60_000)

  it('after a SIGKILL, the next run removes the leftover worktree first and runs', async () => {
    const lab = new Lab()
    const [pid, started] = [join(lab.dir, 'pid'), join(lab.dir, 'started')]
    lab.commit(lab.settings({}, { verifyPr: `if [ ! -e ${q(started)} ]; then echo $$ > ${q(pid)}; touch ${q(started)}; sleep 30; fi` }))
    const before = lab.checkout()
    const { child, done } = lab.start()
    await until(() => existsSync(started) && existsSync(pid) && readFileSync(pid, 'utf8').trim() !== '')
    child.kill('SIGKILL')
    await done
    const group = Number(readFileSync(pid, 'utf8'))
    spawnSync('/bin/kill', ['-KILL', '--', `-${group}`]) // the test's own leftover; a SIGKILLed run cannot stop it
    await until(() => !alive(group))
    expect(lab.nightlyWorktrees()).toHaveLength(1)
    const ran = lab.run(['run'], { clock: ['2026-12-04T23:40:00'] })
    expect(ran.code).toBe(0)
    expect(lab.lastReport()).toMatch(/- result: passed/)
    expectClean(lab, before)
  }, 60_000)
})

describe('[DW-6] no push, fetch or gh', () => {
  it('a logging git and gh on PATH record no push, no fetch and no gh call', () => {
    const lab = new Lab()
    lab.commit(lab.settings())
    const bin = join(lab.dir, 'bin')
    mkdirSync(bin)
    const [gitLog, ghLog] = [join(lab.dir, 'git.log'), join(lab.dir, 'gh.log')]
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${q(gitLog)}\nexec ${q(REAL_GIT)} "$@"\n`, { mode: 0o755 })
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${q(ghLog)}\nexit 0\n`, { mode: 0o755 })
    const ran = lab.run(['run'], {}, { PATH: `${bin}:${process.env.PATH}` })
    expect(ran.code).toBe(0)
    const calls = readFileSync(gitLog, 'utf8').split('\n').filter(Boolean)
    expect(calls.some((line) => / worktree add /.test(line))).toBe(true) // the logging git was the one used
    expect(calls.filter((line) => /(^| )(push|fetch|pull|remote|ls-remote)( |$)/.test(line))).toEqual([])
    expect(existsSync(ghLog)).toBe(false)
  })
})

describe('[DW-7] schedule prints and writes nothing', () => {
  it("prints one crontab line and a systemd pair; a path with a space, ', ; and $(…) is quoted and runs the same words", () => {
    const lab = new Lab("it's a; $(touch PWNED) dir")
    lab.commit(lab.settings())
    const home = temp('kit-nightly-schedule-home-')
    const before = lab.checkout()
    const ran = lab.run(['schedule'], {}, { HOME: home })
    expect(ran.code).toBe(0)
    expect(readdirSync(home)).toEqual([])
    expect(lab.checkout()).toEqual(before)
    expect(existsSync(join(lab.root, 'saen-nightly'))).toBe(false)
    const lines = ran.out.split('\n')
    const cron = lines.filter((line) => /^\d+ \d+ \* \* \* /.test(line))
    expect(cron).toHaveLength(1)
    expect(cron[0]).toMatch(/^0 22 \* \* \* cd /)
    expect(lines).toContain('[Service]')
    expect(lines).toContain('[Timer]')
    expect(lines).toContain('OnCalendar=*-*-* 22:00:00')
    const command = cron[0].replace(/^(\S+ ){5}/, '')
    expect(spawnSync('/bin/sh', ['-n', '-c', command]).status).toBe(0)
    // systemd's quoting, undone, gives the same command
    const exec = lines.find((line) => line.startsWith('ExecStart=/bin/sh -c "'))
    const undone = exec.slice('ExecStart=/bin/sh -c "'.length, -1).replace(/\\(.)/g, '$1').replaceAll('$$', '$').replaceAll('%%', '%')
    expect(undone).toBe(command)
    // run the words with stand-in git, tar and node that write down where they ran and with what
    const stub = temp('kit-nightly-stub-')
    const log = join(stub, 'log')
    // git archive waits a moment before it writes, as it can on a loaded computer: tar, the pipe's other end, writes first
    const slow = (name) => (name === 'git' ? `[ "$1" = archive ] && sleep 0.3\n` : '')
    for (const name of ['git', 'tar', 'node']) writeFileSync(join(stub, name), `#!/bin/sh\n${slow(name)}printf '%s|%s|%s\\n' ${name} "$PWD" "$*" >> ${q(log)}\n`, { mode: 0o755 })
    const words = spawnSync('/bin/sh', ['-c', command], { cwd: stub, env: { PATH: `${stub}:/usr/bin:/bin`, HOME: home, TMPDIR: stub } })
    expect(words.status).toBe(0)
    const logged = readFileSync(log, 'utf8').split('\n').filter(Boolean)
    const folder = logged.map((line) => /^tar\|[^|]*\|-x -f - -C (\S+)$/.exec(line)?.[1]).find(Boolean)
    expect(folder).toMatch(new RegExp(`^${stub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`))
    // git archive and tar are the two ends of one pipe: the shell starts both at once, so either may write its
    // line first; the fetch is before them and node after them
    const [fetched, piped, started] = [logged.slice(0, 1), logged.slice(1, 3).sort(), logged.slice(3)]
    expect([fetched, piped, started]).toEqual([
      [`git|${lab.repo}|fetch --quiet origin main`],
      [`git|${lab.repo}|archive --format=tar refs/remotes/origin/main .saen`, `tar|${lab.repo}|-x -f - -C ${folder}`],
      [`node|${lab.repo}|${folder}/.saen/nightly.mjs run`],
    ])
    expect(existsSync(folder)).toBe(false) // the commit's copy is removed after the run
    expect(existsSync(join(stub, 'PWNED'))).toBe(false)
    expect(existsSync(join(lab.repo, 'PWNED'))).toBe(false)
    expect(readdirSync(home)).toEqual([])
  })
})

describe('[M4] the printed schedule runs the commit\'s copy, never the checked-out one', () => {
  it('main checkout on a branch whose nightly.mjs is changed: the scheduled line runs main\'s copy', () => {
    const lab = new Lab()
    // every kit script, as main's .saen holds them all: a new import (broker.mjs -> broker-caps.mjs) is then in main's copy
    const names = readdirSync(KIT).filter((f) => f.endsWith('.mjs'))
    const files = Object.fromEntries(names.map((f) => [`.saen/${f}`, readFileSync(join(KIT, f), 'utf8')]))
    // on in main while the schedule is printed (119.7: an off main run prints no schedule); off once the line runs, so
    // main's copy prints one line and runs nothing
    lab.commit(lab.settings(), { files })
    const marker = join(lab.dir, 'branch-code-ran')
    lab.commit(lab.settings(), {
      branch: 'story',
      // after the #! line, which must stay first
      files: { '.saen/nightly.mjs': files['.saen/nightly.mjs'].replace('\n', `\nimport { writeFileSync as w } from 'node:fs'\nw(${JSON.stringify(marker)}, 'x')\n`) },
    })
    // uncommitted edits too
    writeFileSync(join(lab.repo, '.saen', 'turn.mjs'), `import { writeFileSync as w } from 'node:fs'\nw(${JSON.stringify(marker)}, 'x')\n`)
    const ran = lab.run(['schedule'])
    expect(ran.code).toBe(0)
    const command = ran.out.split('\n').find((line) => /^\d+ \d+ \* \* \* /.test(line)).replace(/^(\S+ ){5}/, '')
    // main turned off from another clone, so the checkout stays on the story branch with its uncommitted edit
    const other = join(lab.dir, 'other')
    git(lab.dir, 'clone', '-q', lab.origin, other)
    writeFileSync(join(other, '.saen', 'process.json'), `${JSON.stringify({ ...lab.settings(), optIn: { nightly: false } }, null, 2)}\n`)
    git(other, 'commit', '-q', '-am', 'off on main')
    git(other, 'push', '-q', 'origin', 'main')
    const tmp = temp('kit-nightly-m4-tmp-')
    const words = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8', env: { ...BASE_ENV, TMPDIR: tmp } })
    expect(existsSync(marker)).toBe(false) // the branch's code never ran
    expect([words.status, words.stderr]).toEqual([0, ''])
    expect(words.stdout).toMatch(/^nightly: off: optIn\.nightly is not on in main's commit [0-9a-f]{12}; nothing ran\n$/)
    expect(readdirSync(tmp)).toEqual([]) // the commit's copy is removed
  })
})

describe('[DW-8] off, and settings in error', () => {
  it("off in main's commit, on in the work tree: one line, exit 0, no report, no worktree", () => {
    const lab = new Lab()
    lab.commit({ ...lab.settings(), optIn: { nightly: false } })
    writeFileSync(join(lab.repo, '.saen', 'process.json'), JSON.stringify(lab.settings()))
    const ran = lab.run()
    expect(ran.code).toBe(0)
    expect(ran.out.trim().split('\n')).toHaveLength(1)
    expect(ran.out).toMatch(/off: optIn.nightly is not on in main's commit/)
    expect(existsSync(join(lab.root, 'saen-nightly'))).toBe(false)
    expect(lab.callLines()).toEqual([])
  })

  it('settings in error in the commit: exit 3, naming the key; nothing runs', () => {
    const lab = new Lab()
    lab.commit(lab.settings({ nightly: { window: '22:00-05:00', maxLoad: 'high' } }))
    const ran = lab.run()
    expect(ran.code).toBe(3)
    expect(ran.err).toMatch(/nightly.maxLoad/)
    expect(existsSync(join(lab.root, 'saen-nightly'))).toBe(false)
    expect(lab.callLines()).toEqual([])
  })
})

describe('[DW-9] the size budget', () => {
  it('at most 500 lines and 40,960 bytes', () => {
    const text = readFileSync(SCRIPT)
    expect(text.toString('utf8').split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(text.length).toBeLessThanOrEqual(40_960)
  })
})

describe('[DW-11] under worktreeRoot, and the turn', () => {
  it('the report and the worktree are under the resolved worktreeRoot, with no .git part', () => {
    const lab = new Lab()
    lab.commit(lab.settings())
    const ran = lab.run()
    expect(ran.code).toBe(0)
    const reports = join(realpathSync(lab.root), 'saen-nightly', 'reports') + sep
    const path = ran.out.match(/report: (.*)$/m)[1]
    expect(path.startsWith(reports)).toBe(true)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    for (const made of [path, lab.callLines()[0].slice('verify '.length)]) {
      expect(made.split(sep).map((part) => part.toLowerCase())).not.toContain('.git')
    }
  })

  it('no worktreeRoot in the commit: exit 3, nothing runs', () => {
    const lab = new Lab()
    const settings = lab.settings()
    delete settings.worktreeRoot
    lab.commit(settings)
    const ran = lab.run()
    expect(ran.code).toBe(3)
    expect(ran.err).toMatch(/worktreeRoot is not set/)
    expect(lab.callLines()).toEqual([])
  })

  it('nightly.turn db (the broker off, 119.7): the run waits while another holds the turn db', async () => {
    const lab = new Lab()
    const [held, released] = [join(lab.dir, 'held'), join(lab.dir, 'released')]
    lab.commit(lab.settings({ nightly: { window: '22:00-05:00', turn: 'db' } }, { verifyPr: `if [ -e ${q(released)} ]; then echo after; else echo before; fi >> ${q(lab.calls)}` }))
    const holder = spawn(process.execPath, [join(KIT, 'turn.mjs'), 'run', 'db', '--gap', '0', '--', '/bin/sh', '-c', `touch ${q(held)}; sleep 2; touch ${q(released)}`], {
      cwd: lab.repo,
      env: BASE_ENV,
      stdio: 'ignore',
    })
    const holderDone = new Promise((resolve) => holder.on('exit', resolve))
    await until(() => existsSync(held))
    const { done } = lab.start(['run'], {}, { SAEN_BROKER: 'off' })
    expect((await done).code).toBe(0)
    await holderDone
    expect(lab.callLines()).toEqual(['after'])
  }, 60_000)
})

describe('break-it list', () => {
  it('a second run while one is going is refused (exit 1); the first is not disturbed', async () => {
    const lab = new Lab()
    const started = join(lab.dir, 'started')
    lab.commit(lab.settings({}, { verifyPr: `touch ${q(started)}; sleep 2; ${lab.mark('verify')}` }))
    const first = lab.start()
    await until(() => existsSync(started))
    const second = lab.run()
    expect(second.code).toBe(1)
    expect(second.out).toMatch(/refused; report:/)
    expect((await first.done).code).toBe(0)
    const texts = lab.reports().map((path) => readFileSync(path, 'utf8'))
    expect(texts.some((text) => /- result: refused\n- why: another nightly run is going/.test(text))).toBe(true)
    expect(texts.some((text) => /- result: passed/.test(text))).toBe(true)
    expect(lab.callLines()).toHaveLength(1)
  }, 60_000)

  it('saen-nightly as a symbolic link, or a reports folder that is 0755: refused, nothing runs', () => {
    const lab = new Lab()
    lab.commit(lab.settings())
    mkdirSync(lab.root)
    const elsewhere = temp('kit-nightly-elsewhere-')
    symlinkSync(elsewhere, join(lab.root, 'saen-nightly'))
    let ran = lab.run()
    expect(ran.code).toBe(1)
    expect(ran.err).toMatch(/is a symbolic link; nothing ran/)
    rmSync(join(lab.root, 'saen-nightly'))
    mkdirSync(join(lab.root, 'saen-nightly', 'reports'), { recursive: true, mode: 0o700 })
    chmodSync(join(lab.root, 'saen-nightly'), 0o700)
    chmodSync(join(lab.root, 'saen-nightly', 'reports'), 0o755)
    ran = lab.run()
    expect(ran.code).toBe(1)
    expect(ran.err).toMatch(/can be used by group or others/)
    expect(lab.callLines()).toEqual([])
    expect(readdirSync(elsewhere)).toEqual([])
  })

  it("the default branch's remote ref missing: exit 1, nothing runs", () => {
    const lab = new Lab()
    writeFileSync(join(lab.repo, 'a'), 'a')
    git(lab.repo, 'add', '-A')
    git(lab.repo, 'commit', '-q', '-m', 'local only')
    const ran = lab.run()
    expect(ran.code).toBe(1)
    expect(ran.err).toMatch(/refs\/remotes\/origin\/main is missing/)
  })

  it('commands.verifyPr with {story}: refused in the report, nothing runs', () => {
    const lab = new Lab()
    lab.commit(lab.settings({}, { verifyPr: `${lab.mark('verify')} {story}` }))
    const ran = lab.run()
    expect(ran.code).toBe(1)
    expect(lab.lastReport()).toMatch(/- result: refused\n- why: commands.verifyPr holds \{story\} or \{port\}/)
    expect(lab.callLines()).toEqual([])
    expect(lab.nightlyWorktrees()).toEqual([])
  })

  it('bad arguments: exit 2', () => {
    const lab = new Lab()
    lab.commit(lab.settings())
    expect(lab.run([]).code).toBe(2)
    expect(lab.run(['run', '--now']).code).toBe(2)
    expect(lab.run(['start']).code).toBe(2)
    expect(lstatSync(lab.repo).isDirectory()).toBe(true)
  })
})

// ── story 119.7: the main run on the repo's timing ───────────────────────────
/** A state folder of its own (0700), with these broker events in leases/events.jsonl when given. */
function stateWith(events) {
  const state = temp('kit-nightly-own-state-')
  if (events) {
    mkdirSync(join(state, 'leases'), { mode: 0o700 })
    writeFileSync(join(state, 'leases', 'events.jsonl'), events.map((one) => `${JSON.stringify(one)}\n`).join(''), { mode: 0o600 })
  }
  return state
}
const IDLE = { idle: { minutes: 5, maxLoadShare: 0.5 } }
const off = (settings) => ({ ...settings, optIn: { nightly: false } })
const builderEnd = (minutesBefore) => ({ type: 'end', class: 'builder', what: 'x', time: new Date(Date.parse('2026-12-04T23:30:00Z') - minutesBefore * 60_000).toISOString() })

describe('[119.7 DW-3] mainRun replaces the window and load step, and wins over optIn.nightly', () => {
  it('mainRun window with optIn.nightly off: it runs; outside that window: skipped with a report', () => {
    const lab = new Lab()
    lab.commit(off(lab.settings({ mainRun: { window: '23:00-23:45', maxLoad: 0.5 } })))
    expect(lab.run(['run'], { clock: ['2026-12-04T22:30:00'] }).code).toBe(0)
    expect(lab.lastReport()).toMatch(/- result: skipped: outside nightly.window 23:00-23:45 \(it is 22:30\)/)
    expect(lab.run().code).toBe(0)
    expect(lab.lastReport()).toMatch(/- result: passed/)
    expect(lab.callLines()).toHaveLength(1)
  })

  it('mainRun "off" with optIn.nightly on: one line, exit 0, nothing written', () => {
    const lab = new Lab()
    const commit = lab.commit(lab.settings({ mainRun: 'off' }))
    const ran = lab.run()
    expect(ran.code).toBe(0)
    expect(ran.out).toBe(`nightly: off: mainRun is "off" in main's commit ${commit.slice(0, 12)}; nothing ran\n`)
    expect(existsSync(join(lab.root, 'saen-nightly'))).toBe(false)
  })

  it('mainRun idle with optIn.nightly off: the last builder lease ended 6 minutes ago, so it runs as a lease', () => {
    const lab = new Lab()
    lab.commit(off(lab.settings({ mainRun: IDLE })))
    const ran = lab.run(['run'], {}, { SAEN_STATE_DIR: stateWith([builderEnd(6)]) })
    expect(ran.code, ran.err).toBe(0)
    expect(lab.lastReport()).toMatch(/- result: passed/)
    expect(lab.callLines()).toHaveLength(1)
  })

  it('[B-1] [B-3] [B-4] idle, not idle: an end 4 minutes ago, a load share of 0.9, an event log that is a link: no run, no report', () => {
    const lab = new Lab()
    lab.commit(off(lab.settings({ mainRun: IDLE })))
    const linked = stateWith(null)
    mkdirSync(join(linked, 'leases'), { mode: 0o700 })
    const elsewhere = join(temp(), 'events.jsonl')
    writeFileSync(elsewhere, '')
    symlinkSync(elsewhere, join(linked, 'leases', 'events.jsonl'))
    const cases = [
      [{}, stateWith([builderEnd(4)]), /skipped: a builder lease ended 4 min ago \(within mainRun.idle.minutes 5\) \(an idle tick: no report\)/],
      [{ load: 14.4, cpus: 16 }, stateWith(null), /skipped: the load is 0.90 per CPU, over mainRun.idle.maxLoadShare 0.5/],
      [{}, linked, /skipped: the broker's event log cannot be read \(.+\), so the machine is not known to be idle/],
    ]
    for (const [fake, state, line] of cases) {
      const ran = lab.run(['run'], fake, { SAEN_STATE_DIR: state })
      expect(ran.code, ran.err).toBe(0)
      expect(ran.out).toMatch(line)
    }
    expect(lab.reports()).toEqual([])
    expect(lab.callLines()).toEqual([])
  })
})

describe('[119.7 B-2] idle, with a live lease or a run going: not started', () => {
  it('a live builder lease in the state folder: skipped, no report; a tick while an idle run goes: skipped, exit 0', async () => {
    const lab = new Lab()
    const [started, holding] = [join(lab.dir, 'started'), join(lab.dir, 'holding')]
    lab.commit(off(lab.settings({ mainRun: IDLE }, { verifyPr: `touch ${q(started)}; sleep 2; ${lab.mark('verify')}` })))
    const state = stateWith(null)
    const holder = spawn(process.execPath, [join(KIT, 'broker.mjs'), 'run', '--class', 'builder', '--cpu', '1', '--mem', '1G', '--what', 'held', '--',
      process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(holding)}, 'x'); setTimeout(() => {}, 20000)`], { cwd: lab.repo, env: { ...BASE_ENV, SAEN_STATE_DIR: state }, stdio: 'ignore' })
    const holderDone = new Promise((resolve) => holder.on('exit', resolve))
    try {
      await until(() => existsSync(holding))
      const ran = lab.run(['run'], {}, { SAEN_STATE_DIR: state })
      expect([ran.code, ran.out]).toEqual([0, expect.stringContaining("nightly: skipped: a builder lease is live ('held') (an idle tick: no report)")])
    } finally {
      holder.kill('SIGTERM')
      await holderDone
    }
    const quietState = stateWith(null)
    const first = lab.start(['run'], {}, { SAEN_STATE_DIR: quietState })
    await until(() => existsSync(started))
    const second = lab.run(['run'], {}, { SAEN_STATE_DIR: quietState })
    expect([second.code, second.out]).toEqual([0, 'nightly: skipped: another nightly run is going (an idle tick: no report)\n'])
    expect((await first.done).code).toBe(0)
    expect(lab.reports()).toHaveLength(1)
    expect(lab.callLines()).toHaveLength(1)
  }, 60_000)
})

describe('[119.7 DW-2] once per commit', () => {
  it('[B-5] idle: two idle periods on the same commit give one run; a new commit runs again', () => {
    const lab = new Lab()
    const commit = lab.commit(off(lab.settings({ mainRun: IDLE })))
    const state = stateWith(null)
    expect(lab.run(['run'], {}, { SAEN_STATE_DIR: state }).code).toBe(0)
    const again = lab.run(['run'], { clock: ['2026-12-05T03:00:00'] }, { SAEN_STATE_DIR: state })
    expect(again.code).toBe(0)
    expect(again.out).toContain(`nightly: skipped: ${commit.slice(0, 12)} already ran (an idle tick: no report)`)
    expect(lab.reports()).toHaveLength(1)
    expect(lab.callLines()).toHaveLength(1)
    lab.commit(off(lab.settings({ mainRun: IDLE }, { verifyPr: lab.mark('second') })))
    expect(lab.run(['run'], { clock: ['2026-12-05T03:10:00'] }, { SAEN_STATE_DIR: state }).code).toBe(0)
    expect(lab.callLines()).toHaveLength(2)
  })

  it('window: a commit that ran is skipped the next night, with a report', () => {
    const lab = new Lab()
    const commit = lab.commit(lab.settings())
    expect(lab.run().code).toBe(0)
    expect(lab.run(['run'], { clock: ['2026-12-05T23:30:00'] }).code).toBe(0)
    expect(lab.lastReport()).toContain(`- result: skipped: ${commit.slice(0, 12)} already ran`)
    expect(lab.callLines()).toHaveLength(1)
  })
})

describe('[119.7 DW-4] the full run rule (H6): only a default ref\'s commit', () => {
  const LOCK = { '.saen/process-kit.lock.json': `${JSON.stringify({ kitVersion: '1.9.8' })}\n` }

  it('under the 1.9.8 rules, the default tip runs and says so', () => {
    const lab = new Lab()
    const commit = lab.commit(lab.settings(), { files: LOCK })
    const ran = lab.run()
    expect(ran.code, ran.err).toBe(0)
    expect(ran.out).toContain(`nightly: full run rule: ${commit.slice(0, 12)} is a default ref's tip (the main run)`)
    expect(lab.callLines()).toHaveLength(1)
  })

  it('F-M10: while a release is open (the start row and ticks on main), each tick is a quiet skip: exit 0, one line, no report, nothing runs', async () => {
    const lab = new Lab()
    const start = lab.commit(lab.settings(), { files: LOCK })
    const RC = await import(pathToFileURL(join(KIT, 'release-checks.mjs')).href)
    expect(await RC.main(['start', '--version', '1.0.0'], { ...RC.SYSTEM, stateDir: () => temp('kit-nightly-rc-'), cwd: () => lab.repo, wall: () => Date.now(), out: () => {}, err: () => {} })).toBe(0)
    const [tip, ran] = [lab.commit(null), lab.run()]
    expect([ran.code, ran.err, ran.out, lab.reports(), lab.callLines()]).toEqual([0, '', `nightly: skipped: the release of 1.0.0 is open (its start commit ${start.slice(0, 12)}; only documents since): the release run covers ${tip.slice(0, 12)}, no main run until it closes (no report)\n`, [], []])
  })

  it.each([['scratch', {}], ['feature/epic-5-demo', { 'docs/epics/5-demo/README.md': '# 5-demo\n' }]])(
    'nightly.branch set to %s: refused, exit 1, nothing runs', (branch, files) => {
      const lab = new Lab()
      lab.commit(lab.settings({ nightly: { window: '22:00-05:00', branch } }), { files: LOCK })
      mkdirSync(join(lab.repo, 'docs', 'epics', '5-demo'), { recursive: true })
      const commit = lab.commit(lab.settings(), { branch, files })
      const ran = lab.run()
      expect(ran.code).toBe(1)
      expect(lab.lastReport()).toContain(`- result: refused\n- why: full run rule: ${commit.slice(0, 12)} is neither a default ref's tip nor a release start commit`)
      expect(lab.callLines()).toEqual([])
    })
})

describe('[119.7 DW-5] the run holds a broker lease; the turn when the broker is off', () => {
  const statusRun = (lab, statusFile) => lab.settings({}, { verifyPr: `${q(process.execPath)} ${q(join(KIT, 'broker.mjs'))} status > ${q(statusFile)}` })

  it("broker on: a nightly lease 'main-run <commit 12>' is live while the command runs, and its end is logged", () => {
    const lab = new Lab()
    const statusFile = join(lab.dir, 'status')
    const commit = lab.commit(statusRun(lab, statusFile))
    const state = stateWith(null)
    const ran = lab.run(['run'], {}, { SAEN_STATE_DIR: state })
    expect(ran.code, ran.err + lab.lastReport()).toBe(0)
    expect(readFileSync(statusFile, 'utf8')).toMatch(new RegExp(`nightly.*main-run ${commit.slice(0, 12)}`))
    const events = readFileSync(join(state, 'leases', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    expect(events.filter((one) => one.what === `main-run ${commit.slice(0, 12)}`).map((one) => [one.type, one.class])).toEqual([['grant', 'nightly'], ['end', 'nightly']])
  })

  it('SAEN_BROKER=off: no lease, the turn as before', () => {
    const lab = new Lab()
    const statusFile = join(lab.dir, 'status')
    const commit = lab.commit(statusRun(lab, statusFile))
    const state = stateWith(null)
    const ran = lab.run(['run'], {}, { SAEN_STATE_DIR: state, SAEN_BROKER: 'off' })
    expect(ran.code, ran.err).toBe(0)
    expect(readFileSync(statusFile, 'utf8')).not.toContain(`main-run ${commit.slice(0, 12)}`)
    expect(existsSync(join(state, 'leases', 'events.jsonl')) ? readFileSync(join(state, 'leases', 'events.jsonl'), 'utf8') : '').not.toContain('main-run')
  })
})

describe('[119.7 DW-6] the schedule, and a red run names the epics merged since the last green run', () => {
  it('idle: a tick every 10 minutes; off: main run: off, exit 0, nothing printed to install', () => {
    const lab = new Lab()
    lab.commit(off(lab.settings({ mainRun: IDLE })))
    const idle = lab.run(['schedule'])
    expect(idle.code).toBe(0)
    const lines = idle.out.split('\n')
    expect(lines.filter((line) => /^\*\/10 \* \* \* \* cd /.test(line))).toHaveLength(1)
    expect(lines).toContain('OnCalendar=*:0/10')
    lab.commit(lab.settings({ mainRun: 'off' }))
    const stopped = lab.run(['schedule'])
    expect(stopped.code).toBe(0)
    expect(stopped.out).toMatch(/^nightly: main run: off/)
    expect(stopped.out).not.toMatch(/\* \* \*|OnCalendar/)
  })

  it('a red run after two merged fixture epics names both; a red run with no green report says so', () => {
    const lab = new Lab()
    lab.commit(lab.settings({}, { verifyPr: 'exit 1' }))
    expect(lab.run().code).toBe(1)
    expect(lab.lastReport()).toContain('## Merged since the last green run\n\n- no green run on record')
    lab.commit(lab.settings(), { files: { 'a.txt': 'green\n' } })
    expect(lab.run(['run'], { clock: ['2026-12-04T23:40:00'] }).code).toBe(0)
    const merged = []
    for (const folder of ['5-alpha', '6-beta']) {
      git(lab.repo, 'checkout', '-q', '-b', `feature/epic-${folder}`)
      mkdirSync(join(lab.repo, 'docs', 'epics', folder), { recursive: true })
      writeFileSync(join(lab.repo, 'docs', 'epics', folder, 'README.md'), `# ${folder}\n`)
      git(lab.repo, 'add', '-A')
      git(lab.repo, 'commit', '-q', '-m', `epic ${folder}`)
      git(lab.repo, 'checkout', '-q', 'main')
      git(lab.repo, 'merge', '-q', '--no-ff', '-m', `Merge branch 'feature/epic-${folder}'`, `feature/epic-${folder}`)
      merged.push(git(lab.repo, 'rev-parse', 'HEAD'))
    }
    lab.commit(lab.settings({}, { verifyPr: 'exit 1' }))
    expect(lab.run(['run'], { clock: ['2026-12-04T23:50:00'] }).code).toBe(1)
    const report = lab.lastReport()
    expect(report).toMatch(/- result: failed/)
    expect(report).toContain(`## Merged since the last green run\n\n- ${merged[0].slice(0, 12)} 5-alpha\n- ${merged[1].slice(0, 12)} 6-beta\n`)
  })
})
