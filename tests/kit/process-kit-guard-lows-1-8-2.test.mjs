/**
 * process-kit-guard-lows-1-8-2.test.mjs: story 108.8, the guard's Lows carried from 1.8.1.
 *
 * The session-logs scan moves from command-guard.mjs into logs-guard.mjs, and closes review C's L1, L3, L4, L6, L7,
 * L8 and L11 and review D's M1 remainder and L4's words (epic 107's PR reviews C and D). Each guard case makes a real
 * git repo in a temporary folder with the kit's core and guard files in `.saen/`, epic `docs/epics/12-demo/` and the
 * settings (approvals on from 2026-12-01) committed on `main`, and a throwaway HOME with `.claude/projects/p/<id>.jsonl`.
 * The guard gets hook JSON on stdin; no command it is given is run. logs-guard.mjs is imported inside each test, so
 * each test fails on its own where the file is not there.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const KIT = join(__dirname, '..', '..', 'kit')
const CORE = join(KIT, 'core', '.saen')
const GUARD_DIR = join(KIT, 'guard', '.saen')
const LOGS_GUARD = join(GUARD_DIR, 'logs-guard.mjs')
const S1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const LOG = `projects/p/${S1}.jsonl`
const LOGS = 'command-guard: the session logs (~/.claude/projects) are not written or edited while approvals are on: the approvals check reads them.\n'
const DEFAULT_REF = "command-guard: the default branch's refs (origin/HEAD, refs/remotes/origin/) are not moved while approvals are on: the approvals check reads its settings there.\n"
const UNREADABLE = 'command-guard: this command holds something the guard cannot read with certainty. Write it more simply, or split it.\n'
const DATES = 'command-guard: GIT_COMMITTER_DATE and GIT_AUTHOR_DATE are not set for git while approvals are on: an epic starts at its commit dates.\n'
// The names are cut into pieces, one to a line, so that this file does not hold the names it looks for.
const PRODUCTS = new RegExp(
  [
    ['qk',
      'fill'],
    ['saen-',
      'platform'],
    ['@saen',
      'labs'],
  ].map((p) => p.join('')).join('|'),
  'i',
)

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-guard-lows-')))
  scratch.push(d)
  return d
}
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
function git(dir, args, date) {
  const dated = date ? { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } : {}
  const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_NOSYSTEM: '1', ...dated },
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function put(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
}
const EPIC = {
  'docs/epics/12-demo/README.md': '# Epic 12\n\n## Approvals\n\n',
  'docs/epics/12-demo/BRIEF.md': '# Brief\n',
  'docs/epics/12-demo/BATCHES.md': '# Batches\n\n## Batch 1\n',
  'docs/epics/12-demo/stories/STORY-12.1-a.md': '# Story 12.1: a\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\nNo UI\n\n## Done When\n',
}

/** A repo `name` under `base` with every kit file of core and guard in .saen/, the gate on unless `on` is false. */
function repoIn(base, name, on = true) {
  const root = join(base, name)
  mkdirSync(join(root, '.saen'), { recursive: true })
  for (const dir of [CORE, GUARD_DIR]) for (const n of readdirSync(dir).filter((f) => f.endsWith('.mjs'))) copyFileSync(join(dir, n), join(root, '.saen', n))
  git(root, ['init', '-q', '-b', 'main'])
  put(root, { '.saen/process.json': JSON.stringify(on ? { approvals: { since: '2026-12-01' } } : {}), 'src/a.js': 'one\n' })
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'kit'], '2026-11-01T12:00:00Z')
  put(root, EPIC)
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'epic'], '2026-12-05T12:00:00Z')
  return root
}
/** The base folder is HOME: .claude/projects/p/<id>.jsonl, its memory folder, and `plink`, a link to the logs. */
function lab({ on = true } = {}) {
  const base = temp()
  const root = repoIn(base, 'repo', on)
  mkdirSync(join(base, '.claude', 'projects', 'p', 'memory'), { recursive: true })
  writeFileSync(join(base, '.claude', 'projects', 'p', `${S1}.jsonl`), '')
  symlinkSync(join(base, '.claude', 'projects'), join(base, 'plink'))
  mkdirSync(join(base, 'state'), { mode: 0o700 })
  return { root, base, home: base, state: join(base, 'state'), env: {} }
}

/** Runs the repo's guard: [command, status, output, ms]. */
function guard(repo, command, { cwd = repo.root, root = repo.root } = {}) {
  return new Promise((resolve, reject) => {
    const started = performance.now()
    const child = spawn(process.execPath, [join(root, '.saen', 'command-guard.mjs')], {
      cwd, env: { PATH: process.env.PATH, HOME: repo.home, SAEN_STATE_DIR: repo.state, ...repo.env }, stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (c) => (out += c))
    child.stderr.on('data', (c) => (out += c))
    child.on('error', reject)
    child.on('close', (status) => resolve([command, status, out, performance.now() - started]))
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: S1, tool_name: 'Bash', tool_input: { command }, cwd }))
  })
}
async function results(repo, commands, options) {
  const got = []
  for (let i = 0; i < commands.length; i += 4) got.push(...(await Promise.all(commands.slice(i, i + 4).map((c) => guard(repo, c, options)))))
  return got.map((r) => r.slice(0, 3))
}
const want = (commands, status, text) => commands.map((c) => [c, status, text])
const logsGuard = async () => {
  const L = await import(LOGS_GUARD)
  await L.loadParser()
  return L
}
const LINUX = { platform: 'linux', env: { HOME: '/h' } }

describe('DW-1: logs-guard.mjs holds the logs scan and writeTargets(text, cwd)', () => {
  it('writeTargets gives each write target resolved, or unknown', async () => {
    const L = await logsGuard()
    expect(typeof L.scanLogs).toBe('function')
    expect(L.writeTargets('echo x > a; cp f /tmp/b; rm -rf ~/c; cp f $X; echo y >&2; cat d', '/tmp', LINUX)).toEqual(['/tmp/a', '/tmp/b', '/h/c', 'unknown'])
    expect(L.writeTargets('cd / && touch z; mkdir -p ../w', '/tmp', LINUX)).toEqual(['/z', '/w'])
    expect(L.writeTargets("bash -c 'echo x > q'; ls; cat a", '/tmp', LINUX)).toEqual(['/tmp/q'])
    expect(L.writeTargets('echo $((1+1)) > a', '/tmp', LINUX)).toEqual(['unknown'])
  })
})

describe('DW-2: review C L1: the logs scan follows cd as the shell would, or leaves the folder unknown', () => {
  it('cd -, ( ), a failed cd, || cd, cd &, cd |, pushd and popd: each write into the logs is refused', async () => {
    const repo = lab()
    const refused = [`cd ~/.claude; cd /tmp; cd - >/dev/null; cp f ${LOG}`, `cd ~/.claude; (cd /tmp); cp f ${LOG}`,
      `cd ~/.claude; cd /nonexistent-dir 2>/dev/null; cp f ${LOG}`, `cd ~/.claude; true || cd /tmp; cp f ${LOG}`,
      `cd ~/.claude; cd /tmp & cp f ${LOG}`, `cd ~/.claude; cd /tmp | true; cp f ${LOG}`, `pushd ~/.claude; pushd /tmp; popd; cp f ${LOG}`]
    expect(await results(repo, refused)).toEqual(want(refused, 2, LOGS))
    const passed = [`cd ~/.claude; cd /tmp; cp f ${LOG}`, `cd ~/.claude && cd /tmp && cp f ${LOG}`, `(cd ~/.claude); cd /tmp; cp f ${LOG}`]
    expect(await results(repo, passed)).toEqual(want(passed, 0, ''))
  }, 120_000)
})

describe('DW-3: review C L3: an unknown value counts when a word of the text resolves to the logs\' parent or below', () => {
  it('the parent by resolution, a memory path with a variable, a read loop or xargs fed a log: refused', async () => {
    const repo = lab()
    const refused = [`D=~/x/../.claude; cp f $D/${LOG}`, `D=~//.claude; cp f $D/${LOG}`, `cd ~/x/../.claude; cp f $PWD/${LOG}`,
      `U=..; cp f ~//.claude/projects/p/memory/$U/${S1}.jsonl`, `echo ~//.claude/${LOG} | while read p; do cp f "$p"; done`,
      `echo ~//.claude/${LOG} | { read p; cp f "$p"; }`, `echo ~/.claude/${LOG} | cat | xargs cp f`]
    expect(await results(repo, refused)).toEqual(want(refused, 2, LOGS))
  }, 120_000)
  it('reads pass, and a value no reader of the text can see is accepted (break-it)', async () => {
    const repo = lab()
    const passed = [`cat ~/.claude/${LOG}`, 'grep x ~/.claude/projects -r', 'ls ~/.claude', `A=~/.cla; B=ude; cp f $A$B/${LOG}`,
      `echo ~/.claude/${LOG} | while read p; do cat "$p"; done`, 'cp f ~/.claude/projects/p/memory/notes.md']
    expect(await results(repo, passed)).toEqual(want(passed, 0, ''))
  }, 120_000)
})

describe('DW-4: review C L4: the text given to bash -c, sh -c, eval and a heredoc to a shell is read by the logs scan', () => {
  it("the review's four forms are refused", async () => {
    const repo = lab()
    const refused = [`bash -c 'cd ~/.claude && cp f ${LOG}'`, `sh -c 'cp f "$HOME"/.claude/"projects"/p/${S1}.jsonl'`,
      `eval "cd ~/.claude; cp f ${LOG}"`, `bash <<'E'\ncd ~/.claude\ncp f ${LOG}\nE`]
    expect(await results(repo, refused)).toEqual(want(refused, 2, LOGS))
    const passed = [`bash -c 'cd ~/.claude && cat ${LOG}'`, `eval "cd ~/.claude; ls ${LOG}"`, `bash -c 'cd ~/.claude'; cp f ${LOG}`]
    expect(await results(repo, passed)).toEqual(want(passed, 0, ''))
  }, 120_000)
  it('cd /tmp && cp a b, bash -c \'echo hi\' and eval "git status" pass with no added git read', async () => {
    /** A `git` first on PATH that counts its calls, then runs the real one. */
    const counted = (repo) => {
      const bin = join(repo.base, 'bin')
      mkdirSync(bin)
      const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
      const log = join(repo.base, 'git-calls.txt')
      writeFileSync(join(bin, 'git'), `#!/bin/sh\necho call >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 })
      repo.env = { PATH: `${bin}:${process.env.PATH}` }
      return () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0)
    }
    const before = lab()
    for (const name of ['approvals-guard.mjs', 'logs-guard.mjs']) rmSync(join(before.root, '.saen', name), { force: true }) // as 1.8.0
    const now = lab()
    const [b, n] = [counted(before), counted(now)]
    for (const c of ['cd /tmp && cp a b', "bash -c 'echo hi'", 'eval "git status"']) {
      expect((await guard(before, c)).slice(1, 3)).toEqual([0, ''])
      expect((await guard(now, c)).slice(1, 3)).toEqual([0, ''])
      expect([c, n()]).toEqual([c, b()])
    }
  }, 120_000)
})

describe('DW-5: review C L6: a text that makes a link and names the logs\' parent or a memory folder is refused', () => {
  it('ln into a memory folder, then a write through it; ln of home, then a cd through it', async () => {
    const repo = lab()
    const refused = [`ln -s .. ~/.claude/projects/p/memory/up; cp f ~/.claude/projects/p/memory/up/${S1}.jsonl`,
      `ln -s .. ${repo.home}/.claude/projects/p/memory/up`, `ln -s ~ ${repo.home}/h; cd ${repo.home}/h/.claude; cp f ${LOG}`]
    expect(await results(repo, refused)).toEqual(want(refused, 2, LOGS))
    expect(await results(repo, ['ln -s /tmp/a b'])).toEqual(want(['ln -s /tmp/a b'], 0, ''))
  }, 120_000)
})

describe('DW-6: review C L7: a text the scan cannot read still has its path words tested through links', () => {
  it("the review's two ran forms are refused; the same through a plain folder passes", async () => {
    const repo = lab()
    const refused = [`cp f ${repo.home}/plink/p/${S1}.jsonl; echo $((1+1))`, `[ -f f ] && cp f ${repo.home}/plink/p/${S1}.jsonl`]
    expect(await results(repo, refused)).toEqual(want(refused, 2, LOGS))
    const passed = [`cp f ${repo.home}/other/p/${S1}.jsonl; echo $((1+1))`]
    expect(await results(repo, passed)).toEqual(want(passed, 0, ''))
  }, 120_000)
})

describe('DW-7: review C L8: the path tests compare in one letter case on darwin and win32', () => {
  it('a log written as .CLAUDE/PROJECTS is in the logs on darwin and win32, not on linux', async () => {
    const L = await logsGuard()
    const input = { tool_input: { file_path: '/h/.CLAUDE/PROJECTS/p/x.jsonl' } }
    for (const platform of ['darwin', 'win32']) {
      const system = { platform, env: { HOME: '/h' } }
      expect(L.toolWrite(input, '/', system), platform).toEqual({ writes: true, paths: [] })
      const text = `cp f ~/.CLAUDE/${LOG}`
      const list = new (await L.loadParser()).Reader(text, 0, { work: 0 }).list()
      expect(L.scanLogs(text, list, {}, '/', system).logs[0].writes, platform).toBe(true)
    }
    expect(L.toolWrite(input, '/', LINUX)).toEqual({ writes: false, paths: ['/h/.CLAUDE/PROJECTS/p/x.jsonl'] })
    expect(L.fold('/A/B', { platform: 'darwin' })).toBe('/a/b')
    expect(L.fold('/A/B', { platform: 'linux' })).toBe('/A/B')
  })
  it('linkedIn: a path in another case reaches the logs on darwin only', async () => {
    const L = await logsGuard()
    const d = temp()
    mkdirSync(join(d, '.claude', 'projects', 'p'), { recursive: true })
    const path = join(d, '.CLAUDE', 'PROJECTS', 'p', 'x.jsonl')
    expect(L.linkedIn([path], [join(d, '.claude', 'projects')], { platform: 'darwin' })).toBe(true)
    expect(L.linkedIn([path], [join(d, '.claude', 'projects')], { platform: 'linux' })).toBe(false)
  })
})

describe('DW-8: review C L11: with no folder known, each plain absolute path of the text that is a repo is tried', () => {
  it('a gated repo is reached from a guard whose own repo is off', async () => {
    const repo = lab({ on: false })
    const on = repoIn(repo.base, 'on', true)
    const refused = [[`cd ${on} && git worktree add ../wt/12.1 -b story/12.1-a; echo $((1+1))`, UNREADABLE],
      [`D=${on}; cd "$D" && GIT_COMMITTER_DATE=2020-01-01T00:00:00Z git commit -m x`, DATES]]
    for (const [command, line] of refused) expect(await results(repo, [command])).toEqual(want([command], 2, line))
    const passed = ['ls; echo $((1+1))', `D=${repo.root}; cd "$D" && GIT_COMMITTER_DATE=2020-01-01T00:00:00Z git commit -m x`]
    expect(await results(repo, passed)).toEqual(want(passed, 0, ''))
  }, 120_000)
})

describe('DW-9: review D M1 remainder: origin and its remote-tracking refs are not moved while the gate is on', () => {
  const refused = ["git config remote.origin.fetch '+refs/heads/chore/x:refs/remotes/origin/main'", 'git config --add remote.origin.fetch x',
    'git remote remove origin', 'git remote rm origin', 'git remote rename origin old', 'git remote add origin /tmp/x',
    'git fetch . chore/x:refs/remotes/origin/feature', 'git push . chore/x:refs/remotes/origin/feature', 'git fetch /tmp/r x:refs/remotes/origin/y',
    'cp .git/refs/heads/main .git/refs/remotes/origin/main', 'echo x > .git/packed-refs', 'cd .git && cp refs/heads/main refs/remotes/origin/main']
  it('each is refused with the defaultRef line; a plain fetch, pull, remote -v and the reads pass', async () => {
    const repo = lab()
    expect(await results(repo, refused)).toEqual(want(refused, 2, DEFAULT_REF))
    const passed = ['git fetch', 'git pull', 'git remote -v', 'git config remote.origin.url', 'git config --get remote.origin.fetch',
      'cat .git/packed-refs', 'git fetch . chore/x:refs/remotes/mine/x', 'git remote add mine /tmp/x']
    expect(await results(repo, passed)).toEqual(want(passed, 0, ''))
  }, 120_000)
  it('with the gate off they pass', async () => {
    const repo = lab({ on: false })
    expect(await results(repo, refused.slice(0, 8))).toEqual(want(refused.slice(0, 8), 0, ''))
  }, 120_000)
})

describe('DW-10: review D L4: the words left from the date rule in approvals-guard.mjs are gone', () => {
  it('the comment says what turns the gate on, not that a lock or settings hold a date', () => {
    const text = readFileSync(join(GUARD_DIR, 'approvals-guard.mjs'), 'utf8')
    expect(text).toContain("//       no default ref while the work tree's lock lists approvalsExempt or its settings set approvals.since is a\n")
    expect(text).not.toMatch(/hold a date|dated\(/)
  })
})

describe('DW-11: the guard\'s time stays linear', () => {
  const fill = (before, unit, size) => before + unit.repeat(Math.floor((size - before.length) / unit.length))
  const K60 = 60 * 1024
  it('a 60 KiB text with many cd words finishes under 2 s, with the gate on', async () => {
    const repo = lab()
    const inputs = [fill('ls projects;', 'cd /tmp;', K60), fill('ls projects;', 'cd ~/.claude;cd -;', K60), fill('ls projects;', 'pushd /tmp;popd;', K60),
      fill('ls ~/.claude;', '(cd a);', K60), fill(`cp f ~/.claude/${LOG};`, 'cd .;', K60)]
    for (const command of inputs) {
      const [, status, , ms] = await guard(repo, command)
      expect(status).toBe(command.startsWith('cp') ? 2 : 0)
      expect(ms).toBeLessThan(2000)
    }
  }, 120_000)
})

describe('DW-12: logs-guard.mjs is small and names no product; command-guard.mjs is smaller', () => {
  it('logs-guard.mjs at most 500 lines and 40,960 bytes; the logs scan is not in command-guard.mjs, which shrank', () => {
    const logs = readFileSync(LOGS_GUARD, 'utf8')
    expect(logs.split('\n').length).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(logs)).toBeLessThanOrEqual(40_960)
    expect(logs).not.toMatch(PRODUCTS)
    const guardText = readFileSync(join(GUARD_DIR, 'command-guard.mjs'), 'utf8')
    for (const gone of ['function logCommands', 'function namesLogs', 'const LOG_READERS', 'function linkTo']) expect(guardText).not.toContain(gone)
    expect(guardText.split('\n').length).toBeLessThan(1761) // 1.8.1's command-guard.mjs: 1761 lines
  })
})
