/**
 * process-kit-main-run.test.mjs — story 119.7: when the default branch's full run may start (mayStart), once per
 * commit (alreadyRan), its broker lease (leaseSpec), the reports it reads (readReports), the machine it reads
 * (machineOf) and a red run's merges since the last green run (redSection), in `kit/core/.saen/main-run.mjs`.
 *
 * mayStart and alreadyRan are pure: each case passes its own machine and reports. machineOf runs in a child with its
 * own state folder (never the owner's); a live builder lease is held by a real `broker.mjs run` in that folder.
 * redSection reads a throwaway repo with a bare `origin`.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { childEnv } from '../setup/no-real-home.mjs'

const KIT = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const SCRIPT = join(KIT, 'main-run.mjs')
const load = () => import(pathToFileURL(SCRIPT).href)

const scratch = []
const temp = (prefix = 'kit-main-run-') => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(dir)
  return dir
}
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

const NOW = new Date('2026-12-04T23:30:00')
const ago = (minutes) => new Date(NOW.getTime() - minutes * 60_000).toISOString()
const quiet = (extra = {}) => ({ load: [0, 0, 0], cpus: 16, leases: [], events: [], ...extra })
const IDLE = { idle: { minutes: 5, maxLoadShare: 0.5 } }

describe('[DW-1] mayStart', () => {
  it('off never starts', async () => {
    const { mayStart } = await load()
    expect(mayStart('off', NOW, quiet())).toEqual({ start: false, why: 'main run: off' })
  })

  it('[B-6] a window 22:00-06:00: 05:59 started, 06:00 not; the load per CPU must be under maxLoad', async () => {
    const { mayStart } = await load()
    const window = { window: '22:00-06:00', maxLoad: 0.5 }
    expect(mayStart(window, new Date('2026-12-05T05:59:00'), quiet())).toEqual({ start: true })
    expect(mayStart(window, new Date('2026-12-05T06:00:00'), quiet())).toEqual({ start: false, why: 'outside nightly.window 22:00-06:00 (it is 06:00)' })
    expect(mayStart(window, NOW, quiet({ load: [8, 0, 0] })).why).toMatch(/the load is 0.50 per CPU, at or over nightly.maxLoad 0.5/)
    expect(mayStart(window, NOW, quiet({ load: [7.9, 0, 0] }))).toEqual({ start: true })
    // a window run reads no lease or event log: a machine with neither still starts
    expect(mayStart(window, NOW, quiet({ leases: null, events: null }))).toEqual({ start: true })
  })

  it('a window setting with no window (optIn.nightly on, nightly.window not set): not started', async () => {
    const { mayStart } = await load()
    expect(mayStart({ window: null, maxLoad: 0.5 }, NOW, quiet())).toEqual({ start: false, why: 'no window is set (mainRun.window or nightly.window)' })
  })

  it('idle: no live lease, no builder, final or release end in the last minutes, load share at most maxLoadShare: started', async () => {
    const { mayStart } = await load()
    expect(mayStart(IDLE, NOW, quiet())).toEqual({ start: true })
    expect(mayStart(IDLE, NOW, quiet({ load: [8, 0, 0] }))).toEqual({ start: true }) // 0.5: at most, so it starts
    const events = [{ type: 'end', class: 'builder', time: ago(6) }, { type: 'end', class: 'nightly', time: ago(1) }, { type: 'grant', class: 'final', time: ago(1) }]
    expect(mayStart(IDLE, NOW, quiet({ events }))).toEqual({ start: true })
  })

  it('[B-1] a builder lease that ended 4 minutes ago with minutes 5: not started; final and release count too', async () => {
    const { mayStart } = await load()
    const at = mayStart(IDLE, NOW, quiet({ events: [{ type: 'end', class: 'builder', time: ago(4) }] }))
    expect(at).toEqual({ start: false, why: 'a builder lease ended 4 min ago (within mainRun.idle.minutes 5)' })
    for (const kind of ['final', 'release']) expect(mayStart(IDLE, NOW, quiet({ events: [{ type: 'end', class: kind, time: ago(2) }] })).start).toBe(false)
    // an end dated after now (a clock that moved) counts as recent
    expect(mayStart(IDLE, NOW, quiet({ events: [{ type: 'end', class: 'builder', time: ago(-3) }] })).start).toBe(false)
  })

  it('[B-2] a live nightly or builder lease: not started', async () => {
    const { mayStart } = await load()
    for (const kind of ['nightly', 'builder']) {
      expect(mayStart(IDLE, NOW, quiet({ leases: [{ class: kind, what: 'x' }] }))).toEqual({ start: false, why: `a ${kind} lease is live ('x')` })
    }
  })

  it('[B-3] load share 0.9 with maxLoadShare 0.5: not started', async () => {
    const { mayStart } = await load()
    expect(mayStart(IDLE, NOW, quiet({ load: [14.4, 0, 0] }))).toEqual({ start: false, why: 'the load is 0.90 per CPU, over mainRun.idle.maxLoadShare 0.5' })
  })

  it('[B-4] an event log or leases that cannot be read: not started, and why says so (never idle)', async () => {
    const { mayStart } = await load()
    const events = mayStart(IDLE, NOW, quiet({ events: null, unread: 'EACCES' }))
    expect(events.start).toBe(false)
    expect(events.why).toBe("the broker's event log cannot be read (EACCES), so the machine is not known to be idle")
    const leases = mayStart(IDLE, NOW, quiet({ leases: null, unread: 'a bad folder' }))
    expect(leases).toEqual({ start: false, why: 'the live leases cannot be read (a bad folder), so the machine is not known to be idle' })
    expect(mayStart(IDLE, NOW, quiet({ load: null })).why).toBe('the load cannot be read')
  })
})

describe('[DW-2] alreadyRan and [B-5]', () => {
  const C = 'a'.repeat(40)
  it('true when a report of the commit ran (passed or red); a skipped, refused or cancelled one did not run', async () => {
    const { alreadyRan } = await load()
    expect(alreadyRan([{ commit: C, result: 'passed' }], C)).toBe(true)
    expect(alreadyRan([{ commit: C, result: 'failed' }], C)).toBe(true)
    expect(alreadyRan([{ commit: C, result: 'skipped' }, { commit: C, result: 'refused' }, { commit: C, result: 'cancelled' }], C)).toBe(false)
    expect(alreadyRan([{ commit: 'b'.repeat(40), result: 'passed' }], C)).toBe(false)
    expect(alreadyRan([], C)).toBe(false)
  })

  it('leaseSpec: class nightly, what main-run <commit 12>', async () => {
    const { leaseSpec } = await load()
    expect(leaseSpec('0123456789abcdef'.repeat(2) + '01234567')).toEqual({ class: 'nightly', what: 'main-run 0123456789ab' })
  })

  it('readReports: oldest first (a -2 after its first), with result, commit and branch; other files left out', async () => {
    const { readReports } = await load()
    const dir = temp()
    const report = (result, commit, branch = 'main') => `# Nightly full run\n\n- result: ${result}\n- commit: ${commit} (${branch}, committed 2026-12-04T10:00:00Z)\n`
    writeFileSync(join(dir, '2026-12-04-2330.md'), report('skipped: outside', 'a'.repeat(40)))
    writeFileSync(join(dir, '2026-12-04-2330-2.md'), report('passed', 'b'.repeat(40)))
    writeFileSync(join(dir, '2026-12-03-2330.md'), report('failed', 'c'.repeat(40), 'trunk'))
    writeFileSync(join(dir, 'notes.md'), report('passed', 'd'.repeat(40)))
    symlinkSync(join(dir, '2026-12-03-2330.md'), join(dir, '2026-12-05-2330.md'))
    expect(readReports(dir)).toEqual([
      { name: '2026-12-03-2330.md', result: 'failed', commit: 'c'.repeat(40), branch: 'trunk' },
      { name: '2026-12-04-2330.md', result: 'skipped', commit: 'a'.repeat(40), branch: 'main' },
      { name: '2026-12-04-2330-2.md', result: 'passed', commit: 'b'.repeat(40), branch: 'main' },
    ])
    expect(readReports(join(dir, 'missing'))).toEqual([])
  })
})

describe('[DW-1] machineOf reads the live leases and the event log of its state folder', () => {
  const probe = (state, cwd) => {
    const code = `const { machineOf } = await import(${JSON.stringify(pathToFileURL(SCRIPT).href)})
const { SYSTEM } = await import(${JSON.stringify(pathToFileURL(join(KIT, 'run-ledger.mjs')).href)})
const m = machineOf({ ...SYSTEM, loadavg: () => [1, 0, 0], cpus: () => 4 })
process.stdout.write(JSON.stringify({ ...m, leases: m.leases?.map((one) => [one.class, one.what]) ?? null, events: m.events?.length ?? null }))`
    const ran = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd, encoding: 'utf8', timeout: 60_000, env: childEnv({ SAEN_STATE_DIR: state }) })
    expect(ran.status, ran.stderr).toBe(0)
    return JSON.parse(ran.stdout)
  }
  const repo = () => {
    const dir = temp()
    // the broker reads its settings at HEAD: the defaults
    mkdirSync(join(dir, '.saen'))
    writeFileSync(join(dir, '.saen', 'process.json'), '{ "schemaVersion": 1 }\n')
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, env: childEnv() })
    spawnSync('git', ['add', '-A'], { cwd: dir, env: childEnv() })
    spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', 'commit', '-q', '-m', 'one'], { cwd: dir, env: childEnv() })
    return dir
  }

  it('an empty state folder: no leases, no events; a live builder lease is listed', async () => {
    const [state, cwd] = [temp('kit-main-run-state-'), repo()]
    expect(probe(state, cwd)).toEqual({ load: [1, 0, 0], cpus: 4, leases: [], events: 0 })
    const started = join(cwd, 'started')
    const holder = spawn(process.execPath, [join(KIT, 'broker.mjs'), 'run', '--class', 'builder', '--cpu', '1', '--mem', '1G', '--what', 'held', '--',
      process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(started)}, 'x'); setTimeout(() => {}, 20000)`], { cwd, env: childEnv({ SAEN_STATE_DIR: state }), stdio: 'ignore' })
    const done = new Promise((resolve) => holder.on('exit', resolve))
    try {
      const end = Date.now() + 30_000
      while (!existsSync(started) && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 50))
      expect(existsSync(started)).toBe(true)
      const seen = probe(state, cwd)
      expect(seen.leases).toEqual([['builder', 'held']])
      expect(seen.events).toBeGreaterThan(0) // the grant
    } finally {
      holder.kill('SIGTERM')
      await done
    }
  }, 60_000)

  it('[B-4] an event log that is a link: events null, and unread says why', () => {
    const [state, cwd] = [temp('kit-main-run-state-'), repo()]
    mkdirSync(join(state, 'leases'), { mode: 0o700 })
    const elsewhere = join(temp(), 'events.jsonl')
    writeFileSync(elsewhere, `${JSON.stringify({ type: 'end', class: 'nightly', time: ago(1) })}\n`)
    symlinkSync(elsewhere, join(state, 'leases', 'events.jsonl'))
    const seen = probe(state, cwd)
    expect(seen.events).toBeNull()
    expect(seen.unread).toMatch(/\S/)
  })
})

describe('[DW-6] redSection: the merges since the last green run', () => {
  const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
  const lab = () => {
    const dir = temp()
    const [origin, top] = [join(dir, 'origin.git'), join(dir, 'repo')]
    const git = (...args) => {
      const r = spawnSync('git', [...IDENTITY, ...args], { cwd: existsSync(top) ? top : dir, encoding: 'utf8', env: childEnv() })
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
      return r.stdout.trim()
    }
    git('init', '-q', '--bare', '-b', 'main', origin)
    mkdirSync(top)
    git('init', '-q', '-b', 'main')
    git('remote', 'add', 'origin', origin)
    git('commit', '-q', '--allow-empty', '-m', 'start')
    const merge = (branch, folder, subject) => {
      git('checkout', '-q', '-b', branch)
      mkdirSync(join(top, 'docs', 'epics', folder), { recursive: true })
      writeFileSync(join(top, 'docs', 'epics', folder, 'README.md'), `# ${folder}\n`)
      git('add', '-A')
      git('commit', '-q', '-m', `work on ${folder}`)
      git('checkout', '-q', 'main')
      git('merge', '-q', '--no-ff', '-m', subject, branch)
      return git('rev-parse', 'HEAD')
    }
    const push = () => (git('push', '-q', 'origin', 'main'), git('fetch', '-q', 'origin'), git('rev-parse', 'HEAD'))
    return { top, git, merge, push }
  }
  const report = (result, commit) => ({ name: `2026-12-04-2330.md`, result, commit, branch: 'main' })

  it('names each first-parent merge after the newest passed report: the epic folder from the subject or its integration branch, else the subject', async () => {
    const { redSection } = await load()
    const l = lab()
    const green = l.push()
    const a = l.merge('feature/epic-5-alpha', '5-alpha', "Merge branch 'feature/epic-5-alpha'")
    const b = l.merge('topic', '6-beta', 'Merge pull request #3 from someone/topic: epic 6-beta')
    const c = l.merge('feature/epic-7-gamma', '7-gamma', 'Merge pull request #4 from someone/feature/epic-7-gamma')
    const d = l.merge('misc', 'notes', 'Merge a fix with no epic')
    l.push()
    const lines = redSection(l.top, 'main', [report('passed', 'f'.repeat(40)), report('passed', green), report('failed', green)])
    expect(lines).toEqual(['', '## Merged since the last green run', '',
      `- ${a.slice(0, 12)} 5-alpha`, `- ${b.slice(0, 12)} 6-beta`, `- ${c.slice(0, 12)} 7-gamma`, `- ${d.slice(0, 12)} Merge a fix with no epic`])
  })

  it('no green report yet: no green run on record; a green report of another branch does not count', async () => {
    const { redSection } = await load()
    const l = lab()
    const commit = l.push()
    expect(redSection(l.top, 'main', [])).toEqual(['', '## Merged since the last green run', '', '- no green run on record'])
    expect(redSection(l.top, 'main', [{ ...report('passed', commit), branch: 'trunk' }]).at(-1)).toBe('- no green run on record')
    expect(redSection(l.top, 'main', [report('passed', commit)]).at(-1)).toMatch(/^- none: no merge since the last green run/)
  })

  it('F-M13: a squash-merged epic (a first-parent commit, no merge) is named by its subject or its one epic folder; a plain commit is left out', async () => {
    const { redSection } = await load()
    const l = lab()
    const green = l.push()
    const squash = (folder, subject) => {
      mkdirSync(join(l.top, 'docs', 'epics', folder), { recursive: true })
      writeFileSync(join(l.top, 'docs', 'epics', folder, 'README.md'), `# ${folder}\n`)
      writeFileSync(join(l.top, `${folder}.js`), 'x\n')
      l.git('add', '-A')
      l.git('commit', '-q', '-m', subject)
      return l.git('rev-parse', 'HEAD')
    }
    const a = squash('8-delta', 'Epic 8-delta: the delta pages (#5)')
    const b = squash('9-echo', 'The echo pages (#6)')
    writeFileSync(join(l.top, 'plain.js'), 'x\n')
    l.git('add', '-A')
    l.git('commit', '-q', '-m', 'a plain fix')
    const c = l.merge('feature/epic-10-fox', '10-fox', "Merge branch 'feature/epic-10-fox'")
    l.push()
    expect(redSection(l.top, 'main', [report('passed', green)])).toEqual(['', '## Merged since the last green run', '',
      `- ${a.slice(0, 12)} 8-delta`, `- ${b.slice(0, 12)} 9-echo`, `- ${c.slice(0, 12)} 10-fox`])
  })
})

describe('F-M10: fullRunRule while a release is open', () => {
  const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
  it('the default tip with the start row (only documents after the start commit): a skip, not a refusal; the same off main: refused', async () => {
    const { fullRunRule } = await load()
    const RC = await import(pathToFileURL(join(KIT, 'release-checks.mjs')).href)
    const top = join(temp(), 'repo')
    mkdirSync(join(top, '.saen'), { recursive: true })
    const git = (...args) => {
      const r = spawnSync('git', [...IDENTITY, ...args], { cwd: top, encoding: 'utf8', env: childEnv() })
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
      return r.stdout.trim()
    }
    const commit = (message) => (git('add', '-A'), git('commit', '-q', '--allow-empty', '-m', message), git('rev-parse', 'HEAD'))
    git('init', '-q', '-b', 'main')
    writeFileSync(join(top, '.saen', 'process.json'), JSON.stringify({ schemaVersion: 1 }))
    writeFileSync(join(top, '.saen', 'process-kit.lock.json'), JSON.stringify({ kitVersion: '1.9.8' }))
    const start = commit('one')
    const code = await RC.main(['start', '--version', '1.0.0'], { ...RC.SYSTEM, stateDir: () => temp('kit-main-run-state-'), cwd: () => top, wall: () => Date.now(), out: () => {}, err: () => {} })
    expect(code).toBe(0)
    const row = commit('the release start row')
    expect(fullRunRule(top, row)).toEqual({ skip: `the release of 1.0.0 is open (its start commit ${start.slice(0, 12)}; only documents since): the release run covers ${row.slice(0, 12)}, no main run until it closes` })
    git('checkout', '-q', '-b', 'side')
    mkdirSync(join(top, 'docs'), { recursive: true })
    writeFileSync(join(top, 'docs', 'note.md'), 'x\n')
    const side = commit('a note off main')
    expect(fullRunRule(top, side).refused).toMatch(/^full run rule: [0-9a-f]{12} is not a default ref's tip \(the release start commit is/)
  })
})
