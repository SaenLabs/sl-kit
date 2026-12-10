/**
 * process-kit-stage.test.mjs: story 109.2, `kit/core/.saen/stage.mjs`, the worker's stage lines in an epic's
 * STATUS.md and the refusal of a new line while the handoff is older than the last one (kit 1.8.3).
 *
 * Most tests call main with a fake system: a real temporary folder as the repo's top, a clock the test sets and no
 * sleeping; the handoff's file time is set with utimes. The tests that start the script as a process use a real git
 * repo. Nothing here reaches the network. Direction and line marks are built from character codes.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = join(REPO, 'kit', 'core', '.saen', 'stage.mjs')
const OPT_IN = join(REPO, 'kit', 'core', '.saen', 'opt-in.mjs')
const T0 = Date.UTC(2026, 11, 10, 12, 0, 0)
const SID = '3f2b8c1e-1111-4222-8333-444455556666'
const FOLDER = '109-kit-1.8.3'
const STATUS = `docs/epics/${FOLDER}/STATUS.md`
const HAND = `docs/epics/${FOLDER}/HANDOFF.md`
const OLDER = `stage: refresh the handoff first: ${HAND} is older than the last stage line\n`
const HEAD = '## Worker stages'

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'stage-test-')))
  scratch.push(d)
  return d
}
function epicTop(git = false) {
  const top = temp()
  mkdirSync(join(top, 'docs', 'epics', FOLDER), { recursive: true })
  if (git) spawnSync('git', ['init', '-q', top], { stdio: 'ignore' })
  return top
}
const dirOf = (top) => join(top, 'docs', 'epics', FOLDER)
const statusOf = (top) => join(dirOf(top), 'STATUS.md')
const read = (top) => readFileSync(statusOf(top), 'utf8')
const put = (top, text) => writeFileSync(statusOf(top), text)
const iso = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`
const line = (ms, text = 'builders running', stage = 'batch-1', state = 'started') =>
  `- ${iso(ms)} ${stage} ${state} ${text}`
const code = (n) => String.fromCharCode(n)
/** Sets HANDOFF.md's file time to `ms` (making the file when it is not there). */
function handoff(top, ms) {
  const path = join(dirOf(top), 'HANDOFF.md')
  writeFileSync(path, '# Handoff\n')
  utimesSync(path, ms / 1000, ms / 1000)
}

let st
beforeAll(async () => {
  st = await import(pathToFileURL(SCRIPT).href)
})

function run(top, args, extra = {}) {
  const out = []
  const err = []
  const system = {
    platform: 'linux', cwd: () => top, now: () => T0, repo: () => ({ ok: true, top }), epicTree: null,
    sleep: () => {}, out: (s) => out.push(s), err: (s) => err.push(s), ...extra,
  }
  const status = st.main(args, system)
  return { code: status, out: out.join(''), err: err.join('') }
}
function stageArgs(o = {}) {
  const args = ['--epic', o.epic ?? FOLDER, '--session', o.session ?? SID]
  return [...args, o.stage ?? 'batch-1', o.state ?? 'started', o.text ?? 'builders running']
}
/** A run at `at` ms past T0. */
const stage = (top, o, at = 0) => run(top, stageArgs(o), { now: () => T0 + at })
const leftovers = (top) => readdirSync(dirOf(top)).filter((n) => !['STATUS.md', 'HANDOFF.md'].includes(n))

/** A copy of the script with only the opt-in.mjs it imports beside it (no session-roles.mjs), for a process run. */
function alone() {
  const bin = temp()
  copyFileSync(SCRIPT, join(bin, 'stage.mjs'))
  copyFileSync(OPT_IN, join(bin, 'opt-in.mjs'))
  return join(bin, 'stage.mjs')
}
function cli(script, cwd, args) {
  return new Promise((resolve) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
    const child = spawn(process.execPath, [script, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('close', (status) => resolve({ code: status, out, err }))
  })
}

describe('stage appends the contract line under ## Worker stages (DW-6)', () => {
  it('makes STATUS.md with the heading, writes the line and prints it', () => {
    const top = epicTop()
    const r = stage(top)
    expect(r).toEqual({ code: 0, out: `${line(T0)}\n`, err: '' })
    expect(read(top)).toBe(`${HEAD}\n\n${line(T0)}\n`)
    expect(leftovers(top)).toEqual([])
  })

  it('adds the heading at the end of a file that has none, after one blank line', () => {
    const top = epicTop()
    put(top, '# Status\n\nSome notes\n\n\n')
    expect(stage(top).code).toBe(0)
    expect(read(top)).toBe(`# Status\n\nSome notes\n\n${HEAD}\n\n${line(T0)}\n`)
  })

  it('appends under an existing heading, in order, before the next section', () => {
    const top = epicTop()
    put(top, `# S\n\n${HEAD}\n\n${line(T0 - 60_000, 'old')}\n\n## Notes\n\ntext\n`)
    handoff(top, T0 - 30_000)
    expect(stage(top, { text: 'new', state: 'done' }).code).toBe(0)
    const [old, now] = [line(T0 - 60_000, 'old'), line(T0, 'new', 'batch-1', 'done')]
    expect(read(top)).toBe(`# S\n\n${HEAD}\n\n${old}\n${now}\n\n## Notes\n\ntext\n`)
    put(top, `${HEAD}\n\n## Notes\n`)
    expect(stage(top).code).toBe(0)
    expect(read(top)).toBe(`${HEAD}\n\n${line(T0)}\n\n## Notes\n`)
  })

  it('takes the limits themselves and a text that starts with two dashes after --', () => {
    const top = epicTop()
    const long = 'x'.repeat(160)
    expect(stage(top, { stage: 's'.repeat(40), text: long, state: 'blocked' }).code).toBe(0)
    handoff(top, T0)
    const args = ['--epic', FOLDER, '--session', SID, '--', 'pr', 'failed', '--odd one']
    const r = run(top, args, { now: () => T0 + 1000 })
    expect(r.out).toBe(`${line(T0 + 1000, '--odd one', 'pr', 'failed')}\n`)
    expect(st.readStages(read(top)).map((s) => s.state)).toEqual(['blocked', 'failed'])
  })

  const BAD = {
    'a stage with a capital': { stage: 'Batch' }, 'a stage of 41 characters': { stage: 's'.repeat(41) },
    'a stage with a space': { stage: 'a b' }, 'a state outside the four': { state: 'finished' },
    'a state in capitals': { state: 'DONE' }, 'an empty text': { text: '' }, 'a blank text': { text: '   ' },
    'a text of 161 characters': { text: 'x'.repeat(161) }, 'a text with a line break': { text: 'a\n- b' },
    'a text with a control character': { text: `a${code(7)}` },
    'a text with a direction mark': { text: `a${code(0x202e)}` },
    'a session that is not an id': { session: 'abc' }, 'an epic path that climbs': { epic: '../../x' },
    'an absolute epic path': { epic: '/etc' },
  }
  it.each(Object.entries(BAD))('%s is exit 2 and writes nothing', (_name, o) => {
    const top = epicTop()
    const r = stage(top, o)
    expect(r.code).toBe(2)
    expect(r.out).toBe('')
    expect(r.err).toMatch(/^stage: .*\nusage: node .saen\/stage.mjs --epic/)
    expect(readdirSync(dirOf(top))).toEqual([])
  })

  it.each([
    ['no arguments', []], ['no session', ['--epic', FOLDER, 'a', 'done', 'x']],
    ['no epic', ['--session', SID, 'a', 'done', 'x']],
    ['two words', ['--epic', FOLDER, '--session', SID, 'a', 'done']],
    ['four words', ['--epic', FOLDER, '--session', SID, 'a', 'done', 'x', 'y']],
    ['an unknown option', ['--epic', FOLDER, '--session', SID, '--now', 'a', 'done', 'x']],
    ['a repeated option', ['--epic', FOLDER, '--epic', FOLDER, '--session', SID, 'a', 'done', 'x']],
    ['a missing value', ['--epic', FOLDER, '--session']],
  ])('%s is exit 2 and writes nothing', (_name, args) => {
    const top = epicTop()
    expect(run(top, args).code).toBe(2)
    expect(readdirSync(dirOf(top))).toEqual([])
  })
})

describe('a new stage line needs a handoff as new as the last one (DW-7)', () => {
  const first = (top) => (stage(top), top) // the epic's first stage line, at T0

  it('the first stage line needs no handoff', () => {
    const top = epicTop()
    expect(existsSync(join(dirOf(top), 'HANDOFF.md'))).toBe(false)
    expect(stage(top).code).toBe(0)
  })

  it('a missing handoff, or one older than the last line, is exit 1 with the line; nothing is written', () => {
    const top = first(epicTop())
    const before = read(top)
    const missing = `stage: refresh the handoff first: ${HAND} is missing\n`
    expect(stage(top, {}, 60_000)).toEqual({ code: 1, out: '', err: missing })
    handoff(top, T0 - 10_000)
    expect(stage(top, {}, 60_000)).toEqual({ code: 1, out: '', err: OLDER })
    handoff(top, T0 - 1)
    expect(stage(top, {}, 60_000).err).toBe(OLDER)
    expect(read(top)).toBe(before)
    expect(leftovers(top)).toEqual([])
  })

  it('a handoff written since the last line lets the next one in, and then the next needs a newer one', () => {
    const top = first(epicTop())
    handoff(top, T0 + 30_000)
    expect(stage(top, { state: 'done' }, 60_000).code).toBe(0)
    expect(stage(top, { state: 'started', stage: 'batch-2' }, 120_000).err).toBe(OLDER)
    handoff(top, T0 + 60_000)
    expect(stage(top, { state: 'started', stage: 'batch-2' }, 120_000).code).toBe(0)
    expect(st.readStages(read(top)).map((s) => s.stage)).toEqual(['batch-1', 'batch-1', 'batch-2'])
  })

  it('compares whole seconds: the same second passes, the second before does not', () => {
    const top = first(epicTop())
    handoff(top, T0 + 500)
    expect(stage(top, {}, 10_000).code).toBe(0)
    handoff(top, T0 + 10_000 - 1500)
    expect(stage(top, {}, 20_000).err).toBe(OLDER)
  })

  it('a handoff that is a folder or a link is not a handoff', () => {
    const top = first(epicTop())
    mkdirSync(join(dirOf(top), 'HANDOFF.md'))
    expect(stage(top, {}, 5000).err).toBe(`stage: refresh the handoff first: ${HAND} is not a regular file\n`)
  })
})

describe('readStages (DW-8)', () => {
  it('review B L3: only the section counts, not a stage line quoted under a later or an earlier heading', () => {
    const [old, last] = [line(T0, 'old', 'batch-1', 'started'), line(T0 + 1000, 'end', 'final', 'done')]
    const text = ['# Status', old, HEAD, '', last, '', '## Checkpoint', '', old, ''].join('\n')
    expect(st.readStages(text).map((s) => s.stage)).toEqual(['final'])
    expect(st.readStages(`${last}\n\n## Checkpoint\n${old}\n`).map((s) => s.stage)).toEqual(['final']) // a file's end
  })
  it('gives the lines of the shape, oldest first as the file has them, and skips the rest', () => {
    const text = [
      '# Status', HEAD, '', line(T0, 'one', 'batch-1', 'started'), '- not a stage line',
      '- 2026-13-45T25:61:61Z batch-1 done wrong time', `- ${iso(T0)} Batch done upper stage`,
      `- ${iso(T0)} batch-1 finished wrong state`, `- ${iso(T0)} batch-1 done`,
      `- ${iso(T0)} batch-1 done ${'x'.repeat(161)}`, `  ${line(T0)}`, `* ${line(T0).slice(2)}`,
      `${line(T0 + 1000, 'two', 'merge-109.3', 'done')}\r`, line(T0 + 2000, 'three', 'final', 'blocked'), '## Notes',
    ].join('\n')
    expect(st.readStages(text)).toEqual([
      { time: iso(T0), stage: 'batch-1', state: 'started', text: 'one' },
      { time: iso(T0 + 1000), stage: 'merge-109.3', state: 'done', text: 'two' },
      { time: iso(T0 + 2000), stage: 'final', state: 'blocked', text: 'three' },
    ])
    expect(st.readStages('')).toEqual([])
    expect(st.readStages(null)).toEqual([])
  })

  it('uses the epic tree that session-roles.mjs gives, called with the repo top and the folder', () => {
    const top = epicTop()
    const other = epicTop()
    const calls = []
    const epicTree = (t, folder) => (calls.push([t, folder]), other)
    expect(run(top, stageArgs(), { epicTree }).code).toBe(0)
    expect(calls).toEqual([[top, FOLDER]])
    expect(existsSync(statusOf(other))).toBe(true)
    expect(existsSync(statusOf(top))).toBe(false)
  })

  it('with no sibling it uses the top of the work tree of the current folder (a real repo)', () => {
    const top = epicTop(true)
    const r = run(top, stageArgs(), { repo: st.SYSTEM.repo, cwd: () => join(top, 'docs') })
    expect(r.code).toBe(0)
    expect(read(top)).toContain(line(T0))
  })

  it('a tree that cannot be found, no repo and another system are exit 3', () => {
    const top = epicTop()
    const throws = () => { throw new Error('no such epic tree') }
    expect(run(top, stageArgs(), { epicTree: throws })).toMatchObject({ code: 3, err: 'stage: no such epic tree\n' })
    expect(run(top, stageArgs(), { repo: () => ({ ok: false, error: 'no repo here' }) }).code).toBe(3)
    expect(run(top, stageArgs(), { platform: 'win32' }).code).toBe(3)
    expect(run(top, stageArgs(), { epicTree: () => 'relative/path' }).code).toBe(3)
  })

  it('SYSTEM.epicTree is there exactly when session-roles.mjs is beside the script', () => {
    const beside = existsSync(join(dirname(SCRIPT), 'session-roles.mjs'))
    expect(typeof st.SYSTEM.epicTree).toBe(beside ? 'function' : 'object')
    expect(Object.isFrozen(st.SYSTEM)).toBe(true)
  })

  it('a session-roles.mjs beside a copy is called by the process; a broken one is exit 3', async () => {
    const top = epicTop(true)
    const other = epicTop()
    const own = alone()
    const roles = join(dirname(own), 'session-roles.mjs')
    writeFileSync(roles, `export const epicTree = () => ${JSON.stringify(other)}\n`)
    const r = await cli(own, top, stageArgs())
    expect([r.code, r.err]).toEqual([0, ''])
    expect(r.out).toMatch(/^- \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z batch-1 started builders running\n$/)
    expect(existsSync(statusOf(top))).toBe(false)
    expect(existsSync(statusOf(other))).toBe(true)
    writeFileSync(roles, 'export const epicTree = (\n')
    const broken = await cli(own, top, stageArgs())
    expect(broken.code).toBe(3)
    expect(broken.err).toContain('stage: session-roles.mjs cannot be loaded')
  })
})

describe('the break-it list', () => {
  it('a STATUS.md with no final line break still gets the line on its own line', () => {
    const top = epicTop()
    put(top, '# Status\nlast words')
    expect(stage(top).code).toBe(0)
    expect(read(top)).toBe(`# Status\nlast words\n\n${HEAD}\n\n${line(T0)}\n`)
    put(top, `${HEAD}\n\n${line(T0 - 5000, 'old')}`)
    handoff(top, T0)
    expect(stage(top).code).toBe(0)
    expect(read(top)).toBe(`${HEAD}\n\n${line(T0 - 5000, 'old')}\n${line(T0)}\n`)
  })

  it('a STATUS.md with CRLF lines keeps them, and the line starts on its own line', () => {
    const top = epicTop()
    put(top, `# Status\r\n\r\n${HEAD}\r\n\r\n${line(T0 - 5000, 'old')}\r\n`)
    handoff(top, T0)
    expect(stage(top).code).toBe(0)
    expect(read(top)).toBe(`# Status\r\n\r\n${HEAD}\r\n\r\n${line(T0 - 5000, 'old')}\r\n${line(T0)}\r\n`)
    put(top, '# Status\r\nno heading')
    expect(stage(top).code).toBe(0)
    expect(read(top)).not.toMatch(/[^\r]\n/)
    expect(st.readStages(read(top))).toHaveLength(1)
  })

  it('STATUS.md as a link, a folder or too big is exit 1 and nothing is written through it', () => {
    const top = epicTop()
    const target = join(temp(), 'target.md')
    writeFileSync(target, 'KEEP\n')
    symlinkSync(target, statusOf(top))
    expect(stage(top)).toEqual({ code: 1, out: '', err: `stage: ${STATUS} is a link\n` })
    expect(readFileSync(target, 'utf8')).toBe('KEEP\n')
    const second = epicTop()
    mkdirSync(statusOf(second))
    expect(stage(second).err).toBe(`stage: ${STATUS} is not a regular file\n`)
    const third = epicTop()
    put(third, `${'x'.repeat(1024 * 1024)}\n`)
    expect(stage(third).err).toBe('stage: STATUS.md is larger than 1 MiB\n')
    expect(leftovers(top).concat(leftovers(second), leftovers(third))).toEqual([])
  })

  it('an epic folder behind a link, or missing, is exit 1', () => {
    const other = epicTop()
    const linked = temp()
    mkdirSync(join(linked, 'docs', 'epics'), { recursive: true })
    symlinkSync(dirOf(other), join(linked, 'docs', 'epics', FOLDER))
    expect(stage(linked).err).toBe(`stage: docs/epics/${FOLDER} is behind a link\n`)
    expect(stage(temp()).err).toBe(`stage: docs/epics/${FOLDER} is not a folder\n`)
    expect(existsSync(statusOf(other))).toBe(false)
  })

  it('six runs at once keep every line, once', async () => {
    const top = epicTop(true)
    handoff(top, Date.now() + 3_600_000)
    const own = alone()
    const runs = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => cli(own, top, stageArgs({ text: `Run ${i}` }))))
    expect(runs.map((r) => r.code)).toEqual([0, 0, 0, 0, 0, 0])
    expect(st.readStages(read(top)).map((s) => s.text).sort()).toEqual([1, 2, 3, 4, 5, 6].map((i) => `Run ${i}`))
    expect(read(top).split(HEAD).length).toBe(2)
    expect(leftovers(top)).toEqual([])
  })

  it('a live lock is busy (exit 1); one over a minute old is a dead run\'s and goes', () => {
    const top = epicTop()
    const lock = `${statusOf(top)}.lock`
    writeFileSync(lock, '')
    utimesSync(lock, T0 / 1000, T0 / 1000)
    let sleeps = 0
    const busy = run(top, stageArgs(), { sleep: () => (sleeps += 1) })
    expect(busy).toEqual({ code: 1, out: '', err: `stage: ${STATUS} is busy; run the command again\n` })
    expect(sleeps).toBe(100)
    utimesSync(lock, (T0 - 120_000) / 1000, (T0 - 120_000) / 1000)
    expect(stage(top).code).toBe(0)
    expect(existsSync(lock)).toBe(false)
  })
})

describe('the file itself (DW-9)', () => {
  it('is within 500 lines, 40,960 bytes and 120 characters, passes node --check, names no outside stack', () => {
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40960)
    expect(text.split('\n').filter((one) => [...one].length > 120)).toEqual([])
    expect(spawnSync(process.execPath, ['--check', SCRIPT]).status).toBe(0)
    const fixture = JSON.parse(readFileSync(join(REPO, 'tests', 'fixtures', 'kit', 'core-generic.json'), 'utf8'))
    const names = [...fixture.stacks, ...fixture.productFiles].map((name) => name.toLowerCase())
    for (const name of names) expect(text.toLowerCase()).not.toContain(name)
  })

  it('imports without printing or writing anything', () => {
    const load = `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)})`
    const quiet = spawnSync(process.execPath, ['--input-type=module', '-e', load])
    expect([quiet.status, quiet.stdout.length, quiet.stderr.length]).toEqual([0, 0, 0])
  })
})
