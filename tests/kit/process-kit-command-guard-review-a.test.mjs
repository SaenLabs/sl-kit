/**
 * process-kit-command-guard-review-a.test.mjs — epic 108's PR review A (ruling R14), the guard side, through the hook:
 * H1 (a branch's own settings do not turn the gates off), H2 (every head gh reads), M1 (the records folder guarded
 * like the logs folder) and M8 (a missing check-gate.mjs the kit lock lists fails closed).
 *
 * Each test makes a throwaway repo with the kit's core and guard files in `.saen/`, main and the integration branch
 * feature/epic-12-x with one story merge, a HOME and a state folder of its own; it sends the guard hook JSON on stdin.
 * Only the broker's `run --record light-check -- true` is run for real.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const KIT = join(__dirname, '..', '..', 'kit')
const LAYERS = [join(KIT, 'core', '.saen'), join(KIT, 'guard', '.saen')]
const EPIC = '12-x'
const BRANCH = `feature/epic-${EPIC}`
const RECORDS = { status: 2, stderr: 'command-guard: the check records are written by the broker only\n' }
const INTERNAL = { status: 2, stderr: 'command-guard: the check failed, so the call is refused.\n' }
const UNREADABLE = 'command-guard: this command holds something the guard cannot read with certainty. Write it more simply, or split it.\n'
const PASS = { status: 0, stderr: '' }

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})

class Lab {
  constructor(settings = { layers: ['core', 'guard'] }) {
    // under /tmp, never tmpdir(): the guard reads a command that names `saen` as one that may touch the records, so a
    // TMPDIR with that word in its path would change what a case tests
    this.root = realpathSync(mkdtempSync('/tmp/kit-guard-review-a-'))
    scratch.push(this.root)
    this.repo = join(this.root, 'repo')
    this.home = join(this.root, 'home')
    this.state = join(this.home, '.saen-kit')
    mkdirSync(join(this.repo, '.saen'), { recursive: true })
    mkdirSync(this.state, { recursive: true, mode: 0o700 })
    for (const dir of LAYERS) {
      for (const name of readdirSync(dir).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(dir, name), join(this.repo, '.saen', name))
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
    this.tip = this.git('rev-parse', 'HEAD')
    this.script = join(this.repo, '.saen', 'command-guard.mjs')
    this.store = join(this.state, 'check-records')
  }
  git(...args) {
    const config = ['user.name=kit', 'user.email=kit@example.invalid', 'commit.gpgsign=false', 'core.hooksPath=/dev/null']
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
  guard(input, cwd = this.repo) {
    const payload = typeof input === 'string' ? { tool_name: 'Bash', tool_input: { command: input } } : input
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [this.script], { cwd: this.repo, env: this.env(), stdio: ['pipe', 'pipe', 'pipe'] })
      let stderr = ''
      child.stderr.on('data', (c) => (stderr += c))
      child.on('error', reject)
      child.on('close', (status) => resolve({ status, stderr }))
      child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', cwd, ...payload }))
    })
  }
  lightCheck() {
    const args = ['.saen/broker.mjs', 'run', '--what', 'light', '--record', 'light-check', '--epic', EPIC, '--', 'true']
    const r = spawnSync(process.execPath, args, { cwd: this.repo, env: this.env({ SAEN_BROKER: 'off' }), encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(0)
  }
}
const worktree = (lab) => `git worktree add ${lab.root}/12.3 -b story/12.3-x ${BRANCH}`

describe('H2: every head gh reads is judged; gh pr new is gh pr create', () => {
  it('gh pr new on the epic branch, and -H glued, -dH, a repeated --head from a story branch: the PR rule\'s lines', async () => {
    const lab = new Lab()
    const noRun = `checks: no full run covering ${lab.tip.slice(0, 12)} (node .saen/full-check.mjs start)`
    const pr = async (command) => {
      const { status, stderr } = await lab.guard(command)
      return [status, stderr.split('\n').includes(noRun)]
    }
    expect(await pr('gh pr new --fill'), 'gh pr new').toEqual([2, true])
    lab.git('checkout', '-q', 'story/12.1-a')
    for (const command of [`gh pr create -H${BRANCH}`, `gh pr create --fill -dH ${BRANCH}`,
      `gh pr create --head story/12.1-a --head ${BRANCH}`]) {
      expect(await pr(command), command).toEqual([2, true])
    }
    expect(await lab.guard('gh pr create --head story/12.1-a --fill'), 'a story head').toEqual(PASS)
  }, 60_000)
  it('a head that is not a literal word is unreadable, never the folder\'s branch', async () => {
    const lab = new Lab()
    lab.git('checkout', '-q', 'story/12.1-a')
    for (const command of [`B=${BRANCH}; gh pr create --head "$B"`, 'gh pr create --head "$(git branch --show-current)"']) {
      expect(await lab.guard(command), command).toEqual({ status: 2, stderr: UNREADABLE })
    }
    expect(await lab.guard('gh pr create --title "$T" --fill')).toEqual(PASS)
  }, 60_000)
})

describe('M1: the records folder is guarded like the logs folder', () => {
  it('a glob, a link, a folder above, a program run with an operand there, the hook\'s cwd in it, a variable part', async () => {
    const lab = new Lab()
    lab.lightCheck()
    const id = readdirSync(lab.store).find((n) => n.endsWith('.jsonl'))
    writeFileSync(join(lab.root, 'k.tar'), '')
    const writes = [
      `echo x >> ~/.saen-kit/check-rec*/${id}`,
      `ln -s ${lab.store}/${id} notes.txt`,
      `cp -rp ${lab.root}/check-records ~/.saen-kit/`,
      'mv ~/.saen-kit ~/.sk-old',
      `tar xf ${lab.root}/k.tar -C ~/.saen-kit`,
      `d=check-rec; echo x >> ~/.saen-kit/\${d}ords/${id}`,
    ]
    for (const command of writes) expect(await lab.guard(command), command).toEqual(RECORDS)
    for (const command of ['echo x >> r.jsonl', 'echo x >> r.txt']) {
      expect(await lab.guard(command, lab.store), `cwd in the folder: ${command}`).toEqual(RECORDS)
    }
    for (const command of [`cat ${lab.store}/${id}`, 'ls ~/.saen-kit/check-records', 'node .saen/check-records.mjs list']) {
      expect(await lab.guard(command), command).toEqual(PASS)
    }
  }, 120_000)
  it('Write and Edit through a link, also one whose target is not there yet', async () => {
    const lab = new Lab()
    lab.lightCheck()
    const id = readdirSync(lab.store).find((n) => n.endsWith('.jsonl'))
    symlinkSync(join(lab.store, id), join(lab.repo, 'notes.txt'))
    symlinkSync(join(lab.store, `${id}.1`), join(lab.repo, 'later.txt'))
    for (const name of ['notes.txt', 'later.txt']) {
      for (const tool of ['Write', 'Edit']) {
        const input = { file_path: join(lab.repo, name), content: 'x', old_string: 'a', new_string: 'b' }
        expect(await lab.guard({ tool_name: tool, tool_input: input }), `${tool} ${name}`).toEqual(RECORDS)
      }
    }
    const plain = { tool_name: 'Write', tool_input: { file_path: join(lab.repo, 'plain.txt'), content: 'x' } }
    expect(await lab.guard(plain)).toEqual(PASS)
  }, 60_000)
})

describe('H1: a branch\'s own settings do not turn the gates off', () => {
  // kit 1.9.2 (stories 113.1 DW-1 and 113.4 DW-3): no worktree waits for a batch check, so this one passes either way;
  // the batch rule is merge-story.mjs's merge gate now
  it('checks off committed on the integration branch: the worktree passes, as it does with them on', async () => {
    const lab = new Lab()
    lab.write('.saen/process.json', JSON.stringify({ layers: ['core'] }))
    lab.commit('checks off on the branch')
    expect(await lab.guard(worktree(lab))).toEqual(PASS)
  }, 60_000)
  it('with every checks.* off, a write into the records is still refused', async () => {
    const lab = new Lab({})
    expect(await lab.guard(`echo x >> ${lab.store}/r.jsonl`)).toEqual(RECORDS)
    const input = { file_path: `${lab.store}/r.jsonl`, content: 'x' }
    expect(await lab.guard({ tool_name: 'Write', tool_input: input })).toEqual(RECORDS)
  }, 60_000)
})

describe('M8: a missing check-gate.mjs that the kit lock lists fails closed', () => {
  // kit 1.9.2 (story 113.4 DW-3): the batch call left the guard, so a worktree command no longer loads check-gate.mjs,
  // there or missing; a write into the records still needs it
  it('a write into the records gets the internal refusal; a worktree passes; with no lock listing it, they pass', async () => {
    const lab = new Lab()
    rmSync(join(lab.repo, '.saen', 'check-gate.mjs'))
    expect(await lab.guard(worktree(lab))).toEqual(PASS)
    const lock = { schemaVersion: 1, kitVersion: '1.8.2', layers: ['core', 'guard'], files: { '.saen/check-gate.mjs': `sha256-${'0'.repeat(64)}` } }
    lab.write('.saen/process-kit.lock.json', JSON.stringify(lock))
    expect(await lab.guard(worktree(lab))).toEqual(PASS)
    expect(await lab.guard(`echo x >> ${lab.store}/r.jsonl`)).toEqual(INTERNAL)
    const input = { file_path: `${lab.store}/r.jsonl`, content: 'x' }
    expect(await lab.guard({ tool_name: 'Write', tool_input: input })).toEqual(INTERNAL)
  }, 60_000)
})
