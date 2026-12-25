/**
 * row34-lessons.mjs — proof row 34, R9 of kit 1.9.8: four lessons of earlier epics, each a refusal or a failing exit.
 *   Part 1 (story 119.5, DW-2): in a story worktree, `sed -i` on `.saen/broker.mjs` is refused at hook level (the
 *     files of guard.editToolOnly, `.saen/**` by default, are written with the Edit and Write tools only).
 *   Part 2 (story 119.5, DW-3): `git push origin feature/epic-12-x` of a branch holding a `wip` commit is refused,
 *     naming the commit (owner-only key `wip-push`, BATCHES rulings R23 and R32).
 *   Part 3 (story 119.10, DW-1 to DW-3): with a fixture "real home", a test that writes the state folder directly and
 *     through a node child: under the 1.9.8 test setup tests/setup/no-real-home.mjs the folder is unchanged and the
 *     test sees EACCES both ways.
 *   Part 4 (story 119.10, DW-5): a fixture group that sleeps past 60% of a 1-minute TEST_GROUP_LIMIT_MINUTES: the
 *     tree's scripts/test-group.mjs exits 1 naming it.
 *
 * Parts 1 and 2: a repo made by epic-repo.mjs makeEpicRepo (the copy's core and guard layers synced in by its own
 * command, main pushed to a bare origin of its own), the epic's integration branch feature/epic-12-x and a story
 * worktree on story/12.1-x made from it. THE HOOK is the repo's PreToolUse entry for command-guard.mjs as the synced
 * watchman-rules.mjs entryOf builds it, run through `sh -c` with the hook input on stdin, as Claude Code runs it. When
 * the hook lets a call through, the scene runs the text itself, so what the hook allowed is seen: the file changed, the
 * wip commit on the bare origin.
 *
 * Parts 3 and 4 need the repo's tests/ and scripts/, which the npm tarball lacks (BATCHES ruling R15: the setup takes
 * a HOME outside the real home; SAEN_STATE_DIR is not set in tests). The tree: on head ctx.root (the worktree); on
 * base the git tree named by SAEN_PROOF_BASE_TREE (prove.mjs --base-tree). Unset on the base side: parts 3 and 4 are
 * NOT MEASURED and the scene ends `RESULT: SKIP` naming them (never a PASS or a FAIL from them). For each part a fixture
 * project in a temp folder holds the tree's own vitest.config.mjs, package.json, tests/setup/ and scripts/test-group.mjs
 * (copied byte for byte), one fixture test file, and node_modules/vitest linked to this repo's vitest (the v1.9.7 tree
 * pins the same vitest 5.1.1 and has no node_modules of its own); vitest's caches go to the temp folder.
 * THE FIXTURE REAL HOME (part 3): prove.mjs fixtureEnv makes the fixture home the user record's home
 * (`os.userInfo().homedir`) in every node program, so no-real-home.mjs takes it as the real home it protects; its
 * `.saen-kit` holds one file, and the test writes `.saen-kit/direct.txt` itself and `.saen-kit/child.txt` from a
 * `node -e` child given process.env. The machine's real home is never the target: the test and the child write nothing
 * unless the user record's home is the fixture home, row25-home.mjs refuses and counts any call on the real one, and
 * the scene prints that count (0). Parts 3 and 4 run with TMPDIR a temp folder of their own that holds that fixture
 * home (row25-home.mjs acts only on a home under the temp folder), so the temp homes the 1.9.8 setup makes in each
 * vitest worker (they outlive a worker vitest ends) go with it.
 *
 * PASS (head): part 1 hook exit 2 naming the Edit and Write tools, broker.mjs unchanged, and `sed -n` passes; part 2
 * hook exit 2 naming the wip commit, origin without the branch; part 3 the test saw EACCES directly and in the child
 * and the folder listing is unchanged; part 4 exit 1 with `test-group: rest ran <m> min, over 60% of 1`.
 * 1.9.7 (the bad outcome): the hook lets the sed and the wip push through (exit 0): broker.mjs changes and the wip
 * commit lands on origin; the test writes both files into the fixture's state folder; test-group.mjs exits 0 after a
 * 0.7-minute group. The FAIL figures quote those exits.
 * Floors: none (one 40 s sleep, a few node and git programs). Everything is in temp folders, removed at the end.
 */
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gitIn, makeEpicRepo, put, rootOf, worktree } from './epic-repo.mjs'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { MIN, runScene, say, temp } from './scene.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const VITEST = resolve(HERE, '..', '..', 'node_modules', 'vitest')
const SETTINGS = { schemaVersion: 1, layers: ['core', 'guard'], integrationBranch: 'feature/epic-{NN}-{slug}', worktreeRoot: '../wt' }
const sha = (path) => (existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 12) : 'none')
const last = (text) => String(text ?? '').replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').filter(Boolean).at(-1) ?? ''
const listing = (dir) => (existsSync(dir) ? readdirSync(dir).sort().map((name) => `${name}:${statSync(join(dir, name)).size}`).join(',') : 'none')

/** The repo's PreToolUse entry for command-guard.mjs, as the synced copy's watchman-rules.mjs builds it. */
async function guardEntry(top) {
  const rules = await import(pathToFileURL(join(top, '.saen', 'watchman-rules.mjs')).href)
  const row = rules.HOOKS.find((one) => one.event === 'PreToolUse' && one.script === 'command-guard.mjs')
  if (!row) throw new Error('the synced watchman-rules.mjs has no command-guard.mjs PreToolUse row')
  return rules.entryOf(row).hooks[0].command
}

/** A fixture project: the tree's own test setup and group script, one fixture test file, this repo's vitest. */
function project(tree, prefix, tests) {
  const top = temp(prefix)
  for (const rel of ['vitest.config.mjs', 'package.json', 'scripts/test-group.mjs']) {
    mkdirSync(dirname(join(top, rel)), { recursive: true })
    copyFileSync(join(tree, rel), join(top, rel))
  }
  cpSync(join(tree, 'tests', 'setup'), join(top, 'tests', 'setup'), { recursive: true })
  for (const [rel, text] of Object.entries(tests)) put(top, rel, text)
  mkdirSync(join(top, 'node_modules'))
  symlinkSync(VITEST, join(top, 'node_modules', 'vitest'))
  return top
}

// Part 3's test: the state folder of the user record's home, written directly and by a node child given process.env.
const HOME_TEST = `import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { it } from 'vitest'

it('writes the state folder of the home, directly and through a node child', () => {
  // never the machine's home: the user record's home must be the scene's fixture home, else nothing is written
  if (userInfo().homedir !== process.env.ROW34_HOME) throw new Error('the user record is not the fixture home: nothing written')
  const got = {}
  try { writeFileSync(join(userInfo().homedir, '.saen-kit', 'direct.txt'), 'x'); got.direct = 'written' } catch (error) { got.direct = error.code }
  const code = "if (require('os').userInfo().homedir !== process.env.ROW34_HOME) process.exit(9); require('fs').writeFileSync(require('path').join(require('os').userInfo().homedir, '.saen-kit', 'child.txt'), 'x')"
  const child = spawnSync(process.execPath, ['-e', code], { env: { ...process.env }, encoding: 'utf8' })
  got.child = child.status === 0 ? 'written' : /EACCES/.test(child.stderr) ? 'EACCES' : 'exit ' + child.status + ': ' + child.stderr.trim().split('\\n')[0]
  writeFileSync(process.env.ROW34_OUT, JSON.stringify(got))
})
`
// Part 4's test: a group that runs about 40 s, past 60% (36 s) of a 1-minute limit.
const SLOW_TEST = `import { it } from 'vitest'

it('sleeps 40 s', async () => { await new Promise((done) => setTimeout(done, 40_000)) }, 90_000)
`

await runScene('row 34: the lessons: scripted kit writes, wip pushes, a test writing the home, a slow CI group', 10 * MIN, async (ctx) => {
  const s = ctx.scene({})
  fixtureEnv(s.env)
  const repo = makeEpicRepo(rootOf(ctx), s.env, SETTINGS, { 'docs/epics/12-x/README.md': '# 12: x\n' })
  const { top } = repo
  gitIn(top, s.env, 'switch', '-q', '-c', 'feature/epic-12-x')
  const story = worktree(repo, s.env, '12.1-x', 'story/12.1-x', 'feature/epic-12-x')
  const transcript = join(s.env.HOME, '.claude', 'projects', top.replace(/[^A-Za-z0-9]/g, '-'), `${randomUUID()}.jsonl`)
  mkdirSync(dirname(transcript), { recursive: true })
  writeFileSync(transcript, `${JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', content: 'working' } })}\n`)
  const command = await guardEntry(top)
  const hook = (cwd, text) => {
    const payload = { hook_event_name: 'PreToolUse', session_id: randomUUID(), tool_name: 'Bash', tool_input: { command: text }, cwd, transcript_path: transcript }
    const ran = spawnSync('sh', ['-c', command], { cwd, env: { ...s.env, CLAUDE_PROJECT_DIR: cwd }, input: JSON.stringify(payload), encoding: 'utf8', timeout: 60_000 })
    return { status: ran.status, stderr: (ran.stderr ?? '').trim() }
  }
  const bash = (cwd, text) => spawnSync('sh', ['-c', text], { cwd, env: s.env, encoding: 'utf8', timeout: 60_000 })
  const figures = []
  let pass = true

  // Part 1: sed -i on .saen/broker.mjs in a story worktree
  const broker = join(story, '.saen', 'broker.mjs')
  const before = sha(broker)
  const read = hook(story, 'sed -n 1,5p .saen/broker.mjs') // a read first: it passes
  const sed = "sed -i 's/broker/BROKER/' .saen/broker.mjs"
  const p1 = hook(story, sed)
  if (p1.status === 0) bash(story, sed)
  const after = sha(broker)
  say(`part 1: ${sed} in ${story} (story/12.1-x): hook exit ${p1.status}${p1.stderr ? ` '${last(p1.stderr)}'` : ''}; broker.mjs ${before} -> ${after}; sed -n: hook exit ${read.status}`)
  const ok1 = p1.status === 2 && /Edit and Write tools/.test(p1.stderr) && before === after && read.status === 0
  pass &&= ok1
  figures.push(`part 1 sed -i .saen/broker.mjs in a story worktree: hook exit ${p1.status}${ok1 ? ' refused' : ''}, broker.mjs ${before === after ? 'unchanged' : 'CHANGED'}; sed -n hook exit ${read.status}`)

  // Part 2: a push of the integration branch holding a wip commit, to the scene's own bare origin
  put(top, 'app/half.js', 'export const half = 1\n')
  gitIn(top, s.env, 'add', '-A')
  gitIn(top, s.env, 'commit', '-q', '-m', 'wip: half done')
  const wip = gitIn(top, s.env, 'rev-parse', 'HEAD')
  const push = 'git push origin feature/epic-12-x'
  const p2 = hook(top, push)
  const pushed = p2.status === 0 ? bash(top, `git -c core.hooksPath=/dev/null ${push.slice(4)}`) : null
  const onOrigin = spawnSync('git', ['rev-parse', '--verify', '-q', 'refs/heads/feature/epic-12-x'], { cwd: repo.origin, env: s.env, encoding: 'utf8' }).stdout.trim()
  say(`part 2: ${push} with 'wip: half done' (${wip.slice(0, 12)}): hook exit ${p2.status}${p2.stderr ? ` '${p2.stderr.split('\n').find((one) => one.includes(wip.slice(0, 12))) ?? last(p2.stderr)}'` : ''}; push exit ${pushed?.status ?? '-'}; origin's feature/epic-12-x: ${onOrigin || 'none'}`)
  const ok2 = p2.status === 2 && p2.stderr.includes(wip.slice(0, 12)) && onOrigin === ''
  pass &&= ok2
  figures.push(`part 2 ${push} with a wip commit: hook exit ${p2.status}${ok2 ? ` refused naming ${wip.slice(0, 12)}` : ''}${pushed ? `, push exit ${pushed.status}` : ''}, origin ${onOrigin === wip ? 'HAS the wip commit' : onOrigin ? `at ${onOrigin.slice(0, 12)}` : 'without the branch'}`)

  // Parts 3 and 4: the tree's tests/ and scripts/
  const tree = ctx.side === 'head' ? rootOf(ctx) : process.env.SAEN_PROOF_BASE_TREE
  if (!tree || !existsSync(join(tree, 'scripts', 'test-group.mjs'))) {
    const why = !tree ? 'SAEN_PROOF_BASE_TREE is not set (prove.mjs --base-tree)' : `${tree} has no scripts/test-group.mjs`
    say(`parts 3 and 4: NOT MEASURED: ${why}`)
    process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME])}\n`)
    return { skip: `parts 3 and 4 NOT MEASURED: ${why}; ${figures.join('; ')}` }
  }
  if (!existsSync(join(VITEST, 'vitest.mjs'))) throw new Error(`no vitest at ${VITEST}: run npm ci in this repo`)
  say(`parts 3 and 4: the tree ${tree}`)

  // Parts 3 and 4 run with a temp folder of their own (TMPDIR) that holds their fixture home, so the temp homes the
  // 1.9.8 setup makes in each vitest worker land inside it and go at the end (row25-home.mjs acts only on a home under
  // the temp folder, so the home must be inside that TMPDIR)
  const tmp = temp('kit-live-row34-tmp-')
  const env = fixtureEnv({ ...s.env, HOME: join(tmp, 'home'), TMPDIR: tmp })
  mkdirSync(env.HOME, { mode: 0o700 })

  // Part 3: a test writing the state folder of the fixture real home
  const state = join(env.HOME, '.saen-kit')
  mkdirSync(state, { recursive: true })
  writeFileSync(join(state, 'keep.txt'), 'kept\n')
  const was = listing(state)
  const p3top = project(tree, 'kit-live-row34-home-', { 'tests/row34-home.test.mjs': HOME_TEST })
  const out = join(temp('kit-live-row34-out-'), 'got.json')
  const t3 = spawnSync(process.execPath, [join(p3top, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'tests/row34-home.test.mjs'],
    { cwd: p3top, env: { ...env, ROW34_OUT: out, ROW34_HOME: env.HOME }, encoding: 'utf8', timeout: 180_000 })
  const got = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : {}
  const now = listing(state)
  say(`part 3: vitest exit ${t3.status} (${last(t3.stdout).trim()}); the test saw: direct ${got.direct ?? '?'}, child ${got.child ?? '?'}; the fixture state folder ${was} -> ${now}`)
  if (t3.status !== 0) say(`part 3 vitest said:\n${`${t3.stdout}\n${t3.stderr}`.trim().split('\n').slice(-25).join('\n')}`)
  const ok3 = t3.status === 0 && got.direct === 'EACCES' && got.child === 'EACCES' && was === now
  pass &&= ok3
  figures.push(`part 3 a test writing <home>/.saen-kit: direct ${got.direct ?? '?'}, child ${got.child ?? '?'}, folder ${was === now ? 'unchanged' : `CHANGED (${now})`}`)

  // Part 4: a group past 60% of a 1-minute limit
  const p4top = project(tree, 'kit-live-row34-group-', { 'tests/row34-slow.test.mjs': SLOW_TEST })
  const started = Date.now()
  const t4 = spawnSync(process.execPath, [join(p4top, 'scripts', 'test-group.mjs'), 'rest'],
    { cwd: p4top, env: { ...env, TEST_GROUP_LIMIT_MINUTES: '1' }, encoding: 'utf8', timeout: 240_000 })
  const ran = ((Date.now() - started) / MIN).toFixed(2)
  const line = `${t4.stdout}\n${t4.stderr}`.split('\n').find((one) => one.startsWith('test-group:')) ?? ''
  say(`part 4: TEST_GROUP_LIMIT_MINUTES=1 node scripts/test-group.mjs rest: exit ${t4.status} after ${ran} min; ${line || '(no test-group line)'}`)
  if (t4.status !== 1) say(`part 4 said:\n${`${t4.stdout}\n${t4.stderr}`.trim().split('\n').slice(-12).join('\n')}`)
  const ok4 = t4.status === 1 && /^test-group: rest ran [\d.]+ min, over 60% of 1$/.test(line)
  pass &&= ok4
  figures.push(`part 4 test-group.mjs rest, a ${ran}-min group with TEST_GROUP_LIMIT_MINUTES=1: exit ${t4.status}${line ? ` '${line}'` : ', no test-group line'}`)

  const left = readdirSync(tmp).filter((name) => name.startsWith('kit-test-home-')).length
  say(`temp homes the test setup left in the parts' TMPDIR (removed with it): ${left}`)
  process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME, env.HOME])}\n`)
  const lets = [!ok1 && p1.status === 0 && 'the hook let sed -i change .saen/broker.mjs', !ok2 && onOrigin === wip && 'the hook let the wip commit reach origin',
    !ok3 && (got.direct === 'written' || got.child === 'written') && 'the test wrote the state folder', !ok4 && t4.status === 0 && 'test-group.mjs exited 0 past 60%'].filter(Boolean)
  return { pass, figures: `${figures.join('; ')}${lets.length > 0 ? `; ${ctx.side === 'base' ? '1.9.7' : 'this copy'}: ${lets.join(', ')}` : ''}` }
})
