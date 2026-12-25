// stack-fresh.mjs: whether a pool stack is fresh for the run about to take it, and the rest of a stack whose start
// failed. Kit 1.9.8, story 119.17 (the Mac feedback item A.6).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker-stacks.mjs,
// which keeps its pool and its lock; it has no command line. Importing it runs nothing; the system argument of each
// function is for tests. It starts only the repo's own commands.stackFresh, as `/bin/bash -c <the repo's text>` with
// `{stack}` replaced by the stack's name, and git from a list of arguments.
//
// THE COMMAND. commands.stackFresh is read from the raw `.saen/process.json` blob (`git cat-file blob <ref>:<path>`,
// parsed as strict JSON; opt-in.mjs is not used, as it drops keys it does not know) of each default ref (origin/HEAD's
// target, origin/main and origin/master that resolve; else local main or master) and of HEAD of the lease's worktree.
// No default ref sets it: off, nothing runs and every stack is fresh (the repo's opt-in: a broker take has no epic, so
// rules198 cannot apply). The default refs set two texts, or HEAD sets a text that is not theirs (a branch cannot change
// what checks it): refused, nothing runs; a HEAD that does not set it runs theirs. A default ref's blob that is not
// JSON: unknown, nothing runs.
// THE ANSWER of freshOf: the command runs in the lease's worktree, its environment without secret names
// (worktree-setup.mjs isSecretName, S-L7), with SAEN_STACK_ID (the number), SAEN_STACK_NAME,
// the stack's ports (SAEN_PORTS, SAEN_PORT) and a 60 s limit (its process group stopped, as broker-stacks.mjs's runner
// does); exit 0 `fresh`, exit 1 `stale` with its first output line (escaped, at most 200 characters) as `why`, any other
// end `unknown` with `exit <c>` or `stopped at 60 s`.
// THE TAKE (broker-stacks.mjs take; no new stack state, so a 1.9.7 broker sharing the state folder reads the pool):
//   freshStep(pool, lease, system, turn)  under the pool lock: the free stacks the take may hand out (at most turn.want,
//                       lowest first; turn.pick says which are the taker's). Off: every free stack, as 1.9.7. Else only
//                       a stack this take found fresh (held `resetting` by this process, turn.me); while one more is
//                       wanted and a free stack was not asked in this take, it is set `resetting` with `by` and
//                       { check: <stack> } is the answer. Never while a QUIET RUN holds (turn.quiet): none is asked,
//                       none is handed out, so the take waits. Refused or unknown: each free stack gets that answer
//                       and none is handed out.
//   freshTurn(got, lease, system, turn)  after the lock: { check } runs freshOf once; `stale` runs commands.stackReset
//                       (turn.reset, when set) and freshOf once more; not while a QUIET RUN holds. The answer goes to the
//                       pool-level key fresh: { "<n>": { state, why, time } }; not fresh: the stack is free again and
//                       `stack-stale` is logged. Then the take runs again (turn.again) with this take's answers, so
//                       each stack is asked at most once a take. A take that would wait: the stacks it holds go back
//                       to free; when it found a stack stale, unknown or refused it rejects once with `no fresh stack:
//                       <k> stale or unknown; first: <why>` in place of the wait.
// THE REST: a stackUp that fails keeps, in the pool-level key rests: { "<n>": { startFailed (ISO time), log (the last
// 20 output lines, escaped, at most 4 KiB) } } (restAfter); rested(pool, n, now) is true for 30 minutes after, and no
// take or sweep starts that number then (broker-stacks.mjs roomOf picks another). A start that succeeds drops it.
// A 1.9.7 broker ignores both keys and keeps them when it writes the pool.
//   lastLines(child, err)  copies the child's stdout and stderr to the broker's stderr as they come (1.9.7 gave them
//                       the broker's stderr itself) and keeps { tail(), first(), settle() }: the last lines as above,
//                       the first line, and a promise that waits at most SETTLE_MS for the output to end after the exit,
//                       then lets the streams no longer hold the broker open (a process the command left running may
//                       still write while the broker lives).
//   listed(pool, stack, now) / restRows(pool, now)  what list() adds for `broker.mjs status` (broker-status.mjs)
import { spawnSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import process from 'node:process'
import { nameIn, portsOf, withPorts } from './broker-ports.mjs'
import { gitEnv, SAFE_GIT } from './opt-in.mjs'
import * as PROD from './prod-guard.mjs'
import { safeText } from './run-ledger.mjs'
import { isSecretName } from './worktree-setup.mjs'

export const [FRESH_LIMIT_MS, REST_MS, SETTLE_MS] = [60_000, 30 * 60_000, 200]
const [TAIL_LINES, TAIL_BYTES, WHY_MAX, KEEP_CHARS, FIRST_CHARS, GIT_MS] = [20, 4096, 200, 16_384, 1024, 10_000]
const SETTINGS = '.saen/process.json'
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const LABEL = /^[A-Za-z0-9_-]{1,32}$/
const REFUSED = "commands.stackFresh differs from the default branch's"
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const isText = (value) => typeof value === 'string' && value.length > 0
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const isDir = (path) => isText(path) && isAbsolute(path) && attempt(() => statSync(path).isDirectory(), false)
const iso = (ms) => new Date(ms).toISOString()

/** git in cwd from a list of arguments: { status, stdout }. Tests pass their own as system.git. */
export function GIT(cwd, args) {
  const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
    cwd, encoding: 'utf8', timeout: GIT_MS, shell: false, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1024 * 1024,
    env: gitEnv({ LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: 'none' }),
  })
  return { status: r.error ? null : r.status, stdout: typeof r.stdout === 'string' ? r.stdout : '' }
}

/** The default refs' commits, from a folder of the repo (THE COMMAND). */
function defaultCommits(run) {
  const head = run('symbolic-ref', '-q', 'refs/remotes/origin/HEAD')
  const named = head.status === 0 && /^refs\/remotes\/origin\/\S+$/.test(head.stdout.trim()) ? [head.stdout.trim()] : []
  const resolved = (refs) => [...new Set(refs)].flatMap((ref) => {
    const r = run('rev-parse', '--verify', '-q', `${ref}^{commit}`)
    return r.status === 0 && COMMIT.test(r.stdout.trim()) ? [r.stdout.trim()] : []
  })
  const remote = resolved([...named, 'refs/remotes/origin/main', 'refs/remotes/origin/master'])
  return [...new Set(remote.length > 0 ? remote : resolved(['refs/heads/main', 'refs/heads/master']))]
}

/** commands.stackFresh of one blob: { value } (null when not set) or { bad: true } when the blob is not a JSON object. */
function settingOf(run, rev) {
  if (run('cat-file', '-e', `${rev}:${SETTINGS}`).status !== 0) return { value: null }
  const blob = run('cat-file', 'blob', `${rev}:${SETTINGS}`)
  const value = blob.status === 0 ? attempt(() => JSON.parse(blob.stdout)) : null
  if (!isObject(value)) return { bad: true }
  const text = isObject(value.commands) ? value.commands.stackFresh : undefined
  return { value: isText(text) ? text : null }
}

/** The command for a worktree (THE COMMAND): { off: true }, { text }, or { state: 'refused' | 'unknown', why }. */
export function freshCommand(worktree, system = {}) {
  if (!isDir(worktree)) return { state: 'unknown', why: 'the lease has no worktree to ask in' }
  const git = typeof system.git === 'function' ? system.git : GIT
  const run = (...args) => attempt(() => git(worktree, args), null) ?? { status: null, stdout: '' }
  const read = defaultCommits(run).map((commit) => settingOf(run, commit))
  if (read.some((one) => one.bad)) return { state: 'unknown', why: `${SETTINGS} of a default ref is not a JSON object` }
  const texts = [...new Set(read.map((one) => one.value).filter(isText))]
  if (texts.length === 0) return { off: true }
  if (texts.length > 1) return { state: 'refused', why: "the default refs' commands.stackFresh differ" }
  const head = settingOf(run, 'HEAD') // a HEAD that does not set it takes the default refs' text (F-M11)
  return head.bad || (head.value !== null && head.value !== texts[0]) ? { state: 'refused', why: REFUSED } : { text: texts[0] }
}

/** Whether a stack is fresh for the lease (THE ANSWER): { state: fresh | stale | unknown | refused, why }. */
export async function freshOf(stack, lease, system = {}) {
  const memo = system.memo
  const cmd = memo?.cmd ?? freshCommand(lease?.worktree, system)
  if (memo && memo.cmd === undefined) memo.cmd = cmd
  if (cmd.off) return { state: 'fresh', why: 'commands.stackFresh not set' }
  if (!isText(cmd.text)) return { state: cmd.state, why: cmd.why }
  const label = nameIn(stack)
  if (!LABEL.test(label) || attempt(() => PROD.stackRefused(label, system), true)) return { state: 'unknown', why: `stack ${safeText(label).slice(0, 32)} is not a name the broker runs a command for` }
  const env = withPorts(Object.fromEntries(Object.entries(attempt(() => system.env(), {}) ?? {}).filter(([name]) => !isSecretName(name))), portsOf(stack))
  for (const key of ['SAEN_STACK_ID', 'SAEN_STACK_NAME', 'SAEN_STACK_LEAN', 'SAEN_LEASE']) delete env[key]
  Object.assign(env, { SAEN_STACK_ID: String(stack.n), SAEN_STACK_NAME: label })
  const limitMs = Number.isFinite(system.freshLimitMs) ? system.freshLimitMs : FRESH_LIMIT_MS
  const ran = await Promise.resolve().then(() => system.run(cmd.text.replaceAll('{stack}', label), { cwd: lease.worktree, env, limitMs })).catch(() => 127)
  const code = Number.isSafeInteger(ran?.code) ? ran.code : Number.isSafeInteger(ran) ? ran : 127
  if (ran?.late === true) return { state: 'unknown', why: `stopped at ${Math.round(limitMs / 100) / 10} s` }
  if (code === 0) return { state: 'fresh', why: 'exit 0' }
  if (code === 1) return { state: 'stale', why: safeText(String(ran?.first ?? '')).slice(0, WHY_MAX) || 'exit 1' }
  return { state: 'unknown', why: `exit ${code}` }
}

const sameBy = (a, b) => isObject(a) && isObject(b) && a.pid === b.pid && a.start === b.start && a.bootId === b.bootId
const memoOf = (system) => (system.memo ??= { answers: {}, held: {} })

/** Under the pool lock: the free stacks the take may hand out, or { check: <stack> } (THE TAKE). */
export function freshStep(pool, lease, system, turn) {
  const memo = memoOf(system)
  const free = pool.stacks.filter((stack) => stack.state === 'free' && turn.pick(stack)).sort((a, b) => a.n - b.n)
  if (memo.cmd === undefined && free.length === 0) return free
  memo.cmd ??= freshCommand(lease.worktree, system)
  if (memo.cmd.off) return free.slice(0, turn.want)
  const ready = pool.stacks.filter((stack) => stack.state === 'resetting' && sameBy(stack.by, turn.me) && memo.answers[stack.n]?.state === 'fresh').sort((a, b) => a.n - b.n)
  if (!isText(memo.cmd.text)) {
    for (const stack of free.filter((one) => memo.answers[one.n] === undefined)) record(pool, stack, { state: memo.cmd.state, why: memo.cmd.why }, lease, system)
    return ready
  }
  if (ready.length >= turn.want) return ready.slice(0, turn.want)
  const next = free.find((stack) => memo.answers[stack.n] === undefined)
  if (next === undefined || turn.quiet() !== undefined) return ready
  memo.held[next.n] = Number.isFinite(next.freeSince) ? next.freeSince : system.wall()
  Object.assign(next, { state: 'resetting', by: turn.me })
  return { check: { ...next } }
}

/** One answer: kept for this take, in the pool's `fresh` key, and `stack-stale` logged when it is not fresh. */
function record(pool, stack, answer, lease, system) {
  memoOf(system).answers[stack.n] = answer
  const fresh = Object.fromEntries(Object.entries(isObject(pool.fresh) ? pool.fresh : {}).filter(([, one]) => isObject(one)))
  pool.fresh = { ...fresh, [String(stack.n)]: { state: answer.state, why: answer.why, time: iso(system.wall()) } }
  if (answer.state !== 'fresh') attempt(() => system.log({ type: 'stack-stale', repo: lease.repo, lease: lease.id, reason: `stack ${nameIn(stack)} ${answer.state}: ${answer.why}` }))
}

/** The stacks this take holds `resetting` go back to free (a take that waits or fails). */
async function letGo(memo, turn, system) {
  if (!memo || Object.keys(memo.held).length === 0) return
  await turn.lock((pool) => {
    const mine = pool.stacks.filter((stack) => stack.state === 'resetting' && sameBy(stack.by, turn.me) && memo.held[stack.n] !== undefined)
    for (const stack of mine) Object.assign(stack, { state: 'free', by: undefined, freeSince: memo.held[stack.n] ?? system.wall() })
    return mine.length > 0 ? {} : { write: false }
  })
}

/** After the lock: a wait, a rejection, or one stack asked and the take run again (THE TAKE). */
export async function freshTurn(got, lease, system, turn) {
  const memo = system.memo
  if (got.check === undefined) {
    await letGo(memo, turn, system)
    const bad = Object.values(memo?.answers ?? {}).filter((one) => one.state !== 'fresh')
    if (bad.length > 0) throw new Error(`no fresh stack: ${bad.length} stale or unknown; first: ${bad[0].why}`)
    return { wait: got.wait }
  }
  const stack = got.check
  let answer = turn.quiet() === undefined ? await freshOf(stack, lease, system) : null
  if (answer?.state === 'stale' && turn.quiet() === undefined && (await turn.reset(stack.n)) !== null) answer = await freshOf(stack, lease, system)
  await turn.lock((pool) => {
    const now = pool.stacks.find((one) => one.n === stack.n)
    if (now === undefined || now.state !== 'resetting' || !sameBy(now.by, turn.me)) return { write: false }
    if (answer !== null) record(pool, now, answer, lease, system)
    if (answer?.state === 'fresh') return {}
    Object.assign(now, { state: 'free', by: undefined, freeSince: memo.held[stack.n] ?? system.wall() })
    delete memo.held[stack.n]
    return {}
  })
  try {
    return await turn.again()
  } catch (error) {
    await letGo(memo, turn, system)
    throw error
  }
}

/** True for REST_MS after stack n's start failed (THE REST). */
export function rested(pool, n, now) {
  const time = Date.parse(pool?.rests?.[String(n)]?.startFailed)
  return Number.isFinite(time) && now >= time && now - time < REST_MS
}

/** Under the pool lock after a stackUp: a failure is kept in `rests`, a success drops its rest. The exit code. */
export function restAfter(pool, n, ran, now) {
  const rests = Object.fromEntries(Object.entries(isObject(pool.rests) ? pool.rests : {}).filter(([key]) => rested(pool, key, now)))
  if (ran.code === 0) delete rests[String(n)]
  else rests[String(n)] = { startFailed: iso(now), log: typeof ran.tail === 'string' ? ran.tail : '' }
  pool.rests = rests
  return ran.code
}

/** The last TAIL_LINES lines of text, each escaped, at most TAIL_BYTES bytes (the end kept). */
function tailOf(text) {
  const lines = text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  const kept = lines.slice(-TAIL_LINES).map(safeText).join('\n')
  const bytes = Buffer.from(kept, 'utf8')
  return bytes.length <= TAIL_BYTES ? kept : bytes.subarray(bytes.length - TAIL_BYTES).toString('utf8').replace(/^\uFFFD+/, '')
}

/** Copies a child's output to the broker's stderr and keeps its last and first lines (lastLines above). */
export function lastLines(child, err = (chunk) => attempt(() => process.stderr.write(chunk))) {
  let [text, head, first] = ['', '', null]
  const streams = [child?.stdout, child?.stderr].filter((stream) => stream && typeof stream.on === 'function')
  const ended = streams.map((stream) => new Promise((done) => {
    attempt(() => stream.setEncoding('utf8'))
    stream.on('data', (chunk) => {
      err(chunk)
      text = (text + chunk).slice(-KEEP_CHARS)
      if (first === null) head = (head + chunk).slice(0, FIRST_CHARS)
      if (first === null && (head.includes('\n') || head.length >= FIRST_CHARS)) first = head.split(/\r?\n/)[0]
    })
    stream.on('end', done), stream.on('close', done), stream.on('error', done)
  }))
  return {
    tail: () => tailOf(text),
    first: () => first ?? head.split(/\r?\n/)[0],
    settle: () => new Promise((done) => {
      const timer = setTimeout(done, SETTLE_MS)
      Promise.all(ended).then(() => (clearTimeout(timer), done()))
    }).then(() => { for (const stream of streams) attempt(() => stream.unref?.()) }),
  }
}

/** What list() adds to a stack's row: { fresh?: { state, why, time }, rest?: { startFailed, until, log } } (broker-status.mjs shows them). */
export function listed(pool, stack, now) {
  const [fresh, rest] = [pool?.fresh?.[String(stack.n)], pool?.rests?.[String(stack.n)]]
  const ok = isObject(fresh) && isText(fresh.state) && Number.isFinite(Date.parse(fresh.time))
  const until = rested(pool, stack.n, now) ? iso(Date.parse(rest.startFailed) + REST_MS) : null
  return {
    ...(ok ? { fresh: { state: fresh.state, why: String(fresh.why ?? ''), time: fresh.time } } : {}),
    ...(until ? { rest: { startFailed: rest.startFailed, until, log: String(rest.log ?? '') } } : {}),
  }
}

/** A row for each rested number no pool stack has: { n, state: 'start failed' } (listed gives its rest). */
export const restRows = (pool, now) => Object.keys(isObject(pool?.rests) ? pool.rests : {})
  .filter((key) => /^[1-9]\d{0,5}$/.test(key) && rested(pool, key, now) && !pool.stacks.some((stack) => String(stack.n) === key))
  .map((key) => ({ n: Number(key), state: 'start failed', worktree: '', since: now }))
