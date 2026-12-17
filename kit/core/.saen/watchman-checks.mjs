// watchman-checks.mjs: the watchman's checks that read other repos and the machine: the daily drift, the installed
// timer against its installing repo, and the browsers of ended leases.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by watchman.mjs; it
// has no command line, and importing it runs nothing (KIT 1.9.2 below starts what it names). Each check takes the pass's context (watchman.mjs contextOf:
// system, state, now, flags, snap, find, call, io) and adds its findings with ctx.find.
//
//   drift(ctx, known)     once a day per known repo with watchman.enabled at HEAD (R20, R22, R27), everything read
//                         from HEAD with git, never the work tree. The two scripts it runs (SCRIPTS) are the
//                         watchman's own copies, the files beside watchman.mjs (the installed copy, for the timer),
//                         started with node in the repo's top folder: process-kit-check.mjs, and stack-doctor.mjs
//                         --stack <n> for an idle pool stack when commands.stackDoctor is set. A repo's own scripts
//                         are never run (R56 H1). With --dry-run nothing is run. In pair mode (sessions.mode of
//                         the default refs, read here through the pass's own git) the hook check also asks for the
//                         PAIR_ONLY entries, and that the entries of each PreToolUse guard match every tool of its
//                         HOOK_EVENTS matcher: a command guard on `Bash` alone never sees the Write tool. A guard
//                         with a part missing is named `PreToolUse (<script>: <tools>)`.
//   installStale(ctx)     each pass: every installed copy (<state>/watchman/<version>/) with its timer.json and
//                         settings.json, against HEAD of the repo timer.json names: another kit version in HEAD's
//                         .saen/process-kit.lock.json, other settings at HEAD, a gone folder or no repo named is one
//                         `watchman-install-stale` finding (owner, machine). A report: nothing is updated (R56 M2).
//   leftoverBrowsers(ctx) this user's browser processes over 10 minutes old whose environment holds SAEN_LEASE naming
//                         no live lease: one `leftover-browser` finding with the count (R56 M6). Never a signal.
//   guardRecords(ctx)     each pass (kit 1.8.8): the C1 files of guard-records.mjs in the state folder, read from the end,
//                         only what was added since the last pass (the byte offset is kept in <state>/watchman/
//                         guard-offsets.json, never a time) and at most the last 1 MiB. guard-timing.jsonl: a line whose
//                         `ms` is over half its `limit` is a `guard-slow` finding, one per guard and part. guard-
//                         refusals.jsonl: the same refusal (guard and key, per repo) 3 times within 15 minutes of each
//                         other is `refusal-repeat`; a line with `ownerOnly: true` is `owner-only`. A missing file is no
//                         finding; a line that is not JSON is skipped and counted in the pass line.
//   runLost(ctx)          a `<part>.status` of a batch check with a `start` line and no `end` line, older than this
//                         boot, whose runner is gone: one `run-lost` finding (the dead leases of runs are in watchman.mjs).
//   browsers(system)      Linux: the browser processes, each { pid, name, ageS, uid, lease }; other systems: none.
// KIT 1.9.2 (113.5): measures, lendFits, wake, epicWork, afterSettle, startDetached, findClaude, askJudge: what each
// does is THE WATCHER ACTS at the top of watchman-rules.mjs, beside the pure parts they use.
import { spawn, spawnSync } from 'node:child_process'
import { accessSync, closeSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, constants, writeSync } from 'node:fs'
import { loadavg, tmpdir, userInfo } from 'node:os'
import { basename, isAbsolute, join, normalize } from 'node:path'
import { batchPlan, behind, clip, commandRefs, HOOK_EVENTS, judgeAnswer, judgeArgs, judgeFits, judgeInput, judgeItems, measureFindings,
  judgeEnv, mergedIds, newest, parseRefs, parseTrees, passesOn, RECORD_WHAT, recordedSince, rerunTrees, startEnv, storyPlan, watchFinding, WATCH_STEPS } from './watchman-rules.mjs'

const NAME = 'watchman'
const PAIR_ONLY = ['agent-start-guard.mjs', 'ask-guard.mjs'] // their hook entries are asked for only in pair mode
const DAY_MS = 24 * 60 * 60_000
const BROWSER_AGE_S = 600
const [READ_MAX, REPEAT_N, REPEAT_MS, RECENT_MAX] = [1024 * 1024, 3, 15 * 60_000, 200]
const GUARD_FILES = Object.freeze({ timing: 'guard-timing.jsonl', refusals: 'guard-refusals.jsonl' })
const BROWSERS = /^(chrome|chromium|headless_shell|firefox)/
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,32})?$/
const LEASE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** The kit scripts the drift check runs, from the watchman's own folder. */
export const SCRIPTS = Object.freeze(Object.fromEntries([['check', 'process-kit-check.mjs'], ['doctor', 'stack-doctor.mjs']]))
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const parsed = (text) => (typeof text === 'string' ? attempt(() => JSON.parse(text)) : null)

/** See the top of this file. */
export function browsers(system) {
  if (system.platform !== 'linux') return []
  const uptime = Number(attempt(() => readFileSync('/proc/uptime', 'latin1').split(' ')[0], NaN))
  const read = (path) => attempt(() => readFileSync(path, 'latin1'), '')
  return attempt(() => readdirSync('/proc'), []).filter((one) => /^[1-9]\d*$/.test(one) && BROWSERS.test(read(`/proc/${one}/comm`).trim())).map((pid) => {
    const stat = read(`/proc/${pid}/stat`)
    const start = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19])
    const uid = Number(/^Uid:\s+(\d+)/m.exec(read(`/proc/${pid}/status`))?.[1] ?? NaN)
    const lease = read(`/proc/${pid}/environ`).split('\0').find((one) => one.startsWith('SAEN_LEASE='))?.slice(11) ?? null
    return { pid: Number(pid), name: read(`/proc/${pid}/comm`).trim(), ageS: Math.floor(uptime - start / 100), uid, lease }
  })
}

/** See the top of this file. */
export function leftoverBrowsers(ctx) {
  const live = new Set(ctx.snap.leases.map((one) => one.id))
  const left = (attempt(() => ctx.system.processes(), []) ?? []).filter((p) =>
    BROWSERS.test(p?.name ?? '') && p.uid === ctx.system.uid && p.ageS > BROWSER_AGE_S && LEASE.test(p.lease ?? '') && !live.has(p.lease))
  ctx.find('leftover-browser', left.length === 0 ? [] : [{ rule: 'leftover-browser', subject: 'browsers of ended leases', action: `${left.length} browser processes of ended leases, over 10 min old` }])
}

/** See the top of this file. */
export function installStale(ctx) {
  const { system } = ctx
  const dir = join(ctx.state, 'watchman')
  const found = []
  for (const version of attempt(() => readdirSync(dir), []).filter((name) => VERSION.test(name))) {
    const record = ctx.io.readJson(join(dir, version, 'timer.json'), null)
    if (record === null) continue
    const snapshot = ctx.io.readJson(join(dir, version, 'settings.json'), null)
    const top = record.repo
    const stale = (why) => found.push({ rule: 'watchman-install-stale', subject: `timer copy ${version}`, action: `${why}; run node .saen/watchman.mjs install again` })
    if (typeof top !== 'string' || !isAbsolute(top)) { stale('timer.json names no installing repo'); continue }
    if (!system.exists(top)) { stale(`the installing repo ${top} is gone`); continue }
    const head = attempt(() => system.git(top, ['cat-file', '-p', 'HEAD:.saen/process-kit.lock.json']))
    const kit = head?.ok ? parsed(head.text)?.kitVersion : null
    if (kit !== record.kitVersion) { stale(`kit ${version} installed, ${kit ?? 'none'} at HEAD`); continue }
    const settings = attempt(() => system.settings(top))
    if (settings?.ok !== true || JSON.stringify(settings.settings) !== JSON.stringify(snapshot)) stale('the settings at HEAD differ from the installed ones')
  }
  ctx.find('watchman-install-stale', found)
}

/** Whether a default ref's committed settings say pair; local main and master count only when origin has none. */
function inPair(system, top) {
  const git = (...args) => attempt(() => system.git(top, args))
  const there = (refs) => refs.filter((ref) => git('rev-parse', '--verify', '-q', `${ref}^{commit}`)?.ok === true)
  const remote = there(['HEAD', 'main', 'master'].map((name) => `refs/remotes/origin/${name}`))
  const refs = remote.length > 0 ? remote : there(['refs/heads/main', 'refs/heads/master'])
  return refs.some((ref) => {
    const got = git('cat-file', '-p', `${ref}:.saen/process.json`)
    return got?.ok === true && parsed(got.text)?.sessions?.mode === 'pair'
  })
}

/** Whether a hook entry's matcher takes the tool: none, '' and '*' take every tool, else a pattern of the whole name. */
const takes = (matcher, tool) => matcher === undefined || matcher === '' || matcher === '*' ||
  (typeof matcher === 'string' && matcher.length <= 1000 && attempt(() => new RegExp(`^(?:${matcher})$`).test(tool), false))

/** What .claude/settings.json's `hooks` lacks of HOOK_EVENTS, as the finding names it (HEAD's file: the fallback of a copy with no hooks.mjs). */
function missingFromHead(hooks, pair) {
  return HOOK_EVENTS.flatMap(([event, script, , matcher]) => {
    if (!pair && PAIR_ONLY.includes(script)) return []
    const mine = [hooks?.[event] ?? []].flat().filter((one) => JSON.stringify(one ?? null).includes(`.saen/${script}`))
    if (mine.length === 0) return [PAIR_ONLY.includes(script) ? `${event} (${script})` : event]
    if (!pair || event !== 'PreToolUse') return []
    const unseen = matcher.split('|').filter((tool) => !mine.some((one) => takes(one.matcher, tool)))
    return unseen.length > 0 ? [`${event} (${script}: ${unseen.join(', ')})`] : []
  })
}

/** What the kit's hook survey (hooks.mjs check: the repo's file, its local file, the user's file) lacks, as the finding names it. */
async function missingHooks(top, pair, system, read) {
  const hooks = await import('./hooks.mjs').catch(() => null)
  if (hooks === null || typeof hooks.missingHooksDetail !== 'function') return missingFromHead(parsed(read('.claude/settings.json'))?.hooks, pair)
  const got = attempt(() => hooks.missingHooksDetail(top, { home: () => system.home() }), { why: 'unreadable' })
  if (got.why !== undefined) return []
  // one name per event and script: the agent lock's guard row and its `watch` row are both under PreToolUse
  return [...new Set(got.missing.flatMap(({ event, matcher, script, file, none }) => {
    const only = PAIR_ONLY.includes(script)
    if (!pair && only) return []
    if (!none && matcher !== null && event === 'PreToolUse') return pair ? [`${event} (${script}: ${matcher.split('|').join(', ')})`] : []
    if (!none && matcher !== null) return []
    return [only || file !== '.claude/settings.json' ? `${event} (${script})` : event]
  }))]
}

/** The last bytes of a regular file from `from`, at most 1 MiB, never through a link: { text, size } or null. */
function readFrom(path, from) {
  const fd = attempt(() => openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK))
  if (fd === null) return null
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) return null
    const begin = from > stat.size ? 0 : from // a file shorter than the offset was replaced: read it whole
    const start = Math.max(begin, stat.size - READ_MAX)
    const bytes = Buffer.alloc(stat.size - start)
    readSync(fd, bytes, 0, bytes.length, start)
    return { text: bytes.toString('utf8'), size: stat.size, cut: start > begin }
  } catch { return null } finally { closeSync(fd) }
}

/** See the top of this file. */
export function guardRecords(ctx) {
  const offsets = ctx.io.readJson(join(ctx.state, 'watchman', 'guard-offsets.json'), {})
  const next = { recent: [] }
  const found = []
  let skipped = 0
  const lines = (name) => {
    const got = readFrom(join(ctx.state, GUARD_FILES[name]), Number.isSafeInteger(offsets?.[name]) ? offsets[name] : 0)
    if (got === null) { next[name] = 0; return [] }
    let text = got.text
    if (got.cut) text = text.slice(text.indexOf('\n') + 1 || text.length) // a cut first line
    const end = text.lastIndexOf('\n') + 1 // a last line still being written waits for the next pass
    next[name] = got.size - Buffer.byteLength(text.slice(end))
    return text.slice(0, end).split('\n').filter((line) => line !== '').flatMap((line) => {
      const one = parsed(line)
      if (one === null || typeof one !== 'object' || Array.isArray(one)) { skipped += 1; return [] }
      return [one]
    })
  }
  const slow = new Map()
  for (const one of lines('timing')) {
    if (!(Number(one.limit) > 0) || !(Number(one.ms) > Number(one.limit) / 2) || typeof one.guard !== 'string') continue
    const key = `${one.repo}\0${one.guard}\0${one.part}`
    if (!slow.has(key) || slow.get(key).ms < one.ms) slow.set(key, one)
  }
  for (const one of slow.values()) {
    found.push({ rule: 'guard-slow', subject: `${one.guard} ${one.part ?? ''}`.trim(), repo: typeof one.repo === 'string' ? one.repo : undefined, action: `${one.guard} ${one.part ?? ''} took ${one.ms} ms of its ${one.limit} ms limit`.replace('  ', ' ') })
  }
  const asked = [...(Array.isArray(offsets?.recent) ? offsets.recent : []), ...lines('refusals').map((one) => ({ t: Date.parse(one.time), repo: one.repo, guard: one.guard, key: one.key, owner: one.ownerOnly === true }))]
    .filter((one) => Number.isFinite(one.t) && typeof one.guard === 'string')
  const groups = new Map()
  for (const one of asked) {
    const id = `${one.repo}\0${one.guard}\0${one.key}`
    groups.set(id, [...(groups.get(id) ?? []), one])
  }
  const top = Math.max(0, ...asked.map((one) => one.t)) // the newest record, never this machine's clock (a clock that moved back)
  for (const list of groups.values()) {
    list.sort((a, b) => a.t - b.t)
    const [first] = list
    const repo = typeof first.repo === 'string' ? first.repo : undefined
    const subject = `${first.guard} ${first.key ?? ''}`.trim()
    if (list.some((one) => one.owner)) found.push({ rule: 'owner-only', subject, repo, action: `${first.guard} refused ${first.key ?? ''}, which only the owner can pass`.replace('  ', ' ') })
    if (list.some((one, at) => at + REPEAT_N - 1 < list.length && list[at + REPEAT_N - 1].t - one.t <= REPEAT_MS)) {
      found.push({ rule: 'refusal-repeat', subject, repo, action: `${first.guard} refused ${first.key ?? ''} ${REPEAT_N} times within 15 min`.replace('  ', ' ') })
    }
    next.recent.push(...list.filter((one) => one.t > top - REPEAT_MS).slice(-RECENT_MAX))
  }
  next.recent = next.recent.slice(-RECENT_MAX)
  if (skipped > 0) ctx.system.out(`watchman: guard records: ${skipped} lines skipped (not JSON)\n`)
  ctx.find(['guard-slow', 'refusal-repeat', 'owner-only'], found)
  if (!ctx.flags.dryRun) attempt(() => ctx.io.writeOwn(ctx.io.ownDir('watchman', true), 'guard-offsets.json', JSON.stringify(next)))
}

/** See the top of this file. */
export function runLost(ctx) {
  const { system } = ctx
  const boot = attempt(() => system.bootMs?.(), null)
  const found = []
  if (Number.isFinite(boot)) {
    const root = attempt(() => system.tmpdir?.(), null) ?? tmpdir()
    for (const folder of attempt(() => readdirSync(root), []).filter((name) => /^saen-batch-[A-Za-z0-9]+$/.test(name))) {
      for (const name of attempt(() => readdirSync(join(root, folder)), []).filter((one) => /^[a-z][a-z0-9-]*\.status$/.test(one))) {
        const path = join(root, folder, name)
        const stat = system.lstat(path)
        const text = attempt(() => readFileSync(path, 'utf8'), '')
        if (!stat?.isFile() || stat.uid !== system.uid || stat.mtimeMs >= boot || !/^start \d+ \d+$/m.test(text) || /^end \d+ \d+$/m.test(text)) continue
        const part = name.slice(0, -7)
        found.push({ rule: 'run-lost', subject: `${folder}/${name}`, action: `batch ${part} was killed by a reboot; start it again: node .saen/batch-check.mjs --epic <epic folder>` })
      }
    }
  }
  ctx.find('run-lost', found)
}

/** See the top of this file. */
export async function drift(ctx, known) {
  const { system, now, flags } = ctx
  const today = new Date(now).toISOString().slice(0, 10)
  const days = ctx.io.readJson(join(ctx.state, 'watchman', 'drift.json'), {})
  const found = []
  const rules = ['drift-kit-check', 'drift-kit-behind', 'drift-commands-empty', 'drift-command-missing', 'doctor-failed', 'guard-layer-missing', 'hooks-missing', 'guard-overrides']
  const repos = []
  for (const [repo, paths] of known) {
    if (days[repo] === today) continue
    const top = [...paths].find((path) => system.exists(path))
    if (top === undefined) { system.err(`${NAME}: ${repo}: no folder of it is here; its drift check is skipped\n`); continue }
    const read = (path) => { const got = attempt(() => system.git(top, ['cat-file', '-p', `HEAD:${path}`])); return got?.ok ? got.text : null }
    const settings = attempt(() => system.settings(top))
    if (settings?.ok !== true || settings.settings?.watchman?.enabled !== true) continue
    repos.push({ repo, top, read, settings: settings.settings, version: parsed(read('.saen/process-kit.lock.json'))?.kitVersion })
  }
  const versions = repos.map((one) => one.version)
  const pool = (await ctx.call('stacks', 'list')) ?? []
  const overrides = (attempt(() => readFileSync(join(ctx.state, 'guard-overrides.jsonl'), 'utf8'), '') ?? '').split('\n').map(parsed)
  const own = (key, args, top) => (flags.dryRun ? null : system.node(join(system.here(), SCRIPTS[key]), args, top)) // never the repo's file
  for (const { repo, top, read, settings, version } of repos) {
    const lead = (rule, subject, action) => found.push({ rule, subject, repo, action })
    const kitCheck = read('.saen/process-kit-check.mjs') !== null ? own('check', [], top) : null
    if (kitCheck !== null && kitCheck?.status !== 0) lead('drift-kit-check', 'process-kit-check', 'process-kit-check.mjs fails')
    if (behind(version, versions)) lead('drift-kit-behind', 'kit version', `kit ${version}, ${newest(versions)} seen on this machine`)
    const layers = parsed(read('.saen/process.json'))?.layers
    const guard = Array.isArray(layers) && layers.includes('guard')
    if (!guard) lead('guard-layer-missing', 'guard layer', '.saen/process.json leaves out the guard layer')
    const why = parsed(read('.saen/process.json'))?.settingsSilenced?.['broker.commands']
    const silenced = typeof why === 'string' && why.length >= 10 && why.length <= 300
    if (guard && !silenced && !(settings.broker?.commands?.length > 0)) lead('drift-commands-empty', 'broker.commands', 'broker.commands is empty while the guard layer is on')
    const pkg = parsed(read('package.json'))
    for (const [key, text] of Object.entries(settings.commands ?? {})) {
      if (typeof text !== 'string') continue
      const { files, scripts } = commandRefs(text)
      for (const file of files) if (read(normalize(file)) === null) lead('drift-command-missing', `commands.${key}`, `names ${file}, not at HEAD`)
      for (const name of scripts) if (typeof pkg?.scripts?.[name] !== 'string') lead('drift-command-missing', `commands.${key}`, `npm run ${name}: no such script at HEAD`)
    }
    const idle = pool.find((one) => one?.repo === repo && one.state === 'free')
    const doctor = typeof settings.commands?.stackDoctor === 'string' && idle ? own('doctor', ['--stack', String(idle.stack)], top) : null
    if (doctor !== null && doctor?.status !== 0) lead('doctor-failed', `stack ${idle.stack}`, 'stack-doctor.mjs failed')
    const missing = await missingHooks(top, inPair(system, top), system, read)
    if (missing.length > 0) lead('hooks-missing', 'hook entries', `missing: ${missing.join(', ')}`)
    const day = overrides.filter((one) => one?.repo === repo && now - Date.parse(one.time) < DAY_MS)
    const owner = [...new Set(day.filter((one) => one.ownerOnly === true).map((one) => String(one.pattern).slice(0, 80)))] // R111: named apart
    if (day.length > 0) lead('guard-overrides', 'guard overrides', `${day.length} in 24 h${owner.length > 0 ? `; owner-only: ${owner.join(', ')}` : ''}`)
    days[repo] = today
  }
  ctx.find(repos.length > 0 ? rules : [], found)
  if (!flags.dryRun && repos.length > 0) attempt(() => ctx.io.writeOwn(ctx.io.ownDir('watchman', true), 'drift.json', JSON.stringify(days)))
}

// ── kit 1.9.2 (story 113.5): the measures, the epic's work, the lead's lines, the judgement ──────────────────────────
const [MIN, GIB, GAP_MAX, JUDGE_DAY_MAX, APPEND] = [60_000, 1024 ** 3, 15 * 60_000, 48, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW]
const label = (one) => `${one.class} '${one.what}'`
const git = (ctx, top, args) => attempt(() => ctx.system.git(top, args)) ?? { ok: false, text: '' }
const clean = (ctx, top) => { const got = git(ctx, top, ['status', '--porcelain']); return got.ok && got.text.trim() === '' }
const appendText = (path, text) => { const fd = openSync(path, APPEND, 0o600); try { writeSync(fd, text) } finally { closeSync(fd) } }
const mtimeOf = (ctx, lease) => ctx.system.lstat(join(ctx.state, 'progress', `${lease.id}.txt`))?.mtimeMs
const silentMs = (ctx, lease, used, at = mtimeOf(ctx, lease)) => (Number.isFinite(at) ? ctx.now - at : Number.isFinite(used) && used < 0.05 ? ctx.now - lease.since : 0)
const usedOf = (ctx, lease) => (typeof ctx.mods.caps?.cpuUsed === 'function' ? attempt(() => ctx.mods.caps.cpuUsed(lease, ctx.sys(ctx.mods.caps))) : null)
/** The epic folder of a worktree: its docs/epics/<n>-… for the number its folder name starts with; else null. */
export const epicOfTree = (tree, n = /^(\d{1,4})[-.]/.exec(basename(String(tree ?? '')))?.[1]) => (n && isAbsolute(String(tree))
  ? attempt(() => readdirSync(join(tree, 'docs', 'epics')), []).find((one) => one.startsWith(`${n}-`) && /^[A-Za-z0-9._-]+$/.test(one)) ?? null : null)

/** `node <script> <args>` in cwd, detached, output to `log`, no shell, env startEnv: { ok, pid } or { ok: false, why }. */
export function startDetached(script, args, cwd, log, fd = attempt(() => openSync(log, APPEND, 0o600))) {
  if (fd === null) return { ok: false, why: 'its log cannot be opened' }
  try { const child = spawn(process.execPath, [script, ...args], { cwd, detached: true, shell: false, env: startEnv(process.env), stdio: ['ignore', fd, fd] }); child.on('error', () => {}); child.unref(); return { ok: true, pid: child.pid } } catch (error) { return { ok: false, why: String(error?.message ?? error) } } finally { closeSync(fd) }
}
/** The `claude` program: on PATH, else in <home>/.local/bin (the timer's PATH is short); null when there is none. */
export const findClaude = (home = attempt(() => userInfo().homedir, '/')) => [...(process.env.PATH ?? '').split(':'), join(home, '.local', 'bin')]
  .filter((one) => isAbsolute(one)).map((one) => join(one, 'claude')).find((path) => attempt(() => (accessSync(path, constants.X_OK), true), false)) ?? null
/** Asks `claude` once, input on stdin, in `dir`, env judgeEnv: { ok, text } or { ok: false, why }. */
export function askJudge({ prompt, input, dir }, claude = findClaude()) {
  if (claude === null) return { ok: false, why: 'no claude program' }
  const ran = spawnSync(claude, judgeArgs(prompt), { cwd: dir, env: judgeEnv(process.env), input, encoding: 'utf8', timeout: 180_000, maxBuffer: 64 * 1024, shell: false, stdio: ['pipe', 'pipe', 'ignore'] })
  return ran.error || ran.status !== 0 ? { ok: false, why: ran.error?.code ?? `exit ${ran.status}` } : { ok: true, text: ran.stdout }
}

/** See the top of this file. */
export function measures(ctx) {
  const { snap, now } = ctx
  const [kept, day] = [ctx.io.readJson(join(ctx.state, 'watchman', 'measures.json'), {}) ?? {}, new Date(now).toISOString().slice(0, 10)]
  const gap = Number.isFinite(kept.at) && kept.at <= now ? Math.min(now - kept.at, GAP_MAX) : GAP_MAX
  const idle = kept.day === day && kept.idle && typeof kept.idle === 'object' ? { ...kept.idle } : {}
  const used = new Map(snap.leases.map((one) => [one.id, usedOf(ctx, one)]))
  ctx.find(['idle-wait', 'booked-unused', 'run-stalled', 'stack-wait'], measureFindings({ queue: snap.queue, leases: snap.leases, free: snap.free, now, gap, idle, used: (one) => used.get(one.id), silent: (one) => silentMs(ctx, one, used.get(one.id)) }))
  ctx.idleWait = Object.fromEntries(Object.entries(idle).map(([repo, minutes]) => [repo, Math.round(minutes * 10) / 10]))
  const dir = ctx.flags.dryRun ? null : attempt(() => ctx.io.ownDir('watchman', true))
  const lost = [...(ctx.io.readJson(join(ctx.state, 'watchman', 'lost.json'), []) ?? []), ...(ctx.lost ?? []).map(({ repo, worktree, what }) => ({ repo, worktree, what }))] // kept for the next full pass (M5)
  if (dir !== null) for (const [name, value] of [['measures.json', { at: now, day, idle }], ['idle-wait.json', ctx.idleWait], ['lost.json', lost.slice(-50)]]) attempt(() => ctx.io.writeOwn(dir, name, JSON.stringify(value)))
}

/** See the top of this file. */
export function lendFits(ctx, wait, settings, caps = ctx.mods.caps) {
  if (wait?.scoped !== true || settings?.broker?.lend === 'off' || ctx.snap.caps?.on !== true || ctx.snap.leases.length === 0) return false
  return ['lendRoom', 'cpuUsed', 'machineCpus', 'reserveOf'].every((fn) => typeof caps?.[fn] === 'function') && attempt(() => {
    const [sys, memory, cpus] = [ctx.sys(caps), ctx.system.memory(), caps.machineCpus()]
    const room = caps.lendRoom({ leases: ctx.snap.leases, held: 0, limits: { cpus, ...caps.reserveOf(settings, cpus, memory.total / GIB) }, load: (ctx.system.loadavg ?? loadavg)()[0], memory },
      (one) => ({ cpu: caps.cpuUsed(one, sys), mem: typeof caps.useOf === 'function' ? caps.useOf(one, sys) : null }))
    return room.cpu >= wait.cpu.min && room.mem >= wait.mem.min
  }, false)
}
/** See the top of this file. */
export function wake(ctx, path = join(ctx.state, 'leases', `.watchman-wake-${process.pid}`)) {
  try { closeSync(openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)); ctx.system.unlink(path); return { ok: true, action: 'woke the waiting runs' } } catch (error) { return { ok: false, action: `no wake (${error?.code ?? 'error'})` } }
}
const REFS = ['for-each-ref', '--sort=-committerdate', '--count=200', '--format=%(refname:short) %(objectname) %(committerdate:unix)', 'refs/heads']
const ancestor = (ctx, top, a, b) => git(ctx, top, ['merge-base', '--is-ancestor', a, b]).ok
const HEX = /^[0-9a-f]{40,64}$/
const keep = (ctx, name, value) => !ctx.flags.dryRun && attempt(() => ctx.io.writeOwn(ctx.io.ownDir('watchman', true), name, JSON.stringify(value)))
function batchCheck(ctx, w) {
  const { ran, ranRed, redAt, never, cancelled } = batchPlan(w.lines, w.epic, w.commit)
  const [short, at] = [w.commit.slice(0, 12), (rule, subject, ids) => w.found.push(watchFinding(rule, w.repo, w.epic, subject, ids))]
  for (const part of cancelled) w.found.push({ rule: 'part-cancelled', subject: `${w.epic} ${short} ${part}`, repo: w.repo, action: `${part} was stopped by a signal before it ran on ${short}; not started again` })
  if (ranRed.length > 0) { // a part that ran red is never run again on this commit
    const started = w.live.some((one) => /^fix/i.test(String(one.what))) || w.branches.slice(0, 20).some((b) => b.time * 1000 > redAt &&
      (b.name.startsWith('fix/') || (b.commit !== w.commit && ancestor(ctx, w.top, w.commit, b.commit))))
    if (ctx.now - redAt >= 10 * MIN && !started) at('batch-red-nofix', `${w.epic} ${short}`, ranRed)
  } else if (never.length > 0) w.rerun(`${w.epic} ${short}`, w.commit, ['--parts', ran.join(',')], `${never.join(', ')} never ran on ${short}`, null, never)
}
function storyWork(ctx, w) {
  const tip = w.recorded ? w.branches.slice(0, 30).find((b) => !/^(story|fix)\//.test(b.name) && (b.commit === w.commit || ancestor(ctx, w.top, w.commit, b.commit)))?.commit : undefined
  if (tip === undefined) return
  const read = (path) => { const got = git(ctx, w.top, ['cat-file', '-p', `${tip}:${path}`]); return got.ok ? got.text : '' }
  const [folder, merges] = [`docs/epics/${w.epic}`, git(ctx, w.top, ['log', '--merges', '--format=%s', '-n', '1000', tip]).text]
  const named = mergedIds(merges)
  const stories = git(ctx, w.top, ['ls-tree', '--name-only', tip, `${folder}/stories/`]).text.split('\n').flatMap((path) => {
    const id = /\/STORY-(\d{1,4}\.\d{1,3}[a-z]?)-[^/]*\.md$/.exec(path)?.[1]
    const branch = w.branches.find((b) => b.name === `story/${id}` || b.name.startsWith(`story/${id}-`))
    const merged = merges.includes(`'story/${id}'`) || merges.includes(`'story/${id}-`) || named.has(id) || (branch !== undefined && ancestor(ctx, w.top, branch.commit, tip))
    return id === undefined ? [] : [{ id, text: read(path), started: branch !== undefined, merged, branch }]
  })
  const plan = storyPlan(read(`${folder}/BATCHES.md`), stories, w.settings.workers?.max ?? 4)
  if (plan.first.length > 0) w.found.push(watchFinding('batch-no-builder', w.repo, w.epic, `${w.epic} batch ${plan.next}`, plan.first))
  if (plan.more.length > 0) w.found.push(watchFinding('slots-free', w.repo, w.epic, `${w.epic} ${plan.more.join(',')}`, plan.more))
  for (const s of stories.filter((one) => plan.inflight.includes(one.id))) { // records pass on its tip, nothing of it runs: a merge turn
    const tree = w.list.find((one) => one.branch === `refs/heads/${s.branch.name}`)
    if (!tree || w.live.some((one) => one.worktree === tree.path) || !clean(ctx, tree.path)) continue
    if (passesOn(w.records(s.id), tree.head)) w.found.push(watchFinding('record-wait', w.repo, w.epic, `merge ${s.id}`, [s.id]))
  }
}
function recordWaits(ctx, w, memory) {
  const [waits, ran] = [memory.waits ??= {}, memory.ran ??= []]
  for (const wait of w.settings.watchman?.fix === 'off' ? [] : ctx.snap.queue.filter((one) => one.repo === w.repo && one.class === 'builder' && RECORD_WHAT.test(String(one.what)))) {
    const [epic, head] = [epicOfTree(wait.worktree), git(ctx, wait.worktree, ['rev-parse', 'HEAD']).text.trim()]
    if (epic === null || ctx.now - wait.arrival < 10 * MIN || !HEX.test(head) || ran.includes(`${wait.worktree} ${wait.what} ${head}`) || !clean(ctx, wait.worktree)) continue
    waits[wait.id] ??= { repo: w.repo, worktree: wait.worktree, what: wait.what, head, time: ctx.now }
    w.found.push(watchFinding('record-wait', w.repo, epic, `record ${wait.id}`, [RECORD_WHAT.exec(wait.what)[1]]))
  }
  const here = [...ctx.snap.queue, ...ctx.snap.leases]
  for (const [id, one] of Object.entries(waits).filter(([, one]) => one.repo === w.repo)) {
    if (here.some((l) => l.id === id)) continue
    delete waits[id] // one try
    const [story, part] = RECORD_WHAT.exec(one.what).slice(1)
    if (ctx.now - one.time > DAY_MS || typeof w.checks?.read !== 'function' || recordedSince(w.records(story), one.what, one.head, one.time) || !w.list.some((t) => t.path === one.worktree) || here.some((l) => l.worktree === one.worktree && l.what === one.what)) continue
    const fix = () => {
      if (git(ctx, one.worktree, ['rev-parse', 'HEAD']).text.trim() !== one.head || !clean(ctx, one.worktree)) return { ok: false, action: 'the worktree moved or is not clean' }
      const command = attempt(() => ctx.system.settings(one.worktree))?.settings?.commands?.[part === 'units' ? 'unitAll' : 'unitShared']
      if (typeof command !== 'string' || command === '') return { ok: false, action: 'its unit command is not set' }
      ran.push(`${one.worktree} ${one.what} ${one.head}`), keep(ctx, 'records.json', { waits, ran: ran.slice(-200) })
      return started(ctx, join(one.worktree, '.saen', 'broker.mjs'), ['run', '--record', 'own-tests', '--story', story, '--class', 'builder', '--what', one.what, '--', 'bash', '-c', command], one.worktree, `record-${one.what}`)
    }
    w.found.push({ rule: 'record-run', subject: `${one.what} ${one.head.slice(0, 12)}`, repo: w.repo, action: 'start the units record', fix })
  }
}
function started(ctx, script, args, cwd, name) {
  if (!ctx.system.exists(script) || typeof ctx.system.start !== 'function') return { ok: false, action: `${basename(script)} cannot be started here` }
  const got = ctx.system.start(script, args, cwd, join(ctx.io.ownDir('watchman', true), `${name.replace(/[^A-Za-z0-9._-]/g, '-')}.log`))
  return got?.ok ? { ok: true, action: `started ${basename(script)} (pid ${got.pid})` } : { ok: false, action: got?.why ?? 'not started' }
}
/** Full passes: each known repo's epics with work in the last 24 h (batch records) or a live run. See the top of this file. */
export function epicWork(ctx, known) {
  const { system, snap, now, mods: { batches } } = ctx
  const [found, reruns, memory, lostAll] = [[], ...['reruns.json', 'records.json'].map((name) => ctx.io.readJson(join(ctx.state, 'watchman', name), {}) ?? {}), ctx.io.readJson(join(ctx.state, 'watchman', 'lost.json'), []) ?? []]
  for (const [repo, paths] of known) {
    const [top, live, lost] = [[...paths].find((path) => system.exists(path)), [...snap.leases, ...snap.queue].filter((one) => one.repo === repo), [lostAll].flat().filter((one) => one?.repo === repo && /^batch [a-z]/.test(String(one.what)))]
    const lines = top === undefined || typeof batches?.readBatches !== 'function' ? [] : attempt(() => batches.readBatches({}, { ...ctx.sys(batches), cwd: () => top }), []) ?? []
    const epics = new Map(lines.filter((line) => now - Date.parse(line.time) < DAY_MS).map((line) => [line.epic, line.commit]))
    const recorded = new Set(epics.keys())
    for (const one of live.filter((l) => epicOfTree(l.worktree) !== null && !epics.has(epicOfTree(l.worktree)))) {
      const head = git(ctx, one.worktree, ['rev-parse', 'HEAD']).text.trim()
      if (HEX.test(head)) epics.set(epicOfTree(one.worktree), head)
    }
    if (top === undefined || (epics.size + lost.length === 0 && !Object.values(memory.waits ?? {}).some((one) => one.repo === repo))) continue // no epic work here
    if (!ctx.worktrees.has(repo)) ctx.worktrees.set(repo, top) // its own watchman.fix decides (H1)
    const checks = ctx.mods.records
    const w = { repo, top, settings: attempt(() => system.settings(top))?.settings ?? {}, lines, live, found, list: parseTrees(git(ctx, top, ['worktree', 'list', '--porcelain']).text), branches: parseRefs(git(ctx, top, REFS).text), checks,
      records: (story) => (typeof checks?.read === 'function' ? attempt(() => checks.read({ story }, { ...ctx.sys(checks), cwd: () => top }), []) ?? [] : []) }
    w.rerun = (subject, commit, args, text, tree, never = []) => {
      const key = `${repo} ${subject}`
      if (reruns[key] !== undefined && never.length > 0 && now - reruns[key] >= 10 * MIN) found.push(watchFinding('batch-red-nofix', repo, subject.split(' ')[0], subject, never)) // red again after its re-run (M3)
      if (reruns[key] !== undefined || found.some((f) => f.rule === 'part-never-ran' && f.subject === subject && f.repo === repo) || live.some((one) => /^batch /.test(String(one.what)))) return
      const fix = () => {
        const at = reruns[key] === undefined ? (tree ? [{ path: tree, head: commit }] : rerunTrees(w.list)).find((one) => one.head === commit && clean(ctx, one.path)) : undefined
        if (at === undefined) return { ok: false, action: `no clean worktree at ${commit.slice(0, 12)}, or started already` }
        reruns[key] = now
        keep(ctx, 'reruns.json', Object.fromEntries(Object.entries(reruns).filter(([, t]) => now - t < 7 * DAY_MS)))
        return started(ctx, join(at.path, '.saen', 'batch-check.mjs'), ['--epic', subject.split(' ')[0], ...args], at.path, `rerun-${subject}`)
      }
      found.push({ rule: 'part-never-ran', subject, repo, action: text, fix })
    }
    for (const one of lost) { // a reboot: the complete check, once per worktree commit (H2)
      const [epic, head] = [epicOfTree(one.worktree), git(ctx, one.worktree, ['rev-parse', 'HEAD']).text.trim()]
      if (epic !== null && HEX.test(head) && !lines.some((l) => l.epic === epic && l.commit === head && l.exit !== 0 && l.ranS >= 1)) w.rerun(`${epic} ${head.slice(0, 12)}`, head, [], `${one.what} was killed by a reboot`, one.worktree)
    }
    for (const [epic, commit] of epics) for (const step of [batchCheck, storyWork]) attempt(() => step(ctx, { ...w, epic, commit, recorded: recorded.has(epic) }))
    attempt(() => recordWaits(ctx, w, memory))
  }
  ctx.find(['part-never-ran', 'part-cancelled', 'batch-red-nofix', 'batch-no-builder', 'slots-free', 'record-wait', 'record-run'], found)
  keep(ctx, 'records.json', memory), keep(ctx, 'lost.json', [])
}

/** See the top of this file. opened: [{ id, rule, repo, finding }], the incidents this pass opened. */
export async function afterSettle(ctx, opened, prompt) {
  for (const one of opened.filter((o) => WATCH_STEPS[o.rule] && o.finding?.watch && /^watch: /.test(String(o.finding.action)))) {
    const [dir, text] = [join(ctx.state, 'drive', one.repo, one.finding.watch.epic), `${one.finding.action}\n`]
    const stat = ctx.system.lstat(dir)
    if (stat?.isDirectory() && stat.uid === ctx.system.uid && attempt(() => (appendText(join(dir, 'watch'), text), true), false)) ctx.system.out(`watchman: ${text}`)
  }
  const { system, flags, now } = ctx
  if (flags.dryRun || flags.quick || typeof system.judge !== 'function' || ctx.settings.watchman?.fix === 'off') return null
  const [dir, room] = [ctx.io.ownDir('watchman', true), join(ctx.state, 'watchman', 'judge')]
  const asking = judgeItems(ctx.current ?? opened, ctx.io.readJson(join(dir, 'judge.json'), {}), now, JUDGE_DAY_MAX) // this pass's findings, open before or now (M6)
  if (asking === null) return null // nothing to judge: no agent
  if (typeof system.judgeProgram === 'function' && system.judgeProgram() === null) return (system.out('watchman: judge: no claude program found; nothing asked\n'), null) // M1
  const { items } = asking
  ctx.io.writeOwn(dir, 'judge.json', JSON.stringify(asking.kept)) // before the agent: never asked twice
  attempt(() => mkdirSync(room, { mode: 0o700 }))
  const input = judgeInput(items.map((one) => ({ id: one.id, rule: one.rule, nums: one.finding.nums })))
  const got = await Promise.resolve().then(() => system.judge({ prompt, input, dir: room })).catch((error) => ({ ok: false, why: String(error?.message ?? error) }))
  const answer = got?.ok ? judgeAnswer(got.text, items.map((one) => one.id)) : { ok: false, why: `no answer (${got?.why ?? '?'})` }
  const done = answer.ok ? await act(ctx, answer, items.find((one) => one.id === answer.id)) : { ok: false, action: answer.why }
  const entry = { time: new Date(now).toISOString(), ids: items.map((one) => one.id), action: answer.action ?? null, id: answer.id ?? null, ok: done.ok, result: clip(done.action) }
  attempt(() => appendText(join(dir, 'judge.jsonl'), `${JSON.stringify(entry)}\n`))
  system.out(`watchman: judge ${answer.ok ? `${answer.action} ${answer.id}` : 'refused'}: ${done.ok ? 'done' : 'nothing done'} (${clip(done.action)})\n`)
  return entry
}
/** Runs the agent's answer when the live state still fits it (watchman-rules.mjs judgeFits); anything else does nothing. */
async function act(ctx, { action, id }, item, fresh = null) {
  fresh = (await ctx.call('broker', 'snapshot')) ?? ctx.snap
  const [target, by] = [item.finding.target ?? {}, (list, key) => list.find((one) => one.id === key)]
  const [wait, lease] = [by(fresh.queue, target.wait), by(fresh.leases, target.lease)]
  const repo = (one) => ctx.repoSettings(one?.repo ?? item.repo) // each target's own repo decides (H1)
  const idle = lease ? ((await ctx.call('idle', 'review', { ...fresh, leases: [lease] }, repo(lease))) ?? []).some((one) => (one?.lease?.id ?? one?.lease) === lease.id && ['report', 'stop'].includes(one.act)) : false
  const live = { wait, lease, idle, off: [item, wait, lease].some((one) => one && repo(one).watchman?.fix === 'off'), capsOn: fresh.caps?.on === true, stackPool: typeof repo(wait).commands?.stackUp === 'string' }
  if (!judgeFits(action, live)) return { ok: false, action: `${action} does not fit the live state of ${id}` }
  const run = { none: () => ({ ok: true, action: 'nothing, as answered' }), 'tell-lead': () => ctx.acts.lead(item.repo, id), wake: () => wake(ctx), 'give-back': () => ctx.acts.giveBack(wait),
    'start-stack': () => ctx.sweepOnce().then((all) => ({ ok: true, action: `sweep: ${all.length} actions` })),
    'stop-idle': () => ctx.call('idle', 'stop', lease).then((got) => ({ ok: got?.stopped === true, action: got?.stopped ? `stopped ${label(lease)}` : got?.why ?? 'stop failed' })) }
  return run[action]()
}
