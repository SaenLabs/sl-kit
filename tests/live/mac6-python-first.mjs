/**
 * mac6-python-first.mjs — Mac proof row m6, R11 part `mac` of kit 1.9.8 (story 119.15): on a Mac, where the first
 * `python3` on PATH is often not the one a repo asks for, the check names the Python it found and, where the repo asks
 * for strictness, refuses it. The row needs no Homebrew Python, and the kit's runs never ask the system Python shim: a
 * stub `python3` is first on PATH and is the only Python the kit is given.
 *
 * The repo: row 36's fixture (row36-worktree-setup.mjs fixture: commands.unitAll a node test of a local tarball
 * package, commands.worktreeSetup `npm ci --ignore-scripts`, checks.worktreeReady true on main; the epic branch with no
 * checks.worktreeReady and no tools; a new linked worktree of it), with no tools.python on main, and `.python-version`
 * on the branch naming the version the row finds at `python3 --version` (its own probe, once, at most 20 s, before
 * the stub is on PATH). PATH then holds first a stub `python3` printing a version one minor older.
 *
 *   1. The setup (worktree-setup.mjs run; 1.9.7: the setup text by hand).
 *   2. tools.python unset: `batch-check.mjs --epic 12-x --parts units` in the worktree: it runs (exit 0, its units part
 *      started), its tools line names the stub's version and path, and the note `this is Python <older> (<stub>), and
 *      .python-version asks for <found>; the run goes on`.
 *   3. tools.python set to the stub's path (committed on main; an empty commit on the branch, so the batch check is
 *      not the same check again): the batch check refuses, one line `this is Python <older> (<stub>), and
 *      .python-version asks for <found>: ... Nothing ran`, and no part started.
 *
 * PASS: 1 to 3 as said. 1.9.7 (FAIL): both batch checks start their units part, with no tools line and no refusal.
 * SKIP (not measured): no python3 answers --version within 20 s, or no npm on PATH (the fixture's setup). Off macOS:
 * `RESULT: SKIP not a Mac`. Floors: none. Every folder is under the temporary folder.
 */
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { EPIC, commit } from './full-repo.mjs'
import { macOnly } from './mac-measure.mjs'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { fixture, inTree, kitIn, ownPath, SETUP, setupStep, started, tail } from './row36-worktree-setup.mjs'
import { MIN, runScene, temp } from './scene.mjs'

const lineOf = (text, test) => String(text ?? '').split('\n').find((line) => test.test(line))?.trim() ?? null
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Steps 1 to 3 (see the top): the outcome. */
function steps(s, settings, found, stub, older) {
  const wt = fixture(s, settings, { '.python-version': `${found}\n` })
  const setup = setupStep(s, wt)
  const unset = kitIn(s, wt, 'batch-check.mjs', ['--epic', EPIC, '--parts', 'units'])
  // tools.python: the stub, on the default branch (main is the main checkout's branch)
  commit(s, 'tools.python: the stub', { '.saen/process.json': JSON.stringify({ ...settings, tools: { python: stub } }) })
  const empty = inTree(s, wt, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'again'])
  if (empty.status !== 0) throw new Error(`the empty commit failed: ${empty.stderr}`)
  const set = kitIn(s, wt, 'batch-check.mjs', ['--epic', EPIC, '--parts', 'units'])
  inTree(s, s.dir, 'git', ['worktree', 'remove', '--force', wt])

  const named = new RegExp(`this is Python ${escape(older)} \\(${escape(stub)}\\), and \\.python-version asks for ${escape(found)}`)
  const toolsLine = lineOf(unset.said, /tools: node /)
  const note = lineOf(unset.said, named)
  const refusals = set.said.split('\n').filter((line) => named.test(line) && /Nothing ran/.test(line))
  const problems = [
    ...(setup.status !== 0 ? [`step 1: the setup exit ${setup.status}`] : []),
    ...(unset.status !== 0 || !started(unset.said) ? [`step 2 (tools.python unset): exit ${unset.status}, units part ${started(unset.said) ? 'started' : 'NOT started'}: '${tail(unset.said, 1)}'`] : []),
    ...(toolsLine === null || !toolsLine.includes(`python ${older} (${stub})`) ? [`step 2: tools line '${toolsLine ?? 'none'}' does not name the stub`] : []),
    ...(note === null || !/the run goes on/.test(note) ? ['step 2: no note naming the stub'] : []),
    ...(set.status === 0 || started(set.said) || refusals.length !== 1 ? [`step 3 (tools.python the stub): exit ${set.status}, ${refusals.length} refusal lines, units part ${started(set.said) ? 'STARTED' : 'not started'}: '${tail(set.said, 1)}'`] : []),
  ]
  const text = `python3 here ${found}, stub ${older}; step 2: exit ${unset.status}, '${toolsLine ?? 'no tools line'}', '${note ?? 'no note'}'; ` +
    `step 3: exit ${set.status}, '${refusals[0] ?? tail(set.said, 1)}'`
  return problems.length === 0 ? { pass: true, figures: text } : { pass: false, figures: `${problems.join('; ')}. ${text}` }
}

if (macOnly()) {
  await runScene('m6: on the Mac the check names the Python it found, and refuses it where the repo is strict', 15 * MIN, async (ctx) => {
    const settings = { commands: { unitAll: 'node --test test/dep.test.mjs', worktreeSetup: SETUP }, checks: { worktreeReady: true } }
    const s = ctx.scene(settings)
    fixtureEnv(s.env)
    s.env.PATH = ownPath(s.env.PATH)
    try {
      const probe = spawnSync('python3', ['--version'], { env: s.env, encoding: 'utf8', timeout: 20_000 })
      const found = /\bPython (\d+)\.(\d+)\.(\d+)\b/.exec(`${probe.stdout ?? ''}${probe.stderr ?? ''}`)
      if (found === null) return { skip: `no python3 answered --version within 20 s (${probe.error?.code ?? `exit ${probe.status}`}); NOT MEASURED` }
      if (spawnSync('npm', ['--version'], { env: s.env, encoding: 'utf8', timeout: 20_000 }).status !== 0) return { skip: 'no npm on PATH (the fixture\'s setup); NOT MEASURED' }
      const [major, minor] = [Number(found[1]), Number(found[2])]
      const older = minor > 0 ? `${major}.${minor - 1}.0` : `${major - 1}.99.0`
      const stub = join(temp('kit-live-stub-'), 'python3')
      writeFileSync(stub, `#!/bin/sh\necho "Python ${older}"\n`, { mode: 0o755 })
      s.env.PATH = `${dirname(stub)}:${s.env.PATH}`
      return steps(s, settings, `${found[1]}.${found[2]}.${found[3]}`, stub, older)
    } finally {
      process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME])}\n`)
    }
  })
}
