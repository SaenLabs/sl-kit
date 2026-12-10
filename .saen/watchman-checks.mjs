// watchman-checks.mjs: the watchman's checks that read other repos and the machine: the daily drift, the installed
// timer against its installing repo, and the browsers of ended leases.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by watchman.mjs; it
// has no command line, and importing it runs nothing. Each check takes the pass's context (watchman.mjs contextOf:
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
//   browsers(system)      Linux: the browser processes, each { pid, name, ageS, uid, lease }; other systems: none.
import { readdirSync, readFileSync } from 'node:fs'
import { isAbsolute, join, normalize } from 'node:path'
import { behind, commandRefs, HOOK_EVENTS, newest } from './watchman-rules.mjs'

const NAME = 'watchman'
const PAIR_ONLY = ['agent-start-guard.mjs', 'ask-guard.mjs'] // their hook entries are asked for only in pair mode
const DAY_MS = 24 * 60 * 60_000
const BROWSER_AGE_S = 600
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

/** What .claude/settings.json's `hooks` lacks of HOOK_EVENTS, as the finding names it. */
function missingHooks(hooks, pair) {
  return HOOK_EVENTS.flatMap(([event, script, , matcher]) => {
    if (!pair && PAIR_ONLY.includes(script)) return []
    const mine = [hooks?.[event] ?? []].flat().filter((one) => JSON.stringify(one ?? null).includes(`.saen/${script}`))
    if (mine.length === 0) return [PAIR_ONLY.includes(script) ? `${event} (${script})` : event]
    if (!pair || event !== 'PreToolUse') return []
    const unseen = matcher.split('|').filter((tool) => !mine.some((one) => takes(one.matcher, tool)))
    return unseen.length > 0 ? [`${event} (${script}: ${unseen.join(', ')})`] : []
  })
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
    if (guard && !(settings.broker?.commands?.length > 0)) lead('drift-commands-empty', 'broker.commands', 'broker.commands is empty while the guard layer is on')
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
    const missing = missingHooks(parsed(read('.claude/settings.json'))?.hooks, inPair(system, top))
    if (missing.length > 0) lead('hooks-missing', 'hook entries', `missing: ${missing.join(', ')}`)
    const count = overrides.filter((one) => one?.repo === repo && now - Date.parse(one.time) < DAY_MS).length
    if (count > 0) lead('guard-overrides', 'guard overrides', `${count} in 24 h`)
    days[repo] = today
  }
  ctx.find(repos.length > 0 ? rules : [], found)
  if (!flags.dryRun && repos.length > 0) attempt(() => ctx.io.writeOwn(ctx.io.ownDir('watchman', true), 'drift.json', JSON.stringify(days)))
}
