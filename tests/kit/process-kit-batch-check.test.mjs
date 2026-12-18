/**
 * process-kit-batch-check.test.mjs — story 111.1: the one check after a batch (batch-check.mjs).
 *
 * Each test makes a git repo in a temporary folder on feature/epic-12-x with stand-in commands, and a state folder of
 * its own (SAEN_STATE_DIR). The real batch-check.mjs runs with node. Only the lease tests use the real broker; the
 * others run with SAEN_BROKER=off, so this computer's load cannot hold them.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync,
  writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const SCRIPT = join(CORE, 'batch-check.mjs')
const BROKER = join(CORE, 'broker.mjs')
const { main, SYSTEM, parseAnswer } = await import(SCRIPT)
const { readBatches, batchState } = await import(join(CORE, 'batch-records.mjs'))
const { capsAvailable } = await import(join(CORE, 'broker-caps.mjs'))
const { saveMap } = await import(join(CORE, 'change-map.mjs'))
const EPIC = '12-x'
const scratch = []
const children = []
afterAll(() => {
  for (const child of children) if (child.exitCode === null) child.kill('SIGKILL')
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
})
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']
const FULL = 'every other browser check is owed to the full run at the PR (' // story 112.3: never the full chain

async function until(what, test, ms = 30_000) {
  const end = Date.now() + ms
  for (;;) {
    const value = test()
    if (value) return value
    if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`)
    await new Promise((done) => setTimeout(done, 25))
  }
}

class Lab {
  /** `answer`: what checksForChange prints; `change`: the path the batch changes; `map`: a map of the base. */
  constructor({ commands = {}, answer = 'b\na\n', change = 'app.js', map = true, settings = {} } = {}) {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-batch-check-')))
    scratch.push(this.dir)
    for (const name of ['repo/.saen', `repo/docs/epics/${EPIC}`, 'home', 'tmp', 'map', 'out']) {
      mkdirSync(join(this.dir, name), { recursive: true })
    }
    this.repo = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    this.out = join(this.dir, 'out')
    mkdirSync(this.state, { mode: 0o700 })
    writeFileSync(join(this.dir, 'answer.txt'), answer)
    writeFileSync(join(this.dir, 'map', 'map.json'), '{}')
    const all = {
      unitAll: 'echo units ran',
      checksForChange: `printf '%s' "$SAEN_BASE" > '${this.out}/base'; cat "$SAEN_MAP_DIR/map.json" > '${this.out}/map' && ` +
        `cat '${this.dir}/answer.txt'`,
      runChecks: `cat "$SAEN_FILES"; cat "$SAEN_FILES" > '${this.out}/ran'`,
      ...commands,
    }
    this.commands = Object.fromEntries(Object.entries(all).filter(([, value]) => value !== null))
    this.write('.saen/process.json', JSON.stringify({ ...settings, commands: this.commands }))
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    this.git('init', '-q', '-b', 'main')
    this.base = this.commit('base')
    this.git('checkout', '-q', '-b', `feature/epic-${EPIC}`)
    this.write(change, 'changed\n')
    this.head = this.commit('the batch')
    this.env = { PATH: process.env.PATH, HOME: join(this.dir, 'home'), TMPDIR: join(this.dir, 'tmp'), LC_ALL: 'C',
      SAEN_STATE_DIR: this.state }
    this.system = { ...SYSTEM, stateDir: () => this.state, cwd: () => this.repo }
    if (map) expect(saveMap(join(this.dir, 'map'), this.base, this.system)).toHaveProperty('dir')
  }
  write(path, text) {
    mkdirSync(dirname(join(this.repo, path)), { recursive: true })
    writeFileSync(join(this.repo, path), text)
  }
  git(...args) {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.repo, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  commit(message) {
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
    return this.git('rev-parse', 'HEAD')
  }
  run(args = ['--epic', EPIC], env = { SAEN_BROKER: 'off' }) {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd: this.repo, encoding: 'utf8', timeout: 60_000, env: { ...this.env, ...env },
    })
    expect(r.error).toBeUndefined()
    return r
  }
  /** Starts a script of the kit and does not wait: { child, text(), ended }. */
  start(script, args, env = {}) {
    const child = spawn(process.execPath, [script, ...args], { cwd: this.repo, env: { ...this.env, ...env } })
    children.push(child)
    let text = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (text += chunk))
    return { child, text: () => text, ended: new Promise((done) => child.on('close', done)) }
  }
  lines() {
    return readBatches({}, this.system)
  }
  line(part) {
    return this.lines().findLast((one) => one.part === part)
  }
  ran(name = 'ran') {
    const path = join(this.out, name)
    return existsSync(path) ? readFileSync(path, 'utf8') : null
  }
}

describe('DW-1: side by side, each part in a lease of its own', () => {
  it('units ends while units-shared still waits for the stack that another run holds', async () => {
    const lab = new Lab({ commands: { checksForChange: null, runChecks: null,
      unitAll: 'echo "lease $SAEN_LEASE"; printf %s "$SAEN_LEASE" > "$OUT/units"',
      unitShared: 'echo shared; printf %s "$SAEN_LEASE" > "$OUT/shared"' } })
    const free = join(lab.dir, 'free')
    const hold = `echo holding; while [ ! -e '${free}' ]; do sleep 0.05; done`
    const holder = lab.start(BROKER, ['run', '--cpu', '1-1', '--needs', 'stack', '--', '/bin/bash', '-c', hold])
    await until('the holder', () => holder.text().includes('holding'))
    const check = lab.start(SCRIPT, ['--epic', EPIC], { OUT: lab.out })
    // story 116.16: on a busy runner the units run (a lease live: the holder) may start only by the broker's aged
    // grant after broker.starveMinutes (2 min), so these waits cover 2 min and a margin; the assertions are unchanged
    const AGED_WAIT = 150_000
    await until('the units line', () => lab.lines().length === 1, AGED_WAIT)
    expect(lab.lines()[0]).toMatchObject({ part: 'units', exit: 0, clean: true })
    const waiting = await until('the waiting run', () => readdirSync(join(lab.state, 'leases'))
      .filter((name) => name.endsWith('.wait')).map((name) => readFileSync(join(lab.state, 'leases', name), 'utf8'))[0], AGED_WAIT)
    // kit 1.8.5 A6: the terminal says who holds it, not only the part's log
    await until('the wait line', () => /units-shared: .* waits \d+ min: stack held by builder/.test(check.text()), AGED_WAIT)
    expect(JSON.parse(waiting)).toMatchObject({ what: 'batch units-shared', needs: ['stack'] })
    expect(lab.ran('shared')).toBe(null)
    writeFileSync(free, '')
    expect(await check.ended, check.text()).toBe(0)
    expect(await holder.ended).toBe(0)
    expect(lab.line('units-shared')).toMatchObject({ exit: 0, clean: true })
    expect(lab.ran('units')).toMatch(/^[0-9a-f-]{36}$/)
    expect(lab.ran('shared')).toMatch(/^[0-9a-f-]{36}$/)
    expect(lab.ran('shared')).not.toBe(lab.ran('units'))
  }, 240_000)

  it('the three parts run at the same time, and units-shared alone asks for the stack', async () => {
    const meet = (name) => `touch "$OUT/${name}"; echo ${name}; for i in $(seq 400); do ` +
      '[ -e "$OUT/a" ] && [ -e "$OUT/b" ] && [ -e "$OUT/c" ] && exit 0; sleep 0.05; done; exit 9'
    const lab = new Lab({ commands: { unitAll: meet('a'), unitShared: meet('b'), runChecks: meet('c') } })
    const asked = []
    const spawnIt = (program, args, options) => {
      if (args[1] === 'run') asked.push(args.slice(1, args.indexOf('--')))
      return spawn(program, args, { ...options, detached: true })
    }
    const env = () => ({ ...lab.env, OUT: lab.out, SAEN_BROKER: 'off' })
    const said = []
    const system = { ...lab.system, env, spawn: spawnIt, share: () => 3, tmp: () => join(lab.dir, 'tmp'),
      out: (text) => said.push(text), err: (text) => said.push(text) }
    expect(await main(['--epic', EPIC], system), said.join('')).toBe(0)
    expect(asked).toHaveLength(3)
    const of = (part) => asked.find((args) => args.includes(`batch ${part}`))
    expect(of('units-shared')).toEqual(['run', '--cpu', '1-3', '--what', 'batch units-shared', '--needs', 'stack'])
    for (const part of ['units', 'screens']) expect(of(part)).toEqual(['run', '--cpu', '1-3', '--what', `batch ${part}`])
  }, 60_000)

  it('is refused inside a lease', () => {
    const lab = new Lab()
    const r = spawnSync(process.execPath, [BROKER, 'run', '--cpu', '1', '--', process.execPath, SCRIPT, '--epic', EPIC],
      { cwd: lab.repo, encoding: 'utf8', timeout: 60_000, env: lab.env })
    expect(r.status, r.stderr).toBe(1)
    expect(r.stderr).toContain('refused: this runs inside a lease')
    expect(lab.lines()).toEqual([])
  }, 60_000)
})

describe('DW-2: a red part stops no other', () => {
  it('the last lines name every red part and its log', () => {
    const lab = new Lab({ commands: { unitAll: 'echo first red; exit 3', unitShared: 'sleep 1; echo shared ran',
      runChecks: 'sleep 1; echo the checks ran; exit 1' } })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(lab.line('units-shared')).toMatchObject({ exit: 0 })
    const last = r.stderr.trimEnd().split('\n')
    expect(last).toHaveLength(2)
    const logs = last.map((line) => /^batch-check: red: (\S+) \(exit (\d)(?:; check `node --version`)?\), log: (.+)$/.exec(line).slice(1))
    expect(logs.map(([part, exit]) => [part, exit])).toEqual([['units', '3'], ['screens', '1']])
    expect(readFileSync(logs[0][2], 'utf8')).toContain('first red')
    expect(readFileSync(logs[1][2], 'utf8')).toContain('the checks ran')
  })
})

describe('DW-3: the record', () => {
  it('each part writes its line, and a green check leaves no folder', () => {
    const lab = new Lab({ commands: { unitShared: 'echo shared' } })
    const r = lab.run()
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stderr).toBe('')
    const lines = lab.lines()
    expect(lines.map((line) => line.part).sort()).toEqual(['screens', 'units', 'units-shared'])
    for (const line of lines) {
      expect(Object.keys(line)).toEqual(['v', 'time', 'epic', 'commit', 'base', 'part', 'clean', 'exit', 'signal',
        'ranS', 'command', 'checks', 'scope', ...(line.part === 'screens' ? ['owed'] : [])]) // story 112.3
      expect(line).toMatchObject({ v: 1, epic: EPIC, commit: lab.head, base: lab.base, clean: true, exit: 0, signal: null })
    }
    expect(lab.line('screens')).toMatchObject({ checks: 2, scope: 'names' })
    expect(lab.line('units')).toMatchObject({ checks: null, scope: 'full' })
    expect(readdirSync(join(lab.dir, 'tmp'))).toEqual([])
  })
  it('a tree that is not clean at the start: nothing runs, every line says clean false, exit 1', () => {
    const lab = new Lab({ commands: { unitAll: 'echo ran > "$OUT/units"' } })
    lab.write('app.js', 'not committed\n')
    const r = lab.run(undefined, { SAEN_BROKER: 'off', OUT: lab.out })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('the work tree is not clean (1 path); finish it, then run again. Nothing ran')
    expect(lab.lines().map(({ part, clean, exit }) => [part, clean, exit])).toEqual([['units', false, 1], ['screens', false, 1]])
    expect([lab.ran('units'), lab.ran()]).toEqual([null, null])
  })
  it.each([
    ['a file left in the tree', 'echo x; echo x > left.txt'],
    ['a HEAD that moved', 'echo x; git -c user.name=k -c user.email=k@example.invalid commit -q --allow-empty -m moved'],
  ])('%s gives clean false and exit 1', (_what, unitAll) => {
    const lab = new Lab({ commands: { unitAll, checksForChange: null, runChecks: null } })
    const r = lab.run()
    expect(r.status, r.stdout).toBe(1)
    expect(lab.lines()).toHaveLength(1)
    expect(lab.line('units')).toMatchObject({ commit: lab.head, clean: false, exit: 0 })
    expect(r.stderr).toContain('the tree is not clean or HEAD moved')
  })
})

describe('DW-4: the scope of the screens', () => {
  const keyChecks = 'echo key; echo "files ${SAEN_FILES-none}" > "$OUT/key"'
  const run = (lab) => lab.run(undefined, { SAEN_BROKER: 'off', OUT: lab.out })
  it('names only: commands.runChecks gets them, sorted and once each, with the base and the map handed on', () => {
    const lab = new Lab({ answer: 'b c\na\nb c\n', change: 'src/app.test.js', commands: { keyChecks } }) // tests: no key (116.4)
    expect(run(lab).status).toBe(0)
    expect(lab.ran()).toBe('a\nb c\n')
    expect([lab.ran('base'), lab.ran('map'), lab.ran('key')]).toEqual([lab.base, '{}', null])
    expect(lab.line('screens')).toMatchObject({ scope: 'names', checks: 2 })
  })
  it('SHARED runs the names and commands.keyChecks', () => {
    const lab = new Lab({ answer: 'a\n shared \n', commands: { keyChecks } })
    expect(run(lab).status).toBe(0)
    expect([lab.ran(), lab.ran('key')]).toEqual(['a\n', 'files none\n'])
    expect(lab.line('screens')).toMatchObject({ scope: 'shared', checks: 1 })
  })
  it('SHARED with red names still runs the key checks, and stays red', () => {
    const lab = new Lab({ answer: 'a\nSHARED\n', commands: { keyChecks, runChecks: 'echo red; exit 4' } })
    expect(run(lab).status).toBe(1)
    expect(lab.ran('key')).toBe('files none\n')
    expect(lab.line('screens')).toMatchObject({ scope: 'shared', exit: 4 })
  })
  it('SHARED without commands.keyChecks runs the named checks only, and owes the rest (story 112.3)', () => {
    const lab = new Lab({ answer: 'a\nSHARED\n' })
    const r = run(lab)
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('set commands.keyChecks in .saen/process.json')
    expect(lab.ran()).toBe('a\n')
    expect(lab.line('screens')).toMatchObject({ scope: 'names', checks: 1, owed: 1 })
  })
  it('FULL runs the named checks and the key checks, and owes the rest (story 112.3)', () => {
    const lab = new Lab({ answer: 'a\nFULL\n', commands: { keyChecks } })
    const r = run(lab)
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(`${FULL}commands.checksForChange says FULL)`)
    expect([lab.ran(), lab.ran('key')]).toEqual(['a\n', 'files none\n'])
    expect(lab.line('screens')).toMatchObject({ scope: 'shared', checks: 1, owed: 1 })
  })
  it('an empty answer for changed code runs the key checks and owes the rest (story 112.3)', () => {
    const lab = new Lab({ answer: '', commands: { keyChecks } })
    const r = run(lab)
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(`${FULL}no check was named for changed code)`)
    expect([lab.ran(), lab.ran('key')]).toEqual([null, 'files none\n'])
  })
  it.each(['docs/a.md', 'src/app.test.js'])('an empty answer for %s alone runs the key checks: no part runs nothing', (change) => {
    const lab = new Lab({ answer: '', change, commands: { keyChecks } })
    expect(run(lab).status).toBe(0)
    expect([lab.ran(), lab.ran('key')]).toEqual([null, 'files none\n'])
    expect(lab.line('screens')).toMatchObject({ scope: 'shared', checks: 0 })
  })
  it('a name with a space is taken; a leading dash or a control character is not', () => {
    expect(parseAnswer(Buffer.from('a b\n'))).toEqual({ scope: 'names', names: ['a b'], readersUsed: false })
    expect(parseAnswer(Buffer.from('a\n readers: USED \n'))).toEqual({ scope: 'names', names: ['a'], readersUsed: true })
    for (const bad of ['--list\n', ' -x\n', 'a\tb\n', 'a\u001b[0m\n', 'a\r\n']) {
      expect(() => parseAnswer(Buffer.from(bad)), JSON.stringify(bad)).toThrow('no check was run')
    }
  })
  it('a commands.checksForChange that fails is a red part, and the units still run', () => {
    const lab = new Lab({ commands: { checksForChange: 'echo a; exit 7' } })
    const r = run(lab)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('commands.checksForChange failed (exit 7)')
    expect(lab.ran()).toBe(null)
    expect(lab.line('screens')).toMatchObject({ exit: 1, scope: 'names', checks: 0 })
    expect(lab.line('units')).toMatchObject({ exit: 0 })
  })
})

describe('DW-5: without a good map nothing more runs, the rest is owed, and one line says why (story 112.3)', () => {
  const said = (r) => r.stdout.split('\n').filter((line) => line.includes(FULL))
  const full = (lab, reason) => {
    const r = lab.run()
    expect(r.status, r.stderr).toBe(0)
    expect(said(r)).toHaveLength(1)
    expect(said(r)[0]).toContain(reason)
    expect([lab.ran(), lab.ran('base')]).toEqual([null, null])
    expect(lab.line('screens')).toMatchObject({ scope: 'shared', checks: 0, owed: 1, exit: 0 })
  }
  it('no map', () => full(new Lab({ map: false }), 'there is no map yet'))
  it('a map older than batchCheck.mapMaxCommits', () => {
    const lab = new Lab({ settings: { batchCheck: { mapMaxCommits: 1 } } })
    lab.write('more.js', 'x')
    lab.commit('more')
    full(lab, 'is 2 commits old (most: 1)')
  })
  it('a map of a commit that is not in the history', () => {
    const lab = new Lab({ map: false })
    lab.git('checkout', '-q', '--detach', lab.base)
    lab.write('aside.js', 'x') // a tree no commit of the base's history has (story 111.8, R16)
    const aside = lab.commit('aside')
    lab.git('checkout', '-q', `feature/epic-${EPIC}`)
    saveMap(join(lab.dir, 'map'), aside, lab.system)
    full(lab, "no map's commit is in the history of the base")
  })
})

describe('skipped tests: each part asks commands.skipList, as a light check does', () => {
  const skipped = (name) => `echo ${name}; printf 'unit\\t${name}\\n' > "$SAEN_REPORT_DIR/skips"`
  const skipList = `echo asked >> "$OUT/asked"; echo "$SAEN_REPORT_DIR" >> "$OUT/folders"; cat "$SAEN_REPORT_DIR"/*`
  const make = (commands, allowed) => {
    const lab = new Lab({ commands: { unitAll: skipped('one'), runChecks: skipped('two'), skipList, ...commands } })
    if (allowed.length > 0) {
      const entries = allowed.map((test) => ({ check: 'unit', test, reason: 'a reason that is long enough' }))
      lab.write(`docs/epics/${EPIC}/skips-allowed.json`, JSON.stringify({ v: 1, allowed: entries }))
      lab.head = lab.commit('allow')
    }
    return lab
  }
  const run = (lab, env = {}) => lab.run(undefined, { SAEN_BROKER: 'off', OUT: lab.out, ...env })
  it('allowed skips are green, and the folders are gone', () => {
    const lab = make({}, ['one', 'two'])
    const r = run(lab, { SAEN_REPORT_DIR: lab.out })
    expect(r.status, r.stdout + r.stderr).toBe(0)
    for (const part of ['units', 'screens']) expect(r.stdout).toContain(`${part}: skipped tests: 1, all allowed`)
    expect(r.stdout).not.toContain('was not skipped')
    const folders = lab.ran('folders').trimEnd().split('\n')
    expect(new Set(folders).size).toBe(2)
    for (const folder of folders) expect(existsSync(folder), folder).toBe(false)
    const store = readdirSync(join(lab.state, 'check-records')).find((name) => name.endsWith('.skips.jsonl'))
    expect(readFileSync(join(lab.state, 'check-records', store), 'utf8').trimEnd().split('\n')).toHaveLength(2)
  })
  it('one that is not allowed makes its own part red and is named; the reports of two parts do not mix', () => {
    const lab = make({}, ['one'])
    const r = run(lab)
    expect(r.status).toBe(1)
    expect(lab.line('units')).toMatchObject({ exit: 0 })
    expect(lab.line('screens')).toMatchObject({ exit: 1, signal: null })
    const last = r.stderr.trimEnd().split('\n')
    expect(last[0]).toBe('batch-check: screens: skipped: unit two is not in skips-allowed.json')
    expect(last.at(-1)).toMatch(/^batch-check: red: screens \(exit 1; skipped tests: 1 not in skips-allowed\.json\), log: /)
    expect(r.stderr).not.toContain('unit one')
  })
  it('a commands.skipList that fails is red, with the reason', () => {
    const r = run(make({ skipList: 'exit 5' }, []))
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('red: units (exit 1; skipped tests: commands.skipList failed (exit 5))')
  })
  it('a red command and a stopped one do not ask', async () => {
    const red = make({ unitAll: 'echo x; exit 3', checksForChange: null, runChecks: null }, [])
    expect(run(red).status).toBe(1)
    expect([red.ran('asked'), red.line('units').exit]).toEqual([null, 3])
    const lab = make({ unitAll: `trap 'exit 0' INT; echo on > "$OUT/units"; echo on; while :; do sleep 0.1; done`,
      checksForChange: null, runChecks: null }, [])
    const check = lab.start(SCRIPT, ['--epic', EPIC], { SAEN_BROKER: 'off', OUT: lab.out })
    await until('the command', () => lab.ran('units'))
    check.child.kill('SIGINT')
    expect(await check.ended).toBe(1)
    expect(lab.ran('asked')).toBe(null)
    expect(lab.line('units')).toMatchObject({ signal: 'SIGINT', exit: 130 })
  }, 60_000)
  it('not set: one line, and the result does not change', () => {
    const r = new Lab().run()
    expect(r.status).toBe(0)
    expect(r.stdout.split('\n').filter((line) => line.includes('skip')))
      .toEqual(['batch-check: skipped tests: not checked (commands.skipList is not set)'])
  })
})

describe('R6: the written line is never greener than the run', () => {
  const alone = { checksForChange: null, runChecks: null }
  /** Every red line of the run has a red line in the record, and the commit is not green. */
  const bothRed = (lab, text, part, reason) => {
    expect(text).toMatch(new RegExp(`red: ${part} \\(.*${reason}`))
    const parts = [...new Set(lab.lines().map((line) => line.part))]
    const state = batchState(lab.lines(), lab.head, parts)
    expect(state.green).toBe(false)
    expect(state.parts.find((one) => one.part === part)).toMatchObject({ state: 'red' })
  }
  it.each([
    ['an exit code', 'units', { unitAll: 'echo x; exit 3' }, 'exit 3'],
    ['a signal', 'units', { unitAll: 'echo x; kill -TERM $$' }, 'stopped by SIGTERM'],
    ['no output', 'units', { unitAll: 'true' }, 'printed nothing'],
    ['a tree that is not clean', 'units', { unitAll: 'echo x; echo x > left.txt' }, 'not clean'],
    ['a HEAD that moved', 'units',
      { unitAll: 'echo x; git -c user.name=k -c user.email=k@example.invalid commit -q --allow-empty -m moved' }, 'HEAD moved'],
    ['a skip that is not allowed', 'units',
      { unitAll: 'echo x', skipList: "printf 'unit\\tone\\n'" }, 'skipped tests: 1 not in'],
    ['a choice of checks that failed', 'screens', { checksForChange: 'exit 7', runChecks: 'echo x' }, 'checksForChange failed'],
    ['a bad check name', 'screens', { checksForChange: 'echo --list', runChecks: 'echo x' }, 'starts with a dash'],
  ])('%s', (_what, part, commands, reason) => {
    const lab = new Lab({ commands: { ...alone, ...commands } })
    const r = lab.run()
    expect(r.status).toBe(1)
    bothRed(lab, r.stderr, part, reason)
  })
  // stand-ins for the broker: each exits 0, whatever became of the command
  const spoil = (change) => `const a = process.argv.slice(process.argv.indexOf('--') + 1)
    require('child_process').spawnSync(a[0], a.slice(1), { stdio: 'inherit' })
    const fs = require('fs'); fs.writeFileSync(a[2], fs.readFileSync(a[2], 'utf8').replace(${change}))`
  it.each([
    ['a command that was never started', "console.log('nothing ran')", 'not known to have started'],
    ['a status file whose start cannot be read', spoil("/start \\d+/, 'start $'"), 'not known to have started'],
    ['a status file with no end', spoil("/end.*\\n/, ''"), 'did not say how it ended'],
  ])('%s', async (_what, script, reason) => {
    const lab = new Lab({ commands: alone })
    const broker = join(lab.dir, 'broker.cjs')
    writeFileSync(broker, script)
    let text = ''
    const system = { ...lab.system, env: () => ({ ...lab.env, SAEN_BROKER: 'off' }), broker: () => broker,
      out: () => {}, err: (more) => (text += more) }
    expect(await main(['--epic', EPIC], system)).toBe(1)
    expect(lab.line('units')).toMatchObject({ exit: 1, clean: true, signal: null })
    bothRed(lab, text, 'units', reason)
  })
})

// the user's own session, as capsAvailable finds it; the other tests run without it, so without caps
const SESSION = Object.fromEntries(['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']
  .filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]))
const CAPS = capsAvailable({ caps: 'auto' })
if (!CAPS.on) console.log(`skipped: the batch check under live caps (${CAPS.reason})`)
describe.skipIf(!CAPS.on)('R6: the real broker with live caps on', () => {
  it('green and red parts are told apart, and the commands get their text unchanged', () => {
    const pid = 'sh -c \'[ "$PPID" = "$0" ]\' $$'
    const lab = new Lab({ commands: { unitAll: `echo "\${OUT}" $OUT; ${pid} && cat /proc/self/cgroup`,
      unitShared: 'echo shared; exit 3' } })
    const run = () => lab.run(undefined, { ...SESSION, OUT: 'from-the-shell' })
    const r = run()
    expect(r.status, r.stdout + r.stderr).toBe(1)
    expect(r.stderr.trimEnd().split('\n')).toHaveLength(1)
    expect(r.stderr).toContain('red: units-shared (exit 3), log: ')
    const parts = batchState(lab.lines(), lab.head, ['units', 'units-shared', 'screens']).parts
    expect(parts.map((one) => one.state)).toEqual(['green', 'red', 'green'])
    const log = readFileSync(join(dirname(/log: (.+)$/m.exec(r.stderr)[1]), 'units.log'), 'utf8')
    expect(log).toContain('from-the-shell from-the-shell')
    expect(log, 'it ran in a scope: caps were on').toMatch(/saen-[0-9a-f-]{36}\.scope/)
    lab.write('.saen/process.json', JSON.stringify({ commands: { ...lab.commands, unitShared: 'echo shared' } }))
    lab.head = lab.commit('the fix')
    const fixed = run()
    expect(fixed.status, fixed.stdout + fixed.stderr).toBe(0)
    expect(batchState(lab.lines(), lab.head, ['units', 'units-shared', 'screens']).green).toBe(true)
  }, 90_000)
})

describe('DW-7: commands.unitAll is not set', () => {
  it('one line, exit 1, no record', () => {
    const lab = new Lab({ commands: { unitAll: null } })
    const r = lab.run()
    expect([r.status, r.stdout]).toEqual([1, ''])
    expect(r.stderr.trimEnd().split('\n')).toHaveLength(1)
    for (const text of ['light check of kit 1.8.4 still applies', 'set commands.unitAll in .saen/process.json']) {
      expect(r.stderr).toContain(text)
    }
    expect(existsSync(join(lab.state, 'check-records'))).toBe(false)
  })
})

describe('DW-8: the end', () => {
  it('prints the time, the target and the slowest part; over the target changes no result', async () => {
    const lab = new Lab({ commands: { unitAll: 'sleep 1; echo units' }, settings: { batchCheck: { targetMinutes: 1 } } })
    const r = lab.run()
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/took 0\.\d min, target 1 min; slowest part: units, /)
    let [now, text] = [Date.now(), '']
    const system = { ...lab.system, env: () => ({ ...lab.env, SAEN_BROKER: 'off' }), wall: () => (now += 120_000),
      out: (more) => (text += more), err: (more) => (text += more) }
    expect(await main(['--epic', EPIC], system), text).toBe(0)
    expect(text).toMatch(/took \d+\.\d min, target 1 min \(over it\); slowest part: /)
    expect(text).toContain(`green: units, screens on ${lab.head.slice(0, 12)}`)
  })
})

describe('the base', () => {
  it('is the last green batch check, not a red one; --base wins', () => {
    const lab = new Lab()
    expect(lab.run().status).toBe(0)
    lab.write('app.js', 'two\n')
    const second = lab.commit('second')
    expect(lab.run().stdout).toContain(`base ${lab.head.slice(0, 12)} (the last green batch check)`)
    expect(lab.ran('base')).toBe(lab.head)
    expect(lab.run(['--epic', EPIC, '--base', lab.base]).stdout).toContain(`base ${lab.base.slice(0, 12)} (given)`)
    writeFileSync(join(lab.dir, 'answer.txt'), '-bad\n')
    lab.write('app.js', 'three\n')
    lab.commit('third')
    expect(lab.run().status).toBe(1)
    writeFileSync(join(lab.dir, 'answer.txt'), 'a\n')
    lab.commit('fourth')
    expect(lab.run().stdout).toContain(`base ${second.slice(0, 12)} `)
  })
  it.each([['HEAD', 'and not HEAD itself'], ['nothing-here', 'does not name a commit']])('--base %s is refused', (base, text) => {
    const lab = new Lab()
    const r = lab.run(['--epic', EPIC, '--base', base])
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(text)
    expect(lab.lines()).toEqual([])
  })
})

describe('break-it', () => {
  it('a command that exits 0 and printed nothing is not green', () => {
    const lab = new Lab({ commands: { unitAll: 'true' } })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('exited 0 and printed nothing')
    expect(lab.line('units')).toMatchObject({ exit: 1 })
  })
  it('two batch checks of one commit at once write whole lines', async () => {
    const lab = new Lab()
    const both = [1, 2].map(() => lab.start(SCRIPT, ['--epic', EPIC], { SAEN_BROKER: 'off' }))
    for (const one of both) expect(await one.ended, one.text()).toBe(0)
    expect(lab.lines()).toHaveLength(4) // readBatches throws for a broken chain
  })
  it('Ctrl-C stops every part, also one that ignores it, and writes no green line', async () => {
    const sleeper = (name) => `trap 'exit 0' INT; echo $$ > "$OUT/${name}"; echo ${name}; while :; do sleep 0.1; done`
    const lab = new Lab({ commands: { unitAll: sleeper('units'), unitShared: sleeper('shared'), runChecks: sleeper('ran'),
      keyChecks: 'echo key > "$OUT/key"' }, answer: 'a\nSHARED\n' })
    const check = lab.start(SCRIPT, ['--epic', EPIC], { SAEN_BROKER: 'off', OUT: lab.out })
    await until('the parts', () => ['units', 'shared', 'ran'].every((name) => lab.ran(name)?.endsWith('\n')))
    const pids = ['units', 'shared', 'ran'].map((name) => Number(lab.ran(name)))
    check.child.kill('SIGINT')
    expect(await check.ended, check.text()).toBe(1)
    for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow('ESRCH')
    expect(lab.ran('key'), 'no second command after the signal').toBe(null)
    expect(lab.lines()).toHaveLength(3)
    for (const line of lab.lines()) expect(line).toMatchObject({ signal: 'SIGINT', exit: 130 })
  }, 60_000)
  it('a command that ignores every signal is killed', async () => {
    const lab = new Lab({ commands: { checksForChange: null, runChecks: null,
      unitAll: 'trap "" INT TERM; echo $$ > "$OUT/units"; echo on; while :; do sleep 0.1; done' } })
    let stop = null
    const system = { ...lab.system, env: () => ({ ...lab.env, OUT: lab.out, SAEN_BROKER: 'off' }), killAfterMs: 300,
      onSignals: (handler) => ((stop = handler), () => {}), out: () => {}, err: () => {} }
    const ended = main(['--epic', EPIC], system)
    const pid = Number(await until('the command', () => lab.ran('units')?.endsWith('\n') && lab.ran('units')))
    stop('SIGINT')
    expect(await ended).toBe(1)
    await until('its end', () => { try { return process.kill(pid, 0), false } catch { return true } })
    expect(lab.line('units')).toMatchObject({ signal: 'SIGINT' })
    expect(lab.line('units').exit).toBeGreaterThan(0)
  }, 60_000)
  it('bad arguments exit 2, bad settings exit 3, an epic that is not there exits 1', () => {
    const lab = new Lab()
    for (const args of [[], ['--epic'], ['--epic', '../x'], ['--epic', EPIC, '--epic', EPIC], ['--epic', EPIC, '--base', '-x'],
      ['--run', 'x']]) {
      expect(lab.run(args).status, args.join(' ')).toBe(2)
    }
    expect(lab.run(['--epic', '13-y']).status).toBe(1)
    const bad = new Lab({ settings: { batchCheck: { targetMinutes: 0 } } }).run()
    expect(bad.status).toBe(3)
    expect(bad.stderr).toContain('batchCheck.targetMinutes: must be a whole number from 1 to 720')
    expect(new Lab({ commands: { runChecks: null } }).run().stderr).toContain('commands.runChecks: missing')
  })
})

describe('story 111.9 DW-10: --parts runs and records only the named parts', () => {
  it('units,units-shared: two lines, no browser check, and the last line names them', () => {
    const lab = new Lab({ commands: { unitShared: 'echo shared ran' } })
    const r = lab.run(['--epic', EPIC, '--parts', 'units-shared,units'])
    expect(r.status, r.stderr).toBe(0)
    expect(lab.lines().map((one) => one.part).sort()).toEqual(['units', 'units-shared'])
    expect([lab.ran(), lab.ran('base')]).toEqual([null, null])
    expect(r.stdout).toContain('green: units, units-shared on ')
  })
  it('a part that is not set is left out with a line; with none left it is refused', () => {
    const lab = new Lab()
    const r = lab.run(['--epic', EPIC, '--parts', 'units,units-shared'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('not set, so not run: units-shared')
    expect(lab.lines().map((one) => one.part)).toEqual(['units'])
    const none = lab.run(['--epic', EPIC, '--parts', 'units-shared'])
    expect([none.status, lab.lines().length]).toEqual([1, 1])
  })
  it('a red part is red, and units alone are no base for the next batch check', () => {
    const red = new Lab({ commands: { unitAll: 'echo no; exit 1' } })
    expect(red.run(['--epic', EPIC, '--parts', 'units']).status).toBe(1)
    const lab = new Lab()
    expect(lab.run(['--epic', EPIC, '--parts', 'units']).status).toBe(0)
    lab.write('next.js', 'next\n')
    lab.commit('next')
    expect(lab.run().status).toBe(0)
    expect(lab.line('screens').base).toBe(lab.base)
  })
  it.each(['', 'unit', 'units,units', 'units,'])('--parts "%s" is bad arguments', (parts) => {
    expect(new Lab().run(['--epic', EPIC, '--parts', parts]).status).toBe(2)
  })
})

// ── story 113.2: a red batch check is fixed in one round ─────────────────────
/** node:test's TAP output with one failing test in each of `files` (a path as the log shows it). */
const tap = (files) => `${['TAP version 13', ...files.flatMap((file, at) => [`# Subtest: t${at}`, `not ok ${at + 1} - t${at}`,
  '  ---', `  location: '${file}:3:1'`, "  failureType: 'testCodeFailure'", '  ...']), `1..${files.length}`,
`# tests ${files.length}`, '# pass 0', `# fail ${files.length}`].join('\n')}\n`
const RED_LOG = (name) => `cat "$OUT/${name}.log"; exit 1`
/** A batch that changes src/shared.mjs (read by tests a and b) and src/other.mjs (read by test c). */
function mapped(commands = {}) {
  const lab = new Lab({ commands: { unitAll: RED_LOG('units'), checksForChange: null, runChecks: null, ...commands } })
  lab.write('tests/a.test.mjs', "import '../src/shared.mjs'\n")
  lab.write('tests/b.test.mjs', "import '../src/shared.mjs'\n")
  lab.write('tests/c.test.mjs', "import '../src/other.mjs'\n")
  lab.write('src/shared.mjs', 'export const shared = 1\n')
  lab.write('src/other.mjs', 'export const other = 1\n')
  lab.head = lab.commit('sources and tests')
  return lab
}
const runRed = (lab, logs, args = ['--epic', EPIC]) => {
  for (const [name, text] of Object.entries(logs)) writeFileSync(join(lab.out, `${name}.log`), text)
  const r = lab.run(args, { SAEN_BROKER: 'off', OUT: lab.out })
  expect(r.status, r.stdout + r.stderr).toBe(1)
  const path = /^batch-check: fix plan: .*: (\S+fix-plan\.json)$/m.exec(r.stdout)?.[1]
  expect(path, r.stdout).toBeDefined()
  return { r, plan: JSON.parse(readFileSync(path, 'utf8')), path }
}
const failLines = (r) => r.stdout.split('\n').filter((line) => line.startsWith('batch-check: fail: '))

describe('story 113.2 DW-1: one list of every failure of every part', () => {
  it('every failure, past the summary\'s 40 lines, of every red part, before the red lines', () => {
    const lab = mapped({ unitShared: RED_LOG('shared') })
    const many = Array.from({ length: 45 }, () => 'tests/a.test.mjs')
    const { r } = runRed(lab, { units: tap(many), shared: tap(['tests/c.test.mjs']) })
    const lines = failLines(r)
    expect(lines).toHaveLength(46)
    expect(lines.filter((line) => line.startsWith('batch-check: fail: units: tests/a.test.mjs:3 t'))).toHaveLength(45)
    expect(lines.at(-1)).toBe('batch-check: fail: units-shared: tests/c.test.mjs:3 t0')
    expect(r.stdout).toContain('batch-check: failures: 46 in 2 red parts, every one:')
    expect(r.stderr.trimEnd().split('\n').every((line) => line.startsWith('batch-check: red: '))).toBe(true)
  })
  it('a bailing part is named, a browser check that stopped early with its check (DW-4)', () => {
    const vitest = [' FAIL  tests/a.test.mjs > a', ' ❯ tests/a.test.mjs:2:22', '', ' Test Files  1 failed (2)',
      '      Tests  1 failed (4)', ''].join('\n')
    const lab = mapped({ unitShared: 'echo shared ran --bail; exit 1', checksForChange: 'echo a',
      runChecks: 'echo "STOPPED: review-one-drop (at step 3)"; echo 1 failed; exit 1' })
    const { r, plan } = runRed(lab, { units: vitest })
    const stopped = r.stdout.split('\n').filter((line) => line.startsWith('batch-check: stopped early: '))
    expect(stopped).toEqual([
      'batch-check: stopped early: units: Vitest: 3 of 4 tests did not run; its list may be short',
      'batch-check: stopped early: units-shared: its command holds --bail; its list may be short',
      'batch-check: stopped early: screens: review-one-drop (at step 3) stopped at its first failure; its list may be short',
    ])
    expect(plan.parts.map((one) => [one.part, one.stoppedEarly.length])).toEqual([['units', 1], ['units-shared', 1], ['screens', 1]])
  })
  it('a part that ran to its end is not named', () => {
    const lab = mapped()
    const { r, plan } = runRed(lab, { units: tap(['tests/a.test.mjs']) })
    expect(r.stdout).not.toContain('stopped early')
    expect(plan.parts[0].stoppedEarly).toEqual([])
  })
})

describe('story 113.2 DW-2: fix-plan.json groups the failures into fix stories that share no file', () => {
  it('three failures in two independent groups give two fix stories (DW-4)', () => {
    const lab = mapped()
    const { r, plan, path } = runRed(lab, { units: tap(['tests/a.test.mjs', 'tests/c.test.mjs', 'tests/b.test.mjs']) })
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(dirname(path)).toBe(dirname(/log: (.+)$/m.exec(r.stderr)[1]))
    expect(plan).toMatchObject({ v: 1, epic: EPIC, commit: lab.head, base: lab.base, failures: 3, oneGroup: null })
    expect(plan.stories.map(({ id, tests, reads, files }) => ({ id, tests, reads, files }))).toEqual([
      { id: 'fix-1', tests: ['tests/a.test.mjs', 'tests/b.test.mjs'], reads: ['src/shared.mjs'],
        files: ['src/shared.mjs', 'tests/a.test.mjs', 'tests/b.test.mjs'] },
      { id: 'fix-2', tests: ['tests/c.test.mjs'], reads: ['src/other.mjs'], files: ['src/other.mjs', 'tests/c.test.mjs'] },
    ])
    const all = plan.stories.flatMap((story) => story.files)
    expect(new Set(all).size).toBe(all.length)
    expect(plan.stories[1].failures).toEqual([{ part: 'units', file: 'tests/c.test.mjs', line: 3, name: 't1' }])
    expect(r.stdout).toContain('fix plan: 2 fix stories that share no file, so their fixers can run side by side')
    expect(r.stdout).toContain('batch-check: fix-1: tests/a.test.mjs, tests/b.test.mjs; reads src/shared.mjs')
  })
  it('one failing file: its story names the changed file it reads; a log of two formats, one cut short, lists both', () => {
    const lab = mapped()
    const cut = ['not ok 1 - c', '  ---', "  location: 'tests/c.test.mjs:9:1'", '  ...', 'Bail out!'].join('\n')
    const one = runRed(lab, { units: tap(['tests/a.test.mjs']) }).plan
    expect(one.stories).toMatchObject([{ tests: ['tests/a.test.mjs'], reads: ['src/shared.mjs'] }])
    const lab2 = mapped()
    const vitest = ' FAIL  tests/b.test.mjs > b\n Test Files  1 failed (1)\n      Tests  1 failed (1)\n'
    const { plan } = runRed(lab2, { units: `${vitest}${cut}\n` })
    expect(plan.oneGroup).toBe(null)
    expect(plan.stories.map((story) => story.tests)).toEqual([['tests/b.test.mjs'], ['tests/c.test.mjs']])
  })
  it('a path the log gives from a package folder is placed when it names one known file', () => {
    const lab = mapped()
    const { plan } = runRed(lab, { units: tap(['a.test.mjs', 'c.test.mjs']) })
    expect(plan.stories.map((story) => story.tests)).toEqual([['tests/a.test.mjs'], ['tests/c.test.mjs']])
  })
  it('a failure the map cannot place gives one group (DW-4)', () => {
    const lab = mapped()
    const { r, plan } = runRed(lab, { units: tap(['tests/a.test.mjs', 'tests/c.test.mjs', 'tests/gone.test.mjs']) })
    expect(plan.oneGroup).toBe('the map cannot place tests/gone.test.mjs: it is not one known test file')
    expect(plan.stories).toHaveLength(1)
    expect(plan.stories[0].failures).toHaveLength(3)
    expect(r.stdout).toContain('fix plan: 1 fix story (one group: the map cannot place tests/gone.test.mjs')
  })
  it('a red part whose log names no failing test gives one group', () => {
    const lab = mapped({ unitShared: 'echo it broke; exit 2' })
    const { plan } = runRed(lab, { units: tap(['tests/a.test.mjs', 'tests/c.test.mjs']) })
    expect(plan.oneGroup).toBe('the map cannot place a failure of units-shared that names no test file')
    expect(plan.stories).toHaveLength(1)
    expect(plan.stories[0].failures.at(-1)).toMatchObject({ part: 'units-shared', file: null })
  })
  it('a changed file the map cannot read gives one group', () => {
    const lab = mapped()
    const sources = lab.head
    lab.git('rm', '-q', 'src/other.mjs')
    lab.write('src/shared.mjs', 'export const shared = 2\n')
    lab.head = lab.commit('delete other')
    const { plan } = runRed(lab, { units: tap(['tests/a.test.mjs', 'tests/c.test.mjs']) }, ['--epic', EPIC, '--base', sources])
    expect(plan.oneGroup).toBe('the change map cannot place src/other.mjs (deleted)')
    expect(plan.stories).toHaveLength(1)
  })
})

describe('story 113.2 DW-3: after the fixes the same complete check runs once', () => {
  const unitAll = 'if [ -e "$OUT/fixed" ]; then echo units ok; else echo units red; exit 1; fi'
  const run = (lab, args) => lab.run(['--epic', EPIC, ...args], { SAEN_BROKER: 'off', OUT: lab.out })
  it('one part alone after a red check is refused with the command; the complete check runs', () => {
    const lab = new Lab({ commands: { unitAll, unitShared: 'echo shared' } })
    const red = run(lab, [])
    expect(red.status).toBe(1)
    expect(red.stdout).toContain(`after the fixes, run the same complete check once, never one part alone: node .saen/batch-check.mjs --epic ${EPIC}`)
    const lines = lab.lines().length
    const same = run(lab, ['--parts', 'units'])
    expect(same.stderr, 'the same commit: no part alone either').toContain(
      `refused: the last batch check of this epic, on ${lab.head.slice(0, 12)}, is red`)
    writeFileSync(join(lab.out, 'fixed'), '')
    expect(run(lab, ['--parts', 'units']).status, 'a flaky part re-run alone does not turn it green').toBe(1)
    lab.write('app.js', 'the fix\n')
    lab.head = lab.commit('the fix')
    for (const parts of ['units', 'units,units-shared']) {
      const alone = run(lab, ['--parts', parts])
      expect(alone.status).toBe(1)
      expect(alone.stderr).toContain(`refused: the last batch check of this epic, on ${lab.git('rev-parse', 'HEAD~1').slice(0, 12)}, is red`)
      expect(alone.stderr).toContain(`node .saen/batch-check.mjs --epic ${EPIC}\n`)
    }
    expect(lab.lines()).toHaveLength(lines)
    expect(lab.lines().filter((line) => line.commit === lab.head)).toEqual([])
    const again = run(lab, [])
    expect(again.status, again.stdout + again.stderr).toBe(0)
    expect(batchState(lab.lines(), lab.head, ['units', 'units-shared', 'screens']).green).toBe(true)
  })
  it('a red check of some parts asks for the same parts, and green parts are never carried over', () => {
    const lab = new Lab({ commands: { unitAll, unitShared: 'echo shared' } })
    const red = run(lab, ['--parts', 'units'])
    expect(red.stdout).toContain(`run the same complete check once, never one part alone: node .saen/batch-check.mjs --epic ${EPIC} --parts units`)
    writeFileSync(join(lab.out, 'fixed'), '')
    lab.write('app.js', 'the fix\n')
    lab.head = lab.commit('the fix')
    expect(run(lab, ['--parts', 'units']).status).toBe(0)
    const state = batchState(lab.lines(), lab.head, ['units', 'units-shared', 'screens'])
    expect([state.green, state.parts.map((one) => one.state)]).toEqual([false, ['green', 'missing', 'missing']])
  })
})

describe('story 113.2: a changed shared helper adds the checks that read it, or FULL when the map cannot tell', () => {
  const commands = { unitAll: 'echo units ran', runChecks: 'echo ran',
    checksForChange: 'cat "$SAEN_READERS" > "$OUT/readers"; echo a; echo "READERS: used"' }
  const run = (lab) => lab.run(undefined, { SAEN_BROKER: 'off', OUT: lab.out })
  const NOT_USED = 'commands.checksForChange got the readers of the changed files in $SAEN_READERS and did not print READERS: used'
  it('commands.checksForChange gets the readers of each changed file; it says READERS: used, so its names stand', () => {
    const lab = mapped(commands)
    const r = run(lab)
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(lab.ran('readers')).toBe('tests/c.test.mjs\tsrc/other.mjs\ntests/a.test.mjs\tsrc/shared.mjs\n' +
      'tests/b.test.mjs\tsrc/shared.mjs\n')
    expect(r.stdout).not.toContain('cannot tell')
    expect(r.stdout).not.toContain(NOT_USED)
    expect(lab.line('screens')).toMatchObject({ scope: 'names', checks: 1, owed: 0 })
  })
  it('readers handed on and no line READERS: used: the answer counts as FULL (R7)', () => {
    const lab = mapped({ ...commands, checksForChange: 'echo a', runChecks: 'cat "$SAEN_FILES" > "$OUT/ran"; echo ran' })
    const r = run(lab)
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain(`${FULL}${NOT_USED})`)
    expect(lab.ran()).toBe('a\n')
    expect(lab.line('screens')).toMatchObject({ checks: 1, owed: 1 })
  })
  it('no readers to hand on: an answer without READERS: used stands', () => {
    const lab = new Lab()
    const r = lab.run()
    expect(r.status).toBe(0)
    expect(r.stdout).not.toContain(NOT_USED)
    expect(lab.line('screens')).toMatchObject({ scope: 'names', checks: 2, owed: 0 })
  })
  it('a helper of the checks (checks.testFiles) gives its readers; one beside the checks that nothing reads is FULL', () => {
    const lab = new Lab({ commands, settings: { checks: { testFiles: ['e2e/**'] } } })
    lab.write('e2e/soak.mjs', "import './soak-helper.mjs'\n")
    lab.write('e2e/soak-helper.mjs', 'export const soak = 1\n')
    lab.head = lab.commit('a check and its helper')
    expect(run(lab).status).toBe(0)
    expect(lab.ran('readers')).toBe('e2e/soak-helper.mjs\te2e/soak-helper.mjs\ne2e/soak.mjs\te2e/soak-helper.mjs\n' +
      'e2e/soak.mjs\te2e/soak.mjs\n')
    const bare = new Lab({ commands })
    bare.write('e2e/memory.spec.mjs', 'export {}\n')
    bare.write('e2e/memory-soak.mjs', 'export const soak = 1\n')
    bare.head = bare.commit('a check and a helper it reads at run time')
    const r = run(bare)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain(`${FULL}the change map cannot tell which checks read the changed files: e2e/memory-soak.mjs ` +
      '(it sits beside the checks and no test or check file is known to read it))')
  })
  it('a changed file the map cannot place turns an answer of names into FULL', () => {
    const lab = mapped(commands)
    expect(run(lab).status).toBe(0)
    lab.git('rm', '-q', 'src/other.mjs')
    lab.head = lab.commit('delete other')
    const r = run(lab)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain(`${FULL}the change map cannot tell which checks read the changed files: src/other.mjs (deleted))`)
    expect(lab.line('screens')).toMatchObject({ checks: 1, owed: 1 })
  })
})
