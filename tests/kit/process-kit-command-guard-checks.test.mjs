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

// Story 113.4 DW-3 (kit 1.9.2): the `checks batch` call is gone from the guard. A story branch or worktree is never
// refused because the last batch has no green check: only the merge waits (113.1, merge-story.mjs). These two tests
// held the 1.8.2 rule (refused); they now hold the 1.9.2 one.
describe('113.4 DW-3: a story branch or worktree no longer waits for the batch check', () => {
  it('git worktree add passes with no light check, and after one', async () => {
    const lab = new Lab()
    expect(mergeLine(lab)).toContain('has no light-check record') // the batch is unchecked
    expect(await lab.guard(worktree(lab))).toEqual(PASS)
    lab.lightCheck()
    expect(await lab.guard(worktree(lab, '12.4'))).toEqual(PASS)
  }, 60_000)
  it('git -C, cd, and branch or switch -c pass too; the guard names no batch check', async () => {
    const lab = new Lab()
    const elsewhere = { tool_name: 'Bash', cwd: lab.root }
    for (const command of [`git -C ${lab.repo} branch story/12.4-y`, `cd ${lab.repo} && git switch -c story/12.5-z`]) {
      expect(await lab.guard({ ...elsewhere, tool_input: { command } }), command).toEqual(PASS)
    }
    expect(await lab.guard('git checkout -b story/12.6-w')).toEqual(PASS)
    const source = readFileSync(join(KIT, 'guard', '.saen', 'command-guard.mjs'), 'utf8')
    expect(source).not.toContain('guardBatch')
    expect(refusedBy(lab).stderr).toContain(LAST) // the line the guard no longer prints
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
  it('a store that cannot be read stops nothing at a story branch (113.4 DW-3: no batch read there)', async () => {
    const lab = new Lab()
    mkdirSync(lab.store, { mode: 0o755 }) // looser than 0700: reading it throws
    for (const command of ['git status', 'ls', 'git log --oneline', 'git commit --allow-empty -m x', worktree(lab)]) {
      expect(await lab.guard(command), command).toEqual(PASS)
    }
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

describe('DW-8: SAEN_GUARD_OVERRIDE passes the PR rule, logged (113.4 DW-3: a worktree needs none)', () => {
  it('the PR override is logged; a worktree passes with no override to log, and a short reason is no refusal there', async () => {
    const lab = new Lab()
    expect(await lab.guard(`SAEN_GUARD_OVERRIDE="the owner said so" ${worktree(lab)}`)).toEqual(PASS)
    expect(await lab.guard(worktree(lab, '12.4'), { SAEN_GUARD_OVERRIDE: 'from the hook env' })).toEqual(PASS)
    expect(await lab.guard(`SAEN_GUARD_OVERRIDE=ab ${worktree(lab, '12.5')}`)).toEqual(PASS)
    expect(await lab.guard('SAEN_GUARD_OVERRIDE="the owner opens it" gh pr create --fill')).toEqual(PASS)
    const log = join(lab.state, 'guard-overrides.jsonl')
    const logged = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(logged.map((l) => [l.pattern, l.reason, l.checked])).toEqual([['gh pr create', 'the owner opens it', undefined]])
  }, 60_000)
})

// Story 113.4 DW-1: each refusal line of a hook call that names its session holds the shape of the refused command:
// program and verb, every other word as its kind, never a value.
describe('113.4 DW-1: the refusal log records the shape of the refused command', () => {
  it('a records write, a kill by name and a push to main: shapes with no value; a Write tool: its name', async () => {
    const lab = new Lab()
    const hook = (command, tool = 'Bash', input = { command }) =>
      lab.guard({ tool_name: tool, session_id: 'shape-test', tool_input: input })
    const D = `${lab.store}/secret-value`
    expect((await hook(`X=sekrit; echo "$X" >> ${D}.jsonl`)).status).toBe(2)
    expect((await hook('N=sekritname; pkill $N')).status).toBe(2)
    expect((await hook('git -C /some/where push origin main')).status).toBe(2)
    expect((await hook(undefined, 'Write', { file_path: `${D}.jsonl`, content: 'sekrit' })).status).toBe(2)
    // review M3: an option's value is never read as the verb, and a comment's text is never read
    expect((await hook('tmux -f sekritconf kill-server')).status).toBe(2)
    expect((await hook('git push origin main # x; sekritword')).status).toBe(2)
    const lines = readFileSync(join(lab.state, 'guard-refusals.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(lines.map((l) => [l.key, l.shape])).toEqual([
      ['records', 'assign ; echo var >> path'],
      ['kill', 'assign ; pkill var'],
      ['main', 'git flag path push word word'],
      ['records', 'Write'],
      ['tmux', 'tmux flag word word'],
      ['main', 'git push word word # …'],
    ])
    const text = JSON.stringify(lines.map((l) => l.shape))
    for (const value of ['sekrit', 'secret-value', 'some/where', 'main', 'origin']) expect(text, value).not.toContain(value)
  }, 60_000)
})

// Story 113.4 DW-2: hard refusals hidden in a variable or in $(…): a records write, and (approvals gate on) a logs
// write. A reader with a variable is no longer refused where the gate cannot read its folder.
describe('113.4 DW-2: records and logs writes hidden in a variable or $(…) stay refused', () => {
  it('a records write: in a variable and in $(…)', async () => {
    const lab = new Lab()
    for (const command of [`D=${lab.store}; echo x >> $D/r.jsonl`, `echo x >> $(echo ${lab.store})/r.jsonl`,
      `D=${lab.store}; cat $(ls) > $D/r.jsonl`]) {
      expect(await lab.guard(command), command).toEqual({ status: 2, stderr: RECORDS })
    }
  }, 60_000)
  it('a logs write: in a variable and in $(…), with the approvals gate on; a reader of the folder passes', async () => {
    const lab = new Lab({ layers: ['core', 'guard'], approvals: { since: '2026-12-01' } })
    const logs = join(lab.home, '.claude', 'projects', 'p')
    mkdirSync(logs, { recursive: true })
    const LOGS = 'command-guard: '
    for (const command of [`P=${logs}; cp a.txt $P/x.jsonl`, `cp a.txt $(echo ${logs})/x.jsonl`]) {
      const got = await lab.guard(command)
      expect([got.status, got.stderr.startsWith(LOGS)], command).toEqual([2, true])
    }
    expect(await lab.guard(`ls ${logs}/$(ls ${logs})`)).toEqual(PASS)
  }, 60_000)
  it('the fail-before case: git -C "$WT" log with a gate word is no longer refused as unreadable; git -C "$WT" commit is', async () => {
    const lab = new Lab({ layers: ['core', 'guard'], approvals: { since: '2026-12-01' } })
    const env = { WT: lab.repo }
    expect(await lab.guard('git -C "$WT" log --oneline -3 -- docs/commit.md', env)).toEqual(PASS)
    expect(await lab.guard('git -C "$WT" diff --stat main -- src/branch.js', env)).toEqual(PASS)
    const refused = await lab.guard('git -C "$WT" commit -m x', env)
    expect(refused.status).toBe(2)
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
