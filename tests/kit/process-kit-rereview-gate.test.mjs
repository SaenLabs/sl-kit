/**
 * process-kit-rereview-gate.test.mjs — story 119.20: a fix pass that adds lines in untrusted-input paths owes one more
 * Fable review of those lines before the epic PR (`kit/core/.saen/rereview-gate.mjs` untrustedLines, rereviewLines,
 * releaseText; its part in epic-pr-rules.mjs prRules198, so check-gate.mjs pr and release-report.mjs check refuse).
 *
 * Each test has a git repo and a state folder of its own. The default branch `main` commits the settings (riskyPaths
 * "untrusted input": src/api/**) and a kit lock: kitVersion 1.9.8 puts the epic under the 1.9.8 rules, 1.9.7 keeps the
 * 1.9.7 rules. Reviews are recorded by review-record.mjs's main in this process (no guard layer: self-attested).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { childEnv } from '../setup/no-real-home.mjs'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const GATE = await import(join(CORE, 'rereview-gate.mjs'))
const RULES = await import(join(CORE, 'epic-pr-rules.mjs'))
const CHECK = await import(join(CORE, 'check-gate.mjs'))
const REPORT = await import(join(CORE, 'release-report.mjs'))
const REC = await import(join(CORE, 'review-record.mjs'))

const EPIC = '12-demo'
const BRANCH = `feature/epic-${EPIC}`
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const s12 = (sha) => sha.slice(0, 12)
const lines = (n, word = 'body') => Array.from({ length: n }, (_, i) => `const ${word}${i} = request.${word}[${i}]`).join('\n')
const refusal = (n, paths, from, head) => `re-review: ${n} new lines in untrusted-input paths (${paths}) since the final review on ${s12(from)}: ` +
  `node .saen/review-record.mjs start --kind fix-review --epic ${EPIC} --base ${from} --commit ${head}`

/** A repo whose main holds the settings and a kit lock of `version`; HEAD on the epic's integration branch. */
class Lab {
  constructor({ version = '1.9.8', risky = ['src/api/**'], stories = {} } = {}) {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-119-20-')))
    scratch.push(this.dir)
    this.top = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    mkdirSync(this.top)
    mkdirSync(this.state, { mode: 0o700 })
    this.now = Date.parse('2026-12-24T10:00:00.000Z')
    this.ids = 0
    this.git('init', '-q', '-b', 'main')
    this.write('.saen/process.json', `${JSON.stringify({ layers: ['core'], commands: { unitAll: 'run units' },
      ...(risky === null ? {} : { riskyPaths: { 'untrusted input': risky } }) }, null, 2)}\n`)
    this.write('.saen/process-kit.lock.json', `${JSON.stringify({ schemaVersion: 1, kitVersion: version, layers: ['core'], files: {} })}\n`)
    this.write(`docs/epics/${EPIC}/README.md`, '# 12\n')
    for (const [name, text] of Object.entries(stories)) this.write(`docs/epics/${EPIC}/stories/${name}`, text)
    this.write('src/api/form.mjs', 'export const one = 1\n')
    this.write('src/app.mjs', 'export const app = 1\n')
    this.base = this.commit(null, '', 'base')
    this.git('checkout', '-q', '-b', BRANCH)
  }
  git(...args) {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.top, encoding: 'utf8', env: childEnv({ GIT_CONFIG_NOSYSTEM: '1' }) })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  write(path, text) {
    mkdirSync(dirname(join(this.top, path)), { recursive: true })
    writeFileSync(join(this.top, path), text)
  }
  /** Appends `text` to `path` (null: none) and commits; the new commit. */
  commit(path, text, message = path ?? 'empty') {
    if (path !== null) this.write(path, text)
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
    return this.git('rev-parse', 'HEAD')
  }
  add(path, text, message) {
    const was = spawnSync('git', ['show', `HEAD:${path}`], { cwd: this.top, encoding: 'utf8', env: childEnv() })
    return this.commit(path, `${was.status === 0 ? was.stdout : ''}${text}\n`, message)
  }
  head() {
    return this.git('rev-parse', 'HEAD')
  }
  get system() {
    return { ...REC.SYSTEM, stateDir: () => this.state, cwd: () => this.top, wall: () => this.now, out: () => {}, err: () => {},
      newId: () => `r${String((this.ids += 1)).padStart(12, '0')}` }
  }
  async rec(...args) {
    let [out, err] = ['', '']
    const code = await REC.main(args, { ...this.system, out: (t) => (out += t), err: (t) => (err += t) })
    return { code, out: out.split('\n').filter(Boolean), err }
  }
  /** A done review of `kind` on `commit` (HEAD); its id. */
  async review(kind = 'final', commit = this.head(), findings = 'none') {
    const started = await this.rec('start', '--epic', EPIC, '--commit', commit, '--kind', kind)
    expect(started.code, started.err).toBe(0)
    this.now += 60_000
    const done = await this.rec('done', '--id', started.out.at(-1), '--findings', findings)
    expect(done.code, done.err).toBe(0)
    return started.out.at(-1)
  }
  rereview(head = this.head(), system = this.system) {
    return GATE.rereviewLines(this.top, EPIC, head, system)
  }
}

describe('DW-1: untrustedLines', () => {
  it('counts the added non-blank lines of code under the pattern in from..head; tests and Markdown do not count (B-4)', () => {
    const lab = new Lab()
    const from = lab.head()
    lab.add('src/api/form.mjs', `${lines(3)}\n\n   `)
    lab.add('src/app.mjs', lines(2))
    lab.add('src/api/form.test.mjs', lines(4))
    lab.add('src/api/notes.md', lines(4))
    expect(GATE.untrustedLines(lab.top, EPIC, from, lab.head(), lab.system)).toEqual([{ path: 'src/api/form.mjs', count: 3 }])
  })
  it('B-4: a fix pass that changes only tests and Markdown under the pattern asks no review', async () => {
    const lab = new Lab()
    await lab.review()
    lab.add('src/api/form.test.mjs', lines(4))
    lab.add('src/api/README.md', lines(4))
    expect(lab.rereview()).toEqual([])
  })
  it('B-5: no riskyPaths, a story whose Risk line names untrusted input: its Files paths count; other paths do not', async () => {
    const story = ['# STORY-12.1: a', '', '**Risk**: risky — untrusted input', '', '## Files', '', '- Modify: `src/app.mjs`', ''].join('\n')
    const lab = new Lab({ risky: null, stories: { 'STORY-12.1-a.md': story } })
    const from = lab.head()
    lab.add('src/api/form.mjs', lines(2))
    expect(GATE.untrustedLines(lab.top, EPIC, from, lab.head(), lab.system)).toEqual([])
    lab.add('src/app.mjs', lines(1))
    expect(GATE.untrustedLines(lab.top, EPIC, from, lab.head(), lab.system)).toEqual([{ path: 'src/app.mjs', count: 1 }])
  })
  it('no pattern and no such story: { off: true }; renames are off, so a moved file\'s lines count where they land', () => {
    expect(GATE.untrustedLines(new Lab({ risky: null }).top, EPIC, 'HEAD', 'HEAD')).toEqual({ off: true })
    const lab = new Lab()
    const from = lab.head()
    lab.git('mv', 'src/app.mjs', 'src/api/moved.mjs')
    lab.commit(null, '', 'move')
    expect(GATE.untrustedLines(lab.top, EPIC, from, lab.head(), lab.system)).toEqual([{ path: 'src/api/moved.mjs', count: 1 }])
  })
  it('B-10: a merge of the default branch after the final review, bringing 200 lines under the pattern, is not counted', async () => {
    const lab = new Lab()
    await lab.review()
    lab.git('checkout', '-q', 'main')
    lab.add('src/api/form.mjs', lines(200, 'main'))
    lab.git('checkout', '-q', BRANCH)
    lab.git('merge', '-q', '--no-ff', 'main', '-m', 'merge main')
    expect(lab.rereview()).toEqual([])
  })
})

describe('DW-2: rereviewLines', () => {
  it('B-1: one line that reads a request body under the pattern, no fix-review: the refusing line, exactly', async () => {
    const lab = new Lab()
    const from = lab.head()
    await lab.review()
    const head = lab.add('src/api/form.mjs', 'const body = request.body')
    expect(lab.rereview()).toEqual([refusal(1, 'src/api/form.mjs', from, head)])
    expect(GATE.refuses(lab.rereview()[0])).toBe(true)
  })
  it('B-7: an epic under the 1.9.7 rules: no line at all', async () => {
    const lab = new Lab({ version: '1.9.7' })
    await lab.review()
    lab.add('src/api/form.mjs', lines(3))
    expect(lab.rereview()).toEqual([])
    expect(RULES.prRules198(lab.top, EPIC, null, lab.head(), lab.system)).toBeNull()
  })
  it('no untrusted-input path set: the off line, which refuses nothing', () => {
    const lab = new Lab({ risky: null })
    lab.add('src/api/form.mjs', lines(3))
    expect(lab.rereview()).toEqual([GATE.OFF])
    expect(GATE.OFF).toBe('re-review: off (no untrusted-input paths set)')
    expect(GATE.refuses(GATE.OFF)).toBe(false)
  })
  it('B-8: the review store moved away (another machine): no final review record, refused', async () => {
    const lab = new Lab()
    await lab.review()
    lab.add('src/api/form.mjs', lines(1))
    const other = { ...lab.system, stateDir: () => join(lab.dir, 'elsewhere') }
    expect(lab.rereview(lab.head(), other)).toEqual([GATE.NO_FINAL])
    expect(GATE.NO_FINAL).toBe('re-review: no final review record on this machine; run the PR check where the review was recorded')
    expect(GATE.refuses(GATE.NO_FINAL)).toBe(true)
  })
  it('a final review on a commit HEAD does not hold, or not done: no final review record', async () => {
    const lab = new Lab()
    lab.git('checkout', '-q', '-b', 'side')
    await lab.review('final', lab.add('src/app.mjs', 'side'))
    lab.git('checkout', '-q', BRANCH)
    lab.add('src/api/form.mjs', lines(1))
    expect(lab.rereview()).toEqual([GATE.NO_FINAL])
    await lab.rec('start', '--epic', EPIC, '--commit', lab.head(), '--kind', 'final')
    expect(lab.rereview()).toEqual([GATE.NO_FINAL])
  })
  it('A2-L7: from is the newest review by ancestry, whatever the record times; a security review counts too', async () => {
    const lab = new Lab()
    const a = lab.add('src/api/form.mjs', lines(2, 'a'))
    const b = lab.add('src/api/form.mjs', lines(2, 'b'))
    await lab.review('security', b)
    await lab.review('final', a) // recorded later, on an older commit
    const head = lab.add('src/api/form.mjs', lines(1, 'c'))
    expect(lab.rereview()).toEqual([refusal(1, 'src/api/form.mjs', b, head)])
  })
  it('B-3: a done fix-review covers the lines; its fixed range is printed, not refused; a later line refuses again', async () => {
    const lab = new Lab()
    const from = lab.head()
    await lab.review()
    const b = lab.add('src/api/form.mjs', lines(3))
    const started = await lab.rec('start', '--kind', 'fix-review', '--epic', EPIC, '--base', from, '--commit', b)
    expect(started.code, started.err).toBe(0)
    const id = started.out.at(-1)
    expect(lab.rereview()).toEqual([refusal(3, 'src/api/form.mjs', from, b)]) // open: covers nothing
    expect((await lab.rec('done', '--id', id, '--findings', 'F-H1')).code).toBe(0)
    expect(lab.rereview()).toEqual([])
    const fix = lab.add('src/api/form.mjs', lines(2, 'fix'))
    expect(lab.rereview()).toEqual([refusal(5, 'src/api/form.mjs', from, fix)]) // the fix is not bound yet
    expect((await lab.rec('fixed', '--id', id, '--commit', fix)).code).toBe(0)
    expect(lab.rereview()).toEqual(['fix-review fix: 2 new untrusted lines not reviewed'])
    expect(GATE.refuses('fix-review fix: 2 new untrusted lines not reviewed')).toBe(false)
    const c = lab.add('src/api/form.mjs', lines(1, 'later'))
    expect(lab.rereview()).toEqual([refusal(6, 'src/api/form.mjs', from, c)])
    expect(await GATE.releaseText(lab.top, [EPIC], { ...lab.system, carriedCount: async () => 2 })).toBe(
      `#### Carried approvals and fix-review fixes\n\n- \`${EPIC}\`: carried approvals: 2\n- \`${EPIC}\`: fix-review fix lines not reviewed: 2`)
  })
  it('a fix-review of another base, or on a commit HEAD does not hold, covers nothing', async () => {
    const lab = new Lab()
    const first = lab.head()
    await lab.review()
    const b = lab.add('src/api/form.mjs', lines(1))
    await lab.rec('start', '--kind', 'fix-review', '--epic', EPIC, '--base', first, '--commit', b)
    expect((await lab.rec('done', '--id', 'r000000000002', '--findings', 'none')).code).toBe(0)
    const second = await lab.review()
    expect(second).toBe('r000000000003')
    const c = lab.add('src/api/form.mjs', lines(1, 'c'))
    expect(lab.rereview()).toEqual([refusal(1, 'src/api/form.mjs', b, c)])
  })
})

describe('DW-7: prRules198 adds the refusing lines, so check-gate.mjs pr and release-report.mjs check refuse', () => {
  it('B-1: the PR rule, the PR check and the release report check each print the re-review line', async () => {
    const lab = new Lab()
    const from = lab.head()
    await lab.review()
    const head = lab.add('src/api/form.mjs', 'const body = request.body')
    const line = refusal(1, 'src/api/form.mjs', from, head)
    expect(RULES.prRules198(lab.top, EPIC, null, head, lab.system)).toContain(line)
    const pr = CHECK.prChecks({ repo: lab.top, epic: EPIC }, { ...CHECK.SYSTEM, stateDir: () => lab.state, cwd: () => lab.top })
    expect(pr.ok).toBe(false)
    expect(pr.lines).toContain(line)
    let out = ''
    await REPORT.main(['check', '--epic', EPIC], { ...REPORT.SYSTEM, cwd: () => lab.top, stateDir: () => lab.state, home: () => lab.dir,
      out: (t) => (out += t), err: () => {}, runNode: () => ({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }) })
    expect(out.split('\n')).toContain(line)
  })
  it('the off line and the fix-review fix line are not PR rule lines (they refuse nothing)', () => {
    const lab = new Lab({ risky: null })
    lab.add('src/api/form.mjs', lines(1))
    expect(RULES.prRules198(lab.top, EPIC, null, lab.head(), lab.system).filter((l) => l.startsWith('re-review') || l.startsWith('fix-review'))).toEqual([])
  })
  it('the part is one entry of PARTS, and check-gate.mjs is not changed (A2-M1); F-M2 adds the final review part after it', () => {
    expect(RULES.PARTS).toHaveLength(5)
    expect(String(RULES.PARTS[3])).toContain('rereviewLines')
    expect(String(RULES.PARTS[4])).toContain('reviewLines')
  })
})

describe('PR fix pass group B: S-M3, S-M4, F-M3', () => {
  it('S-M4: a line a merge commit adds itself (beyond its parents) counts; a clean merge of the default branch still brings nothing', async () => {
    const lab = new Lab()
    const from = lab.head()
    await lab.review()
    lab.git('checkout', '-q', '-b', 'side')
    lab.add('src/app.mjs', 'side')
    lab.git('checkout', '-q', BRANCH)
    lab.git('merge', '-q', '--no-ff', '--no-commit', 'side')
    lab.write('src/api/form.mjs', `export const one = 1\n${lines(2, 'merged')}\n`)
    lab.git('add', '-A')
    lab.git('commit', '-q', '-m', 'merge side, with two lines of its own')
    expect(lab.rereview()).toEqual([refusal(2, 'src/api/form.mjs', from, lab.head())])
  })
  it('S-M3: with the guard listed in the default refs\' kit lock, a self-attested final review does not count', async () => {
    const lab = new Lab()
    await lab.review() // self-attested: no guard layer yet
    lab.add('src/api/form.mjs', lines(1))
    expect(GATE.refuses(lab.rereview()[0])).toBe(true) // the self-attested review counts: the re-review line
    expect(lab.rereview()[0]).not.toBe(GATE.NO_FINAL)
    lab.git('checkout', '-q', 'main')
    lab.commit('.saen/process-kit.lock.json', `${JSON.stringify({ schemaVersion: 1, kitVersion: '1.9.8', layers: ['core', 'guard'], files: {} })}\n`, 'the guard')
    lab.git('checkout', '-q', BRANCH)
    expect(lab.rereview()).toEqual([GATE.NO_FINAL])
    let err = ''
    const started = await lab.rec('start', '--epic', EPIC, '--commit', lab.head(), '--kind', 'final')
    expect(await REC.main(['done', '--id', started.out.at(-1), '--findings', 'none'], { ...lab.system, err: (t) => (err += t) })).toBe(1)
    expect(err).toContain('the guard layer is on, and the token log has no run of stage final-review') // S-M3: every kind, not only a design attack
  })
  it('F-M3: no final review yet: a push gets no line; the PR gate refuses only when the epic adds untrusted lines', async () => {
    const lab = new Lab()
    lab.add('src/app.mjs', lines(2))
    expect(lab.rereview()).toEqual([]) // no untrusted line: nothing to re-review, even with no final review
    lab.add('src/api/form.mjs', lines(1))
    expect(lab.rereview()).toEqual([GATE.NO_FINAL])
    expect(GATE.rereviewLines(lab.top, EPIC, lab.head(), lab.system, { push: true })).toEqual([])
  })
})
