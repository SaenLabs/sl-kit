/**
 * guard-lab.mjs — a throwaway repo with the kit's core and guard files in `.saen/`, as a repo with both layers has them,
 * a home and a state folder of its own, and the command guard run on hook JSON (story 119.5's tests).
 *
 * Every command is plain text sent to the guard on stdin and never run, except the git the lab itself runs to build
 * its repos. Nothing here reads or writes the real home or state folder.
 */
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export const KIT = join(import.meta.dirname, '..', '..', '..', 'kit')
const LAYERS = [join(KIT, 'core', '.saen'), join(KIT, 'guard', '.saen')]
const made = []
export const cleanLabs = () => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
export const PASS = { status: 0, stderr: '' }
const GIT_CONFIG = ['user.name=kit', 'user.email=kit@example.invalid', 'commit.gpgsign=false', 'core.hooksPath=/dev/null', 'init.defaultBranch=main']

export class GuardLab {
  /** `layers`: the .saen files copied (both layers by default); `settings`: the main branch's .saen/process.json. */
  constructor({ settings = { layers: ['core', 'guard'] }, layers = LAYERS, without = [] } = {}) {
    this.root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-guard-lab-')))
    made.push(this.root)
    this.repo = join(this.root, 'repo')
    this.home = join(this.root, 'home')
    this.state = join(this.home, '.saen-kit')
    mkdirSync(join(this.repo, '.saen'), { recursive: true })
    mkdirSync(this.state, { recursive: true, mode: 0o700 })
    for (const dir of layers) {
      for (const name of readdirSync(dir).filter((n) => n.endsWith('.mjs') && !without.includes(n))) copyFileSync(join(dir, name), join(this.repo, '.saen', name))
    }
    this.git('init', '-q', '-b', 'main')
    this.write('.saen/process.json', JSON.stringify(settings))
    this.write('docs/releases/checks/next/12-x.md', '# 12-x\n')
    this.write('docs/releases/checks/next/_release.md', '# release\n')
    this.write('docs/releases/1.2.0.md', '# 1.2.0\n')
    this.commit('base')
    this.script = join(this.repo, '.saen', 'command-guard.mjs')
  }
  env(extra = {}) {
    return { PATH: process.env.PATH, HOME: this.home, SAEN_STATE_DIR: this.state, GIT_CONFIG_NOSYSTEM: '1', ...extra }
  }
  git(...args) {
    return this.gitIn(this.repo, ...args)
  }
  gitIn(cwd, ...args) {
    const r = spawnSync('git', [...GIT_CONFIG.flatMap((c) => ['-c', c]), ...args], { cwd, encoding: 'utf8', env: this.env() })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  write(path, text, top = this.repo) {
    mkdirSync(dirname(join(top, path)), { recursive: true })
    writeFileSync(join(top, path), text)
  }
  commit(message, path, top = this.repo) {
    if (path) this.write(path, `${message}\n`, top)
    this.gitIn(top, 'add', '-A')
    this.gitIn(top, 'commit', '-q', '--allow-empty', '-m', message)
    return this.gitIn(top, 'rev-parse', 'HEAD')
  }
  /** A bare remote named origin, main pushed to it and origin/HEAD set. */
  remote() {
    this.bare = join(this.root, 'origin.git')
    spawnSync('git', ['init', '-q', '--bare', this.bare], { env: this.env() })
    this.git('remote', 'add', 'origin', this.bare)
    this.git('push', '-q', 'origin', 'main')
    this.git('remote', 'set-head', 'origin', 'main')
  }
  /** A linked worktree at `<root>/<name>` on a new branch `branch`. */
  worktree(name, branch) {
    const path = join(this.root, name)
    this.git('worktree', 'add', '-q', '-b', branch, path)
    return path
  }
  /** The guard's { status, stderr } for a hook input (a Bash command when given a string). */
  guard(input, { env = {}, cwd = this.repo } = {}) {
    const payload = typeof input === 'string' ? { tool_name: 'Bash', tool_input: { command: input } } : input
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [this.script], { cwd, env: this.env(env), stdio: ['pipe', 'pipe', 'pipe'] })
      let stderr = ''
      child.stderr.on('data', (c) => (stderr += c))
      child.on('error', reject)
      child.on('close', (status) => resolve({ status, stderr }))
      child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', cwd, ...payload }))
    })
  }
  /** The lines of a file in the state folder. */
  records(name) {
    const file = join(this.state, name)
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  }
}
