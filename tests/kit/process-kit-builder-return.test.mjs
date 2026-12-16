/**
 * process-kit-builder-return.test.mjs — story 112.17: `kit/core/.saen/builder-return.mjs check` (DW-10 to DW-12) and
 * the builder agent's return text (DW-13). Each case makes its own git repo and passes its own records.
 * KIT_BUILDER_RETURN_SCRIPT can name another copy of the script (to show these tests failing on a missing one).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_BUILDER_RETURN_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'builder-return.mjs')
const AGENT = join(REPO, 'kit', 'skills', '.claude', 'agents', 'sl-builder.md')
const ENV = { PATH: process.env.PATH ?? '', LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }

let m
let rec
const scratch = []
beforeAll(async () => {
  m = await import(pathToFileURL(SCRIPT).href)
  rec = await import(pathToFileURL(join(REPO, 'kit', 'core', '.saen', 'check-records.mjs')).href)
})
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })

/** A repo with the integration branch `feature/epic-12-demo` and a story branch with two changed files. */
function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-return-')))
  scratch.push(dir)
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, env: ENV, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  git('init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'base.txt'), 'b\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  git('branch', 'feature/epic-12-demo')
  git('checkout', '-q', '-b', 'story/12.1-thing')
  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'src', 'a.mjs'), 'a\n')
  writeFileSync(join(dir, 'b.mjs'), 'b\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'work')
  return { dir, tip: git('rev-parse', 'HEAD'), git }
}
const LINE = JSON.stringify({ kind: 'own-tests' })
const run = (fx, reply, { records = [], extra = [], story = '12.1' } = {}) => {
  const out = []
  const err = []
  const system = {
    git: (args) => {
      const r = spawnSync('git', args, { cwd: fx.dir, env: ENV, encoding: 'utf8' })
      return { status: r.status, stdout: r.stdout ?? '' }
    },
    records: () => records,
    input: () => Buffer.from(reply),
    out: (t) => out.push(t),
    err: (t) => err.push(t),
  }
  const status = m.main(['check', '--epic', 'docs/epics/12-demo', '--story', story, ...extra, 'reply.txt'], system)
  return { status, out: out.join(''), err: err.join('') }
}
const block = (more = {}) => {
  const k = { STATUS: 'done', COMMIT: '', FILES: 'b.mjs, src/a.mjs', CHECKS: 'none', OPEN: 'none', ...more }
  return `All done.\n${Object.entries(k).map(([key, v]) => `${key}: ${v}`).join('\n')}\n`
}

describe('DW-10: the block is checked against git and the check records', () => {
  it('a good block passes: ok, exit 0, the commit as a short prefix too', () => {
    const fx = fixture()
    expect(run(fx, block({ COMMIT: fx.tip }))).toMatchObject({ status: 0 })
    expect(run(fx, block({ COMMIT: fx.tip.slice(0, 12) })).out).toContain('builder-return: ok')
  })

  it('STATUS running (or any other word) is refused', () => {
    const fx = fixture()
    const r = run(fx, block({ COMMIT: fx.tip, STATUS: 'running' }))
    expect(r.status).toBe(1)
    expect(r.out).toContain('STATUS: running is not done, blocked, stopped')
  })

  it('a COMMIT that is not the tip of story/<id>-* is refused', () => {
    const fx = fixture()
    const r = run(fx, block({ COMMIT: 'a'.repeat(12) }))
    expect(r.status).toBe(1)
    expect(r.out).toContain('is not the tip of story/12.1-*')
    expect(run(fx, block({ COMMIT: 'zz' })).out).toContain('COMMIT: zz is not 12 to 40 hex')
  })

  it('FILES: one line for each file missing and each file extra, compared as sets', () => {
    const fx = fixture()
    const r = run(fx, block({ COMMIT: fx.tip, FILES: 'src/a.mjs, other.txt' }))
    expect(r.status).toBe(1)
    expect(r.out.split('\n').filter(Boolean)).toEqual(['FILES: missing b.mjs', 'FILES: extra other.txt'])
    expect(run(fx, block({ COMMIT: fx.tip, FILES: 'src/a.mjs, b.mjs' })).status).toBe(0)
  })

  it('--base names the base branch instead of the integration branch', () => {
    const fx = fixture()
    fx.git('branch', 'other-base', 'story/12.1-thing~1')
    const r = run(fx, block({ COMMIT: fx.tip, FILES: 'b.mjs, src/a.mjs' }), { extra: ['--base', 'other-base'] })
    expect(r.status).toBe(0)
  })

  it('M15: with no --base, the integration branch comes from the committed integrationBranch setting', () => {
    const fx = fixture()
    fx.git('branch', '-m', 'feature/epic-12-demo', 'int/12-demo')
    fx.git('checkout', '-q', 'main')
    mkdirSync(join(fx.dir, '.saen'))
    writeFileSync(join(fx.dir, '.saen', 'process.json'), JSON.stringify({ integrationBranch: 'int/{NN}-{slug}' }))
    fx.git('add', '-A')
    fx.git('commit', '-q', '-m', 'settings')
    const r = run(fx, block({ COMMIT: fx.tip, FILES: 'b.mjs, src/a.mjs' }))
    expect(r.out).not.toContain('git cannot diff')
    expect(r.status, r.out).toBe(0)
  })

  it('each CHECKS entry must be a record of the story with that kind and exit code', () => {
    const fx = fixture()
    const record = { story: '12.1', kind: 'own-tests', exit: 0, commit: fx.tip }
    const records = [{ record, line: LINE }]
    const id = rec.recordId(LINE)
    expect(run(fx, block({ COMMIT: fx.tip, CHECKS: `${id} own-tests 0` }), { records }).status).toBe(0)
    for (const bad of [`${id} own-tests 1`, `${id} light-check 0`, `${'0'.repeat(12)} own-tests 0`]) {
      const r = run(fx, block({ COMMIT: fx.tip, CHECKS: bad }), { records })
      expect(r.status, bad).toBe(1)
      expect(r.out).toContain(`CHECKS: no record ${bad}`)
    }
    const other = [{ record: { ...record, story: '12.2' }, line: LINE }]
    expect(run(fx, block({ COMMIT: fx.tip, CHECKS: `${id} own-tests 0` }), { records: other }).status).toBe(1)
  })

  it('a check must have run at COMMIT or an ancestor of it, and the output says which', () => {
    const fx = fixture()
    const id = rec.recordId(LINE)
    const at = (commit) => run(fx, block({ COMMIT: fx.tip, CHECKS: `${id} own-tests 0` }),
      { records: [{ record: { story: '12.1', kind: 'own-tests', exit: 0, commit }, line: LINE }] })
    expect(at(fx.tip).out).toContain(`check ${id} ran at the returned commit`)
    expect(at(fx.git('rev-parse', 'HEAD~1')).out).toContain(`check ${id} ran at the earlier commit`)
    const r = at('b'.repeat(40))
    expect(r.status).toBe(1)
    expect(r.out).toContain('not at COMMIT or an ancestor of it')
  })

  it('an empty CHECKS list and a blank OPEN reason are refused', () => {
    const fx = fixture()
    for (const CHECKS of [';', ';;']) expect(run(fx, block({ COMMIT: fx.tip, CHECKS })).out).toContain('CHECKS: no entry')
    const r = run(fx, block({ COMMIT: fx.tip, STATUS: 'blocked', OPEN: '   ' }))
    expect(r.status).toBe(1)
    expect(r.out).toContain('OPEN: missing')
  })

  it('a renamed file is listed by both paths; two branches of the story are refused', () => {
    const fx = fixture()
    fx.git('mv', 'base.txt', 'moved.txt')
    fx.git('commit', '-q', '-m', 'move')
    const tip = fx.git('rev-parse', 'HEAD')
    expect(run(fx, block({ COMMIT: tip, FILES: 'b.mjs, src/a.mjs, base.txt, moved.txt' })).status).toBe(0)
    fx.git('branch', 'story/12.1-old', 'HEAD~1')
    expect(run(fx, block({ COMMIT: tip })).out).toContain('more than one branch matches')
  })

  it('keys out of order or missing are refused', () => {
    const fx = fixture()
    const swapped = `STATUS: done\nFILES: x\nCOMMIT: ${fx.tip}\nCHECKS: none\nOPEN: none\n`
    expect(run(fx, swapped).status).toBe(1)
    expect(run(fx, `STATUS: done\nCOMMIT: ${fx.tip}\nFILES: x\nOPEN: none\n`).status).toBe(1)
  })

  it('bad arguments exit 2', () => {
    const fx = fixture()
    expect(m.main(['check', '--story', 'x', 'f'], { err: () => {}, out: () => {}, input: () => '', git: fx.git })).toBe(2)
    expect(spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' }).status).toBe(2)
  })
})

describe('DW-11: a long reply, hidden characters, no block', () => {
  it('a reply over 64 KiB is refused', () => {
    const fx = fixture()
    const r = run(fx, `${'x'.repeat(65 * 1024)}\n${block({ COMMIT: fx.tip })}`)
    expect(r.status).toBe(1)
    expect(r.out).toContain('over 64 KiB')
  })

  it('a block line with a control or direction character is refused and shown escaped', () => {
    const fx = fixture()
    const r = run(fx, block({ COMMIT: fx.tip, OPEN: 'fine ‮ evil\u0007' }))
    expect(r.status).toBe(1)
    expect(r.out).toContain('\\u{202e}')
    expect(r.out).toContain('\\u{7}')
    expect(r.out).not.toContain('‮')
  })

  it('a reply with no block prints builder-return: no return block', () => {
    const fx = fixture()
    const r = run(fx, 'I built it, all good.\n')
    expect(r.status).toBe(1)
    expect(r.out).toBe('builder-return: no return block\n')
  })
})

describe('DW-12: done with no checks, blocked and stopped', () => {
  it('done with CHECKS: none passes and says no checks recorded', () => {
    const fx = fixture()
    const r = run(fx, block({ COMMIT: fx.tip }))
    expect(r.status).toBe(0)
    expect(r.out).toContain('builder-return: no checks recorded')
  })

  it('blocked or stopped needs an OPEN line other than none', () => {
    const fx = fixture()
    for (const status of ['blocked', 'stopped']) {
      const r = run(fx, block({ COMMIT: fx.tip, STATUS: status }))
      expect(r.status, status).toBe(1)
      expect(r.out).toContain(`OPEN: needs a reason when STATUS is ${status}`)
      expect(run(fx, block({ COMMIT: fx.tip, STATUS: status, OPEN: 'needs file X' })).status, status).toBe(0)
    }
  })
})

describe('DW-13: the builder agent says the final reply ends with the block', () => {
  const text = readFileSync(AGENT, 'utf8')
  it('names the five keys and the check command, and the old free-text line is gone', () => {
    for (const key of ['STATUS:', 'COMMIT:', 'FILES:', 'CHECKS:', 'OPEN:']) expect(text).toContain(key)
    expect(text).toContain('builder-return.mjs check')
    expect(text).not.toContain('Your final reply is short')
  })

  it('builder-return.mjs stays under 300 lines', () => {
    expect(readFileSync(SCRIPT, 'utf8').split('\n').length).toBeLessThan(300)
  })
})
