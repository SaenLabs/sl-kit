/**
 * process-kit-units-before-ready.test.mjs — story 112.31: no story and no fix is ready until the whole unit suite has a
 * green record at its tip. story-ready.mjs (the UNIT SUITES rule of story-ready-records.mjs) and builder-return.mjs
 * `check`, with the setting read by opt-in.mjs.
 *
 * Each case makes a real git repo under the temporary folder (no real git config is read) and its own state folder.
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

const ENV = { PATH: process.env.PATH ?? '', LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const FOLDER = '12-units'
const STORY = `docs/epics/${FOLDER}/stories/STORY-12.1-a-story.md`
const UNITS = 'node --test tests/'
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
/** The words after `--` of the command a refusal prints, as a shell reads them. */
const printedWords = (out) => {
  const tail = out.split('\n').find((l) => l.includes('; run: ')).split(' -- ')[1]
  return spawnSync('bash', ['-c', `printf '%s\\0' ${tail}`], { encoding: 'utf8' }).stdout.split('\0').slice(0, -1)
}

describe('DW-1: READY needs a green, clean unit record covering the tip', () => {
  it('no record: refused, and the printed command makes the record that passes', async () => {
    const made = lab({ unitAll: "node --test 'tests/a b/'" })
    const first = await made.run()
    expect(first.code).toBe(1)
    expect(first.out).toContain(`story-ready: ${refusal('unitAll')}`)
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
  it('commands.unitShared, when set, needs its own record', async () => {
    const made = lab({ settings: { commands: { unitAll: UNITS, unitShared: 'node --test shared/' } } })
    made.record()
    const r = await made.run()
    expect(r.out).toContain(refusal('unitShared'))
    expect(r.out).not.toContain(refusal('unitAll'))
    made.record(['bash', '-c', 'node --test shared/'])
    expect((await made.run()).code).toBe(0)
  })
  it('the command is read at the merge base, not from the story branch', async () => {
    const made = lab({ onBranch: { '.saen/process.json': JSON.stringify({ schemaVersion: 1, layers: ['core', 'guard'], commands: { unitAll: 'true' } }) } })
    made.record(['bash', '-c', 'true'])
    expect((await made.run()).out).toContain(refusal('unitAll'))
  })
})

describe('DW-2: the record is an existing kind in the main store, with the old keys only', () => {
  it('an own-tests record with 1.8.7\'s keys', async () => {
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
})

describe('DW-4: on by default, off by the setting, quiet where it cannot apply', () => {
  it.each([
    ['unitsBeforeReady: false (top level, which 1.8.x passes over)', { unitsBeforeReady: false }],
    ['checks.unitsBeforeReady: false', { checks: { unitsBeforeReady: false } }],
  ])('%s', async (_, settings) => {
    const made = lab({ settings })
    made.record(['true']) // the story's own run, not the unit suite
    expect(await made.run()).toMatchObject({ code: 0, err: '' })
    expect(made.giveBack()).toMatchObject({ code: 0, err: '' })
  })
  it('a value that is no boolean is a settings error', async () => {
    const r = await lab({ settings: { unitsBeforeReady: 'no' } }).run()
    expect(r.code).toBe(3)
    expect(r.out).toContain('checks.unitsBeforeReady: must be true or false')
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
    const made = lab({ onMain: { '.saen/story-ready-records.mjs': '// 1.9.0\n' } })
    made.record(['true'])
    expect(await made.run()).toMatchObject({ code: 0, err: expect.stringContaining('cut before the kit had this rule') })
    expect(made.giveBack().code).toBe(0)
  })
  it('a story cut from a kit with the rule is asked', async () => {
    const own = readFileSync(join(__dirname, '../../kit/core/.saen/story-ready-records.mjs'), 'utf8')
    const made = lab({ onMain: { '.saen/story-ready-records.mjs': own } })
    expect((await made.run()).out).toContain(refusal('unitAll'))
  })
})

describe('DW-5: sl-builder says when and how', () => {
  it('last, after the story\'s own tests, with the command', () => {
    const text = readFileSync(join(__dirname, '../../kit/skills/.claude/agents/sl-builder.md'), 'utf8').replace(/\s+/g, ' ')
    expect(text).toContain('Last, once your own tests pass and everything is committed')
    expect(text).toContain("node .saen/broker.mjs run --record own-tests --story <id> --class builder --what <id>-units -- bash -c '<commands.unitAll>'")
  })
})
