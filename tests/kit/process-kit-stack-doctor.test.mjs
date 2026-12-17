/**
 * process-kit-stack-doctor.test.mjs: the stack doctor hook, `kit/core/.saen/stack-doctor.mjs` (story 106.11).
 *
 * The script runs the repo's own `commands.stackDoctor` for one stack. Two kinds of case:
 *   - a fake system (no process, no git): the calls it records, a fake child and fake timers, so the 300 s limit and the
 *     10 s kill are shown without waiting;
 *   - a real run: a temporary git repo with `.saen/process.json` committed, and a stand-in hook (plain bash text, never a
 *     container) started by the real script, or by `main` with the real SYSTEM and timers that run 100 times faster.
 *
 * KIT_STACK_DOCTOR_SCRIPT can name another copy of the script (to show these tests failing on a missing one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_STACK_DOCTOR_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'stack-doctor.mjs')
const NOTHING = 'stack-doctor: nothing to check (commands.stackDoctor not set)'
const USAGE = 'usage: node .saen/stack-doctor.mjs [--stack <n>]'
const FAILED = (code) => `stack-doctor: commands.stackDoctor failed (exit ${code})`

let loaded
const load = () => (loaded ??= import(pathToFileURL(SCRIPT).href))

// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const temp = (prefix = 'kit-stack-doctor-') => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}
const HOME = temp('kit-stack-doctor-home-')
const ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir(), LC_ALL: 'C' }
const git = (dir, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_NOSYSTEM: '1' } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}
/** A repo whose HEAD settings hold `commands` (null: a process.json with no stackDoctor); `raw` is process.json's text instead. */
function lab(hook, raw) {
  const repo = join(temp(), 'repo')
  mkdirSync(join(repo, '.saen'), { recursive: true })
  mkdirSync(join(repo, 'sub', 'deeper'), { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  writeFileSync(join(repo, '.saen', 'process.json'), raw ?? JSON.stringify({ schemaVersion: 1, commands: hook === null ? {} : { stackDoctor: hook } }))
  writeFileSync(join(repo, 'sub', 'deeper', 'keep'), 'x\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  return repo
}
/** Runs the real script as a command, from `cwd`. */
const cli = (cwd, args, options = {}) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', env: ENV, timeout: 60_000, ...options })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, lines: r.stdout.split('\n').filter((l) => l !== '') }
}
const alive = (pid) => {
  try { process.kill(pid, 0) } catch { return false }
  return !/^Z/.test(spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()) // a zombie is gone
}
const until = async (test, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end && !test(); ) await new Promise((r) => setTimeout(r, 20))
  return test()
}

/** A fake system: every call it gets is recorded; `hook` is what the HEAD settings hold. */
function fake({ hook = 'doctor', platform = 'linux', env = { PATH: '/usr/bin', SAEN_STACK_ID: '9' }, ...rest } = {}) {
  const s = { out: '', err: '', spawns: [], kills: [], timers: [], reads: 0, onSignal: null, child: null, spawned: null }
  s.spawnedP = new Promise((r) => (s.spawned = r))
  s.system = {
    platform,
    cwd: () => '/work/repo/sub',
    env: () => env,
    out: (t) => { s.out += t },
    err: (t) => { s.err += t },
    repo: () => ({ ok: true, error: null, top: '/work/repo' }),
    settings: () => (s.reads++, { ok: true, errors: [], settings: { commands: { stackDoctor: hook } } }),
    spawn: (program, args, options) => {
      s.spawns.push({ program, args, options })
      s.child = Object.assign(new EventEmitter(), { pid: 4242, stdout: new EventEmitter(), stderr: new EventEmitter() })
      s.spawned(s.child)
      return s.child
    },
    kill: (pid, signal) => { s.kills.push([pid, signal]); if (s.groupGone && signal === 0) throw Object.assign(new Error('gone'), { code: 'ESRCH' }) },
    timer: (fn, ms) => { const t = { fn, ms, off: false }; s.timers.push(t); return () => { t.off = true } },
    onSignals: (handler) => { s.onSignal = handler; return () => { s.onSignal = null } },
    ...rest,
  }
  s.fire = (ms) => s.timers.find((t) => t.ms === ms && !t.off)?.fn()
  s.exit = (code, signal = null) => { s.child.emit('exit', code, signal); s.child.emit('close', code, signal) }
  return s
}
/** Runs main on a fake system until the child is up; `act` then drives it, and the exit code is returned. */
async function drive(args, options, act) {
  const { main } = await load()
  const s = fake(options)
  const done = main(args, s.system)
  if (act) { await s.spawnedP; await act(s) }
  s.code = await done
  return s
}
/** The real SYSTEM, with the repo's folder, captured output and timers that run 100 times faster. */
async function real(repo, args, extra = {}) {
  const { main, SYSTEM } = await load()
  const s = { out: '', err: '' }
  const system = { ...SYSTEM, cwd: () => repo, out: (t) => { s.out += t }, err: (t) => { s.err += t }, timer: (fn, ms) => { const t = setTimeout(fn, ms / 100); return () => clearTimeout(t) }, ...extra }
  s.code = await main(args, system)
  return s
}

// ── DW-1: the script's shape and its arguments ──────────────────────────────

describe('DW-1: conventions and arguments', () => {
  it('exports main and a frozen SYSTEM, and importing it runs nothing', async () => {
    const m = await load()
    expect(typeof m.main).toBe('function')
    expect(Object.isFrozen(m.SYSTEM)).toBe(true)
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)}); console.log('imported')`], { cwd: lab('exit 9'), encoding: 'utf8', env: ENV })
    expect([r.status, r.stdout, r.stderr]).toEqual([0, 'imported\n', ''])
  })

  it.each([
    [['--stack']], [['--stack', '']], [['--stack', '1234']], [['--stack', 'abc']], [['--stack', '1;rm -rf ~']], [['--stack', '-1']],
    [['--stack', '1.5']], [['--stack', ' 1']], [['--stack', '1\n']], [['--stack', '1 2']], [['--stack', '$(id)']], [['--stack', '１']],
    [['--stack', '٣']], [['--stack=1']], [['--stack', '1', '--stack', '2']], [['--stack', '1', 'extra']], [['extra']], [['--ports', '80']],
    [['--ports']], [['--stack', '1', '--ports', '80']], [['--help']], [['-s', '1']],
  ])('exit 2 with the usage line, nothing started, settings not read: %j', async (args) => {
    const s = await drive(args)
    expect(s.code).toBe(2)
    expect(s.err).toContain(USAGE)
    expect(s.out).toBe('')
    expect([s.spawns.length, s.reads]).toEqual([0, 0])
  })

  it.each([[[]], [['--stack', '1']], [['--stack', '12']], [['--stack', '999']], [['--stack', '0']]])('%j is accepted: exit 0 after the hook ends', async (args) => {
    const s = await drive(args, {}, (x) => x.exit(0))
    expect(s.code).toBe(0)
  })

  it.each(['win32', 'freebsd', 'aix'])('on %s: exit 3 and nothing started', async (platform) => {
    const s = await drive(['--stack', '1'], { platform })
    expect([s.code, s.spawns.length, s.reads]).toEqual([3, 0, 0])
    expect(s.err).toContain('this runs on Linux and macOS only')
  })

  it('on macOS it goes on', async () => {
    expect((await drive([], { platform: 'darwin' }, (x) => x.exit(0))).code).toBe(0)
  })

  it('real command line: --ports 80 and --stack 1000 exit 2 with the usage line, from a real repo', () => {
    const repo = lab('echo ran > "$PWD/ran"')
    for (const args of [['--ports', '80'], ['--stack', '1000'], ['--stack', '1;touch ran2']]) {
      const r = cli(repo, args)
      expect([r.status, r.stdout]).toEqual([2, ''])
      expect(r.stderr).toContain(USAGE)
    }
    expect(() => statSync(join(repo, 'ran'))).toThrow()
    expect(() => statSync(join(repo, 'ran2'))).toThrow()
  })

  it('the settings at HEAD in error: exit 3 naming each error, nothing run (fake)', async () => {
    const s = await drive(['--stack', '1'], { settings: () => ({ ok: false, errors: ['commands.stackDoctor: must be text', 'optIn.x: unknown\u001b[2J'], settings: {} }) })
    expect([s.code, s.spawns.length]).toEqual([3, 0])
    expect(s.err).toContain('commands.stackDoctor: must be text')
    expect(s.err).toContain('optIn.x: unknown\\x1b[2J')
    expect(s.err).not.toContain('\u001b')
  })

  it('the settings at HEAD in error (real git repo): exit 3, the hook never runs; a change on disk is not read', () => {
    const bad = lab(null, '{"schemaVersion": 1, "commands": {"stackDoctor": 5}}')
    const r = cli(bad, [])
    expect([r.status, r.stdout]).toEqual([3, ''])
    expect(r.stderr).toMatch(/stackDoctor/)
    const repo = lab('echo head > "$PWD/ran"')
    writeFileSync(join(repo, '.saen', 'process.json'), '{ not json')
    expect(cli(repo, []).status).toBe(0) // HEAD's copy holds the hook
    expect(readFileSync(join(repo, 'ran'), 'utf8')).toBe('head\n')
  })

  it('a folder that is no repo: exit 3, nothing run', async () => {
    const s = await drive([], { repo: () => ({ ok: false, error: 'no repo here', top: null }) })
    expect([s.code, s.spawns.length]).toEqual([3, 0])
    expect(s.err).toContain('no repo here')
  })
})

// ── DW-2: no hook ────────────────────────────────────────────────────────────

describe('DW-2: commands.stackDoctor not set', () => {
  it.each([[null], ['']])('exit 0 and one line, no process started (fake, hook %j)', async (hook) => {
    for (const args of [[], ['--stack', '3']]) {
      const s = await drive(args, { hook })
      expect([s.code, s.out, s.err, s.spawns.length, s.kills.length]).toEqual([0, `${NOTHING}\n`, '', 0, 0])
    }
  })

  it('real run in a repo with no hook: the same one line', () => {
    const r = cli(lab(null), ['--stack', '2'])
    expect([r.status, r.stdout, r.stderr]).toEqual([0, `${NOTHING}\n`, ''])
  })
})

// ── DW-3: the hook ───────────────────────────────────────────────────────────

describe('DW-3: running the hook', () => {
  it('runs once with /bin/bash -c in the top folder, {stack} replaced everywhere, SAEN_STACK_ID set', async () => {
    const s = await drive(['--stack', '7'], { hook: 'a {stack} b-{stack}; echo "$SAEN_STACK_ID" {stack}' }, (x) => x.exit(0))
    expect(s.code).toBe(0)
    expect(s.spawns).toHaveLength(1)
    const { program, args, options } = s.spawns[0]
    expect([program, args]).toEqual(['/bin/bash', ['-c', 'a 7 b-7; echo "$SAEN_STACK_ID" 7']])
    expect([options.cwd, options.shell, options.detached]).toEqual(['/work/repo', false, true])
    expect(options.env.SAEN_STACK_ID).toBe('7')
    expect(options.env.PATH).toBe('/usr/bin')
    expect(s.out).toContain('stack-doctor: ok')
  })

  it('real run from a subfolder: its folder is the top, its text and SAEN_STACK_ID are the stack\'s', () => {
    const repo = lab('{ pwd -P; echo "id=$SAEN_STACK_ID n={stack}"; } > "$PWD/seen"')
    const r = cli(join(repo, 'sub', 'deeper'), ['--stack', '42'])
    expect(r.status).toBe(0)
    expect(readFileSync(join(repo, 'seen'), 'utf8')).toBe(`${repo}\nid=42 n=42\n`)
  })

  it('without --stack the hook gets no SAEN_STACK_ID, not even an inherited one', async () => {
    const s = await drive([], { hook: 'doctor' }, (x) => x.exit(0))
    expect(s.spawns[0].options.env).not.toHaveProperty('SAEN_STACK_ID')
  })

  it('a hook text holding {stack} with no --stack: exit 2, nothing started', async () => {
    const s = await drive([], { hook: 'doctor {stack}' })
    expect([s.code, s.spawns.length, s.out]).toEqual([2, 0, ''])
    expect(s.err).toContain('stack-doctor: commands.stackDoctor uses {stack}; give --stack <n>')
  })

  it('a non-zero exit: exit 1, the failed line, then the last 20 output lines', () => {
    const repo = lab('echo first; for i in $(seq 1 30); do echo "line $i"; done; echo last; exit 3')
    const r = cli(repo, [])
    expect(r.status).toBe(1)
    expect(r.lines[0]).toBe(FAILED(3))
    const shown = r.lines.slice(1).map((l) => l.trim())
    expect(shown).toHaveLength(20)
    expect(shown[0]).toBe('line 12')
    expect(shown.slice(-2)).toEqual(['line 30', 'last'])
  })

  it('what the hook writes to stderr is in the lines too', () => {
    expect(cli(lab('echo "to stderr" >&2; exit 1'), []).lines.map((l) => l.trim())).toEqual([FAILED(1), 'to stderr'])
  })

  it('fewer than 20 lines: all of them; no output: only the failed line', () => {
    expect(cli(lab('echo one; echo two; exit 1'), []).lines.map((l) => l.trim())).toEqual([FAILED(1), 'one', 'two'])
    expect(cli(lab('exit 5'), []).lines).toEqual([FAILED(5)])
  })

  it('a hook ended by a signal counts as 128 plus the signal; a hook that cannot start is exit 127', async () => {
    expect(cli(lab('kill -9 $$'), []).lines).toEqual([FAILED(137)])
    const s = await drive([], {}, (x) => x.child.emit('error', Object.assign(new Error('spawn'), { code: 'ENOENT' })))
    expect([s.code, s.out]).toEqual([1, `${FAILED(127)}\n`])
    const t = await drive([], { spawn: () => { throw new Error('no') } })
    expect([t.code, t.out]).toEqual([1, `${FAILED(127)}\n`])
  })

  it('a hook that prints control and direction characters: printed escaped', () => {
    const r = cli(lab('printf "ok\\033[31mred\\342\\200\\256rtl\\r\\001end\\n"; exit 2'), [])
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('ok\\x1b[31mred\\u202ertl')
    expect(r.stdout).toContain('\\x01end')
    expect(r.stdout).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f‪-‮]/)
  })

  it('a very long line is cut', () => {
    const r = cli(lab('head -c 100000 /dev/zero | tr "\\0" "x"; echo; exit 1'), [])
    expect(r.lines[0]).toBe(FAILED(1))
    expect(r.lines).toHaveLength(2)
    expect(r.lines[1].trim()).toMatch(/^x{900,1000}\.\.\.$/)
  })

  it('a signal to the script stops the hook\'s group and ends it with exit 1', async () => {
    const s = await drive([], {}, async (x) => {
      x.groupGone = true
      x.onSignal('SIGINT')
      expect(x.kills).toContainEqual([-4242, 'SIGTERM'])
      x.exit(null, 'SIGTERM')
    })
    expect(s.code).toBe(1)
    expect(s.out).toContain('interrupted by SIGINT')
  })
})

// ── DW-4: the time limit and the output cap ──────────────────────────────────

describe('DW-4: 300 s, then SIGKILL after 10 s; 1 MiB kept', () => {
  it('the group gets SIGTERM at 300 s and SIGKILL 10 s later; the line says timed out after 300 s (fake)', async () => {
    const s = await drive([], {}, async (x) => {
      expect(x.timers.map((t) => t.ms)).toContain(300_000)
      expect(x.kills).toEqual([])
      x.fire(300_000)
      expect(x.kills).toEqual([[-4242, 'SIGTERM']])
      expect(x.timers.map((t) => t.ms)).toContain(10_000)
      x.fire(10_000)
      expect(x.kills).toEqual([[-4242, 'SIGTERM'], [-4242, 'SIGKILL']])
      x.exit(null, 'SIGKILL')
    })
    expect(s.code).toBe(1)
    expect(s.out).toContain('timed out after 300 s')
  })

  it('a leader that ends on SIGTERM with the group gone: finished at once; with a straggler: SIGKILL first', async () => {
    const gone = await drive([], {}, async (x) => { x.groupGone = true; x.fire(300_000); x.exit(null, 'SIGTERM') })
    expect([gone.code, gone.kills.map((k) => k[1]).filter((k) => k === 'SIGKILL')]).toEqual([1, []])
    const left = await drive([], {}, async (x) => {
      x.fire(300_000)
      x.child.emit('exit', null, 'SIGTERM')
      await new Promise((r) => setImmediate(r))
      expect(x.kills.map((k) => k[1])).not.toContain('SIGKILL')
      x.fire(10_000)
      expect(x.kills.at(-1)).toEqual([-4242, 'SIGKILL'])
      x.child.emit('close')
    })
    expect(left.code).toBe(1)
  })

  it('a hook that ignores SIGTERM, with a child that does too: the group is killed and the script ends (real)', async () => {
    const repo = lab(`trap '' TERM; echo $$ > "$PWD/leader"; sleep 300 & echo $! > "$PWD/child"; wait`)
    const s = await real(repo, [])
    expect(s.code).toBe(1)
    expect(s.out).toContain('timed out after 300 s')
    const pids = ['leader', 'child'].map((f) => Number(readFileSync(join(repo, f), 'utf8')))
    expect(await until(() => pids.every((p) => !alive(p)))).toBe(true)
  })

  it('a leader that ends on SIGTERM and leaves a child that ignores it: the child is killed too (real)', async () => {
    const repo = lab(`trap 'exit 0' TERM; (trap '' TERM; echo $BASHPID > "$PWD/child"; exec sleep 300) & wait`)
    const s = await real(repo, [])
    expect(s.code).toBe(1)
    expect(await until(() => !alive(Number(readFileSync(join(repo, 'child'), 'utf8'))))).toBe(true)
  })

  it('the output kept is the last 1 MiB, and what is held stays near it while 50 MB go through', async () => {
    const { keepTail } = await load()
    const keep = keepTail(1024 * 1024)
    let high = 0
    const chunk = Buffer.alloc(65536)
    for (let i = 0; i < 800; i++) {
      chunk.fill(i % 251)
      keep.push(Buffer.from(chunk))
      high = Math.max(high, keep.held())
    }
    expect(high).toBeLessThanOrEqual(1024 * 1024 + 65536)
    const kept = keep.bytes()
    expect(kept.length).toBe(1024 * 1024)
    expect(kept[kept.length - 1]).toBe(799 % 251)
    expect(kept[0]).toBe(784 % 251)
    keep.push(Buffer.alloc(5 * 1024 * 1024, 7)) // one chunk over the limit
    expect(keep.bytes().length).toBe(1024 * 1024)
    expect(keep.held()).toBeLessThanOrEqual(1024 * 1024 + 65536)
  })

  it('main keeps the last 1 MiB of what a hook writes: the start of a long output is gone (fake child)', async () => {
    const s = await drive([], {}, (x) => {
      x.child.stdout.emit('data', Buffer.from(`first-marker${'a'.repeat(500_000)}\n`))
      x.child.stderr.emit('data', Buffer.from(`${'b'.repeat(500_000)}\n`))
      x.child.stdout.emit('data', Buffer.from(`${'c'.repeat(500_000)}\n`))
      x.exit(1)
    })
    const lines = s.out.split('\n').filter(Boolean)
    expect(lines[0]).toBe(FAILED(1))
    expect(lines).toHaveLength(4)
    expect(s.out).not.toContain('first-marker')
    expect(lines[1].trim()).toMatch(/^a{900,1000}\.\.\.$/) // what is left of the first line is its end
  })

  it('a hook that ends and leaves a background process holding its output open: not waited for beyond a second (real)', async () => {
    const repo = lab('sleep 25 & echo $! > "$PWD/bg"; echo hi; exit 5')
    try {
      const started = Date.now()
      const s = await real(repo, [])
      expect([s.code, s.out]).toEqual([1, `${FAILED(5)}\n  hi\n`])
      expect(Date.now() - started).toBeLessThan(15_000)
    } finally {
      try { process.kill(Number(readFileSync(join(repo, 'bg'), 'utf8'))) } catch { /* it is gone */ }
    }
  })

  it('a hook that prints 50 MB: the last 20 lines are printed, escaped (real)', () => {
    const repo = lab(`yes 'padding padding padding' | head -c 52428800; echo; for i in $(seq 1 25); do printf 'end %s\\033[0m\\n' $i; done; exit 4`)
    const r = cli(repo, [], { maxBuffer: 10 * 1024 * 1024 })
    expect(r.status).toBe(1)
    expect(r.lines[0]).toBe(FAILED(4))
    const shown = r.lines.slice(1).map((l) => l.trim())
    expect(shown).toHaveLength(20)
    expect([shown[0], shown[19]]).toEqual(['end 6\\x1b[0m', 'end 25\\x1b[0m'])
  }, 60_000)
})

// ── DW-5: no shell for arguments, no container tool ──────────────────────────

describe('DW-5: only an argument list, except the repo\'s own hook', () => {
  const source = () => readFileSync(SCRIPT, 'utf8')

  it('the file holds no container call', () => {
    expect(source()).not.toMatch(/docker|podman|\bcompose\b/i)
  })

  it('it starts nothing through a shell: no exec, no shell: true, one spawn', () => {
    const text = source()
    expect(text).not.toMatch(/\bexec(Sync|File|FileSync)?\s*\(/)
    expect(text).not.toMatch(/shell\s*:\s*true/)
    expect(text.match(/(?<![.\w])spawn\s*\(/g) ?? []).toHaveLength(1)
    expect(text).not.toMatch(/spawnSync/)
    expect(text.match(/from 'node:child_process'/g) ?? []).toHaveLength(1)
  })

  it('the only call it records is /bin/bash -c <the hook text>, whatever the arguments hold', async () => {
    const hook = 'check {stack}; check-{stack}'
    for (const n of ['1', '12', '123', '007']) {
      const s = await drive(['--stack', n], { hook }, (x) => x.exit(0))
      expect(s.spawns).toHaveLength(1)
      const { program, args, options } = s.spawns[0]
      expect([program, args.length, args[0], args[1]]).toEqual(['/bin/bash', 2, '-c', `check ${n}; check-${n}`])
      expect(options.shell).toBe(false)
    }
    for (const bad of ['1;rm -rf ~', '$(touch x)', '`id`', '1\n2', '1000', '1 && x']) {
      const s = await drive(['--stack', bad], { hook })
      expect([s.code, s.spawns.length, JSON.stringify(s.kills)]).toEqual([2, 0, '[]'])
    }
  })
})

// ── break-it: two doctors at once ────────────────────────────────────────────

describe('two doctors at once', () => {
  it('each runs its own hook and neither waits for the other', async () => {
    const repo = lab(`touch "$PWD/up-{stack}"; other=$((3 - {stack})); for i in $(seq 1 200); do [ -e "$PWD/up-$other" ] && exit 0; sleep 0.05; done; exit 9`)
    const [a, b] = await Promise.all([real(repo, ['--stack', '1']), real(repo, ['--stack', '2'])])
    expect([a.code, b.code]).toEqual([0, 0])
  })
})

// ── DW-6: size ───────────────────────────────────────────────────────────────

describe('DW-6: size', () => {
  it('at most 500 lines and 40,960 bytes', () => {
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40960)
    expect(dirname(SCRIPT)).toBeTruthy()
  })
})

describe('story 113.7 review M4: {stack} is the pool\'s own name of the stack, as in the stack commands', () => {
  it('a named pool stack: {stack} is t3 and SAEN_STACK_ID 3; a name that is not one stays the number', async () => {
    const asked = []
    const s = await drive(['--stack', '3'], { hook: 'check {stack}', stackName: (top, n) => (asked.push([top, n]), 't3') }, (x) => x.exit(0))
    expect([s.code, s.spawns[0].args, s.spawns[0].options.env.SAEN_STACK_ID, asked]).toEqual([0, ['-c', 'check t3'], '3', [['/work/repo', '3']]])
    const bad = await drive(['--stack', '3'], { hook: 'check {stack}', stackName: () => 't3; touch x' }, (x) => x.exit(0))
    expect(bad.spawns[0].args).toEqual(['-c', 'check 3'])
    const none = await drive(['--stack', '3'], { hook: 'check {stack}', stackName: () => null }, (x) => x.exit(0))
    expect(none.spawns[0].args).toEqual(['-c', 'check 3'])
  })
})
