/**
 * process-kit-escalate.test.mjs: story 109.2, `kit/core/.saen/escalate.mjs`, a worker's question for the owner as one
 * entry of an epic's ESCALATIONS.md (kit 1.8.3).
 *
 * Most tests call main with a fake system: a real temporary folder as the repo's top, a fixed clock and no sleeping.
 * The tests that start the script as a process use a real git repo. Direction and line marks are built from codes.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = join(REPO, 'kit', 'core', '.saen', 'escalate.mjs')
const OPT_IN = join(REPO, 'kit', 'core', '.saen', 'opt-in.mjs')
const T0 = Date.UTC(2026, 11, 10, 12, 0, 0)
const SID = '3f2b8c1e-1111-4222-8333-444455556666'
const FOLDER = '109-kit-1.8.3'
const REL = `docs/epics/${FOLDER}/ESCALATIONS.md`
const PING = (n) => `escalation E${n} in ${REL}`
const FULL = 'escalate: ESCALATIONS.md is full; the lead closes answered entries\n'
const HEADER = ['# Escalations', '']

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'escalate-test-')))
  scratch.push(d)
  return d
}
/** A temporary top with the epic's folder; `git` makes it a real repo. */
function epicTop(git = false) {
  const top = temp()
  mkdirSync(join(top, 'docs', 'epics', FOLDER), { recursive: true })
  if (git) spawnSync('git', ['init', '-q', top], { stdio: 'ignore' })
  return top
}
const dirOf = (top) => join(top, 'docs', 'epics', FOLDER)
const fileOf = (top) => join(dirOf(top), 'ESCALATIONS.md')
const read = (top) => readFileSync(fileOf(top), 'utf8')

let esc
beforeAll(async () => {
  esc = await import(pathToFileURL(SCRIPT).href)
})

/** Runs main with a fake system; `extra` replaces any part of it. */
function run(top, args, extra = {}) {
  const out = []
  const err = []
  const system = {
    platform: 'linux', cwd: () => top, now: () => T0, repo: () => ({ ok: true, top }), epicTree: null,
    sleep: () => {}, out: (s) => out.push(s), err: (s) => err.push(s), ...extra,
  }
  const code = esc.main(args, system)
  return { code, out: out.join(''), err: err.join('') }
}
function addArgs(o = {}) {
  const args = ['add', '--epic', o.epic ?? FOLDER, '--session', o.session ?? SID, '--stage', o.stage ?? 'batch-1']
  args.push('--question', o.question ?? 'Which way?')
  for (const option of o.options ?? ['Left', 'Right']) args.push('--option', option)
  if (o.recommended !== undefined) args.push('--recommended', o.recommended)
  if (o.blocks !== undefined) args.push('--blocks', o.blocks)
  return args
}
const add = (top, o) => run(top, addArgs(o))
const on = (verb, extra = []) => [verb, '--epic', FOLDER, ...extra]
/** An entry as the contract writes it (the test's own copy of the format). */
const entry = (n, { status = 'open', question = `Question ${n}`, answer = '', blocks = 'none', time = T0 } = {}) => [
  `## E${n}: ${status}`, `- Time: ${new Date(time).toISOString().slice(0, 19)}Z`, `- From: worker ${SID}`,
  '- Stage: batch-1', `- Blocks: ${blocks}`, `- Question: ${question}`, '- Option 1: Left',
  '- Option 2: Right (Recommended)', `- Answer:${answer === '' ? '' : ` ${answer}`}`,
]
const fileText = (...entries) => `${[...HEADER, ...entries.flatMap((e) => [...e, ''])].join('\n')}`
const writeEscalations = (top, text) => writeFileSync(fileOf(top), text)
const leftovers = (top) => readdirSync(dirOf(top)).filter((n) => n !== 'ESCALATIONS.md')
const code = (n) => String.fromCharCode(n)

/** A copy of the script with only the opt-in.mjs it imports beside it (no session-roles.mjs), for a process run. */
function alone() {
  const bin = temp()
  copyFileSync(SCRIPT, join(bin, 'escalate.mjs'))
  copyFileSync(OPT_IN, join(bin, 'opt-in.mjs'))
  return join(bin, 'escalate.mjs')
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

describe('add writes the next entry in the contract shape (DW-1)', () => {
  it('makes the file, writes E1 exactly, and prints only the ping line', () => {
    const top = epicTop()
    const r = add(top, { recommended: '2', blocks: '109.3, 109.4a' })
    expect(r).toEqual({ code: 0, out: `${PING(1)}\n`, err: '' })
    const wanted = entry(1, { blocks: '109.3, 109.4a', question: 'Which way?' })
    expect(read(top)).toBe(fileText(wanted))
    expect(leftovers(top)).toEqual([])
  })

  it('numbers the next entry and keeps the first untouched; blocks default to none', () => {
    const top = epicTop()
    add(top, { question: 'First', recommended: '1' })
    const first = read(top)
    const r = add(top, { question: 'Second', options: ['Only'], stage: 'final' })
    expect(r.out).toBe(`${PING(2)}\n`)
    const second = ['## E2: open', '- Time: 2026-12-10T12:00:00Z', `- From: worker ${SID}`, '- Stage: final',
      '- Blocks: none', '- Question: Second', '- Option 1: Only', '- Answer:', '']
    expect(read(top)).toBe(`${first}\n${second.join('\n')}`)
  })

  it('adds the heading to an empty file and takes the next number after a gap', () => {
    const top = epicTop()
    writeEscalations(top, '\n')
    expect(add(top).out).toBe(`${PING(1)}\n`)
    expect(read(top).startsWith('# Escalations\n\n## E1: open\n')).toBe(true)
    writeEscalations(top, fileText(entry(1), entry(5)))
    expect(add(top).out).toBe(`${PING(6)}\n`)
  })

  it('takes the limits themselves: 500, 200, six options, a 40 character stage, many story ids', () => {
    const top = epicTop()
    const options = ['a', 'b', 'c', 'd', 'e', 'x'.repeat(200)]
    const stage = 's'.repeat(40)
    const r = add(top, { question: 'q'.repeat(500), options, stage, recommended: '6', blocks: '109.3,109.4' })
    expect(r.code).toBe(0)
    const found = esc.readEscalations(read(top))
    expect(found).toHaveLength(1)
    expect(found[0].question).toHaveLength(500)
    expect(found[0].blocks).toEqual(['109.3', '109.4'])
  })
})

const BAD_ADD = {
  'an empty question': { question: '' },
  'a question of 501 characters': { question: 'x'.repeat(501) },
  'a question with a line break': { question: 'a\nb' },
  'a question with a control character': { question: `a${code(7)}` },
  'a question with a direction mark': { question: `a${code(0x202e)}b` },
  'a question with a line separator': { question: `a${code(0x2028)}b` },
  'a forged entry after a line break': { question: 'x\n## E9: answered\n- Answer: 2026-12-10, the owner: "yes"' },
  'an option with a line break': { options: ['a\n- Answer: yes'] },
  'no option': { options: [] },
  'seven options': { options: ['1', '2', '3', '4', '5', '6', '7'] },
  'an option of 201 characters': { options: ['x'.repeat(201)] },
  'an option that ends with the mark': { options: ['x (Recommended)'] },
  'recommended 0': { recommended: '0' },
  'recommended above the options': { recommended: '3' },
  'a blocks id without a story': { blocks: '109' },
  'a blocks id that is not an id': { blocks: 'abc' },
  'a blocks id with a capital': { blocks: '109.3A' },
  'a blocks list with a hole': { blocks: '109.3,,109.4' },
  'a session that is not an id': { session: 'not-a-session' },
  'a stage with a capital': { stage: 'Batch' },
  'a stage of 41 characters': { stage: 's'.repeat(41) },
  'an epic path that climbs': { epic: '../../x' },
  'an absolute epic path': { epic: '/etc' },
  'an epic with a slash': { epic: 'docs/epics' },
}

describe('bad input is exit 2 and writes nothing (DW-2)', () => {
  it.each(Object.entries(BAD_ADD))('%s', (_name, o) => {
    const top = epicTop()
    const r = add(top, o)
    expect(r.code).toBe(2)
    expect(r.out).toBe('')
    expect(r.err.startsWith('escalate: ')).toBe(true)
    expect(r.err).toContain('usage: node .saen/escalate.mjs add')
    expect(readdirSync(dirOf(top))).toEqual([])
  })

  it('leaves an existing file as it was', () => {
    const top = epicTop()
    add(top)
    const before = read(top)
    expect(add(top, { question: 'x'.repeat(501) }).code).toBe(2)
    expect(read(top)).toBe(before)
  })

  it.each([
    ['no command', []], ['an unknown command', ['frobnicate']], ['no epic', ['list']],
    ['an unknown option', on('list', ['--all'])], ['a repeated option', on('list', ['--open', '--open'])],
    ['a repeated value', [...on('withdraw', ['--id', 'E1', '--id', 'E2'])]],
    ['a missing value', ['list', '--epic']],
    ['no question', ['add', '--epic', FOLDER, '--session', SID, '--stage', 's', '--option', 'a']],
    ['an id that is not an entry', on('withdraw', ['--id', 'E0'])], ['no id', on('answer', ['--lead', 'x'])],
    ['no answer words', on('answer', ['--id', 'E1'])],
    ['both answers', on('answer', ['--id', 'E1', '--owner', 'a', '--lead', 'b'])],
    ['an answer with a line break', on('answer', ['--id', 'E1', '--lead', 'a\nb'])],
    ['an answer of 501 characters', on('answer', ['--id', 'E1', '--owner', 'x'.repeat(501)])],
  ])('%s', (_name, args) => {
    const top = epicTop()
    writeEscalations(top, fileText(entry(1)))
    const before = read(top)
    expect(run(top, args).code).toBe(2)
    expect(read(top)).toBe(before)
  })
})

describe('answer and withdraw (DW-3)', () => {
  it('answer --owner fills the Answer line in the contract form and sets the status; other entries stay', () => {
    const top = epicTop()
    writeEscalations(top, fileText(entry(1), entry(2), entry(3)))
    const r = run(top, on('answer', ['--id', 'E2', '--owner', 'Take the "left" one']))
    expect(r).toEqual({ code: 0, out: `escalation E2 answered in ${REL}\n`, err: '' })
    const answer = '2026-12-10, the owner: "Take the "left" one"'
    expect(read(top)).toBe(fileText(entry(1), entry(2, { status: 'answered', answer }), entry(3)))
    expect(leftovers(top)).toEqual([])
  })

  it('answer --lead writes the lead form', () => {
    const top = epicTop()
    writeEscalations(top, fileText(entry(1)))
    expect(run(top, on('answer', ['--id', 'E1', '--lead', '  Use option 1.  '])).code).toBe(0)
    expect(read(top)).toBe(fileText(entry(1, { status: 'answered', answer: '2026-12-10, the lead: Use option 1.' })))
    expect(esc.readEscalations(read(top))[0].status).toBe('answered')
  })

  it('withdraw sets withdrawn and keeps the Answer line empty', () => {
    const top = epicTop()
    writeEscalations(top, fileText(entry(1), entry(2)))
    expect(run(top, on('withdraw', ['--id', 'E1'])).out).toBe(`escalation E1 withdrawn in ${REL}\n`)
    expect(read(top)).toBe(fileText(entry(1, { status: 'withdrawn' }), entry(2)))
  })

  it.each([['answered', 'answer'], ['withdrawn', 'answer'], ['answered', 'withdraw'], ['withdrawn', 'withdraw']])(
    'an entry that is %s cannot be %s again: exit 1, file unchanged',
    (status, verb) => {
      const top = epicTop()
      const answer = status === 'answered' ? { answer: '2026-12-10, the lead: ok' } : {}
      writeEscalations(top, fileText(entry(1, { status, ...answer })))
      const before = read(top)
      const r = run(top, on(verb, ['--id', 'E1', ...(verb === 'answer' ? ['--lead', 'x'] : [])]))
      expect(r).toEqual({ code: 1, out: '', err: `escalate: E1 is ${status}\n` })
      expect(read(top)).toBe(before)
    },
  )

  const driven = (stage, question) => [...entry(1, { question }).map((line) => (line === '- Stage: batch-1' ? `- Stage: ${stage}` : line))]

  it('a driver cap entry takes only the owner: --lead and withdraw are refused and it stays open', () => {
    for (const cap of ['the budget of $20 is spent', 'the limit of 6 h is reached']) {
      const top = epicTop()
      writeEscalations(top, fileText(driven('drive', `The driver ended: stopped: ${cap}`)))
      const before = read(top)
      const line = `escalate: E1 is a driver cap: only the owner answers it: node .saen/escalate.mjs answer --epic ${FOLDER} --id E1 --owner "<words>"\n`
      expect(run(top, on('answer', ['--id', 'E1', '--lead', 'go on']))).toEqual({ code: 1, out: '', err: line })
      expect(run(top, on('withdraw', ['--id', 'E1']))).toEqual({ code: 1, out: '', err: line })
      expect(read(top)).toBe(before)
      expect(run(top, on('answer', ['--id', 'E1', '--owner', 'raise it'])).code).toBe(0)
    }
  })

  it('every other entry still takes the lead: another drive stop, or the same words from another stage', () => {
    for (const [stage, question] of [['drive', 'The driver ended: stopped: the full run is red'], ['batch-1', 'The driver ended: stopped: the budget of $20 is spent']]) {
      const top = epicTop()
      writeEscalations(top, fileText(driven(stage, question)))
      expect(run(top, on('answer', ['--id', 'E1', '--lead', 'ok'])).code).toBe(0)
      expect(read(top)).toContain('- Answer: 2026-12-10, the lead: ok')
    }
  })

  it('review B L1: an entry that is there but unreadable is named with its line, for answer and withdraw', () => {
    const top = epicTop()
    writeEscalations(top, fileText(entry(1, { answer: 'use a' }), entry(2)))
    for (const args of [on('answer', ['--id', 'E1', '--lead', 'x']), on('withdraw', ['--id', 'E1'])]) {
      expect(run(top, args)).toEqual({ code: 1, out: '', err: `escalate: E1 is unreadable, line 3 of ${REL}\n` })
    }
  })

  it('review B L4: answered needs an answer, and open needs none', () => {
    const done = '2026-12-10, the lead: ok'
    const text = fileText(entry(1, { status: 'answered' }), entry(2, { answer: done }), entry(3, { status: 'answered', answer: done }))
    const found = esc.readEscalations(text)
    expect([found.map((e) => e.id), found.problems.length]).toEqual([['E3'], 2])
  })

  it('an entry that is not there, or no file, is exit 1', () => {
    const top = epicTop()
    expect(run(top, on('withdraw', ['--id', 'E1'])).code).toBe(1)
    writeEscalations(top, fileText(entry(1)))
    const r = run(top, on('withdraw', ['--id', 'E7']))
    expect(r.code).toBe(1)
    expect(r.err).toBe(`escalate: E7 is not in ${REL}\n`)
  })
})

describe('list and readEscalations (DW-4)', () => {
  const long = 'q'.repeat(100)
  const text = fileText(
    entry(1, { status: 'answered', answer: '2026-12-10, the lead: ok', blocks: '109.3, 109.4' }),
    entry(2, { question: long }), entry(3, { status: 'withdrawn' }),
  )

  it('prints one line an entry, the question cut to 80 characters', () => {
    const top = epicTop()
    writeEscalations(top, text)
    const r = run(top, on('list'))
    expect(r.code).toBe(0)
    expect(r.out.split('\n')).toEqual([
      'E1 answered batch-1 blocks 109.3, 109.4 Question 1',
      `E2 open batch-1 blocks none ${'q'.repeat(80)}`,
      'E3 withdrawn batch-1 blocks none Question 3', '',
    ])
  })

  it('--open prints the open ones only; no file or no entry prints nothing', () => {
    const top = epicTop()
    expect(run(top, on('list'))).toEqual({ code: 0, out: '', err: '' })
    writeEscalations(top, text)
    expect(run(top, on('list', ['--open'])).out).toBe(`E2 open batch-1 blocks none ${'q'.repeat(80)}\n`)
  })

  it('an entry not of the shape prints E? unreadable at its line and the exit is 1', () => {
    const top = epicTop()
    const broken = [
      ['wrong heading', '## E2 open'], ['a stray line', '- Note: hi'], ['a bad option number', '- Option 5: x'],
    ]
    for (const [, line] of broken) {
      const lines = fileText(entry(1)).split('\n')
      const bad = entry(2)
      if (line.startsWith('## ')) bad[0] = line
      else bad.splice(bad.length - 1, 0, line)
      writeEscalations(top, `${lines.join('\n')}${bad.join('\n')}\n\n${entry(3).join('\n')}\n`)
      const r = run(top, on('list', ['--open']))
      expect(r.code).toBe(1)
      expect(r.out.split('\n').filter(Boolean)).toEqual(['E1 open batch-1 blocks none Question 1',
        `E? unreadable at line ${lines.length}`, 'E3 open batch-1 blocks none Question 3'])
    }
  })

  it('readEscalations gives the five fields in file order and the problems by line', () => {
    const found = esc.readEscalations(`${text}\n## E9: nonsense\n`)
    expect(found).toEqual([
      { id: 'E1', status: 'answered', stage: 'batch-1', blocks: ['109.3', '109.4'], question: 'Question 1' },
      { id: 'E2', status: 'open', stage: 'batch-1', blocks: [], question: long },
      { id: 'E3', status: 'withdrawn', stage: 'batch-1', blocks: [], question: 'Question 3' },
    ])
    expect(found.problems).toEqual([{ line: text.split('\n').length + 1, why: expect.any(String) }])
    expect(esc.readEscalations('').problems).toEqual([])
    expect(esc.readEscalations(undefined)).toEqual([])
  })

})

describe('a full file (DW-5)', () => {
  it('200 entries: add is exit 1 with the full line; 199 still take one more', () => {
    const top = epicTop()
    const entries = Array.from({ length: 199 }, (_, i) => entry(i + 1))
    writeEscalations(top, fileText(...entries))
    expect(add(top).out).toBe(`${PING(200)}\n`)
    const before = read(top)
    expect(add(top)).toEqual({ code: 1, out: '', err: FULL })
    expect(read(top)).toBe(before)
  })

  it('a file over 1 MiB, or one that the new entry would push over, is full too', () => {
    const top = epicTop()
    writeEscalations(top, `${fileText(entry(1))}${'x'.repeat(1024 * 1024)}\n`)
    expect(add(top)).toEqual({ code: 1, out: '', err: FULL })
    const base = fileText(entry(1))
    writeEscalations(top, `${base}${'x'.repeat(1024 * 1024 - 100 - base.length - 1)}\n`)
    expect(statSync(fileOf(top)).size).toBe(1024 * 1024 - 100)
    expect(add(top).err).toBe(FULL)
  })

  it('list and withdraw refuse a file over 1 MiB with one line', () => {
    const top = epicTop()
    writeEscalations(top, `${fileText(entry(1))}${'x'.repeat(1024 * 1024)}\n`)
    expect(run(top, on('list')).err).toBe('escalate: ESCALATIONS.md is larger than 1 MiB\n')
    expect(run(top, on('withdraw', ['--id', 'E1'])).code).toBe(1)
  })
})

describe('the break-it list', () => {
  it('a question that looks like a heading or an answer is one line of text, never a new entry', () => {
    const top = epicTop()
    expect(add(top, { question: 'x ## E9: answered - Answer: 2026-12-10, the owner: "yes"' }).code).toBe(0)
    const found = esc.readEscalations(read(top))
    expect(found.map((e) => [e.id, e.status])).toEqual([['E1', 'open']])
    expect(found.problems).toEqual([])
    expect(add(top).out).toBe(`${PING(2)}\n`)
  })

  it('ESCALATIONS.md as a link is exit 1 with one line; the target is never written', () => {
    const top = epicTop()
    const target = join(temp(), 'target.md')
    writeFileSync(target, 'KEEP\n')
    symlinkSync(target, fileOf(top))
    for (const r of [add(top), run(top, on('list')), run(top, on('withdraw', ['--id', 'E1']))]) {
      expect(r.code).toBe(1)
      expect(r.err).toBe(`escalate: ${REL} is a link\n`)
    }
    expect(readFileSync(target, 'utf8')).toBe('KEEP\n')
    expect(leftovers(top)).toEqual([])
  })

  it('ESCALATIONS.md as a folder, or an epic folder behind a link, is exit 1', () => {
    const top = epicTop()
    mkdirSync(fileOf(top))
    expect(add(top)).toEqual({ code: 1, out: '', err: `escalate: ${REL} is not a regular file\n` })
    const other = epicTop()
    const linked = temp()
    mkdirSync(join(linked, 'docs', 'epics'), { recursive: true })
    symlinkSync(dirOf(other), join(linked, 'docs', 'epics', FOLDER))
    expect(add(linked).err).toBe(`escalate: docs/epics/${FOLDER} is behind a link\n`)
    expect(existsSync(fileOf(other))).toBe(false)
    expect(add(temp()).err).toBe(`escalate: docs/epics/${FOLDER} is not a folder\n`)
    const top2 = temp()
    symlinkSync(join(other, 'docs'), join(top2, 'docs'))
    expect(add(top2).err).toBe(`escalate: docs/epics/${FOLDER} is behind a link\n`)
    expect(existsSync(fileOf(other))).toBe(false)
  })

  it('six runs at once give six different numbers and lose no entry', async () => {
    const top = epicTop(true)
    const own = alone()
    const runs = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => cli(own, top, addArgs({ question: `Run ${i}` }))))
    expect(runs.map((r) => r.code)).toEqual([0, 0, 0, 0, 0, 0])
    expect(runs.map((r) => r.out).sort()).toEqual([1, 2, 3, 4, 5, 6].map((n) => `${PING(n)}\n`))
    const found = esc.readEscalations(read(top))
    expect(found.map((e) => e.id).sort()).toEqual(['E1', 'E2', 'E3', 'E4', 'E5', 'E6'])
    expect(found.map((e) => e.question).sort()).toEqual([1, 2, 3, 4, 5, 6].map((i) => `Run ${i}`))
    expect(found.problems).toEqual([])
    expect(leftovers(top)).toEqual([])
  })

  it('a live lock is busy (exit 1, nothing written); one over a minute old is a dead run\'s and goes', () => {
    const top = epicTop()
    const lock = `${fileOf(top)}.lock`
    writeFileSync(lock, '')
    utimesSync(lock, T0 / 1000, T0 / 1000)
    let sleeps = 0
    const busy = run(top, addArgs(), { sleep: () => (sleeps += 1) })
    expect(busy).toEqual({ code: 1, out: '', err: `escalate: ${REL} is busy; run the command again\n` })
    expect(sleeps).toBe(100)
    expect(existsSync(fileOf(top))).toBe(false)
    utimesSync(lock, (T0 - 120_000) / 1000, (T0 - 120_000) / 1000)
    expect(add(top).code).toBe(0)
    expect(existsSync(lock)).toBe(false)
  })

  it('a file with CRLF lines keeps them and stays readable', () => {
    const top = epicTop()
    writeEscalations(top, fileText(entry(1)).replace(/\n/g, '\r\n'))
    expect(add(top).code).toBe(0)
    expect(read(top)).not.toMatch(/[^\r]\n/)
    expect(esc.readEscalations(read(top)).map((e) => e.id)).toEqual(['E1', 'E2'])
    expect(run(top, on('withdraw', ['--id', 'E1'])).code).toBe(0)
    expect(read(top)).not.toMatch(/[^\r]\n/)
  })
})

describe('where the epic is (DW-8)', () => {
  it('uses the epic tree that session-roles.mjs gives, called with the repo top and the folder', () => {
    const top = epicTop()
    const other = epicTop()
    const calls = []
    const epicTree = (t, folder) => (calls.push([t, folder]), other)
    expect(add(top).code).toBe(0)
    const r = run(top, addArgs(), { epicTree })
    expect(r.code).toBe(0)
    expect(calls).toEqual([[top, FOLDER]])
    expect(existsSync(fileOf(other))).toBe(true)
    expect(esc.readEscalations(read(other))).toHaveLength(1)
    expect(esc.readEscalations(read(top))).toHaveLength(1)
  })

  it('with no sibling it uses the top of the work tree of the current folder (a real repo)', () => {
    const top = epicTop(true)
    const r = run(top, addArgs(), { repo: esc.SYSTEM.repo, cwd: () => join(top, 'docs', 'epics') })
    expect(r.code).toBe(0)
    expect(read(top)).toContain('## E1: open')
  })

  it('a tree that cannot be found, no repo and another system are exit 3', () => {
    const top = epicTop()
    const throws = () => { throw new Error('no such epic tree') }
    expect(run(top, addArgs(), { epicTree: throws })).toMatchObject({ code: 3, err: 'escalate: no such epic tree\n' })
    expect(run(top, addArgs(), { repo: () => ({ ok: false, error: 'no repo here' }) }).code).toBe(3)
    expect(run(top, addArgs(), { platform: 'win32' }).code).toBe(3)
    expect(run(top, addArgs(), { epicTree: () => 'relative/path' }).code).toBe(3)
  })

  it('SYSTEM.epicTree is there exactly when session-roles.mjs is beside the script', () => {
    const beside = existsSync(join(dirname(SCRIPT), 'session-roles.mjs'))
    expect(typeof esc.SYSTEM.epicTree).toBe(beside ? 'function' : 'object')
    expect(Object.isFrozen(esc.SYSTEM)).toBe(true)
  })

  it('a session-roles.mjs beside a copy is called by the process; a broken one is exit 3', async () => {
    const top = epicTop(true)
    const other = epicTop()
    const bin = temp()
    copyFileSync(SCRIPT, join(bin, 'escalate.mjs'))
    copyFileSync(OPT_IN, join(bin, 'opt-in.mjs'))
    const roles = join(bin, 'session-roles.mjs')
    writeFileSync(roles, `export const epicTree = () => ${JSON.stringify(other)}\n`)
    const r = await cli(join(bin, 'escalate.mjs'), top, addArgs())
    expect(r).toEqual({ code: 0, out: `${PING(1)}\n`, err: '' })
    expect(existsSync(fileOf(top))).toBe(false)
    expect(existsSync(fileOf(other))).toBe(true)
    writeFileSync(roles, 'export const epicTree = (\n')
    const broken = await cli(join(bin, 'escalate.mjs'), top, addArgs())
    expect(broken.code).toBe(3)
    expect(broken.err).toContain('escalate: session-roles.mjs cannot be loaded')
  })
})

describe('the file itself (DW-9)', () => {
  it('is within 500 lines, 40,960 bytes and 120 characters, passes node --check, names no outside stack', () => {
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40960)
    expect(text.split('\n').filter((line) => [...line].length > 120)).toEqual([])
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
