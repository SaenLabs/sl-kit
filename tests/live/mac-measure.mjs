/**
 * mac-measure.mjs — what the macOS proof scenes (tests/live/mac1-*.mjs to mac5-*.mjs, kit 1.9.6) read from a Mac, and
 * the readers of what macOS prints. The readers are plain functions of text (tested on Linux in
 * tests/kit/process-kit-mac-proof.test.mjs); the programs they read are macOS's own, with list arguments, no shell:
 *
 *   /bin/ps -A -o pid=,pgid=,nice=,%cpu=,command=   BSD ps: every process, its group, nice value, CPU share and command
 *   /usr/bin/top -l 2 -n 0 -s 1                     two samples a second apart; the second's `CPU usage:` line counts
 *   /usr/bin/pmset -g assertions                    the power assertions, listed by owning process (`pid <n>(<name>):`)
 *   /bin/launchctl print gui/<uid>/<label>          a LaunchAgent's state (`runs = <n>`, `last exit code = <n>`)
 *   /usr/bin/vm_stat                                the page counts (free memory for a scene's floor)
 *
 * This file imports nothing of scene.mjs (scene.mjs imports vmAvailableGb from here).
 */
import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

export const NOT_MAC = 'RESULT: SKIP not a Mac'
export const PS_ARGS = Object.freeze(['-A', '-o', 'pid=,pgid=,nice=,%cpu=,command='])
/** The kit's LaunchAgent label (story 117.2) and the form of a test label (SAEN_WATCHMAN_LABEL). */
export const REAL_LABEL = 'io.saenlabs.kit.watchman'
export const LABEL_FORM = /^io\.saenlabs\.kit\.watchman(\.[a-z0-9-]{1,32})?$/
export const PROOF_LABEL = /^io\.saenlabs\.kit\.watchman\.proof-[0-9a-f]{6}$/

/** True on a Mac; elsewhere prints `RESULT: SKIP not a Mac`, sets exit code 3 and gives false. */
export function macOnly(platform = process.platform, write = (text) => process.stdout.write(text)) {
  if (platform === 'darwin') return true
  write(`${NOT_MAC}\n`)
  process.exitCode = 3
  return false
}

/** A program to its end (at most `ms`): { status, out, err } ('' for an unread stream; status null when it did not run). */
export function runText(file, args, { ms = 30_000, env, cwd } = {}) {
  const ran = spawnSync(file, args, { encoding: 'utf8', timeout: ms, env, cwd, maxBuffer: 16 * 1024 * 1024 })
  return { status: ran.status, out: ran.stdout ?? '', err: `${ran.stderr ?? ''}${ran.error ? ` ${ran.error.message}` : ''}` }
}

/** The same, started now and read later (it runs beside a program run to its end): a promise of { status, out, err }. */
export function runLater(file, args, { ms = 30_000, env, cwd } = {}) {
  return new Promise((done) => {
    const child = spawn(file, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: ms })
    let [out, err] = ['', '']
    child.stdout.on('data', (chunk) => (out += chunk))
    child.stderr.on('data', (chunk) => (err += chunk))
    child.on('error', (error) => (err += ` ${error.message}`))
    child.on('close', (code) => done({ status: code, out, err }))
  })
}

/** vm_stat's free memory in GB: free + inactive + speculative pages times the page size, or null. */
export function vmAvailableGb(text) {
  const size = Number(/page size of (\d+) bytes/.exec(text ?? '')?.[1])
  const pages = ['free', 'inactive', 'speculative'].map((name) => Number(new RegExp(`^Pages ${name}:\\s+(\\d+)\\.?$`, 'm').exec(text ?? '')?.[1]))
  if (!(size > 0) || pages.some((n) => !Number.isFinite(n))) return null
  return (pages.reduce((a, b) => a + b, 0) * size) / 1024 ** 3
}

/** `ps -o pid=,pgid=,nice=,%cpu=,command=` lines: [{ pid, pgid, nice, cpu, command }] (a line that does not read is passed over). */
export function psTable(text) {
  const rows = []
  for (const line of String(text ?? '').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(-?\d+|-)\s+([\d.]+)\s+(.*)$/.exec(line)
    if (m) rows.push({ pid: Number(m[1]), pgid: Number(m[2]), nice: m[3] === '-' ? null : Number(m[3]), cpu: Number(m[4]), command: m[5] })
  }
  return rows
}
export const psNow = () => psTable(runText('/bin/ps', PS_ARGS).out)

/** top -l 2's `CPU usage: <u>% user, <s>% sys, <i>% idle` lines: the LAST one (the second sample; the first counts
 * from boot) as { user, sys, idle, busy: (user + sys) % of `cpus` CPUs, samples }, or null under two samples. */
export function topBusy(text, cpus) {
  const all = [...String(text ?? '').matchAll(/CPU usage:\s*([\d.]+)% user,\s*([\d.]+)% sys,\s*([\d.]+)% idle/g)]
  if (all.length < 2) return null
  const [user, sys, idle] = all.at(-1).slice(1, 4).map(Number)
  return { user, sys, idle, busy: Number((((user + sys) / 100) * cpus).toFixed(2)), samples: all.length }
}

/** broker.mjs status: { free, cpus, reserve } from its `free:` line, and the source it names: 'measured' (`busy cores,
 * measured`), 'load' (`load average`) or null (named nowhere, as 1.9.5 prints it). */
export function statusFree(text) {
  const line = String(text ?? '').split('\n').find((one) => /^free: /.test(one)) ?? ''
  const m = /^free: (-?\d+) CPUs .*\(of (\d+) CPUs .*?; reserve (\d+) CPUs/.exec(line)
  const source = /busy cores, measured/.test(text ?? '') ? 'measured' : /load average/.test(text ?? '') ? 'load' : null
  return { free: m ? Number(m[1]) : null, cpus: m ? Number(m[2]) : null, reserve: m ? Number(m[3]) : null, line, source }
}

/** os.cpus() times summed: { busy, total } in ms (busy = user + nice + sys + irq). */
export const cpuTimes = (list) => list.reduce((sum, one) => {
  const t = one.times
  const busy = t.user + t.nice + t.sys + t.irq
  return { busy: sum.busy + busy, total: sum.total + busy + t.idle }
}, { busy: 0, total: 0 })
/** The busy CPUs between two os.cpus() readings (of `count` CPUs), to two decimals; null when no time passed. */
export function busyBetween(before, after, count) {
  const [a, b] = [cpuTimes(before), cpuTimes(after)]
  const total = b.total - a.total
  return total > 0 ? Number((((b.busy - a.busy) / total) * count).toFixed(2)) : null
}

/** M2's rule, on integers, as the broker counts: its free is max(0, floor(CPUs - reserve - busy)) of its own 5 to 30 s
 * window, `top`'s busy is a 1 s sample and another session's load moves, so:
 *   expected = max(0, floor(CPUs - reserve - top busy)); PASS when |free - expected| <= 1, AND free <= floor(CPUs -
 *   reserve - own busy) + 1 (the broker's invariant on the scene's own os.cpus() figure over ~5 s around the status
 *   call, with 1 CPU of slack for the window difference), AND the status names `busy cores, measured`.
 * -> { pass, expected, off, cap, busyBefore: 'over 25 percent' note or '' }. */
export function busyVerdict({ free, cpus, reserve, source, topBusy, ownBusy, before = null }) {
  const expected = Math.max(0, Math.floor(cpus - reserve - topBusy + 1e-9))
  const off = Math.abs(free - expected)
  const cap = ownBusy === null || ownBusy === undefined ? null : Math.max(0, Math.floor(cpus - reserve - ownBusy + 1e-9)) + 1
  const pass = source === 'measured' && off <= 1 && cap !== null && free <= cap
  const busyBefore = before !== null && before > 0.25 * cpus ? `busy before the loops ${before} of ${cpus} CPUs: over 25 percent (another load ran)` : ''
  return { pass, expected, off, cap, busyBefore }
}

/** `watchman.mjs status`: the last pass time it names (`last run <time>`, or the LaunchAgent line's `last pass <time>`),
 * or null when it names none. */
export const lastPassOf = (text) => /\blast (?:run|pass) ([^\s;,]+)/.exec(String(text ?? ''))?.[1] ?? null

/** The caffeinate processes whose command line holds `-w <pid>`. */
export const caffeinateFor = (rows, pid) => rows.filter((one) => /(^|\/)caffeinate(\s|$)/.test(one.command) && new RegExp(`(^|\\s)-w\\s+${pid}(\\s|$)`).test(one.command))

/** pmset -g assertions: the assertions owned by `pid` (`pid <pid>(<name>): [...] <time> <Type> named: "..."`) and the
 * indented detail lines under each: { types, names, lines }. */
export function assertionsOf(text, pid) {
  const lines = String(text ?? '').split('\n')
  const own = new RegExp(`^\\s*pid ${pid}\\(([^)]*)\\):.*?\\b(Prevent[A-Za-z]+|NoIdleSleepAssertion|NoDisplaySleepAssertion)\\b`)
  const [types, names, kept] = [[], [], []]
  for (let at = 0; at < lines.length; at += 1) {
    const m = own.exec(lines[at])
    if (!m) continue
    types.push(m[2]), names.push(m[1]), kept.push(lines[at].trim())
    for (let next = at + 1; next < lines.length && /^\s+(?!pid \d)/.test(lines[next]) && !/^\s*$/.test(lines[next]); next += 1) kept.push(lines[next].trim())
  }
  return { types: [...new Set(types)], names: [...new Set(names)], lines: kept }
}

/** launchctl print: { runs, lastExit, state } (null where not printed). */
export function launchdOf(text) {
  const t = String(text ?? '')
  const runs = /^\s*runs = (\d+)/m.exec(t)
  return { runs: runs ? Number(runs[1]) : null, lastExit: /^\s*last exit code = (.+)$/m.exec(t)?.[1].trim() ?? null, state: /^\s*state = (.+)$/m.exec(t)?.[1].trim() ?? null }
}
/** A plist's string or integer value of `key` (the first one), or null. */
export function plistValue(xml, key) {
  const m = new RegExp(`<key>${key}</key>\\s*<(string|integer)>([^<]*)</(?:string|integer)>`).exec(String(xml ?? ''))
  return m === null ? null : m[1] === 'integer' ? Number(m[2]) : m[2]
}

/** A busy loop that ends by itself after `ms` (so a scene killed hard leaves nothing for long). */
export const LOOP = (ms) => `const end = Date.now() + ${Math.round(ms)}; while (Date.now() < end) {}`
/** A program that runs `n` busy loops as its own children (one process group with it) and ends with them or a SIGTERM. */
export const LOOPS = (n, ms) => [
  "const { spawn } = require('node:child_process')",
  `const kids = Array.from({ length: ${n} }, () => spawn(process.execPath, ['-e', ${JSON.stringify(LOOP(ms))}], { stdio: 'ignore' }))`,
  `let left = ${n}`, 'kids.forEach((kid) => kid.on(\'exit\', () => { left -= 1; if (left === 0) process.exit(0) }))',
  "for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(name, () => { kids.forEach((kid) => kid.kill('SIGKILL')); process.exit(0) })",
].join('\n')
/** One busy loop started by the scene itself, in the shape of scene.mjs's runs (push it to s.runs: the cleanup ends it). */
export function loopRun(ms, label) {
  const child = spawn(process.execPath, ['-e', LOOP(ms)], { stdio: 'ignore' })
  const run = { label, child, said: '', ended: false, code: null }
  child.on('exit', (code, signal) => ((run.ended = true), (run.code = code ?? signal)))
  return run
}

/** The repo hook entries of the kit's layers core and guard, as hooks.mjs wants them (row 12's, for M3). */
export async function hookSettings(root) {
  const rules = await import(pathToFileURL(join(root, 'kit', 'core', '.saen', 'watchman-rules.mjs')).href)
  const hooks = {}
  for (const row of rules.HOOKS ?? []) {
    if (row.file !== 'repo' || !['core', 'guard'].includes(row.layer) || typeof rules.entryOf !== 'function') continue
    hooks[row.event] = [...(hooks[row.event] ?? []), rules.entryOf(row)]
  }
  return `${JSON.stringify({ hooks }, null, 2)}\n`
}
