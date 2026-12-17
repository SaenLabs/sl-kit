/**
 * process-kit-merge-story.test.mjs — story 112.33: one command runs a story's merge steps.
 *
 * Each test makes a git repo in a temporary folder with an integration branch, story branches and a state folder of its
 * own; the real merge-story.mjs and the scripts it starts run with SAEN_BROKER=off.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'

const REPO = join(__dirname, '..', '..')
const SCRIPT = join(REPO, 'kit', 'core', '.saen', 'merge-story.mjs')
const RECORDS = await import(join(REPO, 'kit', 'core', '.saen', 'check-records.mjs'))
const BATCHES = await import(join(REPO, 'kit', 'core', '.saen', 'batch-records.mjs'))
const EPIC = '12-x'
const MAIN = `feature/epic-${EPIC}`
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

class Lab {
  constructor({ commands = {}, screens = '/one', layers, batches = { '12.1': '1', '12.2': '1' } } = {}) {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-merge-story-')))
    scratch.push(this.dir)
    this.repo = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    mkdirSync(this.repo)
    mkdirSync(join(this.dir, 'home'))
    mkdirSync(this.state, { mode: 0o700 })
    this.env = { PATH: process.env.PATH, HOME: join(this.dir, 'home'), LC_ALL: 'C', SAEN_STATE_DIR: this.state,
      SAEN_BROKER: 'off', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'kit', GIT_COMMITTER_NAME: 'kit',
      GIT_AUTHOR_EMAIL: 'kit@example.invalid', GIT_COMMITTER_EMAIL: 'kit@example.invalid' }
    this.write('.saen/process.json', JSON.stringify({ ...(layers ? { layers } : {}),
      commands: { unitAll: 'cat "$SAEN_FILES"', ...commands } }))
    this.write('app.js', 'export const a = 1\n')
    this.write('app.test.js', "import './app.js'\n")
    for (const [id, batch] of Object.entries(batches)) {
      this.write(`docs/epics/${EPIC}/stories/STORY-${id}-s.md`, `# Story ${id}\n\n**Batch**: ${batch}\n**Screens**: ${screens}\n`)
    }
    this.git('init', '-q', '-b', 'main')
    this.commit('base')
    this.git('checkout', '-q', '-b', MAIN)
  }
  write(path, text) {
    mkdirSync(dirname(join(this.repo, path)), { recursive: true })
    writeFileSync(join(this.repo, path), text)
  }
  git(...args) {
    const r = spawnSync('git', args, { cwd: this.repo, encoding: 'utf8', env: this.env })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  commit(message) {
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
  }
  branch(id, files) {
    this.git('checkout', '-q', '-b', `story/${id}-s`, MAIN)
    for (const [path, text] of Object.entries(files)) this.write(path, text)
    this.commit(`feat(${id}): change`)
    this.git('checkout', '-q', MAIN)
  }
  run(id, ...more) {
    const r = spawnSync(process.execPath, [SCRIPT, '--epic', EPIC, '--story', id, ...more],
      { cwd: this.repo, encoding: 'utf8', timeout: 90_000, env: this.env })
    expect(r.error).toBeUndefined()
    return { ...r, text: r.stdout + r.stderr }
  }
  merges() {
    return this.git('rev-list', '--merges', '--count', MAIN)
  }
  /** A reply file for the story branch that says `path` changed. */
  reply(id, path) {
    const tip = this.git('rev-parse', `story/${id}-s`)
    const file = join(this.dir, `reply-${id}`)
    writeFileSync(file, `STATUS: done\nCOMMIT: ${tip}\nFILES: ${path}\nCHECKS: none\nOPEN: none\n`)
    return file
  }
}

describe('DW-1, DW-3: the steps in order, one line each, nothing for what cannot be checked', () => {
  it('runs a story through and leaves out screens, rule-units and ledger', () => {
    const lab = new Lab()
    lab.branch('12.1', { 'app.js': 'export const a = 2\n' })
    const r = lab.run('12.1', '--reply', lab.reply('12.1', 'app.js'))
    expect(r.status, r.text).toBe(0)
    const lines = r.stdout.split('\n').filter((line) => line.startsWith('merge-story: 12.1: '))
    expect(lines.map((line) => line.slice('merge-story: 12.1: '.length)))
      .toEqual(['return: ok', 'no-save: ok', 'merge: ok', 'readers: ok', 'clear: ok', 'done'])
    expect(lab.merges()).toBe('1')
  }, 90_000)

  it('goes on past not checked and exits 3, with the lines that say what', () => {
    const lab = new Lab({ screens: 'none', commands: { ruleUnits: 'true' } })
    lab.branch('12.1', { 'config.yml': 'a: 1\n' })
    const r = lab.run('12.1')
    expect(r.status, r.text).toBe(3)
    for (const words of ['return: not checked', 'screens: not checked', 'rule-units: ok', 'readers: not checked',
      'not checked (owed): config.yml', 'clear: ok', 'done; not checked: return, screens, readers']) {
      expect(r.stdout).toContain(words)
    }
  }, 90_000)

  it('stops at a real fail before the merge', () => {
    const lab = new Lab()
    lab.branch('12.1', { 'app.js': 'export const a = 2\n' })
    const r = lab.run('12.1', '--reply', lab.reply('12.1', 'other.js'))
    expect(r.status, r.text).toBe(1)
    expect(r.stdout).toContain('return: failed (exit 1)')
    expect(r.stdout).toContain('FILES: extra other.js')
    expect(lab.merges()).toBe('0')
  }, 90_000)
})

describe('DW-1, DW-2: a conflict, and running again', () => {
  it('aborts a conflict, leaves the tree clean, and goes on after the merge by hand', () => {
    const lab = new Lab()
    lab.branch('12.1', { 'app.js': 'export const a = 2\n' })
    lab.write('app.js', 'export const a = 3\n')
    lab.commit('theirs')
    const r = lab.run('12.1')
    expect(r.status, r.text).toBe(1)
    expect(r.stdout).toContain('conflict, aborted')
    expect(lab.git('status', '--porcelain')).toBe('')
    spawnSync('git', ['merge', '-q', '--no-ff', 'story/12.1-s'], { cwd: lab.repo, env: lab.env })
    lab.write('app.js', 'export const a = 4\n')
    lab.commit('merge(12.1): resolved')
    const again = lab.run('12.1')
    expect(again.status, again.text).toBe(0)
    expect(again.stdout).toContain('already merged')
    expect(lab.merges()).toBe('1')
  }, 90_000)

  it('blocks the next story after a red, then goes on from the readers and merges once', () => {
    const lab = new Lab({ commands: { unitAll: 'test -s "$SAEN_FILES" && grep -q fixed app.js' } })
    // 1.9.2 DW-4: a red story blocks only a story that shares a file with it
    lab.branch('12.1', { 'app.js': 'export const a = 2\n', 'docs/shared.md': '# s\n' })
    lab.branch('12.2', { 'other.test.js': '// new\n', 'docs/shared.md': '# s\n' })
    expect(lab.run('12.1').stdout).toContain('readers: failed (exit 1)')
    const next = lab.run('12.2')
    expect(next.status, next.text).toBe(1)
    expect(next.stdout).toContain('clear blocks')
    expect(lab.merges()).toBe('1')
    lab.write('app.js', 'export const a = 2 // fixed\n')
    lab.commit('fix')
    const fixed = lab.run('12.1')
    expect(fixed.status, fixed.text).toBe(0)
    expect(fixed.stdout).toContain('already merged')
    const passed = lab.run('12.2')
    expect(passed.status, passed.text).toBe(3)
    expect(passed.stdout).toContain('no-save: ok (before)')
    expect(lab.merges()).toBe('2')
  }, 90_000)
})

describe('review: --accept is the named story\'s, and "not checked" is tried again', () => {
  const REASON = 'known broken check, fixed in the next story'

  it('H1: another red story stops the merge; its own --accept passes it', () => {
    const lab = new Lab({ commands: { unitAll: 'test -s "$SAEN_FILES" && grep -q fixed app.js' } })
    lab.branch('12.1', { 'app.js': 'export const a = 2\n', 'docs/shared.md': '# s\n' }) // DW-4: a shared file
    lab.branch('12.2', { 'other.test.js': '// new\n', 'docs/shared.md': '# s\n' })
    lab.run('12.1')
    const other = lab.run('12.2', '--accept', REASON)
    expect(other.status, other.text).toBe(1)
    expect(other.stdout).toContain('clear blocks')
    expect(lab.merges()).toBe('1')
    const own = lab.run('12.1', '--accept', REASON)
    expect(own.status, own.text).toBe(3)
    expect(own.stdout).toContain('readers (accepted)')
  }, 90_000)

  it('an accepted red story does not block later ones; a newer red of it and another red do', () => {
    // red for the stories that change app.js (read by app.test.js) or add two.test.js
    const lab = new Lab({ commands: { unitAll: 'test -s "$SAEN_FILES" && ! grep -qE "app.test|two.test" "$SAEN_FILES"' } })
    for (const id of ['12.3', '12.4']) {
      lab.write(`docs/epics/${EPIC}/stories/STORY-${id}-s.md`, `# Story ${id}\n\n**Batch**: 1\n**Screens**: /one\n`)
    }
    lab.commit('more stories')
    // DW-4: 12.4 shares a file with 12.1 and one with 12.3, so their reds can block it
    lab.branch('12.1', { 'app.js': 'export const a = 2\n', 'docs/one.md': '# 1\n' })
    lab.branch('12.2', { 'other.test.js': '// new\n' })
    lab.branch('12.3', { 'two.test.js': '// new\n', 'docs/three.md': '# 3\n' })
    lab.branch('12.4', { 'four.test.js': '// new\n', 'docs/one.md': '# 1\n', 'docs/three.md': '# 3\n' })
    expect(lab.run('12.1').stdout).toContain('readers: failed (exit 1)')
    expect(lab.run('12.1', '--accept', REASON).stdout).toContain('readers (accepted)')
    const next = lab.run('12.2')
    expect(next.stdout, next.text).toContain('merge: ok')
    expect(next.stdout).toContain('clear: ok')
    // another story's red blocks, and --accept of the story being merged does not pass it
    expect(lab.run('12.3').stdout).toContain('readers: failed (exit 1)')
    const other = lab.run('12.4', '--accept', REASON)
    expect(other.status, other.text).toBe(1)
    expect(other.stdout).toContain('merge: not run: clear blocks')
    expect(other.text).toContain('12.3: its readers are red')
    expect(other.text).not.toContain('12.1: its readers are red')
    expect(lab.merges()).toBe('3')
    // a newer red record of the accepted story blocks again
    expect(lab.run('12.3', '--accept', REASON).stdout).toContain('readers (accepted)')
    expect(lab.run('12.1').stdout).toContain('readers: failed (exit 1)')
    const again = lab.run('12.4')
    expect(again.stdout, again.text).toContain('merge: not run: clear blocks')
    expect(again.text).toContain('12.1: its readers are red')
    expect(again.text).not.toContain('12.3: its readers are red')
    expect(lab.merges()).toBe('3')
  }, 180_000)

  it('runs the readers again after "not checked"', () => {
    const lab = new Lab()
    lab.branch('12.1', { 'config.yml': 'a: 1\n' })
    expect(lab.run('12.1').status).toBe(3)
    const again = lab.run('12.1')
    expect(again.status, again.text).toBe(3)
    expect(again.stdout).toContain('readers: not checked')
    expect(again.stdout).not.toContain('(before)')
  }, 90_000)
})

describe('DW-7: no merge without a green record of the whole unit suite at the story tip', () => {
  const guard = (more = {}) => ({ layers: ['core', 'guard'], commands: { unitAll: 'grep -q good app.js' }, ...more })
  /** A lab whose settings turn checks.ready on (the guard layer). */
  const labWith = (settings) => {
    const lab = new Lab()
    lab.git('checkout', '-q', 'main')
    lab.write('.saen/process.json', JSON.stringify(settings))
    lab.commit('settings')
    lab.git('checkout', '-q', MAIN)
    lab.git('merge', '-q', '--ff-only', 'main')
    return lab
  }
  /** Runs, on the story branch, the command a stop printed. */
  const runPrinted = (lab, out) => {
    const command = out.split('run from the top folder: ')[1].split('\n')[0]
      .replace('node .saen/broker.mjs', `'${process.execPath}' '${join(REPO, 'kit', 'core', '.saen', 'broker.mjs')}'`)
    lab.git('checkout', '-q', 'story/12.1-s')
    const r = spawnSync('bash', ['-c', command], { cwd: lab.repo, env: lab.env, encoding: 'utf8', timeout: 90_000 })
    lab.git('checkout', '-q', MAIN)
    return r
  }

  it('stops on a missing and on a red record, and merges once the printed command is green', () => {
    const lab = labWith(guard())
    lab.branch('12.1', { 'app.js': 'export const a = "bad"\n' })
    const missing = lab.run('12.1')
    expect(missing.status, missing.text).toBe(1)
    expect(missing.stdout).toContain('no green unit record (commands.unitAll)')
    expect(missing.stdout).toContain('stopped at units')
    expect(lab.merges()).toBe('0')
    expect(runPrinted(lab, missing.stdout).status).toBe(1)
    const red = lab.run('12.1')
    expect(red.status, red.text).toBe(1)
    expect(red.stdout).toContain('stopped at units')
    expect(lab.merges()).toBe('0')
    lab.git('checkout', '-q', 'story/12.1-s')
    lab.write('app.js', 'export const a = "good"\n')
    lab.commit('fix(12.1): green')
    lab.git('checkout', '-q', MAIN)
    const ran = runPrinted(lab, lab.run('12.1').stdout)
    expect(ran.status, ran.stderr).toBe(0)
    const merged = lab.run('12.1')
    expect(merged.stdout).toContain('units: ok')
    expect(lab.merges(), merged.text).toBe('1')
  }, 120_000)

  it('settings in error: exit 3 and no merge', () => {
    const lab = labWith(guard({ unitsBeforeReady: 'no' }))
    lab.branch('12.1', { 'app.js': 'export const a = 2\n' })
    const r = lab.run('12.1')
    expect(r.status, r.text).toBe(3)
    expect(r.stdout).toContain('units: failed (exit 3)')
    expect(r.stdout).toContain('unitsBeforeReady: must be true or false')
    expect(lab.merges()).toBe('0')
  }, 90_000)

  it('turned off: no line and the merge goes on; commands.unitAll not set: one line', () => {
    for (const [settings, line] of [[guard({ unitsBeforeReady: false }), null],
      [guard({ commands: {} }), 'units not checked: commands.unitAll is not set']]) {
      const lab = labWith(settings)
      lab.branch('12.1', { 'app.js': 'export const a = 2\n' })
      const r = lab.run('12.1')
      expect(lab.merges(), r.text).toBe('1')
      if (line === null) expect(r.stdout).not.toMatch(/^merge-story: 12\.1: units/m)
      else expect(r.stdout).toContain(line)
    }
  }, 120_000)
})

describe('DW-6: the merger names the one command', () => {
  it('has it in place of the eight, and is shorter', () => {
    const text = readFileSync(join(REPO, 'kit', 'skills', '.claude', 'agents', 'sl-merger.md'), 'utf8')
    expect(text).toContain('node .saen/merge-story.mjs --epic <folder> --story <id> --reply <reply>')
    for (const one of ['builder-return.mjs', 'rule-units.mjs', 'merge-check.mjs readers', 'run-ledger.mjs']) {
      expect(text).not.toContain(one)
    }
    expect(Buffer.byteLength(text)).toBeLessThan(3642) // its size at 1.9.0
  })
})

describe('kit 1.9.2 (story 113.1 DW-2, DW-3, DW-5): builds overlap, merges wait; a fix branch merges', () => {
  const UNITS = 'cat "$SAEN_FILES"'
  const s12 = (sha) => sha.slice(0, 12)
  const system = (lab) => ({ ...RECORDS.SYSTEM, stateDir: () => lab.state, cwd: () => lab.repo })
  /** The story's own-tests record of the whole unit suite on `commit` (the units and the own-tests steps read it). */
  const ran = (lab, id, commit, kind = 'own-tests') => RECORDS.append({ v: 1, time: new Date().toISOString(), kind,
    story: id, epic: EPIC, commit, clean: true, files: [], exit: 0, signal: null, ranS: 1, lease: null, what: 'units',
    argv: createHash('sha256').update(['bash', '-c', UNITS].join('\0')).digest('hex') }, system(lab))
  /** The batch check's units line on the integration tip. */
  const checked = (lab, exit) => BATCHES.appendPart({ v: 1, time: new Date().toISOString(), epic: EPIC,
    commit: lab.git('rev-parse', MAIN), base: lab.git('rev-parse', 'main'), part: 'units', clean: true, exit, signal: null,
    ranS: 1, command: BATCHES.commandHash('units', { unitAll: UNITS }), checks: null, scope: 'full' }, system(lab))
  const tip = (lab, name) => lab.git('rev-parse', name)
  const landed = (lab) => lab.git('rev-list', '--first-parent', '--merges', '--count', MAIN) // not the merge-ins

  it('a next-batch story built during the check waits for green, takes the green tip in, needs new records, then merges; ' +
    'a fix branch merges with the same records', () => {
    const lab = new Lab({ layers: ['core', 'guard'], batches: { '12.1': '1', '12.2': '2', '12.4': '2' } })
    lab.branch('12.1', { 'app.js': 'export const a = 2\n' })
    lab.branch('12.2', { 'b.js': 'export const b = 1\n' }) // built beside batch 1, from the unchecked tip
    ran(lab, '12.1', tip(lab, 'story/12.1-s'))
    const first = lab.run('12.1')
    expect(first.status, first.text).toBe(3) // no --reply: return is not checked
    for (const line of ['batch: ok', 'units: ok', 'merge: ok']) expect(first.stdout).toContain(line)
    expect(first.stdout).not.toContain('own-tests') // no merge-in: READY's record stands
    const M1 = tip(lab, MAIN)

    ran(lab, '12.2', tip(lab, 'story/12.2-s'))
    let r = lab.run('12.2') // the batch check runs: no record yet
    expect(r.status, r.text).toBe(1)
    expect(r.stdout).toContain(`batch: failed (exit 1)\n    checks: story 12.2 may not merge yet: merge ${s12(M1)} of story ` +
      `12.1 has no green batch check; finish batch 1 first: node .saen/batch-check.mjs --epic ${EPIC}\n`)
    checked(lab, 1) // red
    expect(lab.run('12.2').stdout).toContain('finish batch 1 first')
    checked(lab, 0) // green
    r = lab.run('12.2')
    expect(r.stdout).toContain(`checks: story 12.2 does not hold the green integration commit ${s12(M1)}: merge ${MAIN} into`)
    expect(lab.merges()).toBe('1')

    lab.git('checkout', '-q', 'story/12.2-s') // the builder, in the story's worktree
    lab.git('merge', '-q', '--no-ff', '-m', 'take the green tip', MAIN)
    lab.git('checkout', '-q', MAIN)
    r = lab.run('12.2') // the records of the old tip are not carried over
    expect(r.status, r.text).toBe(1)
    expect(r.stdout).toContain('batch: ok')
    expect(r.stdout).toContain(`no green unit record (commands.unitAll) covering ${s12(tip(lab, 'story/12.2-s'))}`)
    ran(lab, null, tip(lab, 'story/12.2-s'), 'light-check') // the units, on the new tip; its own tests not yet
    r = lab.run('12.2')
    expect(r.stdout, r.text).toContain('merge-story: 12.2: units: ok\nmerge-story: 12.2: own-tests: failed (exit 1)\n' +
      `    no green own-tests record of 12.2 covering ${s12(tip(lab, 'story/12.2-s'))}`)
    expect(landed(lab)).toBe('1')
    ran(lab, '12.2', tip(lab, 'story/12.2-s'))
    r = lab.run('12.2')
    expect(r.stdout, r.text).toContain('merge: ok')
    expect(landed(lab)).toBe('2')

    checked(lab, 1) // the batch 2 check is red
    const red = tip(lab, MAIN)
    lab.write(`docs/epics/${EPIC}/stories/STORY-12.3-s.md`, `# Story 12.3\n\n**Fixes batch check**: ${s12(red)}\n**Screens**: /one\n`)
    lab.commit('the fix story')
    lab.git('checkout', '-q', '-b', 'fix/red-units', MAIN)
    lab.write('c.js', 'export const c = 1\n')
    lab.commit('fix: the red units')
    lab.git('checkout', '-q', MAIN)
    const fixTip = tip(lab, 'fix/red-units')
    const reply = join(lab.dir, 'reply-fix')
    writeFileSync(reply, `STATUS: done\nCOMMIT: ${fixTip}\nFILES: c.js\nCHECKS: none\nOPEN: none\n`)
    expect(lab.run('12.3', '--branch', 'fix/red-units', '--reply', reply).stdout) // the same records: none yet
      .toContain(`UNITS: no green unit record (commands.unitAll) covering ${s12(tip(lab, 'fix/red-units'))}`)
    ran(lab, '12.3', fixTip)
    const fix = lab.run('12.3', '--branch', 'fix/red-units', '--reply', reply)
    for (const line of ['return: ok', 'batch: ok', 'units: ok', 'no-save: ok', 'merge: ok']) {
      expect(fix.stdout, fix.text).toContain(`merge-story: 12.3: ${line}\n`)
    }
    expect(landed(lab)).toBe('3')
    expect(lab.git('log', '-1', '--format=%s', MAIN)).toBe("Merge STORY-12.3: branch 'fix/red-units'")
    const plain = lab.run('12.4', '--branch', 'fix/red-units') // a story that fixes nothing
    expect(plain.stdout).toContain('story: fix/red-units is a fix branch, and the file of 12.4 on the integration branch ' +
      'has no one line')
  }, 180_000)

  it('review H1: without commands.unitAll the light-check record clears the batch (the 1.8.4 rules)', () => {
    const lab = new Lab({ layers: ['core', 'guard'], batches: { '12.1': '1', '12.2': '2' }, commands: { unitAll: undefined } })
    lab.branch('12.1', { 'app.js': 'export const a = 2\n' })
    expect(lab.run('12.1').stdout).toContain('merge-story: 12.1: merge: ok')
    lab.branch('12.2', { 'b.js': 'export const b = 1\n' })
    const M1 = tip(lab, MAIN)
    let r = lab.run('12.2')
    expect(r.stdout, r.text).toContain(`checks: story 12.2 may not merge yet: merge ${s12(M1)} of story 12.1 has no green ` +
      `batch check; finish batch 1 first: node .saen/broker.mjs run --record light-check --epic ${EPIC} -- <command>`)
    RECORDS.append({ v: 1, time: new Date().toISOString(), kind: 'light-check', story: null, epic: EPIC, commit: M1,
      clean: true, files: [], exit: 0, signal: null, ranS: 1, lease: null, what: 'light', argv: '0'.repeat(64) }, system(lab))
    r = lab.run('12.2')
    expect(r.stdout, r.text).toContain('merge-story: 12.2: batch: ok')
    expect(landed(lab)).toBe('2')
  }, 120_000)

  it('review M2: a rewritten story history carries no own-tests record over', () => {
    const lab = new Lab({ layers: ['core', 'guard'] })
    lab.branch('12.1', { 'app.js': 'export const a = 2\n' })
    ran(lab, '12.1', tip(lab, 'story/12.1-s'))
    lab.git('checkout', '-q', 'story/12.1-s')
    lab.git('commit', '-q', '--amend', '-m', 'feat(12.1): change, rewritten')
    lab.git('checkout', '-q', MAIN)
    ran(lab, null, tip(lab, 'story/12.1-s'), 'light-check') // the units on the new tip
    const r = lab.run('12.1')
    expect(r.stdout, r.text).toContain(`own-tests: failed (exit 1)\n    no green own-tests record of 12.1 covering ` +
      s12(tip(lab, 'story/12.1-s')))
    ran(lab, '12.1', tip(lab, 'story/12.1-s'))
    expect(lab.run('12.1').stdout).toContain('merge-story: 12.1: merge: ok')
  }, 120_000)

  it('113.4: passes --next <id> to merge-check.mjs clear before a story merge; one that does not know it gets the plain clear', () => {
    const lab = new Lab()
    const copy = join(lab.dir, 'saen')
    cpSync(dirname(SCRIPT), copy, { recursive: true })
    renameSync(join(copy, 'merge-check.mjs'), join(copy, 'merge-check-real.mjs'))
    writeFileSync(join(copy, 'merge-check.mjs'), [
      "import { appendFileSync, realpathSync } from 'node:fs'",
      "import { spawnSync } from 'node:child_process'",
      "import { fileURLToPath } from 'node:url'",
      "export * from './merge-check-real.mjs'",
      'if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {',
      '  const args = process.argv.slice(2)',
      "  appendFileSync(process.env.KIT_ARGS, JSON.stringify(args) + '\\n')",
      "  const real = fileURLToPath(new URL('./merge-check-real.mjs', import.meta.url))",
      "  if (args.includes('--next')) process.exitCode = 2 // a merge-check.mjs from before 1.9.2: usage",
      "  else process.exitCode = spawnSync(process.execPath, [real, ...args], { stdio: 'inherit' }).status ?? 1",
      '}', ''].join('\n'))
    const log = join(lab.dir, 'args.jsonl')
    lab.branch('12.1', { 'app.js': 'export const a = 2\n' })
    const r = spawnSync(process.execPath, [join(copy, 'merge-story.mjs'), '--epic', EPIC, '--story', '12.1'],
      { cwd: lab.repo, encoding: 'utf8', timeout: 90_000, env: { ...lab.env, KIT_ARGS: log } })
    const calls = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    expect(calls[0], r.stdout + r.stderr).toEqual(['clear', '--epic', EPIC, '--keep-accepted', '--next', '12.1'])
    expect(calls[1]).toEqual(['clear', '--epic', EPIC, '--keep-accepted']) // this branch's merge-check: usage, exit 2
    expect(lab.merges()).toBe('1')
    // after the merge too: the files its merge brought in decide (a fix/ branch the same)
    const after = calls.slice(calls.findIndex((one) => one[0] === 'readers') + 1)
    expect(after).toEqual([['clear', '--epic', EPIC, '--keep-accepted', '--next', '12.1'],
      ['clear', '--epic', EPIC, '--keep-accepted']])
  }, 120_000)
})
