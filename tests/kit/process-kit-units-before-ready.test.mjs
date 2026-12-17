/**
 * process-kit-units-before-ready.test.mjs — story 112.31: no story and no fix is ready until the whole unit suite has a
 * green record at its tip. builder-return.mjs `unitsCheck`, as story-ready.mjs and builder-return.mjs `check` run it,
 * with the setting read by opt-in.mjs.
 *
 * Each case makes a real git repo under the temporary folder (no real git config is read) and its own state folder.
 * KIT_BROKER_DIR can name another copy of the kit's core scripts for the end-to-end case (another broker).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as ready from '../../kit/core/.saen/story-ready.mjs'
import * as returns from '../../kit/core/.saen/builder-return.mjs'
import * as records from '../../kit/core/.saen/check-records.mjs'

const SCRIPTS = process.env.KIT_BROKER_DIR ?? join(__dirname, '../../kit/core/.saen')
const ENV = { PATH: process.env.PATH ?? '', LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const FOLDER = '12-units'
const STORY = `docs/epics/${FOLDER}/stories/STORY-12.1-a-story.md`
const UNITS = 'node --test tests/'
const OFF = 'only unitsBeforeReady: false committed on the default branch turns this off'
const RECORD_KEYS = ['v', 'time', 'kind', 'story', 'epic', 'commit', 'clean', 'files', 'exit', 'signal', 'ranS', 'lease', 'what', 'argv']

const scratch = []
afterAll(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })))
const temp = (prefix) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}
const sha = (words) => createHash('sha256').update(words.join('\0')).digest('hex')
const story = (tick) => ['# Story 12.1', '', '## Done When', '', `- [${tick ? 'x' : ' '}] **DW-1** the thing`,
  ...(tick ? ['      - → `src/x.mjs`'] : []), '', '## Files', '', '- `src/x.mjs`', ''].join('\n')

/** main holds the settings and the planned story; story/12.1-a adds src/x.mjs and the ticked story. */
function lab({ settings = {}, unitAll = UNITS, onMain = {}, onBranch = {} } = {}) {
  const repo = temp('kit-units-repo-')
  const state = temp('kit-units-state-')
  const git = (...args) => {
    const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
    const r = spawnSync('git', [...who, ...args], { cwd: repo, env: ENV, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  const commit = (files) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true })
      writeFileSync(join(repo, path), text)
    }
    git('add', '-A')
    git('commit', '-q', '-m', 'change')
    return git('rev-parse', 'HEAD')
  }
  const file = { schemaVersion: 1, layers: ['core', 'guard'], ...(unitAll === null ? {} : { commands: { unitAll } }), ...settings }
  git('init', '-q', '-b', 'main')
  commit({ '.saen/process.json': JSON.stringify(file), [STORY]: story(false), ...onMain })
  git('switch', '-q', '-c', 'story/12.1-a')
  commit({ 'src/x.mjs': 'export const x = 1\n', [STORY]: story(true), ...onBranch })
  const recordSystem = { ...records.SYSTEM, cwd: () => repo, stateDir: () => state }
  /** A record of the run of `words` at HEAD; `more` changes its keys. */
  const record = (words = ['bash', '-c', unitAll], more = {}) => records.append({
    v: 1, time: new Date().toISOString(), kind: 'own-tests', story: '12.1', epic: FOLDER, commit: git('rev-parse', 'HEAD'),
    clean: true, files: [], exit: 0, signal: null, ranS: 2, lease: null, what: '12.1-units', argv: sha(words), ...more,
  }, recordSystem)
  const run = async () => {
    const out = []
    const err = []
    const system = {
      cwd: () => repo, out: (t) => out.push(t), err: (t) => err.push(t),
      records: { ...ready.SYSTEM.records, stateDir: () => state, collect: () => ({ ok: true }) },
    }
    const code = await ready.main(['--story', join(repo, STORY), '--base', 'main'], system)
    return { code, out: out.join(''), err: err.join('') }
  }
  const giveBack = (status = 'done') => {
    const out = []
    const err = []
    const files = git('diff', '--name-only', 'main...HEAD').split('\n').join(', ')
    const reply = `STATUS: ${status}\nCOMMIT: ${git('rev-parse', 'HEAD')}\nFILES: ${files}\nCHECKS: none\nOPEN: ${status === 'done' ? 'none' : 'why'}\n`
    const system = {
      git: (args) => {
        const r = spawnSync('git', args, { cwd: repo, env: ENV, encoding: 'utf8' })
        return { status: r.status, stdout: r.stdout ?? '' }
      },
      records: () => records.readAll(recordSystem), input: () => Buffer.from(reply),
      out: (t) => out.push(t), err: (t) => err.push(t),
    }
    const code = returns.main(['check', '--epic', `docs/epics/${FOLDER}`, '--story', '12.1', '--base', 'main', 'r'], system)
    return { code, out: out.join(''), err: err.join('') }
  }
  return { repo, git, commit, record, run, giveBack, recordSystem }
}
const refusal = (name) => `no green unit record (commands.${name}) covering`
const printed = (out) => out.split('\n').find((l) => l.includes('run from the top folder: ')).split('run from the top folder: ')[1]
/** The words after `--` of the command a refusal prints, as a shell reads them. */
const printedWords = (out) =>
  spawnSync('bash', ['-c', `printf '%s\\0' ${printed(out).split(' -- ')[1]}`], { encoding: 'utf8' }).stdout.split('\0').slice(0, -1)

describe('DW-1: READY needs a green, clean unit record covering the tip', () => {
  it('no record: refused, and the printed command makes the record that passes', async () => {
    const made = lab({ unitAll: "node --test 'tests/a b/'" })
    const first = await made.run()
    expect(first.code).toBe(1)
    expect(first.out).toContain(`story-ready: ${refusal('unitAll')}`)
    expect(first.out).toContain(OFF)
    expect(first.out).toContain('node .saen/broker.mjs run --record own-tests --story 12.1 --class builder --what 12.1-units -- bash -c ')
    expect(printedWords(first.out)).toEqual(['bash', '-c', "node --test 'tests/a b/'"])
    made.record(printedWords(first.out))
    expect(await made.run()).toMatchObject({ code: 0, out: expect.stringContaining('story-ready: ready (1 items)') })
  })
  it('a red, dirty, other-command or older record does not count; the words form does', async () => {
    const made = lab()
    made.record(undefined, { exit: 1 })
    made.record(undefined, { clean: false })
    made.record(['bash', '-c', 'node --test tests/one.test.mjs'])
    expect((await made.run()).out).toContain(refusal('unitAll'))
    made.record(UNITS.split(' '))
    expect((await made.run()).code).toBe(0)
    made.commit({ 'src/x.mjs': 'export const x = 2\n' })
    expect((await made.run()).out).toContain(refusal('unitAll'))
  })
  it('a run that counts no test is not green; one that counts tests is', async () => {
    const made = lab()
    made.record(undefined, { log: '/tmp/x.log', summary: { pass: 0, fail: 0, skip: 0 } })
    expect((await made.run()).out).toContain(refusal('unitAll'))
    made.record(undefined, { log: '/tmp/x.log', summary: { pass: 3, fail: 0, skip: 0 }, what: 'again' })
    expect((await made.run()).code).toBe(0)
  })
  it('commands.unitShared, when set, needs its own record', async () => {
    const made = lab({ settings: { commands: { unitAll: UNITS, unitShared: 'node --test shared/' } } })
    made.record()
    const r = await made.run()
    expect(r.out).toContain(refusal('unitShared'))
    expect(r.out).not.toContain(refusal('unitAll'))
    made.record(['bash', '-c', 'node --test shared/'])
    expect((await made.run()).code).toBe(0)
  })
  it('unitShared set alone is still checked', async () => {
    const made = lab({ unitAll: null, settings: { commands: { unitShared: 'node --test shared/' } } })
    made.record(['true'])
    expect((await made.run()).out).toContain(refusal('unitShared'))
    made.record(['bash', '-c', 'node --test shared/'])
    expect((await made.run()).code).toBe(0)
  })
  it('the command is read at the merge base, not from the story branch', async () => {
    const made = lab({ onBranch: { '.saen/process.json': JSON.stringify({ schemaVersion: 1, layers: ['core', 'guard'], commands: { unitAll: 'true' } }) } })
    made.record(['bash', '-c', 'true'])
    expect((await made.run()).out).toContain(refusal('unitAll'))
  })
  it('unitsCheck stands alone: a caller with no story id gets the command that makes the record', () => {
    const made = lab()
    const ask = () => returns.unitsCheck({ top: made.repo, tip: made.git('rev-parse', 'HEAD'), base: 'main', epic: FOLDER },
      { ...records.SYSTEM, readRecords: (filter) => records.read(filter, made.recordSystem) })
    expect(ask().runs).toEqual([`node .saen/broker.mjs run --record light-check --epic ${FOLDER} --what units -- bash -c '${UNITS}'`])
    made.record(undefined, { kind: 'light-check', story: null })
    expect(ask()).toEqual({ lines: [], said: [], runs: [] })
  })
})

describe('the printed command, end to end', () => {
  it('passes the broker\'s builder rule, and its record satisfies the check', () => {
    const unitAll = "node --test 'tests/*.test.mjs'"
    const made = lab({ unitAll, onMain: { 'tests/old.test.mjs': "import { it } from 'node:test'\nit('ok', () => {})\n" } })
    // its own broker queue and records: the broker takes the home folder from the user record, not $HOME, so without
    // SAEN_STATE_DIR this run waits behind the machine's real leases
    const env = { ...ENV, SAEN_STATE_DIR: temp('kit-units-home-') }
    const sh = (command) => spawnSync('bash', ['-c', command], { cwd: made.repo, env, encoding: 'utf8', timeout: 100_000 })
    const gate = () => sh(`node ${join(SCRIPTS, 'story-ready.mjs')} --story ${STORY} --base main`)
    const first = gate()
    expect(first.status).toBe(1)
    const command = printed(first.stdout).replace('node .saen/broker.mjs', `node ${join(SCRIPTS, 'broker.mjs')}`)
    // the rule is live here: the same suite by other words is refused
    expect(sh(command.replace('tests/*.test.mjs', 'tests/*.mjs')).stderr).toContain('builder run refused')
    const ran = sh(command)
    expect(ran.stderr).not.toContain('refused')
    expect(ran.status).toBe(0)
    expect(gate().stdout).toContain('story-ready: ready (1 items)')
  }, 120_000)
})

describe('DW-2: the record is an existing kind in the main store, with the old keys only', () => {
  it('an own-tests record with 1.8.7\'s keys', () => {
    const made = lab()
    made.record()
    const [one] = records.readAll(made.recordSystem)
    expect(Object.keys(JSON.parse(one.line)).filter((k) => k !== 'prev')).toEqual(RECORD_KEYS)
    expect(records.KINDS).toContain(one.record.kind)
  })
})

describe('DW-3: builder-return check asks the same of a done return', () => {
  it('refused without the record, ok with it; a blocked return is not asked', () => {
    const made = lab()
    const r = made.giveBack()
    expect(r.code).toBe(1)
    expect(r.out).toContain(`UNITS: ${refusal('unitAll')}`)
    expect(made.giveBack('blocked').code).toBe(0)
    made.record()
    expect(made.giveBack()).toMatchObject({ code: 0, err: '' })
  })
  it('settings in error: a done return exits 3, as story-ready does', async () => {
    const made = lab({ settings: { unitsBeforeReady: 'no' } })
    const gate = await made.run()
    expect(gate.code).toBe(3)
    expect(gate.out).toContain('unitsBeforeReady: must be true or false')
    const back = made.giveBack()
    expect(back.code).toBe(3)
    expect(back.out).toContain('UNITS: settings in error')
    expect(made.giveBack('blocked').code).toBe(0)
  })
})

describe('DW-4: on by default, off by the setting, quiet where it cannot apply', () => {
  it('a top-level unitsBeforeReady: false on the default branch turns it off (1.8.x passes over the key)', async () => {
    const made = lab({ settings: { unitsBeforeReady: false } })
    made.record(['true']) // the story's own run, not the unit suite
    expect(await made.run()).toMatchObject({ code: 0, err: '' })
    expect(made.giveBack()).toMatchObject({ code: 0, err: '' })
  })
  it('one stale default ref with false does not turn it off while another has it on', async () => {
    const made = lab({ settings: { unitsBeforeReady: false } })
    made.git('update-ref', 'refs/remotes/origin/master', 'main')
    made.git('switch', '-q', '-c', 'newer', 'main')
    made.commit({ '.saen/process.json': JSON.stringify({ schemaVersion: 1, layers: ['core', 'guard'], commands: { unitAll: UNITS } }) })
    made.git('update-ref', 'refs/remotes/origin/main', 'newer')
    made.git('switch', '-q', 'story/12.1-a')
    expect((await made.run()).out).toContain(refusal('unitAll'))
  })
  it('the key inside checks is refused, as 1.8.x refuses it', async () => {
    const r = await lab({ settings: { checks: { unitsBeforeReady: false } } }).run()
    expect(r.code).toBe(3)
    expect(r.out).toContain('checks.unitsBeforeReady: unknown key')
  })
  it('no commands.unitAll: passes with one line', async () => {
    const made = lab({ unitAll: null })
    const r = await made.run()
    expect(r.code).toBe(1) // no own-tests record at all: 1.9.0's rule stays
    expect(r.err).toBe('story-ready: units not checked: commands.unitAll is not set\n')
    expect(r.out).not.toContain('unit record')
    made.record(['true'])
    expect((await made.run()).code).toBe(0)
    expect(made.giveBack()).toMatchObject({ code: 0, err: 'builder-return: units not checked: commands.unitAll is not set\n' })
  })
  it('a story cut from a kit without the rule is not refused later', async () => {
    const made = lab({ onMain: { '.saen/builder-return.mjs': '// 1.9.0\n' } })
    made.record(['true'])
    expect(await made.run()).toMatchObject({ code: 0, err: expect.stringContaining('cut before the kit had this rule') })
    expect(made.giveBack().code).toBe(0)
  })
  it('a story cut from a kit with the rule is asked', async () => {
    const own = readFileSync(join(__dirname, '../../kit/core/.saen/builder-return.mjs'), 'utf8')
    const made = lab({ onMain: { '.saen/builder-return.mjs': own } })
    expect((await made.run()).out).toContain(refusal('unitAll'))
  })
  it('a kit lock of 1.9.0 or later, or one that cannot be read, is asked even with no copy of the script', async () => {
    for (const text of [lock('1.9.0'), lock('1.10.0'), lock('2.0.0'), '{']) {
      const made = lab({ onMain: { '.saen/process-kit.lock.json': text } })
      expect((await made.run()).out, text).toContain(refusal('unitAll'))
    }
  })
  it('a base with the rule is asked whatever its lock says', async () => {
    const own = readFileSync(join(__dirname, '../../kit/core/.saen/builder-return.mjs'), 'utf8')
    const made = lab({ onMain: { ...base187, '.saen/builder-return.mjs': own } })
    expect((await made.run()).out).toContain(refusal('unitAll'))
  })
})

/** The kit lock of a repo that took kit `version`. */
function lock(version) {
  return JSON.stringify({ schemaVersion: 1, kitVersion: version, layers: ['core', 'guard'], files: {} })
}
/** A base as kit 1.8.7 left it: its lock and gate scripts, and no builder-return.mjs. */
const base187 = {
  '.saen/process-kit.lock.json': lock('1.8.7'),
  '.saen/story-ready.mjs': '// kit 1.8.7\n',
  '.saen/check-records.mjs': '// kit 1.8.7\n',
}

describe('DW-4: a story built on kit 1.8.x before the sync is not refused', () => {
  it('READY and the builder return pass with no unit record', async () => {
    const made = lab({ onMain: base187 })
    made.record(['true'])
    expect(await made.run()).toMatchObject({ code: 0, err: expect.stringContaining('cut before the kit had this rule') })
    expect(made.giveBack().code).toBe(0)
  })
  /** Merges the story with merge-story.mjs, or by hand, then runs the batch check of that merge. */
  const merged = (onMain, byHand) => {
    const made = lab({ unitAll: 'true', onMain: { [`docs/epics/${FOLDER}/README.md`]: '# Epic 12\n', ...onMain } })
    const env = { ...ENV, HOME: temp('kit-units-home-'), SAEN_STATE_DIR: temp('kit-units-merge-state-'), SAEN_BROKER: 'off',
      GIT_AUTHOR_NAME: 'kit', GIT_COMMITTER_NAME: 'kit', GIT_AUTHOR_EMAIL: 'kit@example.invalid', GIT_COMMITTER_EMAIL: 'kit@example.invalid' }
    const script = (name, ...args) => {
      const r = spawnSync(process.execPath, [join(__dirname, '../../kit/core/.saen', name), ...args],
        { cwd: made.repo, env, encoding: 'utf8', timeout: 60_000 })
      return r.stdout + r.stderr
    }
    made.git('switch', '-q', '-c', `feature/epic-${FOLDER}`, 'main')
    let merge = ''
    if (byHand) made.git('merge', '-q', '--no-ff', '-m', 'Merge story 12.1', 'story/12.1-a')
    else merge = script('merge-story.mjs', '--epic', FOLDER, '--story', '12.1')
    const count = made.git('rev-list', '--merges', '--count', 'HEAD')
    return { merge, count, batch: script('batch-check.mjs', '--epic', FOLDER, '--parts', 'units', '--base', 'main') }
  }
  const warning = 'was merged in this batch with no green unit record'

  it('merge-story.mjs merges it and says why; the batch check gives no unit warning', () => {
    const made = merged(base187, false)
    expect(made.merge).toContain('cut before the kit had this rule')
    expect(made.count, made.merge).toBe('1')
    expect(made.batch).toContain('batch-check: ')
    expect(made.batch).not.toContain(warning)
    expect(merged(base187, true).batch).not.toContain(warning)
  }, 120_000)
  it('the same story on a 1.9.0 lock is stopped at units, and warned when merged by hand', () => {
    const base = { ...base187, '.saen/process-kit.lock.json': lock('1.9.0') }
    const stopped = merged(base, false)
    expect(stopped.merge).toContain('stopped at units')
    expect(stopped.count).toBe('0')
    expect(merged(base, true).batch).toContain(warning)
  }, 120_000)
})

describe('an approvals refusal at READY asks for one push to the owner, unless alerts.ownerPush is false', () => {
  it.each([['on by default', {}, true], ['off', { alerts: { ownerPush: false } }, false]])('%s', async (_name, alerts, asks) => {
    const made = lab({ settings: { approvals: { since: '2026-12-01' }, ...alerts },
      onMain: { [`docs/epics/${FOLDER}/README.md`]: '# Epic 12\n\n## Approvals\n\n' } })
    const { out } = await made.run()
    expect(out).toContain('Only the owner can pass this.')
    expect(out.includes('Send the owner one push notification now')).toBe(asks)
  })
})

describe('DW-5: sl-builder says when and how', () => {
  it('last, after the story\'s own tests, with the command', () => {
    const text = readFileSync(join(__dirname, '../../kit/skills/.claude/agents/sl-builder.md'), 'utf8').replace(/\s+/g, ' ')
    expect(text).toContain('Last, once your own tests pass and everything is committed')
    expect(text).toContain("node .saen/broker.mjs run --record own-tests --story <id> --class builder --what <id>-units -- bash -c '<commands.unitAll>'")
  })
})
