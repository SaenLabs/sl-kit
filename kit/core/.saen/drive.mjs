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
// State: <state folder>/drive/<repo id>-<folder>/ (state.json, log.jsonl, steps/, watch.log). Importing runs nothing; the exports are for tests.
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { repoOf } from './broker-log.mjs'
import { readWorkTreeSettings } from './opt-in.mjs'
import { appendLine, openState, safeText, SYSTEM as LEDGER } from './run-ledger.mjs'
import { epicTree, readMode } from './session-roles.mjs'
import { DRIVEN, drivenHere, main as roles, SYSTEM as SESSIONS } from './sessions.mjs'
import { quoted } from './watchman-install.mjs'
const [EPIC, STORY, UUID, MIN] = [/^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, /^\d{1,4}\.\d{1,3}[a-z]?$/, /^[0-9a-f-]{36}$/, 60_000]
export const CAPS = Object.freeze({ tries: 2, rounds: 3, stallMin: 30, waitMin: 5, usd: 300, hours: 24, tickS: 20 })
/** Refused in every session the driver starts (--disallowedTools: a deny rule wins over any allow rule). */
const bash = (list) => list.split('|').map((c) => `Bash(${c}:*)`)
export const DENY = Object.freeze([...bash('git push|npm publish|pnpm publish|yarn publish|gh|kill|pkill|killall|systemctl|launchctl|sudo|claude|curl|wget|node .saen/drive.mjs'),
  ...['.claude', '~/.claude', '.saen', '.git', '~/.saen-kit', '~/.config'].flatMap((p) => [`Edit(${p}/**)`, `Write(${p}/**)`]), 'Read(**/.env*)', 'WebFetch', 'WebSearch',
  'AskUserQuestion', 'Agent', 'Task'])
const FLAGS = ['-p', '--permission-mode', 'default', '--permission-prompts', 'none', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}']
const GIT = bash('git status|git diff|git log|git show|date -u')
const WRITE = [...GIT, ...bash('git add|git commit')]
const BUILD = [...WRITE, ...bash('git merge|node --check|npx tsc --noEmit|node .saen/broker.mjs run|node .saen/affected-tests.mjs|node .saen/story-ready.mjs|node .saen/builder-return.mjs|node .saen/story-scope.mjs')]
const [EDITS, READS] = [['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash'], ['Read', 'Glob', 'Grep', 'Bash']]
/** kind: [--tools, --allowedTools, stage (model-check.mjs), --max-budget-usd]. */
const AGENTS = { build: [EDITS, BUILD, 'build', 20], fix: [EDITS, BUILD, 'fix', 10], review: [READS, GIT, 'other', 5],
  fixer: [EDITS, BUILD, 'fix', 10], finalfix: [EDITS, BUILD, 'fix', 15], failbefore: [READS, [...GIT, ...bash('node .saen/fail-before.mjs run')], 'checks', 5],
  security: [READS, GIT, 'security-review', 25], final: [READS, GIT, 'final-review', 25], retro: [EDITS, [...WRITE, ...bash('node .saen/review-tier.mjs')], 'other', 5],
  judge: [[], [], 'other', 0.5] }
const FIXED = { fixer: 'opus', finalfix: 'opus', failbefore: 'sonnet', security: 'fable', final: 'fable', retro: 'opus', judge: 'opus' }
/** The model of a kind from the story's Model line; Fable only for the final and security review. */
export const modelOf = (kind, story) => FIXED[kind] ?? (kind === 'review' ? (story === 'opus' ? 'sonnet' : 'opus') : story)
const INT = new Set(['merge', 'check', 'mergefix', 'units', 'full', 'retro', 'push', 'pr']) // one at a time
export const ACTIONS = Object.freeze(['more-room', 'fewer', 'another-db', 'cancel <lease id>', 'reorder <story id>', 'fixer <batch>.<round>.<fix id>', 'stop-ask'])
const DROP = /^(CLAUDECODE|CLAUDE_CODE_(SESSION_ID|ENTRYPOINT|SSE_PORT)|CLAUDE_(PROJECT_DIR|ENV_FILE|AGENT_SDK_VERSION)|SAEN_(?!STATE_DIR$).*|NPM_TOKEN|NODE_AUTH_TOKEN|(GH|GITHUB|GH_ENTERPRISE)_TOKEN)$/
const [kindOf, restOf] = [(id) => id.split(':')[0], (id) => id.slice(id.indexOf(':') + 1)]
const storyOf = (id) => restOf(id).split('.').slice(0, 2).join('.')
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const fail = (line, code = 1) => Object.assign(new Error(line), { code })
const lines = (path) => attempt(() => readFileSync(path, 'utf8').split('\n').map((l) => attempt(() => JSON.parse(l))).filter(Boolean), [])
export const SYSTEM = Object.freeze({
  platform: process.platform, env: () => process.env, now: () => Date.now(), cwd: () => process.cwd(), home: () => LEDGER.home(),
  out: (line) => process.stdout.write(`${line}\n`), err: (line) => process.stderr.write(`${line}\n`),
  run: (file, args, cwd, env = process.env) => { // no shell
    const r = spawnSync(file, args, { cwd, env, encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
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
  which: (name) => (process.env.PATH ?? '').split(':').map((d) => join(d, name)).find((p) => isAbsolute(p) && existsSync(p)) ?? null,
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
})

// -- the state
function contextOf(epic, system) {
  if (!EPIC.test(epic ?? '')) throw fail('--epic must be an epic folder name', 2)
  const { repo, worktree } = repoOf(system.cwd())
  if (!repo) throw fail('not inside a git repo')
  const settings = readWorkTreeSettings(worktree)
  if (!settings.ok) throw fail(`settings in error: ${settings.errors[0]}`, 3)
  const state = openState({ ...LEDGER, stateDir: () => system.env().SAEN_STATE_DIR })
  const dir = join(state.path, 'drive', `${repo}-${epic}`)
  return { epic, repo, top: worktree, settings: settings.settings, raw: attempt(() => JSON.parse(readFileSync(join(worktree, '.saen', 'process.json'), 'utf8')), {}), system, state, dir, tree: epicTree(worktree, epic), file: (name) => join(dir, name) }
}
const load = (ctx) => attempt(() => JSON.parse(readFileSync(ctx.file('state.json'), 'utf8')))
const save = (ctx, state) => [mkdirSync(join(ctx.dir, 'steps'), { recursive: true, mode: 0o700 }),
  writeFileSync(ctx.file('.state.tmp'), `${JSON.stringify(state, null, 1)}\n`, { mode: 0o600 }), renameSync(ctx.file('.state.tmp'), ctx.file('state.json'))]
const log = (ctx, event) => attempt(() => appendLine(ctx.state, `drive/${ctx.repo}-${ctx.epic}/log.jsonl`, { time: new Date(ctx.system.now()).toISOString(), ...event }))
const outFile = (ctx, id, ext = 'out') => ctx.file(`steps/${id.replace(/[^A-Za-z0-9._-]/g, '_')}.${ext}`)
function storiesOf(tree, epic) {
  const dir = join(tree, 'docs', 'epics', epic, 'stories')
  return attempt(() => readdirSync(dir), []).map((name) => [name, /^STORY-(\d{1,4}\.\d{1,3}[a-z]?)-([A-Za-z0-9._-]+)\.md$/.exec(name)]).filter(([, m]) => m)
    .map(([name, m]) => [name, m, attempt(() => readFileSync(join(dir, name), 'utf8'), '')]).filter(([, , text]) => !/^\*\*Fixes batch check\*\*/m.test(text))
    .map(([name, [, id, slug], text]) => ({ id, slug, file: `docs/epics/${epic}/stories/${name}`, batch: Number(/^\*\*Batch\*\*:\s*(\d+)/m.exec(text)?.[1] ?? 1),
      model: /^\*\*Model\*\*:\s*opus/im.test(text) ? 'opus' : 'sonnet' })).sort((a, b) => a.batch - b.batch || a.id.localeCompare(b.id, 'en', { numeric: true }))
}

// -- the order, a pure function of the facts
/** f: { stories, merged, steps: { <id>: { state: run|ok|red|fail|want, tries, findings, plan } }, slots, noPush, first } -> { start, stop?, done? }. */
export function next(f) {
  const S = f.steps
  const st = (id) => S[id]?.state
  const ok = (id) => st(id) === 'ok'
  const open = (id) => st(id) === undefined || st(id) === 'want' || (st(id) === 'fail' && (S[id].tries ?? 1) < CAPS.tries)
  const stuck = Object.keys(S).find((id) => st(id) === 'fail' && (S[id].tries ?? 1) >= CAPS.tries)
  if (stuck) return { start: [], stop: `step ${stuck} failed ${CAPS.tries} times` }
  const [merged, ids] = [new Set(f.merged), Object.keys(S)]
  const [agents, ints, own] = [ids.filter((id) => (st(id) === 'want' || kindOf(id) === 'fix') && open(id) && !INT.has(kindOf(id)) && !(kindOf(id) === 'fix' && merged.has(storyOf(id)))), [], []]
  const want = (id) => { if (open(id) && !agents.includes(id)) (INT.has(kindOf(id)) ? ints : AGENTS[kindOf(id)] ? agents : own).push(id) }
  const batches = [...new Set(f.stories.map((s) => s.batch))].sort((a, b) => a - b)
  const round = (b) => ids.filter((id) => id.startsWith(`check:${b}.`)).length
  const all = (b) => f.stories.filter((s) => s.batch === b).every((s) => merged.has(s.id))
  const green = (b) => all(b) && ok(`check:${b}.${round(b)}`)
  for (const b of batches) { // a red check: its fixers, their merges, the same check
    if (!all(b)) break
    if (green(b)) continue
    const [r, last] = [round(b), `check:${b}.${round(b)}`]
    if (r === 0 || open(last)) { want(r === 0 ? `check:${b}.1` : last); break }
    if (st(last) !== 'red') break
    if (r > CAPS.rounds) return { start: [], stop: `batch ${b} is still red after ${CAPS.rounds} fix rounds` }
    const plan = S[last].plan ?? ['fix-1']
    for (const g of plan) want(ok(`fixer:${b}.${r}.${g}`) ? `mergefix:${b}.${r}.${g}` : `fixer:${b}.${r}.${g}`)
    if (plan.every((g) => ok(`mergefix:${b}.${r}.${g}`))) want(`check:${b}.${r + 1}`)
    break
  }
  for (const s of [...f.stories].sort((a, b) => (b.id === f.first) - (a.id === f.first))) { // any batch builds now; merges keep the batch order
    if (merged.has(s.id) || ids.some((k) => k.startsWith(`fix:${s.id}.`) && !ok(k))) continue // its fix comes first
    const step = ['build', 'review', 'ready'].map((k) => `${k}:${s.id}`).find((k) => !ok(k))
    if (ok(`merge:${s.id}`)) return { start: [], stop: `merge:${s.id} ended 0, but no merge of it is on the branch` }
    if (step || batches.filter((b) => b < s.batch).every(green)) want(step ?? `merge:${s.id}`)
  }
  if (f.stories.length > 0 && batches.every(green)) { // the final gate, then the PR
    const fix = st('units:1') === 'red' || st('full:1') === 'red' || (S.security?.findings ?? 0) + (S.final?.findings ?? 0) > 0
    if (['units:2', 'full:2'].some((id) => st(id) === 'red')) return { start: [], stop: 'still red after the final gate\'s one fix round' }
    const phases = [['units:1'], ['full:1', 'failbefore'], ['security', 'final'], ...(fix ? [['finalfix'], ['mergefix:final'], ['units:2'], ['full:2']] : []), ['retro'],
      ...(f.noPush ? [] : [['push'], ['pr']])]
    const left = phases.map((p) => p.filter((id) => !(ok(id) || (['units:1', 'full:1'].includes(id) && st(id) === 'red')))).find((p) => p.length > 0)
    if (!left) return { start: [], done: true }
    left.forEach(want)
  }
  const busy = ids.some((id) => st(id) === 'run' && INT.has(kindOf(id)))
  const first = busy ? [] : ints.slice(0, 1).filter((id) => !AGENTS[kindOf(id)] || f.slots > 0)
  return { start: [...first, ...agents.slice(0, Math.max(0, f.slots - first.filter((id) => AGENTS[kindOf(id)]).length)), ...own] }
}

// -- a session
export function sessionArgs(kind, model, session, usd = AGENTS[kind][3]) { // the prompt goes on stdin: no list option can take it
  const [tools, allow] = AGENTS[kind]
  return [...FLAGS, '--model', model, '--session-id', session, '--max-budget-usd', String(usd), '--tools', tools.join(','), ...(allow.length ? ['--allowedTools', ...allow] : []),
    '--disallowedTools', ...DENY, '--output-format', kind === 'judge' ? 'json' : 'stream-json', ...(kind === 'judge' ? [] : ['--verbose'])]
}
/** The parent session's variables, the kit's overrides and the tokens dropped; the driver's marks set. */
export const childEnv = (env, { session, driver, epic, stateDir }) => ({ ...Object.fromEntries(Object.entries(env).filter(([name]) => !DROP.test(name))),
  SAEN_STATE_DIR: stateDir, SAEN_DRIVE_SESSION: session, SAEN_DRIVE_DRIVER: driver, SAEN_DRIVE_EPIC: epic })
function promptOf(ctx, state, id, step) {
  const [kind, rest, file] = [kindOf(id), restOf(id), state.stories.find((s) => s.id === storyOf(id))?.file]
  const [end, review] = ['\nEnd with the builder return block of docs/workflow/build.md (STATUS, COMMIT, FILES, CHECKS, OPEN).',
    '\nWrite nothing. End with one line per finding, then the last line exactly: FINDINGS: <high> <medium> <low>']
  const fixStory = `as the fix story docs/epics/${ctx.epic}/stories/STORY-${step.fixId}-fix.md with **Fixes batch check**: ${step.commit ?? ''}; record its own tests.${end}`
  const gate = '(docs/workflow/finish-and-release.md, "Final gate")'
  return `One step of an unattended epic driver (docs/workflow/drive.md); nobody answers questions, so ask none. Do this step only, in ${step.cwd}. ` +
    `Epic: docs/epics/${ctx.epic}/; read docs/WORKFLOW.md first.\nStep: ${id}.\n${{
      build: `Build story ${file} as docs/workflow/build.md "Worker rules" says, with its records.${end}`,
      fix: `Fix story ${file}: what to fix is in ${step.why} (its review's High and Medium findings, or a refusal: merge the integration branch in when it says so); its records again.${end}`,
      review: `Review story ${file} (git diff ${state.branch}...HEAD) for correctness, security and scope.${review}`,
      fixer: `Fix group ${rest.split('.')[2]} of the fix plan ${step.plan ?? '(none: every failure)'}; the run's output is ${step.why}. Change only the group's files, ${fixStory}`,
      finalfix: `Fix the High and Medium findings in ${outFile(ctx, 'security', 'reply')} and ${outFile(ctx, 'final', 'reply')} and the failures in ${step.why}, ${fixStory}`,
      failbefore: `Run the fail-before run once ${gate}. End with STATUS: done when every file is proven.`,
      security: `The security review of the whole epic diff ${state.base}..HEAD ${gate}.${review}`,
      final: `The final review of the whole epic diff ${state.base}..HEAD, every changed line read once; keep only findings you cannot disprove ${gate}.${review}`,
      retro: `Write the retro (docs/epics/_retro-template.md) and _evidence/pr-body.md (docs/epics/_pr-template.md, its tier line from node .saen/review-tier.mjs --base ` +
        `${state.base}); commit them with _evidence/drive-log.jsonl and _evidence/agent-runs.jsonl as they are. End with STATUS: done.`,
    }[kind]}`
}

// -- the judgement
/** The judgement's prompt, from validated ids and numbers only: never a log, an output or a failure text. */
export function judgeInput(f, live) {
  const only = (list, re) => list.map(String).filter((x) => re.test(x))
  const run = only(Object.entries(f.steps).filter(([, s]) => s.state === 'run').map(([id, s]) => `${id} ${Math.round(s.quietMin ?? 0)}`), /^[a-z]+(:[\w.-]+)? \d+$/)
  const red = Object.entries(f.steps).filter(([id, s]) => s.state === 'red' && /^check:\d+\.\d+$/.test(id)).map(([id, s]) => `${id.slice(6)} ${only(s.plan ?? [], /^fix-\d{1,3}$/).join(' ')}`)
  return ['Pick ONE action for a stalled epic driver. Answer with exactly one line, one of:', ...ACTIONS, `running (step, quiet minutes): ${run.join('; ') || 'none'}`,
    `waiting leases (id, minutes): ${only(live.waits ?? [], /^[0-9a-f-]{36} \d+$/).join('; ') || 'none'}`, `red checks (batch.round, fix ids): ${red.join('; ') || 'none'}`,
    `stories not merged: ${only(f.stories.map((s) => s.id).filter((s) => !f.merged.includes(s)), STORY).join(' ') || 'none'}`,
    `idle CPUs: ${Number(live.idle) || 0}; agent slots: ${Number(f.slots) || 0}; cap: ${Number(live.cap) || 0}`].join('\n')
}
export function parseAction(text, f, live) {
  const [verb, arg, extra] = String(text ?? '').trim().split('\n').at(-1).trim().split(/\s+/)
  if (extra !== undefined || !/^(more-room|fewer|another-db|cancel|reorder|fixer|stop-ask)$/.test(verb ?? '')) return null
  const fits = { cancel: () => UUID.test(arg) && (live.waits ?? []).some((w) => w.startsWith(`${arg} `)),
    reorder: () => STORY.test(arg) && f.stories.some((s) => s.id === arg) && !f.merged.includes(arg),
    fixer: () => /^\d+\.\d+\.fix-\d{1,3}$/.test(arg) && (f.steps[`check:${arg.split('.').slice(0, 2).join('.')}`]?.plan ?? []).includes(arg.split('.')[2]) && !f.steps[`fixer:${arg}`] }
  return (fits[verb] ? arg && fits[verb]() : arg === undefined) ? { verb, arg: arg ?? null } : null
}
export function idleMinutes(events) {
  const starts = events.filter((e) => e.type === 'step-start').map((e) => Date.parse(e.time))
  const idle = events.filter((e) => e.type === 'tick' && e.ready > 0 && e.idle >= 1).map((e) => Date.parse(e.time))
  return new Set(idle.filter((t) => !starts.some((s) => s >= t && s < t + CAPS.waitMin * MIN)).map((t) => Math.floor(t / MIN))).size
}

// -- the steps
const git = (ctx, args, cwd = ctx.top) => ctx.system.run('git', args, cwd)
const node = (script, ...args) => [process.execPath, [join('.saen', script), ...args]]
const kit = (ctx, cwd, ...args) => ctx.system.run(...node(...args), cwd)
const register = (ctx, session, driver) => appendLine(ctx.state, DRIVEN, { session, driver, epic: ctx.epic, time: new Date(ctx.system.now()).toISOString() })
const scriptEnv = (ctx) => ({ ...Object.fromEntries(Object.entries(ctx.system.env()).filter(([n]) => !/^(CLAUDE|SAEN_GUARD|SAEN_LEASE|SAEN_DRIVE)/.test(n))), SAEN_STATE_DIR: ctx.state.path })
function treeOf(ctx, state, name, branch, story) {
  const path = join(state.root, name)
  if (existsSync(path)) return path
  const has = git(ctx, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]).code === 0
  if (git(ctx, has ? ['worktree', 'add', path, branch] : ['worktree', 'add', '-b', branch, path, state.branch]).code !== 0) throw fail(`git worktree add ${branch} failed`)
  const setup = ctx.settings.commands?.worktreeSetup
  if (setup) ctx.system.run('/bin/bash', ['-c', setup.replaceAll('{story}', story).replaceAll('{port}', String(4100 + (state.ports = (state.ports ?? 0) + 1)))], path, scriptEnv(ctx))
  return path
}
function prepare(ctx, state, id) {
  const [kind, rest, nn, step] = [kindOf(id), restOf(id), ctx.epic.split('-')[0], state.steps[id]]
  const s = state.stories.find((x) => x.id === storyOf(id))
  if (['build', 'review', 'fix', 'ready'].includes(kind)) step.cwd = treeOf(ctx, state, s.id, `story/${s.id}-${s.slug}`, s.id)
  else if (kind === 'fixer' || kind === 'finalfix') {
    const check = state.steps[kind === 'fixer' ? `check:${storyOf(id)}` : state.steps['full:1']?.state === 'red' ? 'full:1' : 'units:1']
    step.fixId ??= `${nn}.${Math.max(0, ...state.stories.map((x) => Number(x.id.split('.')[1]) || 0)) + (state.fixes = (state.fixes ?? 0) + 1)}`
    const name = `${nn}-${kind === 'fixer' ? rest.replace(/\./g, '-') : 'final'}`
    Object.assign(step, { plan: check?.planPath ?? null, why: check ? outFile(ctx, check.id) : null, commit: check?.commit ?? null, branch: `fix/${name}` })
    step.cwd = treeOf(ctx, state, name, step.branch, step.fixId)
  } else step.cwd = ctx.tree
  return s
}
function commandsOf(ctx, state, id, s) {
  const [kind, rest, e] = [kindOf(id), restOf(id), ctx.epic]
  const [fix, reply] = [state.steps[rest === 'final' ? 'finalfix' : `fixer:${rest}`], [`build:${rest}`, ...Object.keys(state.steps).filter((k) => k.startsWith(`fix:${rest}.`))].at(-1)]
  if (kind === 'push' && /^(main|master)$/.test(state.branch)) throw fail('the driver never pushes the default branch')
  return { ready: [node('story-ready.mjs', '--story', s?.file)], merge: [node('merge-story.mjs', '--epic', e, '--story', rest, '--reply', outFile(ctx, reply, 'reply'))],
    mergefix: [node('merge-story.mjs', '--epic', e, '--story', fix?.fixId, '--branch', fix?.branch)], check: [node('batch-check.mjs', '--epic', e)],
    units: [node('batch-check.mjs', '--epic', e, '--parts', 'units,units-shared')], full: [node('full-check.mjs', 'start', '--epic', e), node('full-check.mjs', 'wait')],
    push: [['git', ['push', '-u', 'origin', state.branch]]],
    pr: [['gh', ['pr', 'create', '--head', state.branch, '--title', `Epic ${e}`, '--body-file', join('docs', 'epics', e, '_evidence', 'pr-body.md')]]] }[kind]
}
function begin(ctx, state, id, running) {
  const kind = kindOf(id)
  const step = (state.steps[id] = { ...state.steps[id], id, state: 'run', started: ctx.system.now() })
  const [s, out, proc] = [prepare(ctx, state, id), outFile(ctx, id), {}]
  attempt(() => unlinkSync(out))
  if (id === 'retro') copyLog(ctx, state)
  if (AGENTS[kind]) {
    Object.assign(step, { session: randomUUID(), model: modelOf(kind, s?.model ?? 'sonnet') })
    register(ctx, step.session, state.driver)
    const env = childEnv(ctx.system.env(), { session: step.session, driver: state.driver, epic: ctx.epic, stateDir: ctx.state.path })
    const child = ctx.system.launch({ file: state.claude, args: sessionArgs(kind, step.model, step.session), cwd: step.cwd, env, input: promptOf(ctx, state, id, step), out })
    Object.assign(proc, { done: child.done, pid: (step.pid = child.pid) })
  } else {
    proc.done = (async () => {
      for (const [file, args] of commandsOf(ctx, state, id, s)) {
        const child = ctx.system.launch({ file, args, cwd: step.cwd, env: scriptEnv(ctx), out })
        step.pid = child.pid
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
    const result = text.split('\n').reverse().map((l) => attempt(() => JSON.parse(l))).find((v) => v?.type === 'result') ?? null
    const [said, u] = [String(result?.result ?? ''), result?.usage ?? {}]
    writeFileSync(outFile(ctx, id, 'reply'), said, { mode: 0o600 })
    step.usd = Number(result?.total_cost_usd) || 0
    step.tokens = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].reduce((n, k) => n + (Number(u[k]) || 0), 0)
    state.usd = (state.usd ?? 0) + step.usd
    if (/usage limit|limit reached|rate limit/i.test(`${result?.is_error ? said : ''}${result ? '' : text.slice(-2000)}`)) { // no try counted
      const reset = Number(/\|(\d{10})\b/.exec(said)?.[1]) * 1000
      state.pausedUntil = reset > now ? reset : now + 30 * MIN
      delete state.steps[id]
      return log(ctx, { type: 'wait', step: id, why: 'usage limit', until: new Date(state.pausedUntil).toISOString() })
    }
    const found = /^FINDINGS: (\d+) (\d+) (\d+)\s*$/m.exec(said)
    if (found) step.findings = Number(found[1]) + Number(found[2])
    step.state = code === 0 && (found || /^STATUS: done\s*$/m.test(said)) ? 'ok' : 'fail'
    if (kind === 'review' && step.findings > 0) repair(state, rest, outFile(ctx, id, 'reply'))
  } else if ((kind === 'ready' || kind === 'merge') && code !== 0) {
    copyFileSync(outFile(ctx, id), outFile(ctx, `${id}.${now}`))
    if (repair(state, rest, outFile(ctx, `${id}.${now}`))) return delete state.steps[id], log(ctx, { type: 'step-end', step: id, code, then: 'fix' })
    step.state = 'fail'
  } else if (code !== 0 && ['check', 'units', 'full'].includes(kind)) {
    const path = /^fix plan: .*: (\/\S+fix-plan\.json)\s*$/m.exec(text)?.[1]
    const plan = path ? attempt(() => JSON.parse(readFileSync(path, 'utf8'))) : null
    const ids = (plan?.stories ?? []).map((x) => x?.id).filter((x) => /^fix-\d{1,3}$/.test(x))
    Object.assign(step, { state: 'red', planPath: plan ? path : null, plan: ids.length ? ids : ['fix-1'], commit: /^[0-9a-f]{12,40}$/.test(plan?.commit) ? plan.commit.slice(0, 12) : null })
  } else {
    step.state = code === 0 ? 'ok' : 'fail'
    if (kind === 'pr' && code !== 0) state.end = 'report ready: the PR was refused; the rows wait for the owner (drive.mjs status)'
  }
  if (step.state === 'fail') step.tries = (step.tries ?? 0) + 1
  log(ctx, { type: 'step-end', step: id, state: step.state, code, minutes: step.minutes, model: step.model ?? 'script', tokens: step.tokens ?? null, usd: step.usd ?? null })
}

// -- the keeper
const leasesOf = (ctx, ext) => attempt(() => readdirSync(join(ctx.state.path, 'leases')), []).filter((n) => n.endsWith(ext))
  .map((n) => attempt(() => JSON.parse(readFileSync(join(ctx.state.path, 'leases', n), 'utf8')))).filter((l) => UUID.test(l?.id ?? ''))
const release = (ctx, cwds) => leasesOf(ctx, '.json').filter((l) => cwds.some((c) => c && String(l.worktree ?? '').startsWith(c)))
  .forEach((l) => kit(ctx, ctx.top, 'broker.mjs', 'release', l.id))
function factsOf(ctx, state, running) {
  state.stories = storiesOf(ctx.tree, ctx.epic)
  const subjects = git(ctx, ['log', '--merges', '--format=%s', state.branch]).text // merge-story.mjs's subjects
  const agents = [...running.keys()].filter((id) => AGENTS[kindOf(id)]).length
  const may = agents < state.cap && kit(ctx, ctx.top, 'workers.mjs', 'may-start', '--running', String(agents)).code === 0
  return { stories: state.stories, merged: state.stories.filter((s) => subjects.includes(`story/${s.id}-`) || subjects.includes(`STORY-${s.id}:`)).map((s) => s.id),
    steps: state.steps, slots: may ? 1 : 0, noPush: state.noPush, first: state.first }
}
function halt(ctx, state, why) {
  const runs = Object.values(state.steps).filter((s) => s.state === 'run')
  runs.forEach((s) => s.pid && ctx.system.stop(s.pid))
  release(ctx, runs.map((s) => s.cwd))
  state.end ??= why
  save(ctx, state)
  log(ctx, { type: 'end', why: state.end })
  if (/^(stopped|report)/.test(state.end) && !/by drive\.mjs stop/.test(state.end)) {
    kit(ctx, ctx.tree, 'escalate.mjs', 'add', '--epic', ctx.epic, '--session', state.driver, '--stage', 'drive', '--question',
      `The driver ended: ${safeText(state.end).slice(0, 300)}. Steps and costs: node .saen/drive.mjs status --epic ${ctx.epic}`, '--option',
      `Resume: node .saen/drive.mjs start --epic ${ctx.epic}`, '--option', 'Take over by hand', '--recommended', '1', '--blocks', 'none')
  }
  if (readMode(ctx.top).mode === 'pair') roles(['release', 'worker'], { ...SESSIONS, cwd: () => ctx.tree, session: () => state.driver, out: () => {}, err: () => {} })
}
async function judge(ctx, state, f, live) {
  const [session, run] = [randomUUID(), (...args) => kit(ctx, ctx.top, ...args)]
  state.judgedAt = ctx.system.now()
  register(ctx, session, state.driver)
  const out = outFile(ctx, `judge-${session.slice(0, 8)}`)
  const env = childEnv(ctx.system.env(), { session, driver: state.driver, epic: ctx.epic, stateDir: ctx.state.path })
  await ctx.system.launch({ file: state.claude, args: sessionArgs('judge', 'opus', session), cwd: ctx.tree, env, input: judgeInput(f, live), out }).done
  const act = parseAction(lines(out).find((v) => v.type === 'result')?.result, f, live)
  log(ctx, { type: 'judgement', action: act ? `${act.verb}${act.arg ? ` ${act.arg}` : ''}` : 'none (not on the list)' })
  ;({ 'more-room': () => (state.cap = Math.min(8, state.cap + 1)), fewer: () => (state.cap = Math.max(1, state.cap - 1)), 'another-db': () => run('watchman.mjs', 'pass', '--quick'),
    cancel: () => run('broker.mjs', 'release', act.arg), reorder: () => (state.first = act.arg), fixer: () => (state.steps[`fixer:${act.arg}`] = { state: 'want' }),
    'stop-ask': () => (state.end = 'stopped: the judgement asks the owner') })[act?.verb]?.()
}
async function tick(ctx, state, running) {
  const now = ctx.system.now()
  for (const id of running.keys()) { // no output for CAPS.stallMin minutes: stop, release, retry once
    const [step, size] = [state.steps[id], attempt(() => lstatSync(outFile(ctx, id)).size) ?? 0]
    if (size !== step.size) Object.assign(step, { size, seen: now })
    step.quietMin = (now - (step.seen ?? step.started)) / MIN
    if (step.quietMin < CAPS.stallMin) continue
    ctx.system.stop(step.pid), release(ctx, [step.cwd])
    log(ctx, { type: 'stall', step: id, minutes: Math.round(step.quietMin) })
  }
  if (state.usd >= state.maxUsd) state.end ??= `stopped: the budget of $${state.maxUsd} is spent`
  if (now - state.startedAt > state.maxHours * 60 * MIN) state.end ??= `stopped: the limit of ${state.maxHours} h is reached`
  const watch = attempt(() => readFileSync(ctx.file('watch.log'), 'utf8'), '').slice(state.watchAt ?? 0) // hints only
  state.watchAt = (state.watchAt ?? 0) + watch.length
  for (const m of watch.matchAll(/^watch: [\w.-]{1,64} (\S+) ([a-z-]{1,20}) ([\w. -]{0,200})$/gm)) {
    const story = m[3].split(' ').find((x) => STORY.test(x))
    if (m[1] === ctx.epic && story) { state.first = story; log(ctx, { type: 'watch', step: m[2], story }) }
  }
  if (state.end || now < (state.pausedUntil ?? 0)) return !state.end
  const f = factsOf(ctx, state, running)
  const [n, ready] = [next(f), next({ ...f, slots: 99 }).start.length]
  if (n.stop || n.done) { state.end = n.stop ? `stopped: ${n.stop}` : state.noPush ? 'PR ready (not pushed: --no-push)' : 'PR open'; return false }
  for (const id of n.start) try { begin(ctx, state, id, running) } catch (error) {
    log(ctx, { type: 'step-end', step: id, state: Object.assign(state.steps[id], { state: 'fail', tries: (state.steps[id].tries ?? 0) + 1 }).state, why: safeText(error.message) })
  }
  const idle = Math.max(0, Math.floor(cpus().length - loadavg()[0]))
  log(ctx, { type: 'tick', ready, idle, started: n.start.length, running: running.size })
  const waits = leasesOf(ctx, '.wait').map((l) => `${l.id} ${Math.round((now - (Date.parse(l.arrival) || now)) / MIN)}`)
  const stalled = n.start.length === 0 && (running.size === 0 || Object.values(state.steps).some((s) => s.state === 'run' && s.quietMin >= CAPS.waitMin))
  if (stalled && now - (state.judgedAt ?? 0) > 3 * CAPS.waitMin * MIN) await judge(ctx, state, f, { waits, idle, cap: state.cap })
  save(ctx, state)
  return !state.end
}
async function keep(ctx) {
  const state = load(ctx)
  if (!state?.approved) throw fail('no driver state: run node .saen/drive.mjs start first')
  if (state.end) return ctx.system.out(`drive: ended: ${state.end}`), 0 // a unit started again stops here
  for (const [id, step] of Object.entries(state.steps)) if (step.state === 'run') { ctx.system.stop(step.pid); delete state.steps[id] }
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
export const runLines = (state) => Object.entries(state.steps).filter(([id, s]) => AGENTS[kindOf(id)] && s.ended).map(([id, s]) => ({ date: new Date(s.ended).toISOString().slice(0, 10),
  story: ['build', 'review', 'fix'].includes(kindOf(id)) && /^\d{1,4}\.\d{1,4}$/.test(storyOf(id)) ? storyOf(id) : '-', stage: AGENTS[kindOf(id)][2], model: s.model,
  tokens: s.tokens ?? null, minutes: s.minutes ?? null, kind: 'agent', note: `drive ${id}` }))
function copyLog(ctx, state) { // at the retro: the log and the token lines into the epic's _evidence
  const ev = join(ctx.tree, 'docs', 'epics', ctx.epic, '_evidence')
  mkdirSync(ev, { recursive: true })
  attempt(() => copyFileSync(ctx.file('log.jsonl'), join(ev, 'drive-log.jsonl')))
  appendFileSync(join(ev, 'agent-runs.jsonl'), runLines(state).map((l) => `${JSON.stringify(l)}\n`).join(''))
}
async function start(ctx, o) {
  const { system } = ctx
  if (drivenHere(null, system.env())) throw fail('a driver session never starts a driver')
  const old = load(ctx)
  if (old && !old.end && old.keeper && system.alive(old.keeper.pid)) throw fail(`a driver runs for ${ctx.epic} already (pid ${old.keeper.pid})`)
  const ok = kit(ctx, ctx.top, 'approvals.mjs', 'check', ctx.epic)
  if (ok.code !== 0) throw fail(`epic ${ctx.epic} is not approved (approvals.mjs check exit ${ok.code}); the driver starts after "Ready to implement"`)
  const [claude, main, nn] = [system.which('claude'), git(ctx, ['worktree', 'list', '--porcelain']).text.split('\n')[0].slice(9), ctx.epic.split('-')[0]]
  const root = resolve(main, ctx.raw.worktreeRoot ?? '..')
  if (!claude || [root, ctx.state.path, claude].some((p) => /[\u0000-\u001f\u007f]/.test(p))) throw fail('no claude on PATH, or a path with a control character')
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
  save(ctx, { v: 1, epic: ctx.epic, approved: true, driver, branch, base: old?.base ?? git(ctx, ['rev-parse', 'HEAD'], ctx.tree).text.trim(), root, claude, cap: 8,
    usd: old?.usd ?? 0, maxUsd: o.maxUsd ?? CAPS.usd, maxHours: o.maxHours ?? CAPS.hours, noPush: Boolean(o.noPush), startedAt: system.now(), steps: old?.steps ?? {}, stories: [], end: null })
  log(ctx, { type: 'start', driver })
  if (o.foreground || system.platform === 'darwin') {
    if (system.platform === 'darwin') system.out('drive: macOS: the keeper runs in this terminal (no launchd unit yet)')
    return keep(ctx)
  }
  const [unit, text] = [unitPath(ctx), attempt(() => readFileSync(unitPath(ctx), 'utf8'))]
  if (text !== null && !text.startsWith(MARK)) throw fail(`${unit} was not written by the kit`)
  mkdirSync(dirname(unit), { recursive: true, mode: 0o700 })
  writeFileSync(unit, [MARK, '[Unit]', `Description=saen drive: epic ${ctx.epic} (process kit)`, '', '[Service]', 'Type=simple', 'Restart=on-failure', 'RestartSec=60',
    `Environment=${quoted(`PATH=${dirname(process.execPath)}:${dirname(claude)}:/usr/local/bin:/usr/bin:/bin`)}`, `Environment=${quoted(`SAEN_STATE_DIR=${ctx.state.path}`)}`,
    `WorkingDirectory=${ctx.tree.replace(/%/g, '%%')}`, `ExecStart=/usr/bin/env node ${quoted(join(ctx.tree, '.saen', 'drive.mjs'), true)} keep --epic ${ctx.epic}`, '',
    '[Install]', 'WantedBy=default.target', ''].join('\n'), { mode: 0o644 })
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
  const ours = () => /drive\.mjs/.test(attempt(() => readFileSync(`/proc/${pid}/cmdline`, 'utf8'), ctx.system.platform === 'darwin' ? 'drive.mjs' : ''))
  if (!state.end && pid && ctx.system.alive(pid) && ours()) process.kill(pid, 'SIGTERM') // the keeper halts itself
  else halt(ctx, state, 'stopped: by drive.mjs stop')
  ctx.system.out(`drive: stopped epic ${ctx.epic}`)
  return 0
}
function status(ctx, state) {
  const open = kit(ctx, ctx.tree, 'escalate.mjs', 'list', '--epic', ctx.epic, '--open').text.trim()
  const [steps, count] = [Object.entries(state.steps), (s) => Object.values(state.steps).filter((x) => x.state === s).length]
  for (const line of [...(open ? open.split('\n').map((l) => `open: ${l}`) : []), `drive: epic ${ctx.epic}: ${state.end ?? `running (keeper pid ${state.keeper?.pid ?? '?'})`}`,
    `cost: $${(state.usd ?? 0).toFixed(2)} of $${state.maxUsd}; tokens ${steps.reduce((n, [, s]) => n + (s.tokens ?? 0), 0)}`,
    ...steps.filter(([, s]) => s.state === 'run').map(([id, s]) => `run: ${id} ${Math.round((ctx.system.now() - s.started) / MIN)} min (${s.model ?? 'script'})`),
    `steps: ${count('ok')} done, ${count('fail')} failed; idle while work was ready: ${idleMinutes(lines(ctx.file('log.jsonl')))} min`]) ctx.system.out(line)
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
