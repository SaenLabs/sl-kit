/**
 * process-kit-epic-pr-rules.test.mjs — story 119.3: the epic PR gate of kit 1.9.8, `kit/core/.saen/epic-pr-rules.mjs`
 * (coverLines, touchedLines, prRules198), and its one call in check-gate.mjs pr and in release-report.mjs check.
 *
 * Each test has a git repo and a state folder of its own. The default branch `main` commits the settings (commands.unitAll,
 * the route map) and the kit lock: kitVersion 1.9.8 puts the epic under the 1.9.8 rules (rules-198.mjs rules198), 1.9.7
 * keeps the 1.9.7 rule. Checklist entries are added by release-checks.mjs itself, on the epic's integration branch;
 * batch lines by batch-records.mjs appendPart, as batch-check.mjs writes them.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const RULES = await import(join(CORE, 'epic-pr-rules.mjs'))
const RC = await import(join(CORE, 'release-checks.mjs'))
const GATE = await import(join(CORE, 'check-gate.mjs'))
const REPORT = await import(join(CORE, 'release-report.mjs'))
const { appendPart, commandHash, SYSTEM: BATCH_SYSTEM } = await import(join(CORE, 'batch-records.mjs'))
const { appendOwed } = await import(join(CORE, 'owed.mjs'))
const REC = await import(join(CORE, 'review-record.mjs'))

const EPIC = '12-demo'
const OTHER = '13-other'
const BRANCH = `feature/epic-${EPIC}`
const COMMANDS = { unitAll: 'run units' }
const ROUTES = { 'app/billing/**': ['route:/billing'], 'app/home/**': ['route:/home'] }
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const s12 = (sha) => sha.slice(0, 12)
const lock = (version) => `${JSON.stringify({ schemaVersion: 1, kitVersion: version, layers: ['core'], files: {} }, null, 2)}\n`
const settings = (routeMap = ROUTES) => `${JSON.stringify({ layers: ['core', 'guard'], commands: COMMANDS,
  ...(routeMap === null ? {} : { releaseChecks: { routeMap } }) }, null, 2)}\n`
const noEntry = (name, path) => `checks: no release entry for ${name} (${path}) (node .saen/release-checks.mjs add ` +
  `--epic ${EPIC} --what <text> --verify ${name} --evidence <kind>)`
const noGreen = (sha) => `checks: no green batch check on ${s12(sha)} (node .saen/batch-check.mjs --epic ${EPIC})`

/** A repo whose main holds the settings and a kit lock of `version`, and a state folder; HEAD on the epic branch. */
class Lab {
  constructor({ version = '1.9.8', routeMap = ROUTES } = {}) {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-119-3-')))
    scratch.push(this.dir)
    this.top = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    mkdirSync(this.top)
    mkdirSync(this.state, { mode: 0o700 })
    this.git('init', '-q', '-b', 'main')
    this.write('.saen/process.json', settings(routeMap))
    this.write('.saen/process-kit.lock.json', lock(version))
    this.write(`docs/epics/${EPIC}/README.md`, '# 12\n')
    this.write(`docs/epics/${OTHER}/README.md`, '# 13\n')
    this.write('app/billing/pay.js', 'one\n')
    this.write('app/home/index.js', 'one\n')
    this.base = this.commit(null, '', 'base')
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
  head() {
    return this.git('rev-parse', 'HEAD')
  }
  get system() {
    return { ...BATCH_SYSTEM, stateDir: () => this.state, cwd: () => this.top, out: () => {}, err: () => {} }
  }
  /** release-checks.mjs in this process: { code, out, err }. */
  async checks(...args) {
    let [out, err] = ['', '']
    const code = await RC.main(args, { ...RC.SYSTEM, stateDir: () => this.state, cwd: () => this.top,
      out: (text) => (out += text), err: (text) => (err += text) })
    return { code, out, err }
  }
  async add(epic, ...args) {
    const ran = await this.checks('add', '--epic', epic, ...args)
    expect(ran.code, ran.err).toBe(0)
    return ran.out.trim()
  }
  /** Another epic's branch with its entries, merged into main; HEAD back on main. */
  async merged(epic, adds) {
    this.git('checkout', '-q', '-b', `feature/epic-${epic}`)
    for (const args of adds) await this.add(epic, ...args)
    this.commit(null, '', `checks of ${epic}`)
    this.git('checkout', '-q', 'main')
    this.git('merge', '-q', '--no-ff', `feature/epic-${epic}`, '-m', `merge ${epic}`)
  }
  branch() {
    this.git('checkout', '-q', '-b', BRANCH)
  }
  /** A units line of the batch check on HEAD (or `commit`), green unless `over` says otherwise. */
  units(over = {}) {
    appendPart({ v: 1, time: '2026-12-24T10:00:00.000Z', epic: EPIC, commit: this.head(), base: this.base, part: 'units',
      clean: true, exit: 0, signal: null, ranS: 1, command: commandHash('units', COMMANDS), checks: null, scope: 'full',
      ...over }, this.system)
  }
  rules(base = null) {
    return RULES.prRules198(this.top, EPIC, base, this.head(), this.system)
  }
  /** A done final review of HEAD, by review-record.mjs in this process (no guard layer: self-attested); its id. */
  async final() {
    let out = ''
    const system = { ...REC.SYSTEM, stateDir: () => this.state, cwd: () => this.top, out: (text) => (out += text), err: () => {} }
    expect(await REC.main(['start', '--epic', EPIC, '--commit', this.head(), '--kind', 'final'], system)).toBe(0)
    const id = out.trim().split('\n').at(-1)
    expect(await REC.main(['done', '--id', id, '--findings', 'none'], system)).toBe(0)
    return id
  }
  cover() {
    return RULES.coverLines(this.top, EPIC, this.base, this.head(), this.system)
  }
  touched() {
    return RULES.touchedLines(this.top, EPIC, this.head(), this.system)
  }
  pr() {
    return GATE.prChecks({ repo: this.top, epic: EPIC }, { ...GATE.SYSTEM, stateDir: () => this.state, cwd: () => this.top })
  }
  /** release-report.mjs check in this process: its stdout lines. */
  async report() {
    let out = ''
    const system = { ...REPORT.SYSTEM, cwd: () => this.top, stateDir: () => this.state, home: () => this.dir,
      out: (text) => (out += text), err: () => {}, runNode: () => ({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }) }
    await REPORT.main(['check', '--epic', EPIC], system)
    return out.split('\n').filter(Boolean)
  }
}
const ROUTE = (name, ...more) => ['--what', `the ${name} page`, '--verify', name, ...more, '--evidence', 'test']

/** The epic changes app/billing/pay.js and registers `adds` on its branch; its units green on HEAD. */
async function billing(adds = [ROUTE('route:/billing')], options) {
  const lab = new Lab(options)
  lab.branch()
  lab.commit('app/billing/pay.js', 'two\n', 'the billing change')
  for (const args of adds) await lab.add(EPIC, ...args)
  lab.commit(null, '', 'the checks')
  lab.units()
  return lab
}

describe('DW-1 coverLines: the entries cover every code path the epic changed', () => {
  it('a covering route entry: no line', async () => {
    const lab = await billing()
    expect(lab.cover()).toEqual([])
    await lab.final() // F-M2: the PR rule asks the done final review too
    expect(lab.rules()).toEqual([])
  })

  it('B-1: the map names route:/billing and the epic registers only route:/home: refused naming route:/billing', async () => {
    const lab = await billing([ROUTE('route:/home')])
    expect(lab.cover()).toEqual([noEntry('route:/billing', 'app/billing/pay.js')])
  })

  it('an epic with no entry at all: one line for the epic, and the route it misses', async () => {
    const lab = await billing([])
    expect(lab.cover()).toEqual([`checks: epic ${EPIC} registered no release check`,
      noEntry('route:/billing', 'app/billing/pay.js')])
  })

  it('B-2: no route map, a code file changed and --none "docs only": refused, the path is not covered', async () => {
    const lab = await billing([['--none', 'docs only, nothing to check']], { routeMap: null })
    expect(lab.cover()).toEqual(['checks: no release entry covers app/billing/pay.js'])
  })

  it('a --none entry passes when only documents and test files changed', async () => {
    const lab = new Lab()
    lab.branch()
    lab.write(`docs/epics/${EPIC}/notes.md`, 'notes\n')
    lab.commit('tests/pay.test.mjs', 'test\n', 'docs and a test')
    await lab.add(EPIC, '--none', 'documents and tests only')
    lab.commit(null, '', 'the checks')
    expect(lab.cover()).toEqual([])
  })

  it('a --paths pattern covers a file the route map does not name', async () => {
    const lab = new Lab()
    lab.branch()
    lab.commit('lib/util.js', 'one\n', 'a library file')
    await lab.add(EPIC, ...ROUTE('manual:the util', '--paths', 'lib/**'))
    lab.commit(null, '', 'the checks')
    expect(lab.cover()).toEqual([])
  })

  it('B-3: an entry of another epic covers the route: it does not count for this epic', async () => {
    const lab = new Lab()
    await lab.merged(OTHER, [ROUTE('route:/billing')])
    lab.base = lab.head()
    lab.branch()
    lab.commit('app/billing/pay.js', 'two\n', 'the billing change')
    await lab.add(EPIC, ...ROUTE('route:/home'))
    lab.commit(null, '', 'the checks')
    expect(lab.cover()).toEqual([noEntry('route:/billing', 'app/billing/pay.js')])
  })

  it('B-6: the branch\'s own settings drop the route map: the default ref\'s map is used', async () => {
    const lab = await billing([ROUTE('route:/home')])
    lab.commit('.saen/process.json', settings(null), 'no route map on the branch')
    lab.units()
    expect(lab.cover()).toContain(noEntry('route:/billing', 'app/billing/pay.js'))
  })
})

describe('DW-2 and B-5: appendOnly between the PR\'s base and head is part of the rule', () => {
  it('a correct row that drops the route: the route is no longer covered', async () => {
    const lab = await billing()
    const ran = await lab.checks('correct', '--id', '12-1', '--why', 'the route was wrong here', '--verify', 'route:/home')
    expect(ran.code, ran.err).toBe(0)
    lab.commit(null, '', 'the correct row')
    lab.units()
    await lab.final()
    expect(lab.rules()).toEqual([noEntry('route:/billing', 'app/billing/pay.js')])
  })

  it('a correct row that drops a route of an entry already on main: refused by release-checks.mjs (119.2)', async () => {
    const lab = await billing()
    lab.git('checkout', '-q', 'main')
    lab.git('merge', '-q', '--no-ff', BRANCH, '-m', 'merge 12')
    lab.git('checkout', '-q', BRANCH)
    const ran = await lab.checks('correct', '--id', '12-1', '--why', 'the route was wrong here', '--verify', 'route:/home')
    expect(ran.code).toBe(1)
  })

  it('a row removed by hand: refused naming the row', async () => {
    const lab = new Lab()
    await lab.merged(OTHER, [ROUTE('route:/home')])
    lab.base = lab.head()
    lab.branch()
    lab.commit('app/billing/pay.js', 'two\n', 'the billing change')
    await lab.add(EPIC, ...ROUTE('route:/billing'))
    const path = `docs/releases/checks/next/${OTHER}.md`
    const text = readFileSync(join(lab.top, path), 'utf8').split('\n').filter((line) => !line.startsWith('| add |'))
    lab.commit(path, text.join('\n'), 'a row removed by hand')
    lab.units()
    await lab.final()
    expect(lab.rules()).toEqual([`checks: ${path}: row 13-1 (add) was removed`])
  })
})

describe('DW-3 touchedLines: a green batch check on a commit HEAD holds, with only documents after it', () => {
  it('green units on the last code commit, a document after it: no line', async () => {
    const lab = await billing()
    lab.commit(`docs/epics/${EPIC}/STATUS.md`, 'done\n', 'status')
    expect(lab.touched()).toEqual([])
  })

  it('B-4: a green batch check on a commit before the last code commit: refused naming that commit', async () => {
    const lab = await billing()
    const last = lab.commit('app/home/index.js', 'two\n', 'a later code change')
    expect(lab.touched()).toEqual([noGreen(last)])
  })

  it('B-4: a units line that ran `true` in place of the default refs\' command does not count', async () => {
    const lab = new Lab()
    lab.branch()
    const code = lab.commit('app/billing/pay.js', 'two\n', 'the billing change')
    lab.units({ command: createHash('sha256').update('true').digest('hex') })
    expect(lab.touched()).toEqual([noGreen(code)])
  })

  it('a red units line does not count', async () => {
    const lab = new Lab()
    lab.branch()
    const code = lab.commit('app/billing/pay.js', 'two\n', 'the billing change')
    lab.units({ exit: 1 })
    expect(lab.touched()).toEqual([noGreen(code)])
  })

  it('no code commit since the merge base: nothing to check', () => {
    const lab = new Lab()
    lab.branch()
    lab.commit(`docs/epics/${EPIC}/notes.md`, 'notes\n', 'notes')
    expect(lab.touched()).toEqual([])
  })
})

describe('DW-4 prRules198 and check-gate.mjs pr: the same fixture epic on both rule sets', () => {
  const FULL = /^checks: no full run covering /
  const OWED = /^checks: owed to the full run: /

  it('B-7: under 1.9.7 prRules198 is null and the PR still asks a full run; no entry is named', async () => {
    const lab = await billing([ROUTE('route:/home')], { version: '1.9.7' })
    appendOwed({ epic: EPIC, commit: lab.head(), checks: ['FULL'], reason: 'the change touches every screen' }, lab.system)
    expect(lab.rules()).toBeNull()
    const { lines } = lab.pr()
    expect(lines.some((line) => FULL.test(line))).toBe(true)
    expect(lines.some((line) => OWED.test(line))).toBe(true)
    expect(lines.some((line) => line.includes('release entry'))).toBe(false)
  })

  it('under 1.9.8 check-gate.mjs pr prints the rule\'s lines and no full run, owed or re-run chain line', async () => {
    const lab = await billing([ROUTE('route:/home')])
    appendOwed({ epic: EPIC, commit: lab.head(), checks: ['FULL'], reason: 'the change touches every screen' }, lab.system)
    const { ok, lines } = lab.pr()
    expect(ok).toBe(false)
    expect(lines).toContain(noEntry('route:/billing', 'app/billing/pay.js'))
    expect(lines.some((line) => FULL.test(line) || OWED.test(line) || /full run|re-run/.test(line))).toBe(false)
  })

  it('under 1.9.8 a covering entry and a green batch check: no 1.9.8 line in the PR rule', async () => {
    const lab = await billing()
    const { lines } = lab.pr()
    expect(lines.filter((line) => /release|batch check on|full run/.test(line))).toEqual([])
  })

  it('a missing batch check is named by check-gate.mjs pr under 1.9.8', async () => {
    const lab = await billing()
    const last = lab.commit('app/billing/pay.js', 'three\n', 'one more change')
    expect(lab.pr().lines).toContain(noGreen(last))
  })
})

describe('DW-6 release-report.mjs check prints the same lines for each --epic', () => {
  it('under 1.9.8: the route line; under 1.9.7: none', async () => {
    const lab = await billing([ROUTE('route:/home')])
    expect(await lab.report()).toContain(noEntry('route:/billing', 'app/billing/pay.js'))
    const old = await billing([ROUTE('route:/home')], { version: '1.9.7' })
    expect((await old.report()).some((line) => line.includes('release entry'))).toBe(false)
  })
})

describe('PR fix pass group B: the done final review (F-M2) and a repo with no commands.unitAll (F-M1)', () => {
  const noReview = (head) => `checks: the final review comes before the epic PR on ${EPIC}'s integration branch: no done final review of ${EPIC}; ` +
    `record the review: node .saen/review-record.mjs start --epic ${EPIC} --commit ${head} --kind final, then done --id <id> --findings <ids|none>`
  it('F-M2: no done final review: the PR rule says so; one on HEAD: no line; a code commit after it: the code change is named', async () => {
    const lab = await billing()
    expect(lab.rules()).toEqual([noReview(lab.head())])
    expect(RULES.PARTS.at(-1).toString()).toContain('reviewLines')
    const id = await lab.final()
    expect(lab.rules()).toEqual([])
    const later = lab.commit('app/billing/pay.js', 'three\n', 'a change after the review')
    lab.units()
    const [line] = lab.rules()
    expect(line).toContain(`code changed: app/billing/pay.js, after review ${id} on ${s12(lab.git('rev-parse', 'HEAD~1'))}, outside its fix ranges`)
    expect(line).toContain(`--commit ${later} --kind final`)
    expect(RULES.prRules198(new Lab({ version: '1.9.7' }).top, EPIC, null, lab.head(), lab.system)).toBeNull()
  })
  it('F-M1: no default ref sets commands.unitAll: the line says it is not set and how to set it, not "no longer"', async () => {
    const lab = new Lab()
    lab.commit('.saen/process.json', `${JSON.stringify({ layers: ['core'], releaseChecks: { routeMap: ROUTES } }, null, 2)}\n`, 'no unitAll on main')
    lab.branch()
    lab.commit('app/home/index.js', 'two\n', 'a code change')
    const [line] = lab.touched()
    expect(line).toBe(`checks: the default branch sets no commands.unitAll, so no batch check can be green: set it in the default branch's ` +
      `.saen/process.json, then node .saen/batch-check.mjs --epic ${EPIC} (nothing falls back to a full run under the 1.9.8 rules)`)
    expect(line).not.toContain('no longer')
  })
})
