/**
 * process-kit-rerun.test.mjs — story 100.10: a re-run after a red full run, `kit/core/.saen/rerun.mjs`.
 *
 * Each test makes its own git repo in a temporary folder, with an empty temporary home folder. The repo's three
 * commands are fake: failureList and checksForChange print a file the test wrote, and add a line to `ran.log` with
 * the value they were given; runChecks is a small node script that copies the list it was given, with the modes of
 * the file and its folder and the SAEN_* variables it saw, to `got.json`, and exits with the code a test asks for.
 * The script runs with node, as a person runs it.
 *
 * KIT_RERUN_SCRIPT can name another copy of the script (to show these tests failing on a broken one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const KIT_SAEN = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = process.env.KIT_RERUN_SCRIPT ?? join(KIT_SAEN, 'rerun.mjs')
const LOCAL_GATE = join(KIT_SAEN, 'local-gate.mjs')

// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-rerun-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

const HOME = temp('kit-rerun-home-')
const PATH = process.env.PATH ?? ''
const STATE = temp('kit-rerun-state-') // story 110.2: a re-run may write a re-run record there
const ENV = { PATH, HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir(), LC_ALL: 'C', SAEN_STATE_DIR: STATE }
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']

function git(dir, ...args) {
  const r = spawnSync('git', [...IDENTITY, '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...ENV, GIT_CONFIG_NOSYSTEM: '1' },
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

/** What runChecks writes: the list it was given, the modes, and the SAEN_* variables it saw. */
const RECORDER = `
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
const file = process.env.SAEN_FILES
const got = {
  list: readFileSync(file, 'utf8'),
  fileMode: (statSync(file).mode & 0o777).toString(8),
  folderMode: (statSync(dirname(file)).mode & 0o777).toString(8),
  file,
  runDir: process.env.SAEN_RUN_DIR ?? null,
  base: process.env.SAEN_BASE ?? null,
}
writeFileSync(process.argv[2], JSON.stringify(got))
process.exit(Number(process.argv[3]))
`

/**
 * One repo with its settings committed on `main`, a red run's folder `run/`, and fake commands. `failures` is what
 * failureList prints, `touched` what checksForChange prints; `runCode` is runChecks' exit code.
 */
class Lab {
  constructor({ failures = 'a\tFAIL one\nb\tFAIL two\n', touched = 'b\nc\n', runCode = 0, commands = {}, failCode = 0 } = {}) {
    this.dir = temp()
    this.repo = join(this.dir, 'repo')
    this.runDir = join(this.dir, 'run')
    this.log = join(this.dir, 'ran.log')
    this.got = join(this.dir, 'got.json')
    mkdirSync(join(this.repo, '.saen'), { recursive: true })
    mkdirSync(this.runDir)
    git(this.repo, 'init', '-q', '-b', 'main')
    writeFileSync(join(this.dir, 'recorder.mjs'), RECORDER)
    this.setFailures(failures)
    this.setTouched(touched)
    this.commands = {
      failureList: `printf 'failureList %s\\n' "$SAEN_RUN_DIR" >> '${this.log}'; cat '${this.dir}/failures.txt'; exit ${failCode}`,
      checksForChange: `printf 'checksForChange %s\\n' "$SAEN_BASE" >> '${this.log}'; cat '${this.dir}/touched.txt'`,
      runChecks: `printf 'runChecks\\n' >> '${this.log}'; node '${this.dir}/recorder.mjs' '${this.got}' ${runCode}`,
      verifyCommit: 'true',
      verifyPr: 'true',
      ...commands,
    }
    this.writeSettings()
    writeFileSync(join(this.repo, 'file.txt'), 'one\n')
    git(this.repo, 'add', '-A')
    git(this.repo, 'commit', '-q', '-m', 'red run')
    this.base = git(this.repo, 'rev-parse', 'HEAD')
  }

  writeSettings(extra = {}) {
    const commands = Object.fromEntries(Object.entries(this.commands).filter(([, v]) => v !== undefined))
    const value = { schemaVersion: 1, commands, ...extra }
    writeFileSync(join(this.repo, '.saen', 'process.json'), `${JSON.stringify(value, null, 2)}\n`)
  }

  setFailures(text) {
    writeFileSync(join(this.dir, 'failures.txt'), text)
  }

  setTouched(text) {
    writeFileSync(join(this.dir, 'touched.txt'), text)
  }

  run(args, { env = {}, cwd = this.repo } = {}) {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', env: { ...ENV, ...env }, timeout: 60_000 })
    expect(r.error, 'the script ended on its own').toBeUndefined()
    expect(r.stderr, 'the script loads').not.toMatch(/Cannot find module|ERR_MODULE_NOT_FOUND|SyntaxError: |at file:\/\//)
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, all: r.stdout + r.stderr }
  }

  rerun(extra = [], options) {
    return this.run(['--run', this.runDir, '--since', this.base, ...extra], options)
  }

  ran() {
    return existsSync(this.log) ? readFileSync(this.log, 'utf8').split('\n').filter(Boolean) : []
  }

  received() {
    return existsSync(this.got) ? JSON.parse(readFileSync(this.got, 'utf8')) : null
  }
}

// ── DW-1: the union, and the run's exit code ─────────────────────────────────

describe('the failed checks plus the touched ones are re-run (DW-1)', () => {
  it('failed a, b plus touched b, c: runChecks gets exactly a, b, c, sorted, once each, and the run passes (exit 0)', () => {
    const lab = new Lab({ failures: 'b\tFAIL two\na\tFAIL one\nb\tFAIL three\n', touched: 'c\nb\n' })
    const r = lab.rerun()
    expect(r.status, r.all).toBe(0)
    const got = lab.received()
    expect(got.list).toBe('a\nb\nc\n')
    expect(got.fileMode).toBe('600')
    expect(got.folderMode).toBe('700')
    // the values reach each command as its own variable only
    expect(got.runDir).toBeNull()
    expect(got.base).toBeNull()
    expect(lab.ran()).toEqual([`failureList ${lab.runDir}`, `checksForChange ${lab.base}`, 'runChecks'])
    // it says how many came from each source, and the folder is gone afterwards
    expect(r.stdout).toMatch(/2 failed in the run/)
    expect(r.stdout).toMatch(/2 touched by the fix/)
    expect(r.stdout).toMatch(/3 checks in all/)
    expect(existsSync(dirname(got.file))).toBe(false)
  })

  it('a run that fails (exit 1) gives exit 1', () => {
    const lab = new Lab({ runCode: 1 })
    const r = lab.rerun()
    expect(r.status, r.all).toBe(1)
    expect(lab.received().list).toBe('a\nb\nc\n')
  })

  it('any other exit code of runChecks counts as a failure: exit 1, and the code is printed', () => {
    const lab = new Lab({ runCode: 7 })
    const r = lab.rerun()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toMatch(/exit 7/)
  })

  it('a runChecks ended by a signal counts as a failure: exit 1, and the signal is printed', () => {
    const lab = new Lab({ commands: { runChecks: 'kill -TERM $$' } }) // the shell that runs it ends by SIGTERM
    const r = lab.rerun()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toMatch(/commands\.runChecks failed \(signal SIGTERM\); counted as a failure/)
  })

  it('a relative run folder reaches failureList as a full path', () => {
    const lab = new Lab()
    const r = lab.run(['--since', lab.base, '--run', '../run'])
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()[0]).toBe(`failureList ${lab.runDir}`)
  })

  it('a branch name for --since reaches checksForChange as its full commit id', () => {
    const lab = new Lab()
    git(lab.repo, 'branch', 'red')
    const r = lab.run(['--run', lab.runDir, '--since', 'red'])
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()[1]).toBe(`checksForChange ${lab.base}`)
  })

  it('reads the commands from the settings on disk, not from HEAD', () => {
    const lab = new Lab()
    lab.commands.runChecks = `printf 'runChecks from disk\\n' >> '${lab.log}'`
    lab.writeSettings()
    const r = lab.rerun()
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toContain('runChecks from disk')
  })

  it('a huge list (10,000 names) goes to the file, not the command line', () => {
    const lab = new Lab()
    const names = Array.from({ length: 10_000 }, (_, i) => `tests/check-${String(i).padStart(5, '0')}.mjs`)
    lab.setFailures(names.map((n) => `${n}\tFAIL x\n`).join(''))
    lab.setTouched('')
    const r = lab.rerun()
    expect(r.status, r.all).toBe(0)
    expect(lab.received().list).toBe(`${names.join('\n')}\n`)
  })
})

// ── DW-2: FULL ───────────────────────────────────────────────────────────────

describe('a fix that touches a shared file needs the full chain (DW-2)', () => {
  it('checksForChange printing FULL: nothing runs, exit 3, and it says to run the full chain', () => {
    const lab = new Lab({ touched: 'FULL\n' })
    const r = lab.rerun()
    expect(r.status, r.all).toBe(3)
    expect(r.all).toMatch(/full chain/)
    expect(lab.ran()).not.toContain('runChecks')
    expect(lab.received()).toBeNull()
  })

  it('FULL among other lines is FULL too', () => {
    const lab = new Lab({ touched: 'b\nFULL\nc\n' })
    const r = lab.rerun()
    expect(r.status, r.all).toBe(3)
    expect(lab.received()).toBeNull()
  })

  for (const [what, line] of [
    ['FULL with a space after it', 'FULL '],
    ['FULL with a space before it', ' FULL'],
    ['full', 'full'],
    ['Full', 'Full'],
    ['FULL after a BOM', '\uFEFFFULL'],
  ]) {
    it(`${what} is FULL too, never a check's name: nothing runs, exit 3`, () => {
      const lab = new Lab({ touched: `${line}\nc\n` }) // first, so the BOM starts the output
      const r = lab.rerun()
      expect(r.status, r.all).toBe(3)
      expect(r.all).toMatch(/full chain/)
      expect(lab.ran()).not.toContain('runChecks')
      expect(lab.received()).toBeNull()
    })
  }
})

// ── DW-3: refusals ───────────────────────────────────────────────────────────

describe('what is refused, before anything runs (DW-3)', () => {
  for (const key of ['failureList', 'checksForChange', 'runChecks']) {
    it(`a missing commands.${key} is refused, named, and nothing runs`, () => {
      const lab = new Lab()
      lab.commands[key] = undefined
      lab.writeSettings()
      const r = lab.rerun()
      expect(r.status, r.all).toBe(1)
      expect(r.stderr).toMatch(new RegExp(`commands\\.${key} is missing`))
      expect(lab.ran()).toEqual([])
    })

    it(`a blank commands.${key} is refused like a missing one`, () => {
      const lab = new Lab({ commands: { [key]: '  ' } })
      const r = lab.rerun()
      expect(r.status, r.all).toBe(1)
      expect(r.stderr).toMatch(new RegExp(`commands\\.${key} is missing`))
      expect(lab.ran()).toEqual([])
    })
  }

  it('a failureList that exits non-zero (an incomplete run) is refused, and no check runs', () => {
    const lab = new Lab({ failCode: 2 })
    const r = lab.rerun()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toMatch(/commands\.failureList failed \(exit 2\)/)
    expect(lab.ran()).toEqual([`failureList ${lab.runDir}`])
    expect(lab.received()).toBeNull()
  })

  it('an empty failure list is refused unless --allow-empty is given', () => {
    const lab = new Lab({ failures: '' })
    const refused = lab.rerun()
    expect(refused.status, refused.all).toBe(1)
    expect(refused.stderr).toMatch(/--allow-empty/)
    expect(lab.ran()).not.toContain('runChecks')

    const allowed = lab.rerun(['--allow-empty'])
    expect(allowed.status, allowed.all).toBe(0)
    expect(lab.received().list).toBe('b\nc\n')
  })

  it('an empty failure list with --allow-empty and nothing touched runs nothing', () => {
    const lab = new Lab({ failures: '', touched: '' })
    const r = lab.rerun(['--allow-empty'])
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).toMatch(/nothing to re-run/)
    expect(lab.ran()).not.toContain('runChecks')
  })

  for (const [what, since] of [
    ['a short name that is no commit', 'ab'],
    ['an unknown commit', 'f'.repeat(40)],
    ['a command substitution without a space', '$(id)'],
  ]) {
    it(`--since as ${what} is refused, and nothing runs`, () => {
      const lab = new Lab()
      const r = lab.run(['--run', lab.runDir, '--since', since])
      expect(r.status, r.all).toBe(1)
      expect(r.stderr).toMatch(/--since does not name a commit/)
      expect(lab.ran()).toEqual([])
    })
  }

  for (const [what, since] of [
    ['a command substitution with a space', '$(touch x)'],
    ['a value that starts with -', '--all'],
    ['empty', ''],
  ]) {
    it(`--since as ${what} is bad arguments (exit 2), and nothing runs`, () => {
      const lab = new Lab()
      const r = lab.run(['--run', lab.runDir, '--since', since])
      expect(r.status, r.all).toBe(2)
      expect(lab.ran()).toEqual([])
      expect(existsSync(join(lab.repo, 'x'))).toBe(false)
    })
  }

  it('a missing run folder is refused, and nothing runs', () => {
    const lab = new Lab()
    const r = lab.run(['--run', join(lab.dir, 'nowhere'), '--since', lab.base])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toMatch(/the run folder does not exist/)
    expect(lab.ran()).toEqual([])
  })

  it('a run folder that is a symbolic link is refused, and nothing runs', () => {
    const lab = new Lab()
    symlinkSync(lab.runDir, join(lab.dir, 'linked'))
    const r = lab.run(['--run', join(lab.dir, 'linked'), '--since', lab.base])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toMatch(/symbolic link/)
    expect(lab.ran()).toEqual([])
  })

  it('a run folder that is a file is refused, and nothing runs', () => {
    const lab = new Lab()
    writeFileSync(join(lab.dir, 'file'), '')
    const r = lab.run(['--run', join(lab.dir, 'file'), '--since', lab.base])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toMatch(/not a folder/)
    expect(lab.ran()).toEqual([])
  })

  for (const [what, args] of [
    ['no arguments', []],
    ['no --since', ['--run', '.']],
    ['no --run', ['--since', 'HEAD']],
    ['an unknown option', ['--run', '.', '--since', 'HEAD', '--fast']],
    ['an option given twice', ['--run', '.', '--run', '.', '--since', 'HEAD']],
    ['an option without its value', ['--since', 'HEAD', '--run']],
  ]) {
    it(`${what} is bad arguments (exit 2)`, () => {
      const lab = new Lab()
      const r = lab.run(args)
      expect(r.status, r.all).toBe(2)
      expect(r.stderr).toMatch(/usage: node \.saen\/rerun\.mjs/)
      expect(lab.ran()).toEqual([])
    })
  }

  it('settings in error are refused, and nothing runs', () => {
    const lab = new Lab()
    lab.writeSettings({ optIn: { localGate: 'yes' } })
    const r = lab.rerun()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toMatch(/settings are in error/)
    expect(lab.ran()).toEqual([])
  })

  it('a command with a placeholder nothing fills is refused, and nothing runs', () => {
    const lab = new Lab({ commands: { runChecks: 'echo {story}' } })
    const r = lab.rerun()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toMatch(/commands\.runChecks needs \{story\}/)
    expect(lab.ran()).toEqual([])
  })

  it('a failureList that prints more than 16 MiB is refused, and no check runs', () => {
    const lab = new Lab({ commands: { failureList: `yes "$(printf 'a\\tb')" | head -c 17000000` } })
    const r = lab.rerun()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toMatch(/more than 16 MiB/)
    expect(lab.ran()).not.toContain('runChecks')
  })
})

// ── DW-4: values never reach a shell ─────────────────────────────────────────

describe('values reach the commands only as SAEN_RUN_DIR, SAEN_BASE and SAEN_FILES (DW-4)', () => {
  const SHELL = ['$(touch x)', '`touch x`', "'; touch x; '", '"; touch x; "', 'a;touch x', 'a && touch x', '$(touch${IFS}x)']

  it('check names and failure lines with shell text are written to the file as they are, and never run', () => {
    const lab = new Lab({
      failures: SHELL.map((name) => `${name}\tFAIL ${name} "quoted" 'single' $(touch x)\n`).join(''),
      touched: `${SHELL.join('\n')}\n`,
    })
    const r = lab.rerun()
    expect(r.status, r.all).toBe(0)
    const sorted = [...SHELL].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    expect(lab.received().list).toBe(`${sorted.join('\n')}\n`)
    for (const dir of [lab.repo, lab.dir, lab.runDir]) expect(existsSync(join(dir, 'x')), dir).toBe(false)
    // no value is echoed back raw either: only counts are printed
    expect(r.all).not.toContain('touch x')
  })

  it('a run folder whose name holds shell text reaches failureList as SAEN_RUN_DIR, and never runs', () => {
    const lab = new Lab()
    const odd = join(lab.dir, `run $(touch x) '"\`touch x\``)
    mkdirSync(odd)
    const r = lab.run(['--run', odd, '--since', lab.base])
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()[0]).toBe(`failureList ${odd}`)
    for (const dir of [lab.repo, lab.dir]) expect(existsSync(join(dir, 'x')), dir).toBe(false)
  })

  it('a SAEN_* variable from the caller does not reach the commands', () => {
    const lab = new Lab()
    const r = lab.rerun([], { env: { SAEN_RUN_DIR: '/elsewhere', SAEN_BASE: 'other', SAEN_FILES: '/elsewhere/list' } })
    expect(r.status, r.all).toBe(0)
    const got = lab.received()
    expect(got.runDir).toBeNull()
    expect(got.base).toBeNull()
    expect(got.file).not.toBe('/elsewhere/list')
    expect(lab.ran()).toEqual([`failureList ${lab.runDir}`, `checksForChange ${lab.base}`, 'runChecks'])
  })

  for (const [what, failures] of [
    ['a line with no tab', 'a\tFAIL one\nb FAIL two\n'],
    ['a line with an empty name', 'a\tFAIL one\n\tFAIL two\n'],
    ['a blank name', '   \tFAIL two\n'],
    ['an empty line', 'a\tFAIL one\n\nb\tFAIL two\n'],
    ['a name with a carriage return', 'a\r\tFAIL one\n'],
    ['a name with another control character', 'a\u0007b\tFAIL one\n'],
    ['a name of more than 1024 characters', `${'n'.repeat(1025)}\tFAIL one\n`],
    ['text that is not UTF-8', null],
  ]) {
    it(`a failureList with ${what} is refused whole, and no check runs`, () => {
      const lab = new Lab()
      if (failures === null) writeFileSync(join(lab.dir, 'failures.txt'), Buffer.from([0x61, 0xff, 0x09, 0x62, 0x0a]))
      else lab.setFailures(failures)
      const r = lab.rerun()
      expect(r.status, r.all).toBe(1)
      expect(r.stderr).toMatch(/commands\.failureList/)
      expect(lab.ran()).not.toContain('runChecks')
    })
  }

  it('a name of exactly 1024 characters is accepted', () => {
    const name = 'n'.repeat(1024)
    const lab = new Lab({ failures: `${name}\tFAIL one\n`, touched: '' })
    const r = lab.rerun()
    expect(r.status, r.all).toBe(0)
    expect(lab.received().list).toBe(`${name}\n`)
  })

  it('a last line without a line break is read', () => {
    const lab = new Lab({ failures: 'a\tFAIL one\nb\tFAIL two', touched: 'c' })
    const r = lab.rerun()
    expect(r.status, r.all).toBe(0)
    expect(lab.received().list).toBe('a\nb\nc\n')
  })

  for (const [what, touched] of [
    ['an empty line', 'b\n\nc\n'],
    ['a name with a tab', 'b\tc\n'],
    ['a name with a carriage return', 'b\r\n'],
  ]) {
    it(`a checksForChange with ${what} is refused whole, and no check runs`, () => {
      const lab = new Lab({ touched })
      const r = lab.rerun()
      expect(r.status, r.all).toBe(1)
      expect(r.stderr).toMatch(/commands\.checksForChange/)
      expect(lab.ran()).not.toContain('runChecks')
    })
  }

  it('a checksForChange that exits non-zero is refused, and no check runs', () => {
    const lab = new Lab()
    lab.commands.checksForChange = 'echo b; exit 4'
    lab.writeSettings()
    const r = lab.rerun()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toMatch(/commands\.checksForChange failed \(exit 4\)/)
    expect(lab.received()).toBeNull()
  })
})

// ── DW-5: never a pass record ────────────────────────────────────────────────

describe('a re-run is never a pass record (DW-5)', () => {
  it('a passing re-run on a clean work tree writes no pass record: the gate still says not passed', () => {
    const lab = new Lab()
    lab.writeSettings({ optIn: { localGate: true } })
    git(lab.repo, 'add', '-A')
    git(lab.repo, 'commit', '-q', '-m', 'gate on')
    const head = git(lab.repo, 'rev-parse', 'HEAD')
    const r = lab.run(['--run', lab.runDir, '--since', lab.base])
    expect(r.status, r.all).toBe(0)
    expect(lab.received().list).toBe('a\nb\nc\n')
    const common = realpathSync(join(lab.repo, git(lab.repo, 'rev-parse', '--git-common-dir')))
    expect(existsSync(join(common, 'saen-local-gate'))).toBe(false)
    const status = spawnSync(process.execPath, [LOCAL_GATE, 'status'], { cwd: lab.repo, encoding: 'utf8', env: ENV })
    expect(status.status, status.stdout + status.stderr).toBe(1)
    expect(status.stdout).toBe(`not passed: ${head}: no pass record\n`)
  })
})
