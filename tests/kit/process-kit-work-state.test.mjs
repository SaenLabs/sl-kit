/**
 * process-kit-work-state.test.mjs — story 110.12: no check record on unfinished work, `kit/core/.saen/work-state.mjs`
 * and the four scripts that call it (DW-1 to DW-3).
 *
 * Each case makes its own git repo and state folder under the system's temporary folder; the scripts run as programs
 * with SAEN_STATE_DIR set to that folder and SAEN_BROKER=off, so ~/.saen-kit is never read or written. A command that
 * must not run writes a marker file outside the repo: the marker is the proof that it did or did not run.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const KIT = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const BROKER = join(KIT, 'broker.mjs')
const FULL_CHECK = join(KIT, 'full-check.mjs')
const RERUN = join(KIT, 'rerun.mjs')
const FAIL_BEFORE = join(KIT, 'fail-before.mjs')
const EPIC = '12-x'

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-work-state-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}
const HOME = temp('kit-work-state-home-')
const ENV = {
  PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1', GIT_EDITOR: 'true', GIT_AUTHOR_NAME: 'kit', GIT_AUTHOR_EMAIL: 'kit@example.invalid',
  GIT_COMMITTER_NAME: 'kit', GIT_COMMITTER_EMAIL: 'kit@example.invalid',
}
/** 119.15: the tools line full-check.mjs start prints first (owed.mjs nodeCheck), in a repo that asks for no Python. */
const TOOLS = `full-check: tools: node ${process.versions.node} (${process.execPath}), python: not asked\n`
let api
const load = async () => (api ??= await import(pathToFileURL(join(KIT, 'work-state.mjs')).href))

/** A repo on main with settings, an epic folder and f.txt; `marker` is outside it. */
class Repo {
  constructor(settings = {}) {
    this.root = temp()
    this.dir = join(this.root, 'repo')
    this.state = join(this.root, 'state')
    this.marker = join(this.root, 'ran.txt')
    mkdirSync(this.state, { mode: 0o700 })
    mkdirSync(this.dir)
    this.git('init', '-q', '-b', 'main')
    this.write('.saen/process.json', JSON.stringify(settings))
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    this.write('f.txt', 'one\n')
    this.commit('base')
  }
  git(...args) {
    const r = this.tryGit(...args)
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  tryGit(...args) {
    return spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: this.dir, env: ENV, encoding: 'utf8' })
  }
  write(path, text) {
    mkdirSync(dirname(join(this.dir, path)), { recursive: true })
    writeFileSync(join(this.dir, path), text)
  }
  commit(message, path, text) {
    if (path) this.write(path, text ?? `${message}\n`)
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
    return this.git('rev-parse', 'HEAD')
  }
  /** Runs a kit script as a program in the repo. */
  run(script, args, env = {}) {
    const r = spawnSync(process.execPath, [script, ...args], {
      cwd: this.dir, encoding: 'utf8', timeout: 60_000, env: { ...ENV, SAEN_STATE_DIR: this.state, SAEN_BROKER: 'off', ...env },
    })
    expect(r.error, 'the script ended on its own').toBeUndefined()
    return r
  }
  records() {
    const folder = join(this.state, 'check-records')
    if (!existsSync(folder)) return []
    return readdirSync(folder).filter((name) => /^[^.]+\.jsonl$/.test(name))
      .flatMap((name) => readFileSync(join(folder, name), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)))
  }
}

/** A branch `side` off main that changes f.txt one way, and main that changes it another: they conflict. */
function conflicting(repo) {
  repo.git('checkout', '-q', '-b', 'side')
  const side = repo.commit('side', 'f.txt', 'side\n')
  repo.git('checkout', '-q', 'main')
  repo.commit('main', 'f.txt', 'main\n')
  return side
}

/** Each unfinished state: [name, the line, how to make it in a repo]. */
const STATES = [
  ['a merge', 'a merge is not finished', (repo) => {
    conflicting(repo)
    expect(repo.tryGit('merge', 'side').status).not.toBe(0)
  }],
  ['a rebase', 'a rebase is not finished', (repo) => {
    conflicting(repo)
    repo.git('checkout', '-q', 'side')
    expect(repo.tryGit('rebase', 'main').status).not.toBe(0)
  }],
  ['an am', 'an am is not finished', (repo) => {
    const side = conflicting(repo)
    const patch = join(repo.root, 'side.patch')
    writeFileSync(patch, repo.git('format-patch', '-1', '--stdout', side) + '\n')
    expect(repo.tryGit('am', patch).status).not.toBe(0)
  }],
  ['a cherry-pick', 'a cherry-pick is not finished', (repo) => {
    const side = conflicting(repo)
    expect(repo.tryGit('cherry-pick', side).status).not.toBe(0)
  }],
  ['a revert', 'a revert is not finished', (repo) => {
    const first = repo.commit('two', 'f.txt', 'two\n')
    repo.commit('three', 'f.txt', 'three\n')
    expect(repo.tryGit('revert', '--no-edit', first).status).not.toBe(0)
  }],
  ['a cherry-pick series resolved with git commit (clean tree, HEAD on a branch)', 'a cherry-pick or revert series is not finished', (repo) => {
    repo.git('checkout', '-q', '-b', 'side')
    const from = repo.git('rev-parse', 'HEAD')
    repo.commit('side one', 'f.txt', 'side\n')
    repo.commit('side two', 'g.txt', 'g\n')
    repo.git('checkout', '-q', 'main')
    repo.commit('main', 'f.txt', 'main\n')
    expect(repo.tryGit('cherry-pick', `${from}..side`).status).not.toBe(0)
    repo.write('f.txt', 'both\n')
    repo.git('add', 'f.txt')
    repo.git('commit', '-q', '--no-edit')
    expect(repo.git('status', '--porcelain')).toBe('')
    expect(repo.git('symbolic-ref', '--short', 'HEAD')).toBe('main')
  }],
  ['a tree that is not clean', 'the work tree is not clean (1 path)', (repo) => {
    repo.write('new.txt', 'x\n')
  }],
]

// ── workState itself ─────────────────────────────────────────────────────────

describe('workState: one line that names the state, in the contract order', () => {
  it.each(STATES)('%s', async (_name, line, make) => {
    const { workState } = await load()
    const repo = new Repo()
    expect(workState(repo.dir)).toBeNull()
    make(repo)
    expect(workState(repo.dir)).toBe(line)
  })

  it('CLEAN as full-check.mjs has it: an edit, a staged file, an assume-unchanged or skip-worktree file; paths are counted', async () => {
    const { workState } = await load()
    const repo = new Repo()
    repo.write('f.txt', 'changed\n')
    repo.write('a b.txt', 'untracked with a space\n')
    expect(workState(repo.dir)).toBe('the work tree is not clean (2 paths)')
    repo.git('checkout', '-q', '--', 'f.txt')
    rmSync(join(repo.dir, 'a b.txt'))
    repo.write('g.txt', 'staged\n')
    repo.git('add', 'g.txt')
    expect(workState(repo.dir)).toBe('the work tree is not clean (1 path)')
    repo.git('commit', '-q', '-m', 'g')
    repo.git('update-index', '--assume-unchanged', 'f.txt')
    expect(workState(repo.dir)).toBe('the work tree is not clean (1 path)')
    repo.git('update-index', '--no-assume-unchanged', 'f.txt')
    repo.git('update-index', '--skip-worktree', 'g.txt')
    expect(workState(repo.dir)).toBe('the work tree is not clean (1 path)')
  })

  it('the line names nothing from the tree', async () => {
    const { workState } = await load()
    const repo = new Repo()
    repo.write('secret-name.txt', 'x\n')
    expect(workState(repo.dir)).not.toContain('secret')
  })

  it('DW-3: an allowed path may be untracked; any other change is still counted', async () => {
    const { workState } = await load()
    const repo = new Repo()
    repo.write('tests/new.test.mjs', 'export {}\n')
    expect(workState(repo.dir, { allow: ['tests/new.test.mjs'] })).toBeNull()
    repo.write('other.txt', 'x\n')
    expect(workState(repo.dir, { allow: ['tests/new.test.mjs'] })).toBe('the work tree is not clean (1 path)')
    rmSync(join(repo.dir, 'other.txt'))
    repo.write('f.txt', 'changed\n')
    // fix pass A (FR-H1): an allowed tracked file changed in the work tree is excused (a changed test brought in);
    // a change to any other path is still counted
    expect(workState(repo.dir, { allow: ['tests/new.test.mjs'] })).toBe('the work tree is not clean (1 path)')
  })

  it('119.15 DW-9: when every path counted is an untracked symbolic link, the line says so, and still names no path', async () => {
    const { workState, treeClean } = await load()
    const repo = new Repo()
    symlinkSync(join(repo.root, 'shared-node-modules'), join(repo.dir, 'node_modules'))
    expect(workState(repo.dir)).toBe('the work tree is not clean (1 path) (1 untracked link: list them in .gitignore when commands.worktreeSetup makes them)')
    symlinkSync('f.txt', join(repo.dir, 'secret-link'))
    expect(workState(repo.dir)).toBe('the work tree is not clean (2 paths) (2 untracked links: list them in .gitignore when commands.worktreeSetup makes them)')
    expect(workState(repo.dir)).not.toMatch(/secret|node_modules/)
    expect(treeClean(repo.dir)).toBe(false)
    repo.write('other.txt', 'x\n') // a link and another change: the line of before
    expect(workState(repo.dir)).toBe('the work tree is not clean (3 paths)')
    rmSync(join(repo.dir, 'other.txt'))
    repo.git('add', 'secret-link')
    repo.git('commit', '-q', '-m', 'a tracked link')
    rmSync(join(repo.dir, 'secret-link'))
    repo.write('secret-link', 'now a file\n') // a tracked link changed to a file: not an untracked link
    expect(workState(repo.dir)).toBe('the work tree is not clean (2 paths)')
  })

  it('DW-3: git that cannot answer is a refusal: the work tree\'s state cannot be read', async () => {
    const { workState } = await load()
    const repo = new Repo()
    const unreadable = "the work tree's state cannot be read"
    expect(workState(repo.dir, {}, { git: () => ({ status: 128, stdout: '' }) })).toBe(unreadable)
    expect(workState(repo.dir, {}, { git: () => ({ status: null, stdout: Buffer.alloc(0) }) })).toBe(unreadable)
    expect(workState(repo.dir, {}, { git: () => ({ ok: true, status: 0, stdout: 'x\n', stderr: Buffer.from('warning') }) })).toBe(`${unreadable} (git: warning)`)
    expect(workState(join(repo.root, 'not-a-repo'))).toBe(unreadable)
  })
})

// ── the kit's own token log (dry-run finding F3) ─────────────────────────────

describe('the token log, docs/epics/<epic>/_evidence/agent-runs.jsonl, never makes the tree not clean', () => {
  const LOG = `docs/epics/${EPIC}/_evidence/agent-runs.jsonl`
  const LINE = '{"stage":"build"}\n'

  it('untracked, alone: clean; with any other change: not clean, and only the other change is counted', async () => {
    const { workState, treeClean } = await load()
    const repo = new Repo()
    repo.write(LOG, LINE)
    expect(workState(repo.dir)).toBeNull()
    expect(treeClean(repo.dir)).toBe(true)
    repo.write('new.txt', 'x\n')
    expect(workState(repo.dir)).toBe('the work tree is not clean (1 path)')
    expect(treeClean(repo.dir)).toBe(false)
    rmSync(join(repo.dir, 'new.txt'))
    repo.write('f.txt', 'changed\n')
    expect(workState(repo.dir)).toBe('the work tree is not clean (1 path)')
    expect(treeClean(repo.dir)).toBe(false)
  })

  it('tracked and changed, or staged: clean; deleted, or the same name elsewhere: counted', async () => {
    const { workState, treeClean } = await load()
    const repo = new Repo()
    repo.commit('the log', LOG, LINE)
    repo.write(LOG, LINE + LINE)
    expect(workState(repo.dir)).toBeNull()
    repo.git('add', LOG)
    expect(workState(repo.dir)).toBeNull()
    expect(treeClean(repo.dir)).toBe(true)
    repo.write('g.txt', 'x\n')
    expect(workState(repo.dir)).toBe('the work tree is not clean (1 path)')
    rmSync(join(repo.dir, 'g.txt'))
    repo.git('commit', '-q', '-m', 'more log')
    rmSync(join(repo.dir, LOG))
    expect(workState(repo.dir)).toBe('the work tree is not clean (1 path)')
    repo.git('checkout', '-q', '--', LOG)
    repo.write('agent-runs.jsonl', LINE)
    repo.write(`docs/epics/${EPIC}/agent-runs.jsonl`, LINE)
    repo.write(`docs/epics/${EPIC}/_evidence/more/agent-runs.jsonl`, LINE)
    expect(workState(repo.dir)).toBe('the work tree is not clean (3 paths)')
  })

  it('a recorded run with only the token log changed runs, and its record says clean', () => {
    const repo = new Repo()
    repo.write(LOG, LINE)
    const r = repo.run(BROKER, ['run', '--record', 'light-check', '--epic', EPIC, '--', 'touch', repo.marker])
    expect(r.status, r.stderr).toBe(0)
    expect(repo.records()).toEqual([expect.objectContaining({ kind: 'light-check', exit: 0, clean: true })])
  })

  it('the token log plus another change: the recorded run is refused, nothing runs', () => {
    const repo = new Repo()
    repo.write(LOG, LINE)
    repo.write('new.txt', 'x\n')
    const r = repo.run(BROKER, ['run', '--record', 'light-check', '--epic', EPIC, '--', 'touch', repo.marker])
    expect(r.stderr).toBe('broker: refused: the work tree is not clean (1 path); finish it, then run again\n')
    expect(r.status).toBe(1)
    expect(existsSync(repo.marker)).toBe(false)
  })

  it('full-check.mjs start: the token log alone passes its clean check; with another change it is refused', () => {
    const repo = new Repo({ optIn: { agentLimits: true } }) // no commands.verifyPr: start stops after the clean check
    repo.write(LOG, LINE)
    const alone = repo.run(FULL_CHECK, ['start'])
    expect(alone.stderr).toBe(`${TOOLS}full-check: refused: commands.verifyPr is missing in HEAD\n`)
    repo.write('new.txt', 'x\n')
    const more = repo.run(FULL_CHECK, ['start'])
    expect(more.stderr).toMatch(/^full-check: tools: [^\n]*\nfull-check: refused: the work tree is not clean/)
    expect(more.status).toBe(3)
  })
})

// ── DW-1: broker.mjs run --record ────────────────────────────────────────────

describe('DW-1: broker.mjs run --record refuses unfinished work before any lease, exit 1, no record', () => {
  it.each(STATES)('%s', (_name, line, make) => {
    const repo = new Repo()
    make(repo)
    const r = repo.run(BROKER, ['run', '--record', 'own-tests', '--story', '12.1', '--', 'touch', repo.marker], { SAEN_BROKER: '' })
    expect(r.stderr).toBe(`broker: refused: ${line}; finish it, then run again\n`)
    expect(r.status).toBe(1)
    expect(existsSync(repo.marker), 'the command did not run').toBe(false)
    expect(repo.records()).toEqual([])
    expect(existsSync(join(repo.state, 'leases')), 'no lease was asked for').toBe(false)
  })

  it('a clean, finished tree still runs and writes its record', () => {
    const repo = new Repo()
    const r = repo.run(BROKER, ['run', '--record', 'light-check', '--epic', EPIC, '--', 'touch', repo.marker])
    expect(r.status, r.stderr).toBe(0)
    expect(existsSync(repo.marker)).toBe(true)
    expect(repo.records()).toEqual([expect.objectContaining({ kind: 'light-check', exit: 0, clean: true })])
  })
})

// ── DW-2: full-check.mjs, rerun.mjs and fail-before.mjs ──────────────────────

const FULL_SETTINGS = (marker) => ({ optIn: { agentLimits: true }, commands: { verifyPr: `touch '${marker}'` } })

describe('DW-2: full-check.mjs start refuses each state with exit 3 and starts nothing', () => {
  it.each(STATES.filter(([name]) => name !== 'a tree that is not clean'))('%s', (_name, line, make) => {
    const repo = new Repo()
    repo.write('.saen/process.json', JSON.stringify(FULL_SETTINGS(repo.marker)))
    repo.commit('settings')
    make(repo)
    const r = repo.run(FULL_CHECK, ['start', '--epic', EPIC])
    expect(r.stderr).toBe(`${TOOLS}full-check: refused: ${line}; finish it, then run again\n`)
    expect(r.status).toBe(3)
    expect(existsSync(join(repo.state, 'checks')), 'no run was saved').toBe(false)
  })

  it('a tree that is not clean is refused with exit 3, as before', () => {
    const repo = new Repo(FULL_SETTINGS(join(tmpdir(), 'never')))
    repo.write('new.txt', 'x\n')
    const r = repo.run(FULL_CHECK, ['start'])
    expect(r.stderr).toMatch(/^full-check: tools: [^\n]*\nfull-check: refused: the work tree is not clean/)
    expect(r.status).toBe(3)
  })

  it('the runner checks again before the command: a series left unfinished is refused, the command never runs', async () => {
    const repo = new Repo()
    repo.write('.saen/process.json', JSON.stringify(FULL_SETTINGS(repo.marker)))
    repo.commit('settings')
    STATES.find(([name]) => name.startsWith('a cherry-pick series'))[2](repo)
    const top = realpathSync(repo.dir)
    const runId = `w${createHash('sha256').update(top).digest('hex').slice(0, 12)}-20261211T000000000-0123abcd`
    const commit = repo.git('rev-parse', 'HEAD')
    // the runner as `start` starts it: a new session, so it leads its own process group
    const code = await new Promise((done) => {
      const child = spawn(process.execPath, [FULL_CHECK, '_runner', '--run', runId, '--commit', commit], {
        cwd: repo.dir, detached: true, stdio: 'ignore', env: { ...ENV, SAEN_STATE_DIR: repo.state, SAEN_BROKER: 'off' },
      })
      child.on('exit', (status) => done(status))
    })
    const checks = join(repo.state, 'checks')
    const [repoId] = readdirSync(checks)
    const result = JSON.parse(readFileSync(join(checks, repoId, runId, 'result'), 'utf8'))
    expect(result).toMatchObject({ state: 'refused', why: 'a cherry-pick or revert series is not finished; finish it, then run again' })
    expect(code).toBe(3)
    expect(existsSync(repo.marker), 'the command did not run').toBe(false)
  }, 60_000)
})

describe('DW-2: rerun.mjs refuses each state with exit 1 before any command runs', () => {
  it.each(STATES)('%s', (_name, line, make) => {
    const repo = new Repo()
    const runDir = join(repo.root, 'run')
    mkdirSync(runDir)
    const touch = `touch '${repo.marker}'`
    repo.write('.saen/process.json', JSON.stringify({ commands: { failureList: `${touch}; printf 'a\\tFAIL\\n'`, checksForChange: touch, runChecks: touch } }))
    const base = repo.commit('settings')
    make(repo)
    const r = repo.run(RERUN, ['--run', runDir, '--since', base, '--epic', EPIC])
    expect(r.stderr).toBe(`rerun: refused: ${line}; finish it, then run again\n`)
    expect(r.status).toBe(1)
    expect(existsSync(repo.marker), 'no command ran').toBe(false)
  })
})

describe('DW-2: fail-before.mjs run refuses in the caller\'s tree before its base worktree is made', () => {
  it.each(STATES)('%s', (_name, line, make) => {
    const repo = new Repo()
    repo.git('checkout', '-q', '-b', 'feature/epic-12-x')
    repo.commit('a new test', 'tests/new.test.mjs', 'export {}\n')
    make(repo) // some states are made from main: the refusal comes before the files are read
    const before = repo.git('worktree', 'list', '--porcelain')
    const r = repo.run(FAIL_BEFORE, ['run', '--epic', EPIC, '--', 'touch', repo.marker, '{file}'])
    expect(r.stderr).toBe(`fail-before: refused: ${line}; finish it, then run again\n`)
    expect(r.status).toBe(1)
    expect(repo.git('worktree', 'list', '--porcelain'), 'no base worktree was made').toBe(before)
    expect(existsSync(repo.marker)).toBe(false)
  })
})

// ── DW-3: the base worktree of fail-before.mjs ───────────────────────────────

describe('DW-3: in a fail-before run, the one test file the command names may be untracked; nothing else', () => {
  /** A detached worktree of main with an untracked test file, as fail-before.mjs makes it. */
  function baseTree() {
    const repo = new Repo()
    const tree = join(repo.root, 'base')
    repo.git('worktree', 'add', '--detach', '--quiet', tree, 'main')
    writeFileSync(join(tree, 'new.test.mjs'), 'export {}\n')
    const run = (args, extra = []) => spawnSync(process.execPath, [BROKER, 'run', '--record', ...args, '--', 'touch', repo.marker, join(tree, 'new.test.mjs'), ...extra], {
      cwd: tree, encoding: 'utf8', env: { ...ENV, SAEN_STATE_DIR: repo.state, SAEN_BROKER: 'off' },
    })
    return { repo, tree, run }
  }

  it('the brought-in test file alone: the run goes and writes its fail-before record', () => {
    const { repo, run } = baseTree()
    const r = run(['fail-before', '--epic', EPIC])
    expect(r.status, r.stderr).toBe(0)
    expect(repo.records()).toEqual([expect.objectContaining({ kind: 'fail-before', files: [expect.objectContaining({ path: 'new.test.mjs' })] })])
  })

  it('another untracked file, or a changed tracked one, is refused', () => {
    const one = baseTree()
    writeFileSync(join(one.tree, 'other.txt'), 'x\n')
    expect(one.run(['fail-before', '--epic', EPIC])).toMatchObject({ status: 1, stderr: 'broker: refused: the work tree is not clean (1 path); finish it, then run again\n' })
    const two = baseTree()
    writeFileSync(join(two.tree, 'f.txt'), 'changed\n')
    expect(two.run(['fail-before', '--epic', EPIC])).toMatchObject({ status: 1 })
    expect([...one.repo.records(), ...two.repo.records()]).toEqual([])
  })

  it('a second test file named, or another kind of run, allows nothing untracked', () => {
    const one = baseTree()
    writeFileSync(join(one.tree, 'two.test.mjs'), 'export {}\n')
    expect(one.run(['fail-before', '--epic', EPIC], [join(one.tree, 'two.test.mjs')])).toMatchObject({ status: 1 })
    const two = baseTree()
    expect(two.run(['own-tests', '--story', '12.1'])).toMatchObject({ status: 1, stderr: 'broker: refused: the work tree is not clean (1 path); finish it, then run again\n' })
  })
})

describe('fix pass A: a changed test file in the base worktree, and git\'s own words when the state cannot be read', () => {
  it('FR-H1: an allowed path may be a tracked file changed in the work tree only; staged, or not allowed, counts', async () => {
    const { workState } = await load()
    const repo = new Repo()
    repo.write('f.txt', 'the epic\'s version\n')
    expect(workState(repo.dir, { allow: ['f.txt'] })).toBeNull()
    expect(workState(repo.dir, { allow: ['g.txt'] })).toBe('the work tree is not clean (1 path)')
    expect(workState(repo.dir)).toBe('the work tree is not clean (1 path)')
    repo.git('add', 'f.txt')
    expect(workState(repo.dir, { allow: ['f.txt'] })).toBe('the work tree is not clean (1 path)')
  })
  it('review L6: git that writes to stderr: the line says what git said, escaped', async () => {
    const { workState, UNREADABLE } = await load()
    const repo = new Repo()
    const real = (top, args) => spawnSync('git', args, { cwd: top, env: ENV })
    const noisy = { git: (top, args) => ({ ...real(top, args), stderr: Buffer.from('\nwarning: odd \u001b[31mconfig\n2nd\n') }) }
    expect(workState(repo.dir, {}, noisy)).toBe(`${UNREADABLE} (git: warning: odd \\x1b[31mconfig)`)
    const silent = { git: () => ({ status: 128, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }) }
    expect(workState(repo.dir, {}, silent)).toBe(UNREADABLE)
  })
})
