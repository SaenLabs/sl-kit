#!/usr/bin/env node
// drive.mjs: after "Ready to implement" the epic drives itself to the PR. The contract: docs/workflow/drive.md.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. A script is the loop and the
// keeper: it computes the order from the records with no model (next), runs script steps itself and starts one fresh
// headless Claude session per agent step, in the step's worktree. It never merges to the default branch or publishes.
//
//   node .saen/drive.mjs start --epic <folder> [--max-usd <n>] [--max-hours <n>] [--no-push] [--foreground]
//   node .saen/drive.mjs keep --epic <folder>       the keeper loop (what the user unit runs; needs start's state)
//   node .saen/drive.mjs next --epic <folder>       `next: <step>` for each step that can start now, `next: done`, or why none
//   node .saen/drive.mjs status | stop --epic <folder>
// Exit codes: 0 done; 1 refused or stopped; 2 usage; 3 settings in error, or a system other than Linux and macOS.
// State: <state folder>/drive/<repo id>/<folder>/ (state.json, log.jsonl, keeper.lock, steps/, and the watchman's
// `watch`). The order, the permissions and the prompts are pure, in drive-steps.mjs. Importing runs nothing; the
// exports are for tests.
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { cpus, loadavg, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { repoOf } from './broker-log.mjs'
import { matchesPath, readCommitSettings, readWorkTreeSettings } from './opt-in.mjs'
import { appendLine, identity, openState, safeText, SYSTEM as LEDGER } from './run-ledger.mjs'
import { epicTree, readMode } from './session-roles.mjs'
import { DRIVEN, drivenHere, main as roles, SYSTEM as SESSIONS } from './sessions.mjs'
import { quoted } from './watchman-install.mjs'
import { AGENTS, allowOf, broadRules, CAPS, capOf, ceilingsOf, childEnv, commitBooks, fixStoryText, idleMinutes, isLight, judgeInput, kindOf, lockAllowed, MIN, modelOf, next, parseAction, planPathOf, portOf,
  promptOf, pushProblem, redOf, restOf, resultOf, resumeOf, retroLines, ruledBy, runnersOf, dirtyWhy, scriptEnvOf, sessionArgs, startRefusal, statusLines, STORY, storyFrom, storyOf, unitText, UUID } from './drive-steps.mjs'
export { CAPS, DENY, next } from './drive-steps.mjs'
const EPIC = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const fail = (line, code = 1) => Object.assign(new Error(line), { code })
const lines = (path) => attempt(() => readFileSync(path, 'utf8').split('\n').map((l) => attempt(() => JSON.parse(l))).filter(Boolean), [])
export const SYSTEM = Object.freeze({
  platform: process.platform, env: () => process.env, now: () => Date.now(), cwd: () => process.cwd(), home: () => LEDGER.home(),
  out: (line) => process.stdout.write(`${line}\n`), err: (line) => process.stderr.write(`${line}\n`),
  run: (file, args, cwd, env = process.env, timeout = 120_000) => { // no shell
    const r = spawnSync(file, args, { cwd, env, encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: r.error ? null : r.status, text: `${r.stdout ?? ''}${r.stderr ?? ''}` }
  },
  launch: ({ file, args, cwd, env, input, out }) => { // its own process group, output appended to `out`
    const fd = openSync(out, 'a', 0o600)
    const child = spawn(file, args, { cwd, env, detached: true, stdio: [input === undefined ? 'ignore' : 'pipe', fd, fd] })
    closeSync(fd)
    if (input !== undefined) child.stdin.end(input)
    return { pid: child.pid, done: new Promise((done) => { child.on('error', () => done(127)); child.on('close', (code) => done(code ?? 1)) }) }
  },
  alive: (pid) => attempt(() => (process.kill(pid, 0), true), false), stop: (pid) => attempt(() => process.kill(-pid, 'SIGTERM')),
  /** A process's identity (run-ledger.mjs): a saved pid is never signalled after it was reused. */
  ident: (pid) => attempt(() => { const i = identity(pid); return i?.is === 'running' ? `${i.bootId}/${i.start}` : null }),
  cmdline: (pid) => attempt(() => readFileSync(`/proc/${pid}/cmdline`, 'utf8'), ''),
  which: (name) => (process.env.PATH ?? '').split(':').map((d) => join(d, name)).find((p) => isAbsolute(p) && existsSync(p)) ?? null,
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  later: (ms) => new Promise((done) => setTimeout(done, ms, 'late').unref()), // a deadline that never keeps the process alive
})

// -- the state
function contextOf(epic, system) {
  if (!EPIC.test(epic ?? '')) throw fail('--epic must be an epic folder name', 2)
  const { repo, worktree } = repoOf(system.cwd())
  if (!repo) throw fail('not inside a git repo')
  const settings = readWorkTreeSettings(worktree)
  if (!settings.ok) throw fail(`settings in error: ${settings.errors[0]}`, 3)
  const state = openState({ ...LEDGER, stateDir: () => system.env().SAEN_STATE_DIR })
  const dir = join(state.path, 'drive', repo, epic)
  const raw = attempt(() => JSON.parse(readFileSync(join(worktree, '.saen', 'process.json'), 'utf8')), {}) ?? {}
  // opt-in.mjs reads only the commands it checks: worktreeSetup, verifyChanged and verifyCommit come from the file (L4, M1)
  settings.settings.commands = { ...Object.fromEntries(Object.entries(raw.commands ?? {}).filter(([, v]) => typeof v === 'string')), ...settings.settings.commands }
  return { epic, repo, top: worktree, settings: settings.settings, raw, system, state, dir, tree: epicTree(worktree, epic), file: (name) => join(dir, name) }
}
const load = (ctx) => attempt(() => JSON.parse(readFileSync(ctx.file('state.json'), 'utf8')))
const save = (ctx, state) => [mkdirSync(join(ctx.dir, 'steps'), { recursive: true, mode: 0o700 }),
  writeFileSync(ctx.file('.state.tmp'), `${JSON.stringify(state, null, 1)}\n`, { mode: 0o600 }), renameSync(ctx.file('.state.tmp'), ctx.file('state.json'))]
const log = (ctx, event) => attempt(() => appendLine(ctx.state, `drive/${ctx.repo}/${ctx.epic}/log.jsonl`, { time: new Date(ctx.system.now()).toISOString(), ...event }))
const outFile = (ctx, id, ext = 'out') => ctx.file(`steps/${id.replace(/[^A-Za-z0-9._-]/g, '_')}.${ext}`)
/** The epic's stories (drive-steps.mjs storyFrom), not the driver's fixes: a Fixes line, or an id in `fixes`. */
const storiesOf = (tree, epic, fixes = []) => attempt(() => readdirSync(join(tree, 'docs', 'epics', epic, 'stories')), [])
  .map((name) => storyFrom(name, attempt(() => readFileSync(join(tree, 'docs', 'epics', epic, 'stories', name), 'utf8'), ''), epic))
  .filter((s) => s && !fixes.includes(s.id)).sort((a, b) => a.batch - b.batch || a.id.localeCompare(b.id, 'en', { numeric: true }))
/** Signals a step's process group only when the pid is still the process the keeper started (M8). */
const stopStep = (ctx, step) => step?.pid && (!step.ident || ctx.system.ident(step.pid) === step.ident) && ctx.system.stop(step.pid)

// -- the steps
const git = (ctx, args, cwd = ctx.top) => ctx.system.run('git', args, cwd)
const node = (script, ...args) => [process.execPath, [join('.saen', script), ...args]]
const kit = (ctx, cwd, ...args) => ctx.system.run(...node(...args), cwd)
const allowed = (ctx, paths) => lockAllowed(paths, lines(join(ctx.state.path, 'guard-judge-writes.jsonl')), ctx.epic) // 115.1's record
const ceilings = (ctx) => ceilingsOf((...args) => git(ctx, args), (commit) => readCommitSettings(commit, ctx.top))
const books = (ctx) => commitBooks((...args) => git(ctx, args, ctx.tree), ctx.epic)
const register = (ctx, session, driver) => appendLine(ctx.state, DRIVEN, { session, driver, epic: ctx.epic, time: new Date(ctx.system.now()).toISOString() })
const scriptEnv = (ctx, tokens = false, ready = false) => scriptEnvOf(ctx.system.env(), ctx.state.path, tokens, ready)
const portFor = (ctx, state, story) => portOf(createHash('sha256').update(`${ctx.repo}/${ctx.epic}/${story}`).digest('hex'), (state.ports = Array.isArray(state.ports) ? state.ports : []))
function treeOf(ctx, state, name, branch, story) {
  const path = join(state.root, name)
  if (existsSync(path)) { // reused only when it is that branch's worktree, with nothing uncommitted (L1)
    const [on, dirty] = [git(ctx, ['rev-parse', '--abbrev-ref', 'HEAD'], path).text.trim(), git(ctx, ['status', '--porcelain'], path)]
    if (on !== branch || dirty.code !== 0 || dirty.text.trim() !== '') throw fail(dirtyWhy(path, branch, on, dirty))
    return path
  }
  const has = git(ctx, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]).code === 0
  if (git(ctx, has ? ['worktree', 'add', path, branch] : ['worktree', 'add', '-b', branch, path, state.branch]).code !== 0) throw fail(`git worktree add ${branch} failed`)
  const setup = ctx.settings.commands?.worktreeSetup
  const ran = setup && ctx.system.run('/bin/bash', ['-c', setup.replaceAll('{story}', story).replaceAll('{port}', String(portFor(ctx, state, story)))], path, scriptEnv(ctx), 30 * MIN)
  if (ran && ran.code !== 0) { // the next try makes the worktree again (L4)
    git(ctx, ['worktree', 'remove', '--force', path])
    throw fail(`commands.worktreeSetup failed in ${path} (exit ${ran.code})`)
  }
  return path
}
/** mergefix: the fix's story file, committed on the integration branch right before its merge (H1), once. */
function commitFix(ctx, fix, rest) {
  const text = fixStoryText({ fixId: fix.fixId, batch: fix.batch, commit: fix.commit, what: rest === 'final' ? 'the final gate' : `the red batch check on ${fix.commit}` })
  const path = join(ctx.tree, fix.storyFile)
  const clean = git(ctx, ['status', '--porcelain', '--', fix.storyFile], ctx.tree)
  if (attempt(() => readFileSync(path, 'utf8')) === text && clean.code === 0 && clean.text.trim() === '') return
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  for (const args of [['add', '--', fix.storyFile], ['commit', '-q', '-m', `docs(${ctx.epic}): story ${fix.fixId}, a fix of the epic driver`, '--', fix.storyFile]]) {
    if (git(ctx, args, ctx.tree).code !== 0) throw fail(`git ${args[0]} of ${fix.storyFile} failed`)
  }
}
function prepare(ctx, state, id) {
  const [kind, rest, nn, step] = [kindOf(id), restOf(id), ctx.epic.split('-')[0], state.steps[id]]
  const s = state.stories.find((x) => x.id === storyOf(id))
  if (['build', 'review', 'fix', 'ready'].includes(kind)) step.cwd = treeOf(ctx, state, s.id, `story/${s.id}-${s.slug}`, s.id)
  else if (kind === 'fixer' || kind === 'finalfix') { // H1: a fixer's branch is fix/<name>; the final fix is a story branch
    const [check, final] = [state.steps[kind === 'fixer' ? `check:${storyOf(id)}` : state.steps['full:1']?.state === 'red' ? 'full:1' : 'units:1'], kind === 'finalfix']
    step.fixId ??= `${nn}.${Math.max(0, ...state.stories.map((x) => Number(x.id.split('.')[1]) || 0)) + (state.fixes = (state.fixes ?? 0) + 1)}`
    const name = `${nn}-${final ? 'final' : rest.replace(/\./g, '-')}`
    Object.assign(step, { plan: check?.planPath ?? null, why: check ? outFile(ctx, check.id) : null, commit: final ? null : (check?.at ?? check?.commit ?? '').slice(0, 12) || null,
      branch: final ? `story/${step.fixId}-final` : `fix/${name}`, storyFile: `docs/epics/${ctx.epic}/stories/STORY-${step.fixId}-${final ? 'final' : 'fix'}.md`,
      batch: final ? Math.max(1, ...state.stories.map((x) => x.batch)) : Number(rest.split('.')[0]) })
    step.cwd = treeOf(ctx, state, name, step.branch, step.fixId)
  } else if (kind === 'mergefix') commitFix(ctx, state.steps[rest === 'final' ? 'finalfix' : `fixer:${rest}`], rest), (step.cwd = ctx.tree)
  else step.cwd = ctx.tree
  if (['check', 'units', 'full'].includes(kind)) step.at = git(ctx, ['rev-parse', 'HEAD'], ctx.tree).text.trim() // the commit a red check names
  if (['review', 'security', 'final'].includes(kind)) { // the keeper writes the diff a review reads: reviews have no git
    const range = kind === 'review' ? `${state.branch}...HEAD` : `${state.base}..HEAD`
    writeFileSync(outFile(ctx, id, 'diff'), git(ctx, ['-c', 'core.pager=cat', 'diff', '--no-ext-diff', '--no-textconv', range], step.cwd).text, { mode: 0o600 })
  }
  return s
}
/** The commands of a script step, run one after another ([file, args, cwd]: the step's folder when no cwd); the repo's
 * own texts, never a session's. */
function commandsOf(ctx, state, id, s) {
  const [kind, rest, e, c] = [kindOf(id), restOf(id), ctx.epic, ctx.settings.commands ?? {}]
  const [fix, reply] = [state.steps[rest === 'final' ? 'finalfix' : `fixer:${rest}`], [`build:${rest}`, ...Object.keys(state.steps).filter((k) => k.startsWith(`fix:${rest}.`))].at(-1)]
  const record = (story, text) => node('broker.mjs', 'run', '--record', 'own-tests', '--story', story, '--class', 'builder', '--what', `${story}-units`, '--', '/bin/bash', '-c', text)
  const runner = runnersOf(c)[0]
  const local = ctx.settings.optIn?.localGate && !isLight(state.branch, ctx.settings.localGate?.lightBranches) // L9: the push gate wants the pass record
  if (kind === 'failbefore' && !runner) throw fail('no test runner in the repo\'s commands for the fail-before run')
  return { ready: [...(c.unitAll ? [record(rest, c.unitAll)] : []), node('story-ready.mjs', '--story', s?.file, '--base', state.branch)],
    merge: [node('merge-story.mjs', '--epic', e, '--story', rest, '--reply', outFile(ctx, reply, 'reply'))],
    mergefix: [...(c.unitAll ? [[...record(fix?.fixId, c.unitAll), fix?.cwd]] : []), // H1: the units record of the fix tip, in its worktree
      node('merge-story.mjs', '--epic', e, '--story', fix?.fixId, ...(rest === 'final' ? [] : ['--branch', fix?.branch]), '--reply', outFile(ctx, fix?.id ?? '-', 'reply'))],
    check: [node('batch-check.mjs', '--epic', e)], full: [node('full-check.mjs', 'start', '--epic', e), node('full-check.mjs', 'wait')],
    units: [node('batch-check.mjs', '--epic', e, ...(rest === '2' && state.steps['units:1']?.state === 'red' ? [] : ['--parts', 'units,units-shared']))], // M5
    failbefore: [node('fail-before.mjs', 'run', '--epic', e, '--', ...String(runner).split(' '), '{file}')],
    tier: [node('review-tier.mjs', '--base', state.base, '--paths', outFile(ctx, 'tier', 'paths'))],
    gate: [node('check-gate.mjs', 'pr', '--epic', e), node('release-report.mjs', 'check', '--epic', e), node('judge-check.mjs', 'changed', '--base', state.base)], // H6, M3
    push: [...(local ? [node('local-gate.mjs', 'verify')] : []), ['git', ['push', '-u', 'origin', state.branch]], ...(local ? [node('local-gate.mjs', 'post-status')] : [])],
    pr: [['gh', ['pr', 'create', '--head', state.branch, '--title', `Epic ${e}`, '--body-file', join('docs', 'epics', e, '_evidence', 'pr-body.md')]]] }[kind]
}
/** Why the push may not go: the default branch (L2), judge files in the epic (M3), or a commit after the last green
 * full run outside the epic's folder and docs/releases/ (M1, L3). A line that starts `report ready` is the end. */
function pushRefusal(ctx, state) {
  const head = state.steps['full:2']?.head ?? state.steps['full:1']?.head
  const origin = git(ctx, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD']).text.trim().replace(/^origin\//, '')
  if (/^(main|master)$/.test(state.branch) || state.branch === origin) return 'the driver never pushes the default branch'
  if (!head) return 'no green full run records its commit'
  const names = (from) => { const r = git(ctx, ['diff', '--name-only', '--no-renames', from, 'HEAD'], ctx.tree); return r.code === 0 ? r.text.split('\n').filter(Boolean) : null }
  const [epicPaths, laterPaths] = [names(state.base), names(head)]
  if (!epicPaths || !laterPaths) return `git cannot list the files changed since ${head.slice(0, 12)}`
  const found = pushProblem({ epicPaths, laterPaths, epic: ctx.epic, judged: (p) => (ctx.settings.judgeFiles ?? []).some((g) => matchesPath(g, p)), allowed: (p) => allowed(ctx, [p]) })
  return found && (found.end ?? `commits after the full run on ${head.slice(0, 12)} change ${found.path}`)
}
function begin(ctx, state, id, running) {
  const kind = kindOf(id)
  const step = (state.steps[id] = { ...state.steps[id], id, state: 'run', started: ctx.system.now(), killed: false })
  const [s, out, proc] = [prepare(ctx, state, id), outFile(ctx, id), {}]
  attempt(() => unlinkSync(out))
  if (id === 'retro') copyLog(ctx, state)
  const refused = kind === 'push' && pushRefusal(ctx, state)
  if (refused) throw Object.assign(fail(refused), { end: true })
  if (AGENTS[kind]) {
    Object.assign(step, { session: randomUUID(), model: modelOf(kind, s?.model ?? 'sonnet') })
    const reads = [join(ctx.dir, 'steps'), ...(step.plan ? [dirname(step.plan)] : [])]
    const allow = allowOf(kind, { story: kind === 'build' || kind === 'fix' ? storyOf(id) : step.fixId ?? null, runners: runnersOf(ctx.settings.commands), reads })
    register(ctx, step.session, state.driver)
    step.charged = AGENTS[kind][3] // charged before it starts (M4); the real cost replaces it at the end
    state.usd = (state.usd ?? 0) + step.charged
    const env = childEnv(ctx.system.env(), { session: step.session, driver: state.driver, epic: ctx.epic, stateDir: ctx.state.path })
    const handoff = { epic: ctx.epic, branch: state.branch, base: state.base, stories: state.stories, runners: runnersOf(ctx.settings.commands), out: (i, e) => outFile(ctx, i, e) }
    const args = sessionArgs(kind, step.model, step.session, allow, { github: ['build', 'fix'].includes(kind) && Boolean(s?.github) })
    const child = ctx.system.launch({ file: state.claude, args, cwd: step.cwd, env, input: promptOf(handoff, id, step), out })
    Object.assign(proc, { done: child.done, pid: (step.pid = child.pid) })
    step.ident = ctx.system.ident(child.pid)
  } else {
    proc.done = (async () => {
      for (const [file, args, cwd = step.cwd] of commandsOf(ctx, state, id, s)) {
        const child = ctx.system.launch({ file, args, cwd, env: scriptEnv(ctx, ['push', 'pr'].includes(kind), kind === 'ready' && ctx.epic), out })
        Object.assign(step, { pid: child.pid, ident: ctx.system.ident(child.pid) })
        const code = await child.done
        if (code !== 0) return code
      }
      return 0
    })()
  }
  running.set(id, proc)
  log(ctx, { type: 'step-start', step: id, model: step.model ?? 'script' })
  proc.done.then((code) => { running.delete(id); finish(ctx, state, id, code); save(ctx, state) })
}
function repair(state, story, why) {
  const n = Object.keys(state.steps).filter((x) => x.startsWith(`fix:${story}.`)).length + 1
  return n <= CAPS.tries + 1 && Boolean((state.steps[`fix:${story}.${n}`] = { state: 'want', why }))
}
function finish(ctx, state, id, code) {
  const [kind, rest, step, now] = [kindOf(id), restOf(id), state.steps[id], ctx.system.now()]
  if (step?.state !== 'run') return
  const text = attempt(() => readFileSync(outFile(ctx, id), 'utf8'), '')
  Object.assign(step, { ended: now, minutes: Math.round((now - step.started) / 6000) / 10, code })
  if (AGENTS[kind]) {
    const [r, review] = [resultOf(text), ['review', 'security', 'final'].includes(kind)]
    writeFileSync(outFile(ctx, id, 'reply'), r.said, { mode: 0o600 })
    Object.assign(step, { usd: r.usd ?? step.charged ?? 0, tokens: r.tokens }) // no result line: the whole budget stays charged
    state.usd = (state.usd ?? 0) + step.usd - (step.charged ?? 0)
    step.charged = 0
    if (r.limit && !step.killed) { // no try counted, at most CAPS.limitWaits times (L4)
      state.pausedUntil = r.reset > now ? r.reset : now + 30 * MIN
      if ((state.limitWaits = (state.limitWaits ?? 0) + 1) > CAPS.limitWaits) state.end ??= `stopped: the usage limit came back ${CAPS.limitWaits} times`
      step.state = 'want' // kept as it was asked for, never dropped (H5)
      return log(ctx, { type: 'wait', step: id, why: 'usage limit', until: new Date(state.pausedUntil).toISOString() })
    }
    if (review && r.findings !== null) step.findings = r.findings // the last line, or not done (M2)
    step.state = code === 0 && !step.killed && (review ? r.findings !== null : r.done) ? 'ok' : 'fail'
    if (kind === 'review' && step.state === 'ok' && step.findings > 0 && !repair(state, rest, outFile(ctx, id, 'reply'))) step.state = 'fail'
  } else if (['merge', 'mergefix'].includes(kind) && code === 3 && /^merge-story: \S+: done; not checked: /m.test(text)) step.state = 'ok' // merged
  else if ((kind === 'ready' || kind === 'merge') && code !== 0 && !step.killed) {
    copyFileSync(outFile(ctx, id), outFile(ctx, `${id}.${now}`))
    if (repair(state, rest, outFile(ctx, `${id}.${now}`))) { // H2: after the fix, READY again: its records on the new tip
      for (const k of [id, `ready:${rest}`]) delete state.steps[k]
      return log(ctx, { type: 'step-end', step: id, code, then: 'fix' })
    }
    step.state = 'fail'
  } else if (!step.killed && ['check', 'units', 'full'].includes(kind) && redOf(code, text)) { // a stopped one is a fail (H7); a refusal too (L1)
    const path = planPathOf(text, tmpdir()) // the last, in the temp folder (L5)
    const plan = path && attempt(() => lstatSync(path).isFile()) ? attempt(() => JSON.parse(readFileSync(path, 'utf8'))) : null
    const ids = plan?.epic === ctx.epic ? (plan.stories ?? []).map((x) => x?.id).filter((x) => /^fix-\d{1,3}$/.test(x)) : []
    Object.assign(step, { state: 'red', planPath: ids.length ? path : null, plan: ids.length ? ids : ['fix-1'] })
  } else {
    step.state = (code === 0 || (kind === 'gate' && allowed(ctx, text))) && !step.killed ? 'ok' : 'fail' // 115.3
    if (kind === 'full' && step.state === 'ok') step.head = git(ctx, ['rev-parse', 'HEAD'], ctx.tree).text.trim() // the commit the push is tied to (M1)
    const judged = kind === 'gate' && /^judge-check: \d+ judge files? changed since/m.test(text) // M3
    if (['gate', 'pr'].includes(kind) && step.state === 'fail' && !step.killed) {
      state.end = judged ? `report ready: judge files changed; the owner pushes (${outFile(ctx, id)})` : `report ready: ${kind === 'gate' ? 'the PR gates' : 'gh pr create'} refused; nothing opened (${outFile(ctx, id)})`
    }
  }
  if (step.state === 'fail') step.tries = (step.tries ?? 0) + 1
  log(ctx, { type: 'step-end', step: id, state: step.state, code, minutes: step.minutes, model: step.model ?? 'script', tokens: step.tokens ?? null, usd: step.usd ?? null })
}

// -- the keeper
const leasesOf = (ctx, ext) => attempt(() => readdirSync(join(ctx.state.path, 'leases')), []).filter((n) => n.endsWith(ext))
  .map((n) => attempt(() => JSON.parse(readFileSync(join(ctx.state.path, 'leases', n), 'utf8')))).filter((l) => UUID.test(l?.id ?? ''))
const within = (path, dirs) => dirs.some((d) => d && (path === d || String(path).startsWith(`${d}/`))) // never a sibling with the same prefix (L5)
const release = (ctx, cwds) => leasesOf(ctx, '.json').filter((l) => within(l.worktree, cwds)).forEach((l) => kit(ctx, ctx.top, 'broker.mjs', 'release', l.id))
function factsOf(ctx, state, running) {
  state.stories = storiesOf(ctx.tree, ctx.epic, Object.values(state.steps).map((s) => s.fixId))
  const g = (...args) => { const r = git(ctx, args, ctx.tree); return r.code === 0 ? r.text : null }
  const ref = state.branch === 'HEAD' ? 'HEAD' : `refs/heads/${state.branch}`
  const agents = [...running.keys()].filter((id) => AGENTS[kindOf(id)]).length
  const may = agents < state.cap && kit(ctx, ctx.top, 'workers.mjs', 'may-start', '--running', String(agents)).code === 0
  return { stories: state.stories, merged: state.stories.filter((s) => ctx.findMerge(g, ref, s.id) !== null).map((s) => s.id), // merge-check.mjs's (L4)
    steps: state.steps, slots: may ? 1 : 0, noPush: state.noPush, first: state.first, screens: state.stories.some((s) => s.screens) }
}
function halt(ctx, state, why) {
  const runs = Object.entries(state.steps).filter(([, s]) => s.state === 'run')
  for (const [id, s] of runs) Object.assign(s, { killed: true }), stopStep(ctx, s), kindOf(id) === 'full' && kit(ctx, ctx.tree, 'full-check.mjs', 'stop')
  release(ctx, runs.map(([, s]) => s.cwd))
  state.end ??= why
  state.capStop = Boolean(capOf(state.end)) // M2: no resume before its answer
  log(ctx, { type: 'end', why: state.end })
  if (/^(stopped|report)/.test(state.end) && !/by drive\.mjs stop/.test(state.end)) {
    state.escalation = /escalation (E\d+)/.exec(kit(ctx, ctx.tree, 'escalate.mjs', 'add', '--epic', ctx.epic, '--session', state.driver, '--stage', 'drive', '--question',
      `The driver ended: ${safeText(state.end).slice(0, 300)}. Steps and costs: node .saen/drive.mjs status --epic ${ctx.epic}`, '--option',
      `Resume: node .saen/drive.mjs start --epic ${ctx.epic}`, '--option', 'Take over by hand', '--recommended', '1', '--blocks', 'none').text)?.[1] ?? null
    books(ctx)
  }
  save(ctx, state)
  attempt(() => unlinkSync(ctx.file('keeper.lock')))
  if (readMode(ctx.top).mode === 'pair') roles(['release', 'worker'], { ...SESSIONS, cwd: () => ctx.tree, session: () => state.driver, out: () => {}, err: () => {} })
}
async function judge(ctx, state, f, live) {
  const [session, run] = [randomUUID(), (...args) => kit(ctx, ctx.top, ...args)]
  state.judgedAt = ctx.system.now()
  register(ctx, session, state.driver)
  const out = outFile(ctx, `judge-${session.slice(0, 8)}`)
  const env = childEnv(ctx.system.env(), { session, driver: state.driver, epic: ctx.epic, stateDir: ctx.state.path })
  state.usd = (state.usd ?? 0) + AGENTS.judge[3] // its budget, charged whole (M4)
  const child = ctx.system.launch({ file: state.claude, args: sessionArgs('judge', 'opus', session), cwd: ctx.tree, env, input: judgeInput(f, live), out })
  const ended = await Promise.race([child.done, ctx.system.later(CAPS.judgeMin * MIN)]) // never hangs (M5)
  if (ended === 'late') return ctx.system.stop(child.pid), log(ctx, { type: 'judgement', action: `none (no answer in ${CAPS.judgeMin} min)` })
  const act = parseAction(lines(out).find((v) => v.type === 'result')?.result, f, live)
  log(ctx, { type: 'judgement', action: act ? `${act.verb}${act.arg ? ` ${act.arg}` : ''}` : 'none (not on the list)' })
  ;({ 'more-room': () => (state.cap = Math.min(8, state.cap + 1)), fewer: () => (state.cap = Math.max(1, state.cap - 1)), 'another-db': () => run('watchman.mjs', 'pass', '--quick'),
    cancel: () => run('broker.mjs', 'cancel', act.arg), reorder: () => (state.first = act.arg), fixer: () => (state.steps[`fixer:${act.arg}`] = { state: 'want' }),
    'stop-ask': () => (state.end = 'stopped: the judgement asks the owner') })[act?.verb]?.()
}
async function tick(ctx, state, running) {
  const now = ctx.system.now()
  for (const id of running.keys()) { // a session with no output for CAPS.stallMin minutes: stop, release, retry once
    const [step, size] = [state.steps[id], attempt(() => lstatSync(outFile(ctx, id)).size) ?? 0]
    if (size !== step.size) Object.assign(step, { size, seen: now })
    step.quietMin = (now - (step.seen ?? step.started)) / MIN
    if (!AGENTS[kindOf(id)] || step.killed || step.quietMin < CAPS.stallMin) continue // a script step (a quiet full run) only meets the hour cap (H7)
    step.killed = true
    stopStep(ctx, step), release(ctx, [step.cwd])
    log(ctx, { type: 'stall', step: id, minutes: Math.round(step.quietMin) })
  }
  if (state.usd >= state.maxUsd) state.end ??= `stopped: the budget of $${state.maxUsd} is spent; resume with a higher --max-usd`
  if (now - state.startedAt > state.maxHours * 60 * MIN) state.end ??= `stopped: the limit of ${state.maxHours} h is reached`
  const watch = attempt(() => readFileSync(ctx.file('watch'), 'utf8'), '').slice(state.watchAt ?? 0) // the watchman's lines: hints only
  state.watchAt = (state.watchAt ?? 0) + watch.length
  for (const m of watch.matchAll(/^watch: [a-z0-9-]{1,64} (\S+) ([a-z-]{1,20}) ([\w.,-]{1,400})$/gm)) {
    const story = m[3].split(',').find((x) => STORY.test(x))
    if (m[1] === ctx.epic && story) { state.first = story; log(ctx, { type: 'watch', step: m[2], story }) }
  }
  if (state.end || now < (state.pausedUntil ?? 0)) return !state.end
  const f = factsOf(ctx, state, running)
  const [n, ready] = [next(f), next({ ...f, slots: 99 }).start.length]
  if (n.stop || n.done) {
    state.end = n.stop ? `stopped: ${n.stop}` : n.walk ? 'PR ready: walk pending (the epic has screens; nothing pushed)' : state.noPush ? 'PR ready (not pushed: --no-push)' : 'PR open'
    return false
  }
  for (const id of n.start) {
    const cap = AGENTS[kindOf(id)]?.[3] ?? 0
    if (state.usd + cap > state.maxUsd) { log(ctx, { type: 'wait', step: id, why: 'budget' }); continue } // none that would pass the cap (M4)
    try { begin(ctx, state, id, running) } catch (error) {
      if (error.end) state.end = /^report ready/.test(error.message) ? error.message : `stopped: ${error.message}`
      log(ctx, { type: 'step-end', step: id, state: Object.assign(state.steps[id], { state: 'fail', tries: (state.steps[id].tries ?? 0) + 1 }).state, why: safeText(error.message) })
    }
  }
  if (running.size === 0 && n.start.length > 0 && n.start.every((id) => state.usd + (AGENTS[kindOf(id)]?.[3] ?? 0) > state.maxUsd)) {
    state.end ??= `stopped: the budget of $${state.maxUsd} leaves no room for the next session; resume with a higher --max-usd`
  }
  const idle = Math.max(0, Math.floor(cpus().length - loadavg()[0]))
  log(ctx, { type: 'tick', ready, idle, started: n.start.length, running: running.size })
  const mine = [ctx.tree, ...Object.values(state.steps).map((s) => s.cwd)] // only this driver's worktrees' waits (M6)
  const waits = leasesOf(ctx, '.wait').filter((l) => within(l.worktree, mine)).map((l) => `${l.id} ${Math.round((now - (Date.parse(l.arrival) || now)) / MIN)}`)
  const stalled = n.start.length === 0 && (running.size === 0 || Object.values(state.steps).some((s) => s.state === 'run' && s.quietMin >= CAPS.waitMin))
  if (stalled && now - (state.judgedAt ?? 0) > 3 * CAPS.waitMin * MIN) await judge(ctx, state, f, { waits, idle, cap: state.cap })
  save(ctx, state)
  return !state.end
}
/** One keeper an epic (M7): keeper.lock made with O_EXCL holds `<pid> <identity>`; a lock whose process is gone or is no
 * keeper is taken over; a live keeper's refuses. */
function lock(ctx) {
  const path = ctx.file('keeper.lock')
  mkdirSync(ctx.dir, { recursive: true, mode: 0o700 })
  for (let n = 0; n < 2; n++) {
    try { return writeFileSync(path, `${process.pid} ${ctx.system.ident(process.pid)}\n`, { flag: 'wx', mode: 0o600 }) } catch (error) { if (error.code !== 'EEXIST') throw error }
    const [pid, ident] = attempt(() => readFileSync(path, 'utf8').trim().split(' '), [])
    if (Number(pid) !== process.pid && ctx.system.alive(Number(pid)) && ctx.system.ident(Number(pid)) === ident && /drive\.mjs/.test(ctx.system.cmdline(Number(pid)))) {
      throw fail(`a keeper of ${ctx.epic} runs already (pid ${pid})`)
    }
    unlinkSync(path)
  }
  throw fail('keeper.lock cannot be taken')
}
async function keep(ctx) {
  const state = load(ctx)
  if (!state?.approved) throw fail('no driver state: run node .saen/drive.mjs start first')
  if (state.end) return ctx.system.out(`drive: ended: ${state.end}`), 0 // a unit rerun
  lock(ctx), books(ctx)
  const ceiling = ceilings(ctx).drive ?? { maxUsd: 0, maxHours: 0 } // M2: the owner's
  Object.assign(state, { maxUsd: Math.min(state.maxUsd, ceiling.maxUsd), maxHours: Math.min(state.maxHours, ceiling.maxHours) })
  for (const step of Object.values(state.steps)) if (step.state === 'run') Object.assign(step, { state: 'want' }), stopStep(ctx, step) // H5
  save(ctx, Object.assign(state, { keeper: { pid: process.pid, since: ctx.system.now() } }))
  const running = new Map()
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { halt(ctx, state, 'stopped: by drive.mjs stop'); process.exit(0) })
  while (await tick(ctx, state, running)) await ctx.system.sleep(CAPS.tickS * 1000)
  halt(ctx, state, state.end)
  ctx.system.out(`drive: ${state.end}`)
  return /^PR/.test(state.end) ? 0 : 1
}

// -- the commands
const MARK = '# saen-drive: written by the process kit (node .saen/drive.mjs stop removes it)'
const unitOf = (ctx) => `saen-drive-${`${ctx.repo}-${ctx.epic}`.replace(/[^A-Za-z0-9_.-]/g, '-')}.service`
const unitPath = (ctx) => join(ctx.system.home(), '.config', 'systemd', 'user', unitOf(ctx))
const systemctl = (ctx, ...args) => ctx.system.run('systemctl', ['--user', ...args], ctx.top).code === 0
function copyLog(ctx, state) { // at the retro: the log and the token lines into the epic's _evidence
  const ev = join(ctx.tree, 'docs', 'epics', ctx.epic, '_evidence')
  mkdirSync(ev, { recursive: true })
  attempt(() => copyFileSync(ctx.file('log.jsonl'), join(ev, 'drive-log.jsonl')))
  const all = retroLines(state, (n) => lines(join(ctx.state.path, n)), lines(ctx.file('log.jsonl')))
  appendFileSync(join(ev, 'agent-runs.jsonl'), all.map((l) => `${JSON.stringify(l)}\n`).join(''))
}
async function start(ctx, o) {
  const { system } = ctx
  if (drivenHere(null, system.env())) throw fail('a driver session never starts a driver')
  const old = load(ctx)
  if (old && !old.end && old.keeper && system.alive(old.keeper.pid)) throw fail(`a driver runs for ${ctx.epic} already (pid ${old.keeper.pid})`)
  const ok = kit(ctx, ctx.top, 'approvals.mjs', 'check', ctx.epic)
  if (ok.code !== 0) throw fail(`epic ${ctx.epic} is not approved (approvals.mjs check exit ${ok.code}); the driver starts after "Ready to implement"`)
  const [ceiling, runners] = [ceilings(ctx), runnersOf(ctx.settings.commands)] // M2: the owner's ceilings, from the default refs only
  const ruled = ruledBy(attempt(() => readFileSync(join(ctx.tree, 'docs', 'epics', ctx.epic, 'ESCALATIONS.md'), 'utf8'), ''), old?.escalation)
  const refused = startRefusal({ o, ceiling, old, runners, file: ctx.file('state.json'), guard: existsSync(join(ctx.top, '.saen', 'command-guard.mjs')), answered: ruled,
    hooks: ceiling.error ? null : kit(ctx, ctx.top, 'hooks.mjs', 'check') })
  if (refused) throw fail(safeText(refused[0]), refused[1])
  system.out(`drive: test runners: ${runners.join(' | ')}`)
  const settingsFiles = [join(system.home(), '.claude', 'settings.json'), join(ctx.top, '.claude', 'settings.json'), join(ctx.top, '.claude', 'settings.local.json')]
  const rules = settingsFiles.flatMap((p) => attempt(() => JSON.parse(readFileSync(p, 'utf8')).permissions?.allow, null) ?? [])
  const broad = broadRules(rules) // an allow rule that would widen every session past its lists (M3): refused, never worked around
  if (broad.length > 0) throw fail(`an allow rule of the account or the repo widens every session: ${broad.map((r) => safeText(r)).join(', ')}; narrow it first`)
  const [claude, main, nn] = [system.which('claude'), git(ctx, ['worktree', 'list', '--porcelain']).text.split('\n')[0].slice(9), ctx.epic.split('-')[0]]
  const root = resolve(main, ctx.raw.worktreeRoot ?? '..')
  const path = String(system.env().PATH ?? '').split(':').filter((d) => isAbsolute(d) && !/[\s:"\\%$]/.test(d)) // M9
  if (!claude || [root, ctx.state.path, claude, ...path].some((p) => /[\u0000-\u001f\u007f]/.test(p))) throw fail('no claude on PATH, or a path with a control character')
  let branch = (ctx.raw.integrationBranch || 'feature/epic-{NN}-{slug}').replace('{NN}', nn).replace('{slug}', ctx.epic.slice(nn.length + 1))
  if (resolve(ctx.tree) === resolve(main)) { // Prepare (build.md step 1): the integration worktree
    ctx.tree = join(root, `${nn}-int`)
    const has = git(ctx, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]).code === 0
    if (git(ctx, has ? ['worktree', 'add', ctx.tree, branch] : ['worktree', 'add', '-b', branch, ctx.tree, 'HEAD']).code !== 0) throw fail(`git worktree add ${branch} failed`)
  } else branch = git(ctx, ['rev-parse', '--abbrev-ref', 'HEAD'], ctx.tree).text.trim()
  const driver = randomUUID()
  register(ctx, driver, driver)
  let why = ''
  const claim = () => roles(['claim', 'worker', '--session', driver, '--epic', ctx.epic], { ...SESSIONS, cwd: () => ctx.tree, session: () => driver, out: () => {}, err: (t) => (why += t) })
  if (readMode(ctx.top).mode === 'pair' && claim() !== 0) throw fail(`the worker role cannot be claimed: ${safeText(why.trim())}`) // the driver is the worker
  save(ctx, { v: 1, epic: ctx.epic, approved: true, driver, branch, base: old?.base ?? git(ctx, ['rev-parse', 'HEAD'], ctx.tree).text.trim(), root, claude,
    usd: old?.usd ?? 0, noPush: Boolean(o.noPush), stories: [], end: null, ...resumeOf({ o, ceiling, old, ruled, now: system.now() }), // M2, 115.3
    steps: Object.fromEntries(Object.entries(old?.steps ?? {}).map(([id, s]) => [id, s.state === 'fail' ? { ...s, state: 'want', tries: 0 } : s])) }) // a resume tries again (L3)
  log(ctx, { type: 'start', driver })
  if (o.foreground || system.platform === 'darwin') {
    if (system.platform === 'darwin') system.out('drive: macOS: the keeper runs in this terminal (no launchd unit yet)')
    return keep(ctx)
  }
  const [unit, text] = [unitPath(ctx), attempt(() => readFileSync(unitPath(ctx), 'utf8'))]
  if (text !== null && !text.startsWith(MARK)) throw fail(`${unit} was not written by the kit`)
  mkdirSync(dirname(unit), { recursive: true, mode: 0o700 })
  writeFileSync(unit, unitText({ mark: MARK, epic: ctx.epic, path: [dirname(process.execPath), dirname(claude), ...path], stateDir: ctx.state.path, tree: ctx.tree, quoted }), { mode: 0o644 })
  if (!systemctl(ctx, 'daemon-reload') || !systemctl(ctx, 'enable', '--now', unitOf(ctx))) throw fail(`systemctl --user enable --now ${unitOf(ctx)} failed`)
  system.out(`drive: started ${unitOf(ctx)} for epic ${ctx.epic}; node .saen/drive.mjs status --epic ${ctx.epic}`)
  return 0
}
function stop(ctx) {
  if (attempt(() => readFileSync(unitPath(ctx), 'utf8'))?.startsWith(MARK)) { // systemd stops the keeper, which halts
    [systemctl(ctx, 'disable', '--now', unitOf(ctx)), unlinkSync(unitPath(ctx)), systemctl(ctx, 'daemon-reload')]
  }
  const state = load(ctx)
  if (!state) throw fail(`no driver for ${ctx.epic}`)
  const pid = state.keeper?.pid
  const ours = () => ctx.system.platform === 'darwin' || /drive\.mjs/.test(ctx.system.cmdline(pid))
  if (!state.end && pid && ctx.system.alive(pid) && ours()) process.kill(pid, 'SIGTERM') // the keeper halts itself
  else halt(ctx, state, 'stopped: by drive.mjs stop')
  ctx.system.out(`drive: stopped epic ${ctx.epic}`)
  return 0
}
function status(ctx, state) {
  const open = kit(ctx, ctx.tree, 'escalate.mjs', 'list', '--epic', ctx.epic, '--open').text.trim()
  for (const line of statusLines({ epic: ctx.epic, state, open, now: ctx.system.now(), idle: idleMinutes(lines(ctx.file('log.jsonl'))) })) ctx.system.out(line)
  return 0
}
const USAGE = 'usage: node .saen/drive.mjs start|keep|next|status|stop --epic <folder> [--max-usd <n>] [--max-hours <n>] [--no-push] [--foreground]'
export async function main(args, system = SYSTEM) {
  try {
    const [command, ...rest] = args
    const o = {}
    for (let i = 0; i < rest.length; i++) {
      const key = { '--epic': 'epic', '--max-usd': 'maxUsd', '--max-hours': 'maxHours', '--no-push': 'noPush', '--foreground': 'foreground' }[rest[i]]
      if (!key) throw fail(USAGE, 2)
      o[key] = key === 'epic' ? rest[++i] : key.startsWith('max') ? Number(rest[++i]) : true
    }
    if (!['start', 'keep', 'next', 'status', 'stop'].includes(command) || [o.maxUsd, o.maxHours].some((n) => n !== undefined && !(n > 0))) throw fail(USAGE, 2)
    if (!['linux', 'darwin'].includes(system.platform)) return system.err('drive: Linux and macOS only'), 3
    const ctx = contextOf(o.epic, system)
    ctx.findMerge = (await import('./merge-check.mjs')).findMerge // merge-check.mjs imports merge-story.mjs, which imports it back
    if (command === 'start') return await start(ctx, o)
    if (command === 'keep') return await keep(ctx)
    if (command === 'stop') return stop(ctx)
    const state = load(ctx)
    if (command === 'status') return state ? status(ctx, state) : (system.out(`drive: no driver for ${ctx.epic}`), 1)
    const n = next({ ...factsOf(ctx, state ?? { steps: {}, branch: 'HEAD', cap: 0 }, new Map()), slots: 99 })
    for (const id of n.start) system.out(`next: ${id}`)
    if (n.start.length === 0) system.out(n.done ? 'next: done' : n.stop ? `next: stop: ${n.stop}` : 'next: nothing can start now (steps run or wait)')
    return 0
  } catch (error) {
    system.err(`drive: ${error.message}`)
    return error.code ?? 1
  }
}
if (process.argv[1] && attempt(() => realpathSync(process.argv[1])) === attempt(() => realpathSync(fileURLToPath(import.meta.url)))) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code })
}
