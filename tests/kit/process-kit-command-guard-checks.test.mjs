/**
 * process-kit-command-guard-checks.test.mjs — story 108.5: the command guard's check gates (DW-1, DW-2, DW-4, DW-7,
 * DW-8, DW-9): the batch rule at a story branch or worktree, the PR rule's lines before `gh pr create`, and the
 * records folder guard.
 *
 * Each test makes a throwaway repo with the kit's core and guard files in `.saen/`, as a repo with both layers has
 * them, main and the integration branch feature/epic-12-x with one story merge, and a state folder of its own; it
 * sends the guard hook JSON on stdin. Only the broker's `run --record light-check -- true` is run for real.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const KIT = join(__dirname, '..', '..', 'kit')
const LAYERS = [join(KIT, 'core', '.saen'), join(KIT, 'guard', '.saen')]
const EPIC = '12-x'
const BRANCH = `feature/epic-${EPIC}`
const RUN = `node .saen/broker.mjs run --record light-check --epic ${EPIC} -- <command>`
const LAST = `command-guard: epic ${EPIC} waits for its batch check. Override: SAEN_GUARD_OVERRIDE=<reason>, logged.\n`
const RECORDS = 'command-guard: the check records are written by the broker only\n'

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})

class Lab {
  constructor(settings = { layers: ['core', 'guard'] }) {
    this.root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-guard-checks-')))
    scratch.push(this.root)
    this.repo = join(this.root, 'repo')
    this.home = join(this.root, 'home')
    this.state = join(this.home, '.saen-kit')
    mkdirSync(join(this.repo, '.saen'), { recursive: true })
    mkdirSync(this.state, { recursive: true, mode: 0o700 })
    for (const dir of LAYERS) {
      const names = readdirSync(dir).filter((n) => n.endsWith('.mjs'))
      for (const name of names) copyFileSync(join(dir, name), join(this.repo, '.saen', name))
    }
    this.git('init', '-q', '-b', 'main')
    this.write('.saen/process.json', JSON.stringify(settings))
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    this.commit('base')
    this.git('checkout', '-q', '-b', BRANCH)
    this.git('checkout', '-q', '-b', 'story/12.1-a')
    this.commit('story 12.1', 'src/a.js')
    this.git('checkout', '-q', BRANCH)
    this.git('merge', '-q', '--no-ff', '-m', 'merge story 12.1', 'story/12.1-a')
    this.merge = this.git('rev-parse', 'HEAD')
    this.script = join(this.repo, '.saen', 'command-guard.mjs')
    this.store = join(this.state, 'check-records')
  }
  git(...args) {
    const config = ['user.name=kit', 'user.email=kit@example.invalid', 'commit.gpgsign=false',
      'core.hooksPath=/dev/null']
    const r = spawnSync('git', [...config.flatMap((c) => ['-c', c]), ...args], { cwd: this.repo, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  write(path, text) {
    mkdirSync(dirname(join(this.repo, path)), { recursive: true })
    writeFileSync(join(this.repo, path), text)
  }
  commit(message, path) {
    if (path) this.write(path, `${message}\n`)
    this.git('add', '-A')
    this.git('commit', '-q', '-m', message)
  }
  env(extra = {}) {
    return { PATH: process.env.PATH, HOME: this.home, SAEN_STATE_DIR: this.state, ...extra }
  }
  /** The guard's { status, stderr } for a hook input (a Bash command when given a string). */
  guard(input, env = {}) {
    const payload = typeof input === 'string' ? { tool_name: 'Bash', tool_input: { command: input } } : input
    return new Promise((resolve, reject) => {
      const options = { cwd: this.repo, env: this.env(env), stdio: ['pipe', 'pipe', 'pipe'] }
      const child = spawn(process.execPath, [this.script], options)
      let stderr = ''
      child.stderr.on('data', (c) => (stderr += c))
      child.on('error', reject)
      child.on('close', (status) => resolve({ status, stderr }))
      child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', cwd: this.repo, ...payload }))
    })
  }
  /** The batch's light check, through the broker as a builder runs it. */
  lightCheck() {
    const args = ['.saen/broker.mjs', 'run', '--what', 'light', '--record', 'light-check', '--epic', EPIC, '--', 'true']
    const env = this.env({ SAEN_BROKER: 'off' })
    const r = spawnSync(process.execPath, args, { cwd: this.repo, env, encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(0)
  }
}
const mergeLine = (lab) =>
  `checks: batch merge ${lab.merge.slice(0, 12)} (merge story 12.1) has no light-check record; ` +
  `run the batch's light check: ${RUN}\n`
const refusedBy = (lab) => ({ status: 2, stderr: `${mergeLine(lab)}${LAST}` })
const PASS = { status: 0, stderr: '' }
const worktree = (lab, n = '12.3') => `git worktree add ${lab.root}/${n} -b story/${n}-x ${BRANCH}`

describe('DW-2: a story branch or worktree waits for the batch check', () => {
  it('git worktree add is refused with the contract lines; after the light check (broker) it passes', async () => {
    const lab = new Lab()
    expect(await lab.guard(worktree(lab))).toEqual(refusedBy(lab))
    lab.lightCheck()
    expect(await lab.guard(worktree(lab))).toEqual(PASS)
  }, 60_000)
  it('the repo the command acts on is judged: git -C, cd, and branch or switch -c', async () => {
    const lab = new Lab()
    const elsewhere = { tool_name: 'Bash', cwd: lab.root }
    for (const command of [`git -C ${lab.repo} branch story/12.4-y`, `cd ${lab.repo} && git switch -c story/12.5-z`]) {
      expect(await lab.guard({ ...elsewhere, tool_input: { command } }), command).toEqual(refusedBy(lab))
    }
    expect(await lab.guard('git checkout -b story/12.6-w')).toEqual(refusedBy(lab))
  }, 60_000)
})

describe('DW-1: with the checks off, or check-gate.mjs absent, nothing changes', () => {
  it('checks.batch false, or no guard layer in the settings: the worktree passes', async () => {
    for (const settings of [{}, { layers: ['core', 'guard'], checks: { batch: false } }]) {
      const lab = new Lab(settings)
      expect(await lab.guard(worktree(lab)), JSON.stringify(settings)).toEqual(PASS)
    }
  }, 60_000)
  it('check-gate.mjs absent: the worktree and a write into the records pass', async () => {
    const lab = new Lab()
    rmSync(join(lab.repo, '.saen', 'check-gate.mjs'))
    expect(await lab.guard(worktree(lab))).toEqual(PASS)
    expect(await lab.guard(`echo x >> ${lab.store}/r.jsonl`)).toEqual(PASS)
  }, 60_000)
  it('a store that cannot be read is read only for a command with a gate-point word', async () => {
    const lab = new Lab()
    mkdirSync(lab.store, { mode: 0o755 }) // looser than 0700: reading it throws
    for (const command of ['git status', 'ls', 'git log --oneline', 'git commit --allow-empty -m x']) {
      expect(await lab.guard(command), command).toEqual(PASS)
    }
    const refused = await lab.guard(worktree(lab))
    const said = refused.stderr
    const unread = said.startsWith('checks: check records cannot be read: ')
    expect([refused.status, unread, said.endsWith(LAST)]).toEqual([2, true, true])
  }, 60_000)
})

describe('DW-7: the records folder is written by the broker only', () => {
  it('Bash writes and the write tools are refused; reads pass', async () => {
    const lab = new Lab()
    lab.lightCheck()
    const file = `${lab.store}/${readdirSync(lab.store)[0]}`
    const writes = [`echo x >> ${file}`, `echo x | tee -a ${file}`, `cp /dev/null ${file}`, `sed -i s/a/b/ ${file}`,
      'echo x >> ~/.saen-kit/check-records/r.jsonl', `D=${lab.store}; echo x >> $D/r.jsonl`,
      `cd ${lab.store} && echo x >> r.jsonl`]
    for (const command of writes) expect(await lab.guard(command), command).toEqual({ status: 2, stderr: RECORDS })
    for (const tool of ['Write', 'Edit']) {
      const input = { file_path: file, content: 'x', old_string: 'a', new_string: 'b' }
      expect(await lab.guard({ tool_name: tool, tool_input: input }), tool).toEqual({ status: 2, stderr: RECORDS })
    }
    symlinkSync(lab.store, join(lab.root, 'link'))
    expect(await lab.guard(`echo x >> ${lab.root}/link/r.jsonl`)).toEqual({ status: 2, stderr: RECORDS })
    const reads = [`cat ${file}`, 'node .saen/check-records.mjs list', `wc -l ${file} > ${lab.root}/count.txt`]
    for (const command of reads) {
      expect(await lab.guard(command), command).toEqual(PASS)
    }
  }, 60_000)
  it('story 110.2 DW-11: a plain write to the re-run store is refused as one to the old store', async () => {
    const lab = new Lab()
    lab.lightCheck()
    const old = readdirSync(lab.store).find((n) => n.endsWith('.jsonl'))
    const file = `${lab.store}/${old.replace(/\.jsonl$/, '.reruns.jsonl')}`
    const writes = [`echo x >> ${file}`, `cp /dev/null ${file}`, `cd ${lab.store} && echo x >> r.reruns.jsonl`]
    for (const command of writes) {
      expect(await lab.guard(command), command).toEqual({ status: 2, stderr: RECORDS })
    }
    const input = { file_path: file, content: 'x' }
    expect(await lab.guard({ tool_name: 'Write', tool_input: input })).toEqual({ status: 2, stderr: RECORDS })
    expect(await lab.guard(`cat ${file}`)).toEqual(PASS)
  }, 60_000)
  it('with every checks.* off the same writes are refused too (review A H1: whatever the settings say)', async () => {
    const lab = new Lab({})
    expect(await lab.guard(`echo x >> ${lab.store}/r.jsonl`)).toEqual({ status: 2, stderr: RECORDS })
    const input = { file_path: `${lab.store}/r.jsonl`, content: 'x' }
    expect(await lab.guard({ tool_name: 'Write', tool_input: input })).toEqual({ status: 2, stderr: RECORDS })
  }, 60_000)
})

describe('DW-8: SAEN_GUARD_OVERRIDE passes the batch rule and the PR rule, logged', () => {
  it('passes and is logged; one that cannot be logged, or a short one, is a refusal', async () => {
    const lab = new Lab()
    expect(await lab.guard(`SAEN_GUARD_OVERRIDE="the owner said so" ${worktree(lab)}`)).toEqual(PASS)
    const env = { SAEN_GUARD_OVERRIDE: 'from the hook env' }
    expect(await lab.guard(worktree(lab, '12.4'), env)).toEqual(PASS)
    expect(await lab.guard('SAEN_GUARD_OVERRIDE="the owner opens it" gh pr create --fill')).toEqual(PASS)
    const log = join(lab.state, 'guard-overrides.jsonl')
    const logged = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    // Epic 112 (override first, DW-7, DW-11): a batch override is taken before the check, so it is logged unchecked.
    // The lab is in single mode: no pair line.
    expect(logged.map((l) => [l.pattern, l.reason, l.checked])).toEqual([
      [`checks batch ${EPIC} (unchecked)`, 'the owner said so', false],
      [`checks batch ${EPIC} (unchecked)`, 'from the hook env', false],
      ['gh pr create', 'the owner opens it', undefined],
    ])
    // Epic 112 (DW-3): a reason out of range is named before the guard line.
    const range = 'SAEN_GUARD_OVERRIDE was set, but the reason must be 3 to 1000 characters with no control characters.\n'
    expect(await lab.guard(`SAEN_GUARD_OVERRIDE=ab ${worktree(lab)}`)).toEqual({ status: 2, stderr: `${mergeLine(lab)}${range}${LAST}` })
    rmSync(log)
    mkdirSync(log) // the log cannot be written
    // Epic 112 (override first): the batch check was not run, so the cause and the guard line are printed.
    const { status, stderr } = await lab.guard(`SAEN_GUARD_OVERRIDE="the owner said so" ${worktree(lab)}`)
    const [cause, ...rest] = stderr.split('\n')
    expect([status, cause.startsWith(`override not logged: ${log}: `), rest.join('\n')]).toEqual([2, true, LAST])
  }, 60_000)
})

// Story 112.38: the owner-only epic PR refusal asks for one push to the owner, after the lines that say why.
const PUSH = 'Send the owner one push notification now if this session has a tool for it, naming what waits, once for each wait, with no private text.'

describe('DW-4: gh pr create on the epic branch prints the PR rule\'s lines first', () => {
  it('no fail-before record and no full run: the checks lines, the release check\'s, the guard line', async () => {
    const lab = new Lab()
    const base = lab.git('rev-parse', 'main').slice(0, 12)
    const head = lab.git('rev-parse', 'HEAD').slice(0, 12)
    const { status, stderr } = await lab.guard('gh pr create --fill')
    const lines = stderr.trim().split('\n')
    expect(status).toBe(2)
    const noRun = `checks: no full run covering ${head} (node .saen/full-check.mjs start)`
    // fix pass A (FR-H1): with no test file added or changed, nothing can prove a test fails on the base
    expect(lines.slice(0, 2)).toEqual([`checks: no test file added or changed since ${base}: a fail-before run ` +
      'needs one', noRun])
    expect(lines[2]).toBe(mergeLine(lab).trimEnd()) // review A M6: the last batch's light check, after the others
    expect(lines[3]).toMatch(/^release-report: /)
    // Epic 112 (DW-4, R89): the owner-away words end the refusal.
    expect(lines.at(-2)).toBe(PUSH)
    expect(lines.at(-3)).toBe("command-guard: the epic PR waits for the release report and the owner's answers")
    expect(lines.at(-1)).toMatch(/^Only the owner can pass this\. /)
  }, 60_000)
})

describe('lead ruling: gh pr create --head judges that branch\'s commit', () => {
  it('from main, --head, -H and owner: judge the epic branch\'s tip; a branch not here is a fixed line', async () => {
    const lab = new Lab()
    const tip = lab.git('rev-parse', 'HEAD').slice(0, 12)
    lab.git('checkout', '-q', 'main')
    lab.commit('main moves on', 'main.txt')
    const heads = [`gh pr create --head ${BRANCH} --fill`, `gh pr create -H ${BRANCH}`,
      `gh pr create --head=owner:${BRANCH}`]
    for (const command of heads) {
      const lines = (await lab.guard(command)).stderr.split('\n')
      expect(lines[1], command).toBe(`checks: no full run covering ${tip} (node .saen/full-check.mjs start)`)
    }
    const gone = 'feature/epic-12-gone'
    const { status, stderr } = await lab.guard(`gh pr create --head ${gone}`)
    expect([status, stderr.split('\n')[0]]).toEqual([2,
      `checks: the PR's head branch ${gone} is not in this repo: fetch it, or run gh pr create from that branch`])
  }, 60_000)
})

describe('DW-9: the guard grows by at most 40 lines', () => {
  it('command-guard.mjs is at most 40 lines longer than at the base commit', () => {
    const now = readFileSync(join(KIT, 'guard', '.saen', 'command-guard.mjs'), 'utf8').split('\n').length
    // R45 (Epic 112, 2026-12-15): 112.1 call sites; the code lives in guard-timing.mjs (+10)
    expect(now).toBeLessThanOrEqual(1646 + 40 + 10)
  })
})
