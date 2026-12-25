/**
 * process-kit-release-checks.test.mjs — story 119.2: the release checklist, `kit/core/.saen/release-checks.mjs` (with
 * release-checks-file.mjs and release-checks-evidence.mjs).
 *
 * Each test has a git repo, a state folder and a home of its own; the script runs in this process through its main,
 * with the repo as the working folder and the clock, the release-run records (119.4 writes them; their shape is fixed
 * in the epic's BATCHES.md), their logs and the owner's session log it is given. One test runs it from its file.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync,
  writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const SCRIPT = join(CORE, 'release-checks.mjs')
const RC = await import(SCRIPT)
const FILE = await import(join(CORE, 'release-checks-file.mjs'))
const { appendPart } = await import(join(CORE, 'batch-records.mjs'))
const { appendOwed } = await import(join(CORE, 'owed.mjs'))
const EPIC = '12-demo'
const OTHER = '13-other'
const NEXT = 'docs/releases/checks/next'
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']
const MINUTE = 60_000
const RUN_ID = 'w0123456789ab-20261224T100000000-0123abcd'
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

class Lab {
  constructor() {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-release-checks-')))
    scratch.push(this.dir)
    this.top = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    this.log = join(this.dir, '0b5e1d2c-1111-4222-8333-444455556666.jsonl')
    mkdirSync(this.top)
    mkdirSync(this.state, { mode: 0o700 })
    this.now = Date.parse('2026-12-24T10:00:00.000Z')
    this.runs = []
    this.logs = {}
    this.messages = []
    writeFileSync(this.log, '')
    this.git('init', '-q', '-b', 'main')
    this.write(`docs/epics/${EPIC}/README.md`, '# 12\n')
    this.write(`docs/epics/${OTHER}/README.md`, '# 13\n')
    this.write('tests/old.test.mjs', 'old\n')
    this.commit('app/billing.js', 'one\n')
  }
  git(...args) {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.top, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  write(path, text) {
    mkdirSync(dirname(join(this.top, path)), { recursive: true })
    writeFileSync(join(this.top, path), text)
  }
  commit(path, text, message = path) {
    if (path !== null) this.write(path, text)
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
    return this.git('rev-parse', 'HEAD')
  }
  read(path) {
    return readFileSync(join(this.top, path), 'utf8')
  }
  get system() {
    return { ...RC.SYSTEM, stateDir: () => this.state, cwd: () => this.top, wall: () => this.now,
      releaseRuns: () => this.runs, runLog: (_top, run) => this.logs[run.id] ?? null, ownerLog: () => ({ path: this.log }) }
  }
  /** main with the output kept: { code, out: [lines], err } */
  async run(...args) {
    let [out, err] = ['', '']
    const code = await RC.main(args, { ...this.system, out: (text) => (out += text), err: (text) => (err += text) })
    this.now += MINUTE
    return { code, out: out.split('\n').filter(Boolean), err }
  }
  async add(epic, ...args) {
    const ran = await this.run('add', '--epic', epic, ...args)
    expect(ran.code, ran.err).toBe(0)
    return ran.out.at(-1)
  }
  /** The epic adds on its integration branch, commits, and is merged into main. */
  async epic(epic, adds, more = () => {}) {
    this.git('checkout', '-q', '-b', `feature/epic-${epic}`)
    const ids = []
    for (const args of adds) ids.push(await this.add(epic, ...args))
    this.commit(null, '', `checks of ${epic}`)
    await more()
    this.git('checkout', '-q', 'main')
    this.git('merge', '-q', '--no-ff', `feature/epic-${epic}`, '-m', `merge ${epic}`)
    return ids
  }
  passRun(version = '1.0.0', commit = this.git('rev-parse', 'HEAD'), extra = {}) {
    const run = { id: `${'a'.repeat(11)}${this.runs.length}`, v: 1, time: new Date(this.now).toISOString(), version,
      commit, clean: true, what: 'pass', run: RUN_ID, lease: null, ...extra }
    this.runs.push(run)
    return run
  }
  say(text) {
    this.messages.push({ type: 'user', origin: { kind: 'human' }, timestamp: new Date(this.now).toISOString(),
      message: { role: 'user', content: text } })
    writeFileSync(this.log, `${this.messages.map((one) => JSON.stringify(one)).join('\n')}\n`)
    this.now += MINUTE
  }
  /** A file of rows with a valid chain, as a hand edit that recomputes the hashes makes it. */
  forge(name, rows, follows = 'none') {
    const header = FILE.headerOf(name.replace(/\.md$/, ''), follows)
    let before = header[5]
    const lines = rows.map(([op, id, data, time]) => (before = FILE.rowLine(before, op, id, time, data)))
    return `${[...header, ...lines].join('\n')}\n`
  }
}

const ROUTE = ['--what', 'the billing page', '--verify', 'route:/billing', '--paths', 'app/**', '--evidence', 'test']
const MANUAL = ['--what', 'checkout on a phone', '--verify', 'manual:phone checkout', '--evidence', 'manual']

describe('DW-1, DW-4, DW-6, DW-8: the files, add, start and close (live row R1)', () => {
  it('two epics add on their integration branches; start, a release run, ticks and close move next/ to <v>/', async () => {
    const lab = new Lab()
    lab.write('docs/releases/0.9.0.md', '# report\n')
    lab.write('docs/releases/hotfix/HANDOFF.md', '# handoff\n')
    lab.commit(null, '', 'release docs')
    const [route] = await lab.epic(EPIC, [ROUTE], () => lab.commit('tests/billing.test.mjs', 'test\n'))
    const [manual] = await lab.epic(OTHER, [MANUAL])
    expect([route, manual]).toEqual(['12-1', '13-1'])
    expect(lab.read(`${NEXT}/${EPIC}.md`).split('\n').slice(0, 9)).toEqual(FILE.headerOf(EPIC))
    expect(existsSync(join(lab.top, NEXT, '_release.md'))).toBe(false)
    const started = await lab.run('start', '--version', '1.0.0')
    expect(started.code, started.err).toBe(0)
    const head = lab.git('rev-parse', 'HEAD')
    expect(started.out[0]).toBe(`started: release 1.0.0 on ${head.slice(0, 12)}; next: the release run, then tick each entry, then close`)
    expect(lab.read(`${NEXT}/_release.md`)).toMatch(new RegExp(`\\| start \\| 1\\.0\\.0 \\| [^|]+ \\| \\{"commit":"${head}"\\} \\| [0-9a-f]{16} \\|\\n$`))
    const run = lab.passRun()
    expect((await lab.run('tick', '--id', '12-1', '--evidence', `run:${run.id}`, '--evidence', 'test:tests/billing.test.mjs')).code).toBe(0)
    lab.say('I checked 13-1: the phone checkout works end to end')
    const ticked = await lab.run('tick', '--id', '13-1', '--evidence', 'quote:13-1: the phone checkout works end to end')
    expect(ticked, ticked.err).toMatchObject({ code: 0, out: ['ticked: 13-1'] })
    expect((await lab.run('status')).out).toEqual(['12-1 12-demo ticked the billing page', '13-1 13-other ticked checkout on a phone', 'entries: 0 open, 2 ticked'])
    const closed = await lab.run('close', '--version', '1.0.0')
    expect(closed, closed.err).toMatchObject({ code: 0, out: ['closed: release 1.0.0; 3 files moved to docs/releases/checks/1.0.0/'] })
    const done = lab.read('docs/releases/checks/1.0.0/_release.md')
    const last = /([0-9a-f]{16}) \|\n$/.exec(done)[1]
    expect(done).toMatch(/\| close \| 1\.0\.0 \|/)
    expect(lab.read(`${NEXT}/_release.md`)).toBe(`${FILE.headerOf('_release', last).join('\n')}\n`)
    expect(existsSync(join(lab.top, NEXT, `${EPIC}.md`))).toBe(false)
    expect(lab.read(`docs/releases/checks/1.0.0/${EPIC}.md`)).toMatch(/\| add \| 12-1 \|/)
    // nothing written outside docs/releases/checks/: the report and the handoff are as they were
    const changed = [lab.git('diff', '--name-only', 'HEAD'), lab.git('ls-files', '--others')].join('\n').split('\n')
    expect(changed.filter((path) => !path.startsWith('docs/releases/checks/'))).toEqual([])
    expect([lab.read('docs/releases/0.9.0.md'), lab.read('docs/releases/hotfix/HANDOFF.md')]).toEqual(['# report\n', '# handoff\n'])
    // after the close is committed, the next release starts from the carried hash
    const before = lab.git('rev-parse', 'HEAD')
    const after = lab.commit(null, '', 'close 1.0.0')
    expect(FILE.appendOnly(lab.top, before, after, lab.system)).toEqual([])
    expect(FILE.historyLines(lab.top, lab.system)).toEqual([])
    expect((await lab.run('start', '--version', '1.1.0')).code).toBe(0)
    expect(FILE.readChecklist(lab.top, null, lab.system).release.start).toMatchObject({ version: '1.1.0', commit: after })
    expect(FILE.parseFile('_release.md', lab.read(`${NEXT}/_release.md`)).follows).toBe(last)
  })

  it('start does not wait on open entries; close is refused while one is open, or with no passing release run (B-8)', async () => {
    const lab = new Lab()
    await lab.epic(EPIC, [ROUTE, MANUAL])
    expect((await lab.run('start', '--version', '1.0.0')).code).toBe(0)
    const open = await lab.run('close', '--version', '1.0.0')
    expect(open.code).toBe(1)
    expect(open.err).toMatch(/entry 12-1 \(12-demo\) is open: tick it first\nentry 12-2 \(12-demo\) is open/)
    const lab2 = new Lab()
    await lab2.epic(EPIC, [['--none', 'only the docs changed in this epic']])
    await lab2.run('start', '--version', '1.0.0')
    const none = await lab2.run('close', '--version', '1.0.0')
    expect(none.err).toMatch(/no passing release run of 1\.0\.0 on [0-9a-f]{12}/)
    lab2.passRun('1.0.0', lab2.git('rev-parse', 'HEAD'), { what: 'fail' })
    expect((await lab2.run('close', '--version', '1.0.0')).code).toBe(1)
    lab2.passRun()
    expect((await lab2.run('close', '--version', '1.0.0')).code).toBe(0)
    expect((await lab2.run('close', '--version', '1.0.0')).code).toBe(1)
  })

  it('B-8: close prints what a merged epic owes that the release run does not cover, and is refused', async () => {
    const lab = new Lab()
    await lab.epic(EPIC, [['--none', 'only the docs changed in this epic']])
    const commit = lab.git('rev-parse', 'HEAD')
    const own = { ...lab.system, cwd: () => lab.top }
    appendPart({ v: 1, time: '2026-12-24T09:00:00.000Z', epic: EPIC, commit, base: commit, part: 'screens', clean: true,
      exit: 0, signal: null, ranS: 1, command: 'c'.repeat(64), checks: 1, scope: 'shared', owed: 2 }, own)
    appendOwed({ epic: EPIC, commit, checks: ['billing walk'], reason: 'shared code changed' }, own)
    await lab.run('start', '--version', '1.0.0')
    lab.passRun()
    const owed = await lab.run('close', '--version', '1.0.0')
    expect(owed.code).toBe(1)
    expect(owed.err).toMatch(/not covered by release run a{11}0:\nchecks: the batch check of [0-9a-f]{12} owes 2 lines to the full run and the owed record holds 1/)
    expect(owed.err).not.toMatch(/owed to the full run: billing walk/) // the passing release run covers that line
    appendOwed({ epic: EPIC, commit, checks: ['billing walk'], reason: 'shared code changed' }, own)
    expect((await lab.run('close', '--version', '1.0.0')).code).toBe(0)
  })

  it('B-6: two epics add in parallel on their own integration branches, both merged: no conflict, both chains intact', async () => {
    const lab = new Lab()
    lab.git('checkout', '-q', '-b', `feature/epic-${EPIC}`)
    await lab.add(EPIC, ...ROUTE)
    lab.commit(null, '', '12')
    lab.git('checkout', '-q', 'main')
    lab.git('checkout', '-q', '-b', `feature/epic-${OTHER}`)
    await lab.add(OTHER, ...MANUAL)
    lab.commit(null, '', '13')
    lab.git('checkout', '-q', 'main')
    lab.git('merge', '-q', '--no-ff', `feature/epic-${EPIC}`, '-m', 'm12')
    lab.git('merge', '-q', '--no-ff', `feature/epic-${OTHER}`, '-m', 'm13')
    expect(FILE.readChecklist(lab.top, 'HEAD', lab.system).entries.map((one) => one.id)).toEqual(['12-1', '13-1'])
    expect(FILE.historyLines(lab.top, lab.system)).toEqual([])
  })
})

describe('DW-2, DW-3: the chain, readChecklist and appendOnly', () => {
  const twoRows = async () => {
    const lab = new Lab()
    await lab.epic(EPIC, [ROUTE, MANUAL])
    return lab
  }
  it('readChecklist refuses a broken chain (B-1), a changed header and a control character, naming the row', async () => {
    const lab = await twoRows()
    const text = lab.read(`${NEXT}/${EPIC}.md`)
    expect(FILE.readChecklist(lab.top, null, lab.system).entries).toHaveLength(2)
    // B-1: a row typed by hand with a valid-looking hash of the wrong text
    lab.write(`${NEXT}/${EPIC}.md`, `${text}| add | 12-3 | 2026-12-24T10:00:00.000Z | {"what":"x","verify":["route:/x"],"paths":[],"evidence":"test"} | 0123456789abcdef |\n`)
    expect(FILE.readChecklist(lab.top, null, lab.system).error).toBe(`${NEXT}/${EPIC}.md: the chain breaks at row 3 (12-3)`)
    const status = await lab.run('status')
    expect(status).toMatchObject({ code: 1, out: [] })
    expect(status.err).toMatch(/the chain breaks at row 3 \(12-3\)/)
    lab.write(`${NEXT}/${EPIC}.md`, text.replace('# Release checks: 12-demo', '# Release checks: 12-demo (edited)'))
    expect(FILE.readChecklist(lab.top, null, lab.system).error).toMatch(/its header was changed/)
    lab.write(`${NEXT}/${EPIC}.md`, text.replace('the billing page', 'the billing\u0007page'))
    expect(FILE.readChecklist(lab.top, null, lab.system).error).toMatch(/row 1 holds a control character/)
    lab.write(`${NEXT}/${EPIC}.md`, text.replace('the billing page', 'the billing pages'))
    expect(FILE.readChecklist(lab.top, null, lab.system).error).toMatch(/the chain breaks at row 1 \(12-1\)/)
    expect(FILE.readChecklist(lab.top, 'HEAD', lab.system).entries).toHaveLength(2) // HEAD's copy is intact
  })

  it('appendOnly names a deleted, an edited and a reordered row by entry id, even with the chain recomputed', async () => {
    const lab = await twoRows()
    const base = lab.git('rev-parse', 'HEAD')
    const rows = FILE.readChecklist(lab.top, null, lab.system).entries.map((one) => [one.row.op, one.id, one.row.data, one.row.time])
    const at = (text) => {
      lab.write(`${NEXT}/${EPIC}.md`, text)
      return lab.commit(null, '', 'hand edit')
    }
    const deleted = at(lab.forge(`${EPIC}.md`, [rows[1]]))
    expect(FILE.appendOnly(lab.top, base, deleted, lab.system)).toEqual([`checks: ${NEXT}/${EPIC}.md: row 12-1 (add) was removed`])
    const edited = at(lab.forge(`${EPIC}.md`, [['add', '12-1', { ...rows[0][2], verify: ['manual:x'] }, rows[0][3]], rows[1]]))
    expect(FILE.appendOnly(lab.top, base, edited, lab.system)).toEqual([`checks: ${NEXT}/${EPIC}.md: row 12-1 (add) was edited`])
    const moved = at(lab.forge(`${EPIC}.md`, [rows[1], rows[0]]))
    expect(FILE.appendOnly(lab.top, base, moved, lab.system)).toEqual([`checks: ${NEXT}/${EPIC}.md: row 12-1 (add) was moved`])
    // M3: start runs it over every default-ref commit since the last close, so the edits stay found
    const start = await lab.run('start', '--version', '1.0.0')
    expect(start.code).toBe(1)
    expect(start.err).toMatch(new RegExp(`row 12-1 \\(add\\) was removed \\(in ${deleted.slice(0, 12)}\\)`))
    expect(start.err.split('\n').filter((line) => line.startsWith('checks: ')).map((line) => line.slice(-13, -1)))
      .toEqual([moved, edited, deleted].map((sha) => sha.slice(0, 12))) // each commit against its parent
    const gone = at('')
    expect(FILE.appendOnly(lab.top, moved, gone, lab.system)[0]).toMatch(/row 12-2 \(add\) was removed/)
  })

  it('a closed folder counts only through close: a file moved to a <v>/ by hand, or a closed file changed, is found', async () => {
    const lab = await twoRows()
    const base = lab.git('rev-parse', 'HEAD')
    lab.write(`docs/releases/checks/1.0.0/${EPIC}.md`, lab.read(`${NEXT}/${EPIC}.md`))
    rmSync(join(lab.top, NEXT, `${EPIC}.md`))
    const moved = lab.commit(null, '', 'moved by hand')
    expect(FILE.appendOnly(lab.top, base, moved, lab.system)).toEqual([`checks: ${NEXT}/${EPIC}.md: row 12-1 (add) was removed`])
    lab.write(`docs/releases/checks/1.0.0/${EPIC}.md`, 'changed\n')
    const changed = lab.commit(null, '', 'closed file changed')
    expect(FILE.appendOnly(lab.top, moved, changed, lab.system)).toEqual([`checks: docs/releases/checks/1.0.0/${EPIC}.md: a closed file was changed or removed`])
  })
})

describe('DW-4, DW-5: add, correct and status', () => {
  it('add prints ids unique inside the epic file; --paths and --none are kept; status prints one line an entry', async () => {
    const lab = new Lab()
    lab.git('checkout', '-q', '-b', `feature/epic-${EPIC}`)
    expect(await lab.add(EPIC, ...ROUTE)).toBe('12-1')
    expect(await lab.add(EPIC, '--none', 'nothing else to check here')).toBe('12-2')
    expect(await lab.add(EPIC, '--what', 'two items', '--verify', 'flow:signup,device:iphone', '--evidence', 'log-line')).toBe('12-3')
    const entries = FILE.readChecklist(lab.top, null, lab.system).entries
    expect(entries.map(({ id, state, verify, paths, evidence }) => ({ id, state, verify, paths, evidence }))).toEqual([
      { id: '12-1', state: 'open', verify: ['route:/billing'], paths: ['app/**'], evidence: 'test' },
      { id: '12-2', state: 'none', verify: [], paths: [], evidence: null },
      { id: '12-3', state: 'open', verify: ['flow:signup', 'device:iphone'], paths: [], evidence: 'log-line' },
    ])
    expect((await lab.run('status', '--epic', EPIC)).out).toEqual(['12-1 12-demo open the billing page',
      '12-2 12-demo none nothing else to check here', '12-3 12-demo open two items', 'entries: 2 open, 0 ticked'])
    expect((await lab.run('status', '--epic', OTHER)).out).toEqual(['entries: 0 open, 0 ticked'])
    for (const reason of ['too short', 'x'.repeat(301)]) expect((await lab.run('add', '--epic', EPIC, '--none', reason)).code).toBe(2)
  })

  it('B-7: add from a story worktree or from the default branch is refused; an epic with no folder too', async () => {
    const lab = new Lab()
    const main = await lab.run('add', '--epic', EPIC, ...ROUTE)
    expect(main).toMatchObject({ code: 1 })
    expect(main.err).toMatch(/add runs only in a worktree on 12-demo's integration branch; this one is on main/)
    lab.git('branch', `feature/epic-${EPIC}`)
    const story = join(lab.dir, 'story')
    lab.git('worktree', 'add', '-q', '-b', 'story/12.1-billing', story, `feature/epic-${EPIC}`)
    const fromStory = await RC.main(['add', '--epic', EPIC, ...ROUTE], { ...lab.system, cwd: () => story, out: () => {}, err: () => {} })
    expect(fromStory).toBe(1)
    expect(existsSync(join(story, NEXT))).toBe(false)
    lab.git('checkout', '-q', '-b', 'feature/epic-14-none')
    expect((await lab.run('add', '--epic', '14-none', ...ROUTE)).err).toMatch(/there is no docs\/epics\/14-none/)
    expect(existsSync(join(lab.top, NEXT))).toBe(false)
  })

  it('correct supersedes the fields; on an entry on a default ref it only adds --verify and --paths items (B-5)', async () => {
    const lab = new Lab()
    lab.git('checkout', '-q', '-b', `feature/epic-${EPIC}`)
    await lab.add(EPIC, ...ROUTE)
    const fixed = await lab.run('correct', '--id', '12-1', '--why', 'the page moved to /pay', '--verify', 'route:/pay', '--what', 'the pay page')
    expect(fixed).toMatchObject({ code: 0, out: ['corrected: 12-1'] })
    expect(FILE.readChecklist(lab.top, null, lab.system).entries[0]).toMatchObject({ what: 'the pay page', verify: ['route:/pay'] })
    lab.commit(null, '', 'checks')
    lab.git('checkout', '-q', 'main')
    lab.git('merge', '-q', '--no-ff', `feature/epic-${EPIC}`, '-m', 'merge')
    const swap = await lab.run('correct', '--id', '12-1', '--why', 'a manual check is enough', '--verify', 'manual:x')
    expect(swap.code).toBe(1)
    expect(swap.err).toMatch(/12-1 is on a default ref: correct may not drop or swap verify route:\/pay/)
    expect((await lab.run('correct', '--id', '12-1', '--why', 'say it differently', '--what', 'x')).err).toMatch(/may only add --verify and --paths items/)
    expect((await lab.run('correct', '--id', '12-1', '--why', 'the phone too please', '--verify', 'route:/pay,device:iphone')).code).toBe(0)
    expect(FILE.readChecklist(lab.top, null, lab.system).entries[0].verify).toEqual(['route:/pay', 'device:iphone'])
    expect((await lab.run('correct', '--id', '12-9', '--why', 'there is no such entry')).code).toBe(2) // nothing to correct
    expect((await lab.run('correct', '--id', '12-9', '--why', 'there is no such entry', '--what', 'x')).err).toMatch(/there is no entry 12-9/)
  })
})

describe('DW-7: tick, after start and the release run, by the evidence of its kind', () => {
  /** Epic 12's entries, each of one evidence kind, merged and started. In the real order (F-H7): the test is committed
   * before the entries are added; the screenshot and the live-row file after them. */
  const started = async () => {
    const lab = new Lab()
    lab.write('docs/shots/old.png', 'png')
    lab.commit('tests/billing.test.mjs', 'test\n')
    await lab.epic(EPIC, [ROUTE, MANUAL,
      ['--what', 'home screen', '--verify', 'screen:/home', '--evidence', 'screenshot'],
      ['--what', 'signup flow', '--verify', 'flow:signup', '--evidence', 'log-line'],
      ['--what', 'the phone row', '--verify', 'device:iphone', '--evidence', 'live-row']], () => {
      lab.write('docs/shots/home.png', 'png')
      lab.commit('docs/proof.md', '| R1 | PASS | the phone row |\n| R2 | FAIL | x |\n')
    })
    expect((await lab.run('start', '--version', '1.0.0')).code).toBe(0)
    return lab
  }
  it('B-2: tick right after add, with no start, is refused', async () => {
    const lab = new Lab()
    await lab.epic(EPIC, [ROUTE])
    const early = await lab.run('tick', '--id', '12-1', '--evidence', 'test:tests/old.test.mjs')
    expect(early.code).toBe(1)
    expect(early.err).toMatch(/no start row: tick follows start --version <v> and the release run/)
  })

  it('B-3: a route entry needs a passing release run on the start commit: a test file, another commit or a red run is refused', async () => {
    const lab = await started()
    const noRun = await lab.run('tick', '--id', '12-1', '--evidence', 'test:tests/billing.test.mjs')
    expect(noRun.err).toMatch(/no passing release run of 1\.0\.0 on [0-9a-f]{12}: tick after the release run/)
    const other = lab.passRun('1.0.0', lab.git('rev-parse', 'HEAD~1'))
    const red = lab.passRun('1.0.0', lab.git('rev-parse', 'HEAD'), { what: 'fail' })
    expect((await lab.run('tick', '--id', '12-1', '--evidence', 'test:tests/billing.test.mjs')).err).toMatch(/no passing release run/)
    const good = lab.passRun()
    expect((await lab.run('tick', '--id', '12-1', '--evidence', 'test:tests/billing.test.mjs')).err).toMatch(/entry 12-1 needs --evidence run:\.\./)
    for (const id of [other.id, red.id]) {
      const ran = await lab.run('tick', '--id', '12-1', '--evidence', `run:${id}`, '--evidence', 'test:tests/billing.test.mjs')
      expect(ran.err).toMatch(new RegExp(`${id} is not a passing release run of 1\\.0\\.0`))
    }
    expect((await lab.run('tick', '--id', '12-1', '--evidence', `run:${good.id}`, '--evidence', 'test:tests/billing.test.mjs')).code).toBe(0)
    expect((await lab.run('tick', '--id', '12-1', '--evidence', `run:${good.id}`, '--evidence', 'test:tests/billing.test.mjs')).err).toMatch(/already ticked/)
  })

  it('B-4: a screenshot whose last commit is older than the entry (a file touched), a test outside the repo, not a test, or a link: refused', async () => {
    const lab = await started()
    const run = lab.passRun()
    const tick = (path) => lab.run('tick', '--id', '12-1', '--evidence', `run:${run.id}`, '--evidence', `test:${path}`)
    utimesSync(join(lab.top, 'docs/shots/old.png'), new Date(), new Date())
    expect((await lab.run('tick', '--id', '12-3', '--evidence', `run:${run.id}`, '--evidence', 'screenshot:docs/shots/old.png')).err)
      .toMatch(/docs\/shots\/old\.png's last commit [0-9a-f]{12} does not descend from the entry's commit/)
    expect((await tick('../outside.test.mjs')).err).toMatch(/is not a path inside the repo/)
    expect((await tick('app/billing.js')).err).toMatch(/app\/billing\.js is not a test file/)
    lab.git('checkout', '-q', '-b', 'side')
    symlinkSync('billing.test.mjs', join(lab.top, 'tests/link.test.mjs'))
    lab.commit(null, '', 'a link')
    lab.git('checkout', '-q', 'main')
    lab.git('merge', '-q', 'side')
    await lab.run('start', '--version', '1.0.0')
    const again = lab.passRun()
    expect((await lab.run('tick', '--id', '12-1', '--evidence', `run:${again.id}`, '--evidence', 'test:tests/link.test.mjs')).err).toMatch(/tests\/link\.test\.mjs is a link/)
    expect((await lab.run('tick', '--id', '12-1', '--evidence', `run:${again.id}`, '--evidence', 'test:tests/billing.test.mjs')).code).toBe(0)
  })

  it('L4: a screenshot under docs/, a text of the run\'s log, a PASS row, and an owner quote newer than the start row', async () => {
    const lab = await started()
    const run = lab.passRun()
    lab.logs[run.id] = 'shard 1: signup flow passed in 3.2 s\n'
    const tick = (id, ...evidence) => lab.run('tick', '--id', id, ...evidence.flatMap((one) => ['--evidence', one]))
    expect((await tick('12-3', `run:${run.id}`, 'screenshot:app/billing.js')).err).toMatch(/is not a \.png, \.jpg or \.webp under docs\//)
    expect((await tick('12-3', `run:${run.id}`, 'screenshot:docs/shots/home.png')).code).toBe(0)
    expect((await tick('12-4', `run:${run.id}`, `log-line:${run.id}:signup flow failed`)).err).toMatch(/does not hold that text/)
    expect((await tick('12-4', `run:${run.id}`, `log-line:${run.id}:signup flow passed`)).code).toBe(0)
    expect((await tick('12-5', `run:${run.id}`, 'live-row:R2@docs/proof.md')).err).toMatch(/has no PASS line of R2/)
    expect((await tick('12-5', `run:${run.id}`, 'live-row:R1@docs/proof.md')).code).toBe(0)
    expect((await tick('12-2', 'quote:12-2 the phone checkout works')).err).toMatch(/no owner message newer than the start row holds that quote/)
    lab.say('yes, 12-2 the phone checkout works')
    expect((await tick('12-2', 'quote:12-2 the phone checkout works')).code).toBe(0)
    expect((await lab.run('status')).out.at(-1)).toBe('entries: 1 open, 4 ticked')
  })

  it('S-L4: a manual tick\'s quote holds the entry id as a word; an owner message without it, or with another id, does not tick', async () => {
    const lab = await started()
    lab.passRun()
    lab.say('yes, the phone checkout works; and 12-21 too')
    for (const quote of ['quote:the phone checkout works', 'quote:and 12-21 too', 'quote:x12-2 phone checkout']) {
      const ran = await lab.run('tick', '--id', '12-2', '--evidence', quote)
      expect([quote, ran.code, ran.err]).toEqual([quote, 1, expect.stringMatching(/the quote does not name entry 12-2: quote owner words that hold the id/)])
    }
    lab.say('12-2: the phone checkout works for me')
    expect((await lab.run('tick', '--id', '12-2', '--evidence', 'quote:12-2: the phone checkout works')).code).toBe(0)
  })

  it('F-H7: a test committed before the entry was added (the usual order) ticks; a test the start commit does not hold is refused', async () => {
    const lab = new Lab()
    lab.commit('tests/early.test.mjs', 'test\n')
    await lab.epic(EPIC, [ROUTE])
    lab.git('checkout', '-q', '-b', 'later')
    lab.commit('tests/later.test.mjs', 'test\n')
    lab.git('checkout', '-q', 'main')
    expect((await lab.run('start', '--version', '1.0.0')).code).toBe(0)
    const run = lab.passRun()
    const tick = (path) => lab.run('tick', '--id', '12-1', '--evidence', `run:${run.id}`, '--evidence', `test:${path}`)
    expect((await tick('tests/later.test.mjs')).err).toMatch(/tests\/later\.test\.mjs is not a tracked file at [0-9a-f]{12}/)
    const ticked = await tick('tests/early.test.mjs')
    expect(ticked.code, ticked.err).toBe(0)
  })

  it('an owner quote older than the start row does not count', async () => {
    const lab = new Lab()
    await lab.epic(EPIC, [MANUAL])
    lab.say('12-1: the phone checkout works for me')
    await lab.run('start', '--version', '1.0.0')
    lab.passRun()
    const old = await lab.run('tick', '--id', '12-1', '--evidence', 'quote:12-1: the phone checkout works')
    expect([old.code, old.err]).toEqual([1, expect.stringMatching(/no owner message newer than the start row holds that quote/)])
  })
})

describe('DW-6, DW-9: start\'s checks and the writes', () => {
  it('start is refused while a file is broken or not committed', async () => {
    const lab = new Lab()
    await lab.epic(EPIC, [ROUTE])
    const text = lab.read(`${NEXT}/${EPIC}.md`)
    lab.write(`${NEXT}/${EPIC}.md`, text.replace('billing', 'b1lling'))
    expect((await lab.run('start', '--version', '1.0.0')).err).toMatch(/the checklist is broken: .*the chain breaks at row 1 \(12-1\)/)
    lab.write(`${NEXT}/${EPIC}.md`, text)
    writeFileSync(join(lab.top, 'docs/releases/checks/stray.md'), 'x\n')
    expect((await lab.run('start', '--version', '1.0.0')).err).toMatch(/has changes that are not committed/)
    rmSync(join(lab.top, 'docs/releases/checks/stray.md'))
    expect((await lab.run('start', '--version', '1.0.0')).code).toBe(0)
  })

  it('F-L4: a dot-file in next/ (.DS_Store) is no checklist file: start, tick, status and close go on and leave it', async () => {
    const lab = new Lab()
    await lab.epic(EPIC, [MANUAL])
    writeFileSync(join(lab.top, NEXT, '.DS_Store'), 'Bud1\0\0')
    writeFileSync(join(lab.top, NEXT, '._12-demo.md'), 'x\0')
    const started = await lab.run('start', '--version', '1.0.0')
    expect(started.code, started.err).toBe(0)
    lab.passRun()
    lab.say('12-1 works on the phone, checked')
    expect((await lab.run('tick', '--id', '12-1', '--evidence', 'quote:12-1 works on the phone')).code).toBe(0)
    expect((await lab.run('status')).out.at(-1)).toBe('entries: 0 open, 1 ticked')
    const closed = await lab.run('close', '--version', '1.0.0')
    expect(closed, closed.err).toMatchObject({ code: 0, out: ['closed: release 1.0.0; 2 files moved to docs/releases/checks/1.0.0/'] })
    expect(existsSync(join(lab.top, NEXT, '.DS_Store'))).toBe(true)
  })

  it('B-9: docs/releases/checks a link to a folder outside the repo: every write refused, nothing written', async () => {
    const lab = new Lab()
    const outside = join(lab.dir, 'outside')
    mkdirSync(outside)
    lab.git('checkout', '-q', '-b', `feature/epic-${EPIC}`)
    mkdirSync(join(lab.top, 'docs/releases'), { recursive: true })
    symlinkSync(outside, join(lab.top, 'docs/releases/checks'))
    const ran = await lab.run('add', '--epic', EPIC, ...ROUTE)
    expect(ran.code).toBe(1)
    expect(ran.err).toMatch(/docs\/releases\/checks is a link/)
    expect((await lab.run('start', '--version', '1.0.0')).code).toBe(1)
    expect(spawnSync('ls', ['-A', outside], { encoding: 'utf8' }).stdout).toBe('')
  })

  it('a file that is a link is refused; folders are made 0755; a row is one appended write', async () => {
    const lab = new Lab()
    lab.git('checkout', '-q', '-b', `feature/epic-${EPIC}`)
    await lab.add(EPIC, ...ROUTE)
    for (const folder of ['docs/releases', 'docs/releases/checks', NEXT]) expect(statSync(join(lab.top, folder)).mode & 0o777).toBe(0o755)
    const target = join(lab.dir, 'target.md')
    writeFileSync(target, lab.read(`${NEXT}/${EPIC}.md`))
    rmSync(join(lab.top, NEXT, `${EPIC}.md`))
    symlinkSync(target, join(lab.top, NEXT, `${EPIC}.md`))
    const ran = await lab.run('add', '--epic', EPIC, ...MANUAL)
    expect(ran.code).toBe(1)
    expect(ran.err).toMatch(/12-demo\.md is a link/)
    expect(readFileSync(target, 'utf8').split('\n').filter((line) => line.startsWith('| add')).length).toBe(1)
    const source = readFileSync(join(CORE, 'release-checks-file.mjs'), 'utf8')
    expect(source).toMatch(/O_RDWR \| constants\.O_APPEND \| constants\.O_NOFOLLOW/)
  })
})

describe('DW-10: exit codes', () => {
  it('B-10: a --what of 10 KB, or holding | or a line break, is a bad argument (exit 2), and nothing is written', async () => {
    const lab = new Lab()
    lab.git('checkout', '-q', '-b', `feature/epic-${EPIC}`)
    for (const what of ['x'.repeat(10 * 1024), 'a | b', 'a\nb']) {
      const ran = await lab.run('add', '--epic', EPIC, '--what', what, '--verify', 'route:/x', '--evidence', 'test')
      expect(ran.code).toBe(2)
      expect(ran.err).toMatch(/^release-checks: --what must be 1 to 300 characters, with no control character, line break or \|\nusage:/)
    }
    for (const args of [['nope'], [], ['add', '--epic', EPIC], ['add', '--epic', EPIC, '--none', 'ten chars ok', '--what', 'x'],
      ['add', '--epic', EPIC, '--what', 'x', '--verify', 'web:/x', '--evidence', 'test'], ['start'], ['start', '--version', 'next'],
      ['tick', '--id', '12-1', '--evidence', 'nope:x'], ['tick', '--id', '12-1', '--evidence', 'run:abc'], ['status', '--epic', EPIC, '--epic', EPIC]]) {
      expect((await lab.run(...args)).code, args.join(' ')).toBe(2)
    }
    expect(existsSync(join(lab.top, 'docs/releases'))).toBe(false)
  })

  it('from its file, as a person runs it: 0 done; 2 when it is not started from its file', () => {
    const lab = new Lab()
    const env = { PATH: process.env.PATH, HOME: lab.dir, SAEN_STATE_DIR: lab.state }
    const ran = spawnSync(process.execPath, [SCRIPT, 'status'], { cwd: lab.top, env, encoding: 'utf8' })
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.stdout).toBe('entries: 0 open, 0 ticked\n')
    const piped = spawnSync(process.execPath, ['--input-type=module'], { cwd: CORE, env, encoding: 'utf8', input: readFileSync(SCRIPT, 'utf8') })
    expect(piped.status).toBe(2)
    expect(piped.stderr).toMatch(/^release-checks: start this script from its file, by its full name/)
  })
})
