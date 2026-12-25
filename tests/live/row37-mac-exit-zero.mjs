/**
 * row37-mac-exit-zero.mjs — proof row 37, R12 of kit 1.9.8 (story 119.16): reds that are not the epic's code stop
 * blocking a clean pass on another machine. A test the repo lists as skipped, or a failure it lists as known, on one
 * platform is allowed there; a story merge on a machine whose map store holds no map at all owes the browser checks to
 * the batch check and leaves no failure; a clash in a batch whose stories are all merged no longer fails the batch
 * plan check.
 *
 * The repo (scene.mjs makeScene, the scene's own state folder, a fixture home): on `main` `.saen/process.json` with
 * commands.unitAll, checksForChange and runChecks (stand-ins that pass), commands.skipList printing `unit<TAB>clock >
 * ticks` when the run sets ROW37_SKIP (so only the own-tests runs below skip it), and commands.failureList printing
 * `e2e<TAB>FAIL tests/clock.spec.ts > ticks`; `.saen/skips-by-platform.json` (`HERE` is this machine's platform):
 *   { v: 1, <HERE>: [{ check: unit, test: clock > ticks, reason }], known: { <HERE>: [{ check: e2e, line: <that line>, reason }] } }
 * the epic 12-x (README, story 12.1 of batch 1), and the epic branch feature/epic-12-x checked out.
 *
 *   1. skip, this platform: `broker.mjs run --record own-tests --story 12.1 -- true` with ROW37_SKIP=1: exit 0, the
 *      skip line `allowed (platform <HERE>: <reason>)`.
 *   2. known: `known-failures.mjs check --run <a run folder> --chain-exit 1`: exit 0, `known (platform <HERE>: ...)`.
 *   3. no map: the map store `<state>/maps` empty; story/12.1-s changes app.js; `merge-story.mjs --epic 12-x --story
 *      12.1 --reply <reply>`: exit 0, the readers line `no map on this machine`; `failure-log.mjs list --epic 12-x`
 *      holds no row of 12.1; the merge log (`<state>/check-records/*.merge-log.jsonl`) holds a `no-map` event.
 *   4. a built batch: a repo of its own with epic 42 (batch 1: 42.1 and 42.2 both list src/shared.ts; batch 2: 42.3),
 *      both batch 1 stories merged (--no-ff) into feature/epic-42-fixture: `collision-check.mjs <epic folder>` exit 0
 *      with a `BUILT 1:` line.
 *   5. skip, another platform: skips-by-platform.json now lists the test under <OTHER> only (committed on main): the same
 *      own-tests run is refused (exit not 0, `is not in skips-allowed.json`).
 *
 * PASS: 1 to 5 as said. 1.9.7 (FAIL): it reads no platform file, so the skip of step 1 is refused and the known failure
 * of step 2 fails the check; the merge of step 3 leaves a failure-log row; collision-check of step 4 exits 1 with the
 * clash. Floors: none. Every folder is under the temporary folder. The parts are exported for mac7-platform-skips.mjs.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { BRANCH, EPIC, commit, epicRepo } from './full-repo.mjs'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { git, MIN, readText, runKit, runScene, say, temp } from './scene.mjs'

export const HERE = process.platform
export const OTHER = HERE === 'darwin' ? 'linux' : 'darwin'
const TEST = 'clock > ticks'
const LINE = 'FAIL tests/clock.spec.ts > ticks'
const REASON = 'needs a tool this platform lacks'
const tail = (text, n = 3) => String(text ?? '').trim().split('\n').slice(-n).join(' | ')
const lineOf = (text, test) => String(text ?? '').split('\n').find((line) => test.test(line))?.trim() ?? null
export const SETTINGS = { commands: {
  unitAll: 'echo units ran', checksForChange: 'echo held-check', runChecks: 'cat "$SAEN_FILES"; echo checks ran',
  skipList: `if [ -n "\${ROW37_SKIP:-}" ]; then printf 'unit\\t${TEST}\\n'; fi`,
  failureList: `printf 'e2e\\t${LINE}\\n'`,
} }
const platformFile = (skipsOn) => JSON.stringify({ v: 1, [skipsOn]: [{ check: 'unit', test: TEST, reason: REASON }], known: { [HERE]: [{ check: 'e2e', line: LINE, reason: REASON }] } })

/** The repo of the row: the settings and the platform file on main, the epic, its branch checked out. */
export function repoOf(ctx) {
  const s = ctx.scene(SETTINGS)
  fixtureEnv(s.env)
  epicRepo(s, {
    '.saen/skips-by-platform.json': platformFile(HERE), 'app.js': 'export const a = 1\n', 'app.test.js': "import './app.js'\n",
    'e2e/one.spec.js': "go('/one')\n", [`docs/epics/${EPIC}/stories/STORY-12.1-s.md`]: '# Story 12.1\n\n**Batch**: 1\n**Screens**: /one\n',
  })
  return s
}

/** The own-tests record of a run that skips the test: { status, said, line, allowed, refused }. */
export function skipRun(s) {
  const ran = spawnSync(process.execPath, [join(s.kit, 'broker.mjs'), 'run', '--record', 'own-tests', '--story', '12.1', '--', 'true'],
    { cwd: s.dir, env: { ...s.env, ROW37_SKIP: '1' }, encoding: 'utf8', timeout: 2 * MIN })
  const said = `${ran.stdout ?? ''}${ran.stderr ?? ''}`
  say(`broker.mjs run --record own-tests (skips '${TEST}'): exit ${ran.status}\n${said.trim()}`)
  const line = lineOf(said, /^skipped: unit /) ?? lineOf(said, /skipped tests:/) ?? tail(said, 1)
  return { status: ran.status, said, line, allowed: new RegExp(`allowed \\(platform ${HERE}: `).test(said), refused: /is not in skips-allowed\.json/.test(said) }
}

/** Step 5's change: the test listed under the other platform only, committed on main. */
export function skipsElsewhere(s) {
  git(s, 'checkout', '-q', 'main')
  commit(s, 'platform skips: the test on the other platform only', { '.saen/skips-by-platform.json': platformFile(OTHER) })
  git(s, 'checkout', '-q', BRANCH)
}

/** Step 3: the merge with an empty map store: { status, readers, last, row, events, said }. */
export function noMapMerge(s) {
  mkdirSync(join(s.state, 'maps'), { recursive: true, mode: 0o700 }) // the map store, empty
  git(s, 'checkout', '-q', '-b', 'story/12.1-s', BRANCH)
  const tip = commit(s, 'feat(12.1): change', { 'app.js': 'export const a = 2\n' })
  git(s, 'checkout', '-q', BRANCH)
  const reply = join(temp('kit-live-reply-'), 'reply-12.1')
  writeFileSync(reply, `STATUS: done\nCOMMIT: ${tip}\nFILES: app.js\nCHECKS: none\nOPEN: none\n`)
  const who = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } // its merge commit
  const scratch = temp('kit-live-tmp-') // TMPDIR of the merge: a not-checked merge keeps its log folder there, removed at the end
  const merged = spawnSync(process.execPath, [join(s.kit, 'merge-story.mjs'), '--epic', EPIC, '--story', '12.1', '--reply', reply], { cwd: s.dir, env: { ...s.env, ...who, TMPDIR: scratch }, encoding: 'utf8', timeout: 5 * MIN })
  const said = `${merged.stdout ?? ''}${merged.stderr ?? ''}`
  say(`merge-story.mjs --story 12.1 (empty map store): exit ${merged.status}\n${said.trim()}`)
  const listed = runKit(s, 'failure-log.mjs', ['list', '--epic', EPIC])
  const list = `${listed.stdout ?? ''}${listed.stderr ?? ''}`
  say(`failure-log.mjs list --epic ${EPIC}: exit ${listed.status}\n${list.trim() || '(nothing)'}`)
  const records = join(s.state, 'check-records')
  const logs = existsSync(records) ? readdirSync(records).filter((name) => name.endsWith('.merge-log.jsonl')) : []
  const events = logs.flatMap((name) => readText(join(records, name)).split('\n')).filter((line) => /"event":"no-map"/.test(line) && /"story":"12\.1"/.test(line)).length
  return { status: merged.status, said, readers: lineOf(said, /no map on this machine/), last: tail(said, 1),
    notChecked: lineOf(said, /not checked|readers: /), row: lineOf(list, /12\.1 .*merge-readers/), events }
}

/** Step 4: collision-check of an epic whose clashing batch 1 is merged: { status, built, clash }. */
function builtBatch(s) {
  const root = temp('kit-live-collide-')
  const run = (...args) => {
    const ran = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: root, env: s.env, encoding: 'utf8' })
    if (ran.status !== 0) throw new Error(`git ${args[0]}: ${ran.stderr}`)
  }
  const dir = join(root, 'docs', 'epics', '42-fixture')
  mkdirSync(join(dir, 'stories'), { recursive: true })
  const story = (id, batch, depends, files) => [`# Story ${id}: fixture`, '', '**Status**: Pending', `**Batch**: ${batch}`,
    `**Depends on**: ${depends}`, '**Model**: sonnet', '', '## Goal', '', 'A fixture.', '', '## Files', '', files, ''].join('\n')
  writeFileSync(join(dir, 'stories', 'STORY-42.1-fixture.md'), story('42.1', 1, 'none', '- Modify: `src/shared.ts`'))
  writeFileSync(join(dir, 'stories', 'STORY-42.2-fixture.md'), story('42.2', 1, 'none', '- Modify: `src/shared.ts`\n- Create: `src/b.ts`'))
  writeFileSync(join(dir, 'stories', 'STORY-42.3-fixture.md'), story('42.3', 2, 'STORY-42.1, STORY-42.2', '- Modify: `src/c.ts`'))
  writeFileSync(join(dir, 'BATCHES.md'), '# Batches\n\n## Batch 1\n\n## Batch 2\n')
  run('init', '-q', '-b', 'main'), run('add', '-A'), run('commit', '-qm', 'the plan')
  run('checkout', '-q', '-b', 'feature/epic-42-fixture')
  mkdirSync(join(root, 'src'))
  for (const id of ['42.1', '42.2']) {
    run('checkout', '-q', '-b', `story/${id}-fixture`, 'feature/epic-42-fixture')
    writeFileSync(join(root, 'src', `${id}.ts`), `export const id = '${id}'\n`)
    run('add', '-A'), run('commit', '-qm', `feat(${id}): built`)
    run('checkout', '-q', 'feature/epic-42-fixture'), run('merge', '-q', '--no-ff', '--no-edit', `story/${id}-fixture`)
  }
  const ran = spawnSync(process.execPath, [join(s.kit, 'collision-check.mjs'), dir], { cwd: root, env: s.env, encoding: 'utf8', timeout: MIN })
  const said = `${ran.stdout ?? ''}${ran.stderr ?? ''}`
  say(`collision-check.mjs <epic 42, batch 1 merged>: exit ${ran.status}\n${said.trim()}`)
  return { status: ran.status, built: lineOf(said, /^BUILT 1: /), clash: lineOf(said, /CLASH/), last: tail(said, 1) }
}

/** Step 2: known-failures.mjs check of a run whose failure the platform file knows: { status, line }. */
function knownCheck(s) {
  const runDir = realpathSync(mkdtempSync(join(temp('kit-live-run-'), 'run-')))
  const ran = runKit(s, 'known-failures.mjs', ['check', '--run', runDir, '--chain-exit', '1'])
  const said = `${ran.stdout ?? ''}${ran.stderr ?? ''}`
  say(`known-failures.mjs check (failure '${LINE}'): exit ${ran.status}\n${said.trim()}`)
  return { status: ran.status, line: lineOf(said, /known \(platform |unmatched failure/) ?? tail(said, 1), named: new RegExp(`known \\(platform ${HERE}: `).test(said) }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runScene('row 37: checks exit zero across machines (platform skips and known failures, no map, a built batch)', 15 * MIN, async (ctx) => {
    const s = repoOf(ctx)
    try {
      const skip = skipRun(s)
      const known = knownCheck(s)
      const merge = noMapMerge(s)
      const built = builtBatch(s)
      skipsElsewhere(s)
      const other = skipRun(s)
      const problems = [
        ...(skip.status !== 0 || !skip.allowed ? [`step 1 (listed under ${HERE}): exit ${skip.status}, '${skip.line}'`] : []),
        ...(known.status !== 0 || !known.named ? [`step 2 (known under ${HERE}): exit ${known.status}, '${known.line}'`] : []),
        ...(merge.status !== 0 || merge.readers === null ? [`step 3: merge-story exit ${merge.status}, '${merge.notChecked ?? merge.last}'`] : []),
        ...(merge.row !== null ? [`step 3: a failure-log row: '${merge.row}'`] : []),
        ...(merge.events !== 1 ? [`step 3: ${merge.events} no-map events`] : []),
        ...(built.status !== 0 || built.built === null ? [`step 4: collision-check exit ${built.status}, '${built.clash ?? built.last}'`] : []),
        ...(other.status === 0 || !other.refused ? [`step 5 (listed under ${OTHER} only): exit ${other.status}, '${other.line}'`] : []),
      ]
      const text = `1: own-tests exit ${skip.status} '${skip.line}'; 2: known-failures check exit ${known.status} '${known.line}'; ` +
        `3: merge-story exit ${merge.status} '${merge.readers ?? merge.notChecked}', failure row ${merge.row === null ? 'none' : `'${merge.row}'`}, no-map events ${merge.events}; ` +
        `4: collision-check exit ${built.status} '${built.built ?? built.clash}'; 5: own-tests exit ${other.status} '${other.line}'`
      return problems.length === 0 ? { pass: true, figures: text } : { pass: false, figures: `${problems.join('; ')}. ${text}` }
    } finally {
      process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME])}\n`)
    }
  })
}
