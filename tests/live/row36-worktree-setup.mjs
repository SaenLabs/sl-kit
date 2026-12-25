/**
 * row36-worktree-setup.mjs — proof row 36, R11 of kit 1.9.8 (story 119.15): a new worktree is set up before a check
 * runs in it, and a Python outside what the repo asks stops the check. Where the default branch opts in
 * (`checks.worktreeReady: true`), a batch check in a linked worktree whose setup never ran stops at once with the one
 * command that sets it up, in place of a whole run that fails on a missing package.
 *
 * The repo (scene.mjs makeScene, the scene's own state folder and fixture home): on `main` `.saen/process.json` with
 * commands.unitAll (`node --test test/dep.test.mjs`, a test that imports the package `dep`), commands.worktreeSetup
 * `npm ci --ignore-scripts`, checks.worktreeReady true and tools.python `python3`; package.json with one dependency,
 * `dep`, a local tarball committed at vendor/dep-1.0.0.tgz; its package-lock.json; an .npmrc with `offline=true` (no
 * network at all); .gitignore `node_modules/`. The epic branch feature/epic-12-x keeps commands but has no
 * checks.worktreeReady and no tools (a branch cut before the adoption): 1.9.8 reads both from the default refs only
 * (DW-1, B-1), and 1.9.7 calls them unknown keys, so this is the same repo a 1.9.7 reader can check at all.
 *
 *   1. A new LINKED worktree of the epic branch (`git worktree add <temp>/kit-live-wt-*\/wt feature/epic-12-x`: on a
 *      branch, not detached, so not one of the kit's own; ruling R33), with no node_modules.
 *   2. `batch-check.mjs --epic 12-x --parts units` there: ends within 10 s, its output holds the DW-6 line ("this
 *      worktree was never set up ... node .saen/worktree-setup.mjs run"), and no part started (no `parts:` line).
 *   3. The setup: `worktree-setup.mjs run` there (1.9.7 has no such command: there the scene runs the setup text
 *      itself, as a person would). Then the batch check again: it starts its units part, which passes, and `git
 *      status --porcelain` in the worktree is empty (the setup made nothing git sees).
 *   4. `.python-version` `3.99` committed on the branch, the setup run again (the package files changed), the batch
 *      check again: exit not 0 with ONE refusal line naming the Python found (its version and path), no part started.
 *
 * PASS: 2, 3 and 4 as said. 1.9.7 (FAIL): step 2 starts the units part, which fails on the missing package; step 4
 * runs the units part with Python 3.99 asked. Floors: none. Every folder is under the temporary folder; npm's cache is
 * in the fixture home. The fixture and helpers are exported for mac6-python-first.mjs.
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { basename, dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { BRANCH, EPIC, commit, tools } from './full-repo.mjs'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { git, MIN, readText, runScene, say, temp } from './scene.mjs'

export const SETUP = 'npm ci --ignore-scripts'
const SETUP_LINE = 'this worktree was never set up (or its package files changed since): node .saen/worktree-setup.mjs run'
const DEP_TEST = "import { test } from 'node:test'\nimport assert from 'node:assert'\nimport dep from 'dep'\n\ntest('dep answers', () => {\n  assert.strictEqual(dep.answer, 42)\n})\n"
export const tail = (text, n = 4) => String(text ?? '').trim().split('\n').slice(-n).join(' | ')

/** A kit program run in `cwd` (the worktree): { status, said, ms }. */
export function kitIn(s, cwd, script, args, ms = 5 * MIN) {
  const started = Date.now()
  const ran = spawnSync(process.execPath, [join(s.kit, script), ...args], { cwd, env: s.env, encoding: 'utf8', timeout: ms })
  const said = `${ran.stdout ?? ''}${ran.stderr ?? ''}`
  const took = Date.now() - started
  say(`${script} ${args.join(' ')} (in the worktree): exit ${ran.status} in ${(took / 1000).toFixed(1)} s\n${said.trim()}`)
  const folder = /logs in (\S+)$/m.exec(said)?.[1] ?? null // the batch check's own log folder (a red run keeps it)
  const missing = folder === null ? null : readText(join(folder, 'units.log')).split('\n').find((line) => /Cannot find (package|module)/.test(line))?.trim() ?? null
  if (folder !== null && dirname(folder) === realpathSync(tmpdir()) && basename(folder).startsWith('saen-batch-')) rmSync(folder, { recursive: true, force: true })
  return { status: ran.status, said, ms: took, missing }
}
export const inTree = (s, cwd, command, args) => spawnSync(command, args, { cwd, env: s.env, encoding: 'utf8', timeout: 5 * MIN })
export const started = (said) => /parts: units/.test(said)
/** PATH without the folders under the real home's .claude, .config/saen-kit or .saen-kit (a harness may put one
 * there): the kit's Python lookup walks PATH, and the fixture home refuses (and counts) any look into those folders. */
export const ownPath = (path) => {
  const real = userInfo().homedir
  return String(path ?? '').split(':').filter((dir) => !['.claude', '.config/saen-kit', '.saen-kit'].some((rel) => dir === join(real, rel) || dir.startsWith(`${join(real, rel)}/`))).join(':')
}

/** The repo of the row (see the top) and step 1, its new linked worktree: the worktree's folder. Used by mac6 too. */
export function fixture(s, settings, branchFiles = {}) {
  // the package `dep` as a local tarball (tar of package/, as npm pack makes it)
  const t = tools()
  mkdirSync(join(t.dir, 'package'))
  writeFileSync(join(t.dir, 'package', 'package.json'), JSON.stringify({ name: 'dep', version: '1.0.0', main: 'index.js' }))
  writeFileSync(join(t.dir, 'package', 'index.js'), 'module.exports = { answer: 42 }\n')
  const tar = spawnSync('tar', ['-czf', join(t.dir, 'dep-1.0.0.tgz'), '-C', t.dir, 'package'], { encoding: 'utf8' })
  if (tar.status !== 0) throw new Error(`the tarball was not made: ${tar.stderr}`)
  mkdirSync(join(s.dir, 'vendor'))
  copyFileSync(join(t.dir, 'dep-1.0.0.tgz'), join(s.dir, 'vendor', 'dep-1.0.0.tgz'))
  writeFileSync(join(s.dir, '.npmrc'), 'offline=true\naudit=false\nfund=false\nupdate-notifier=false\n')
  writeFileSync(join(s.dir, 'package.json'), `${JSON.stringify({ name: 'row36', version: '1.0.0', private: true, dependencies: { dep: 'file:vendor/dep-1.0.0.tgz' } }, null, 2)}\n`)
  const lock = inTree(s, s.dir, 'npm', ['install', '--package-lock-only', '--ignore-scripts'])
  if (lock.status !== 0 || !existsSync(join(s.dir, 'package-lock.json'))) throw new Error(`npm made no package-lock.json: ${tail(lock.stderr)}`)
  commit(s, 'the package, the test, the epic', { '.gitignore': 'node_modules/\n', 'test/dep.test.mjs': DEP_TEST, [`docs/epics/${EPIC}/README.md`]: '# Epic 12: the proof scene\n' })
  // the epic branch: cut before the adoption (no checks.worktreeReady, no tools)
  git(s, 'checkout', '-q', '-b', BRANCH)
  commit(s, 'the branch settings', { '.saen/process.json': JSON.stringify({ commands: settings.commands }), ...branchFiles })
  git(s, 'checkout', '-q', 'main')

  // 1. a new linked worktree of the branch, no node_modules
  const wt = join(temp('kit-live-wt-'), 'wt')
  git(s, 'worktree', 'add', '-q', wt, BRANCH)
  say(`linked worktree on ${BRANCH}; node_modules there: ${existsSync(join(wt, 'node_modules'))}; branch: ${inTree(s, wt, 'git', ['symbolic-ref', '--short', 'HEAD']).stdout.trim()}`)
  return wt
}

/** The setup in the worktree: worktree-setup.mjs run; a kit without it (1.9.7): the setup text run by hand. */
export function setupStep(s, wt) {
  if (existsSync(join(s.kit, 'worktree-setup.mjs'))) return kitIn(s, wt, 'worktree-setup.mjs', ['run'])
  const ran = inTree(s, wt, '/bin/bash', ['-c', SETUP])
  say(`no worktree-setup.mjs in this kit: ran '${SETUP}' in the worktree: exit ${ran.status} ${tail(`${ran.stdout}${ran.stderr}`)}`)
  return { status: ran.status, said: `${ran.stdout}${ran.stderr}` }
}

/** Steps 1 to 4 (see the top): the outcome. */
function steps(s, settings) {
  const wt = fixture(s, settings)
  // 2. the batch check, never set up
  const first = kitIn(s, wt, 'batch-check.mjs', ['--epic', EPIC, '--parts', 'units'])
  // 3. the setup, then the batch check again
  const own = existsSync(join(s.kit, 'worktree-setup.mjs'))
  const setup = setupStep(s, wt)
  const second = kitIn(s, wt, 'batch-check.mjs', ['--epic', EPIC, '--parts', 'units'])
  const status = inTree(s, wt, 'git', ['status', '--porcelain']).stdout.trim()
  say(`git status --porcelain in the worktree: ${status || '(empty)'}`)
  // 4. .python-version 3.99 on the branch, set up again, the batch check
  const py = inTree(s, wt, 'python3', ['--version'])
  const found = `${py.stdout}${py.stderr}`.trim()
  writeFileSync(join(wt, '.python-version'), '3.99\n')
  inTree(s, wt, 'git', ['add', '.python-version'])
  const made = inTree(s, wt, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'python 3.99'])
  if (made.status !== 0) return { pass: false, figures: `the .python-version commit failed: ${made.stderr}` }
  const again = setupStep(s, wt)
  const third = kitIn(s, wt, 'batch-check.mjs', ['--epic', EPIC, '--parts', 'units'])
  const refusals = third.said.split('\n').filter((line) => /this is Python \S+ \(.+\), and \.python-version asks for 3\.99/.test(line))
  say(`python3 --version here: ${found}`)

  const unitsLine = (said) => said.split('\n').find((line) => /units/.test(line) && /fail|passed|exit|red|green/i.test(line))?.trim() ?? tail(said, 2)
  const problems = [
    ...(first.status === 0 || first.ms > 10_000 ? [`step 2: exit ${first.status} in ${(first.ms / 1000).toFixed(1)} s (want a refusal within 10 s)`] : []),
    ...(!first.said.includes(SETUP_LINE) ? ['step 2: no DW-6 line'] : []),
    ...(started(first.said) ? [`step 2: the units part started: '${unitsLine(first.said)}'${first.missing ? `, its log: '${first.missing.slice(0, 160)}'` : ''}`] : []),
    ...(setup.status !== 0 ? [`step 3: the setup exit ${setup.status}`] : []),
    ...(second.status !== 0 || !started(second.said) ? [`step 3: the batch check after the setup exit ${second.status}: ${tail(second.said, 2)}`] : []),
    ...(status !== '' ? [`step 3: git status not empty: ${status.split('\n').join(', ')}`] : []),
    ...(again.status !== 0 ? [`step 4: the setup again exit ${again.status}`] : []),
    ...(third.status === 0 || started(third.said) || refusals.length !== 1 ? [`step 4 (.python-version 3.99): exit ${third.status}, ${refusals.length} refusal lines naming the Python, units part ${started(third.said) ? 'STARTED' : 'not started'}: '${tail(third.said, 1)}'`] : []),
  ]
  const text = `step 2: exit ${first.status} in ${(first.ms / 1000).toFixed(1)} s, '${tail(first.said, 1)}'; ` +
    `step 3: setup exit ${setup.status}${own ? '' : ' (the text run by hand: 1.9.7 has no worktree-setup.mjs)'}, batch check exit ${second.status}, git status ${status === '' ? 'empty' : 'NOT empty'}; ` +
    `step 4 (${found}, .python-version 3.99): exit ${third.status}, '${refusals[0] ?? tail(third.said, 1)}'`
  inTree(s, s.dir, 'git', ['worktree', 'remove', '--force', wt])
  return problems.length === 0 ? { pass: true, figures: text } : { pass: false, figures: `${problems.join('; ')}. ${text}` }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await runScene('row 36: a new worktree is set up before a check runs in it; the Python is checked', 15 * MIN, async (ctx) => {
  const settings = { commands: { unitAll: 'node --test test/dep.test.mjs', worktreeSetup: SETUP }, checks: { worktreeReady: true }, tools: { python: 'python3' } }
  const s = ctx.scene(settings)
  fixtureEnv(s.env)
  s.env.PATH = ownPath(s.env.PATH)
  try {
    return steps(s, settings)
  } finally {
    process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME])}\n`)
  }
})
