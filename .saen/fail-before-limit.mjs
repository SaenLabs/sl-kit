// fail-before-limit.mjs: one fail-before probe run with a time limit (kit 1.9.8, story 119.11). A probe that hangs is
// stopped at its limit, and a probe stopped by any signal is never a proof: its file is `not proven`.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. fail-before.mjs calls it.
// It uses Node built-ins and starts `ps` (a list of arguments, no shell) to find the probe's processes. Importing it
// runs nothing; it has no command line. A test passes its own system.
//
// runLimited(spec, minutes, system) -> a promise of { code, signal, error, limitHit, why }.
//   spec: { program, args, cwd, env, onChild?, stdio? } (stdio 'inherit' when missing). The program starts from a
//   list of words, no shell, in a process group of its own (detached). onChild(handle) gets { pid, kill(signal) }:
//   kill is how a caller passes on a signal it was sent (fail-before.mjs SIGINT, SIGTERM, SIGHUP); it is noted and
//   sent as below.
//   THE LIMIT: `minutes` (failBefore.fileMinutes; DEFAULT_MINUTES when not a number above 0) after the start, the
//   probe's groups get SIGTERM, and SIGKILL GRACE_MS (10 s) later. THE GROUPS: the probe's own group and the group of
//   every process under it (by parent, as `ps -A -o pid=,ppid=,pgid=` lists them), read again at each signal and kept,
//   so a child that left the group or ignores SIGTERM is still stopped; never PID 0 or 1 or this process's group.
//   A signal passed on by kill() is sent the same way: to the groups, then SIGKILL GRACE_MS later.
//   After a stop the promise ends once the probe has ended and none of the groups is left (or 1 s after the SIGKILL).
//   why: 'limit' when the limit was hit; `stopped by <signal>` for a signal passed on, or for the probe ended by a
//   signal itself; else null. A why that is not null means `not proven (<why>)`, whatever the exit code: a probe that
//   catches SIGTERM and exits 1 proved nothing.
//
// Exports: runLimited, GRACE_MS, DEFAULT_MINUTES, SYSTEM.
import { spawn, spawnSync } from 'node:child_process'
import process from 'node:process'

export const GRACE_MS = 10_000
export const DEFAULT_MINUTES = 10
const POLL_MS = 100
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }

/** What this module reaches outside itself. A test passes its own. */
export const SYSTEM = Object.freeze({
  spawn: (program, args, options) => spawn(program, args, options),
  /** Every process as [{ pid, ppid, pgid }]; [] when ps cannot say. */
  table: () => {
    const r = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000, maxBuffer: 16 * 1024 * 1024 })
    if (r.error || r.status !== 0) return []
    return r.stdout.split('\n').map((row) => row.trim().split(/\s+/).map(Number)).filter((row) => row.length === 3 && row.every(Number.isSafeInteger))
      .map(([pid, ppid, pgid]) => ({ pid, ppid, pgid }))
  },
  killGroup: (pgid, signal) => process.kill(-pgid, signal),
  pid: () => process.pid,
  graceMs: GRACE_MS,
})

/** The groups of `root` and of every process under it, without 0, 1 and this process's own group. */
function groupsOf(root, system) {
  const rows = attempt(() => system.table(), []) ?? []
  const own = rows.find((row) => row.pid === system.pid())?.pgid
  const found = new Set([root])
  const under = new Set([root])
  for (let grew = true; grew;) {
    grew = false
    for (const row of rows) {
      if (under.has(row.ppid) && !under.has(row.pid)) {
        under.add(row.pid)
        found.add(row.pgid)
        grew = true
      }
    }
  }
  return [...found].filter((pgid) => Number.isSafeInteger(pgid) && pgid > 1 && pgid !== own)
}

/** Runs one probe with a time limit (see the top of this file). */
export function runLimited(spec, minutes, system = SYSTEM) {
  const limitMs = (Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_MINUTES) * 60_000
  const grace = Number.isFinite(system.graceMs) ? system.graceMs : GRACE_MS
  return new Promise((done) => {
    const groups = new Set()
    const timers = []
    const seen = { limitHit: false, stoppedBy: null, killed: false, ended: null }
    let child
    const send = (signal) => {
      if (Number.isSafeInteger(child?.pid) && child.pid > 1) {
        groups.add(child.pid)
        for (const pgid of groupsOf(child.pid, system)) groups.add(pgid)
      }
      for (const pgid of groups) attempt(() => system.killGroup(pgid, signal))
    }
    const stop = (signal) => {
      const first = !seen.limitHit && seen.stoppedBy === null
      send(signal)
      if (first) timers.push(setTimeout(() => (send('SIGKILL'), (seen.killed = true)), grace))
    }
    const alive = () => [...groups].some((pgid) => attempt(() => (system.killGroup(pgid, 0), true), false))
    const finish = () => {
      timers.forEach(clearTimeout)
      const { code, signal, error } = seen.ended
      const why = seen.limitHit ? 'limit' : seen.stoppedBy !== null ? `stopped by ${seen.stoppedBy}` : signal ? `stopped by ${signal}` : null
      done({ code, signal, error, limitHit: seen.limitHit, why })
    }
    const settle = (ended) => {
      if (seen.ended !== null) return
      seen.ended = ended
      if (!seen.limitHit && seen.stoppedBy === null) return finish()
      let after = null
      const look = () => {
        if (!alive()) return finish()
        if (seen.killed) after ??= Date.now()
        if (after !== null && Date.now() - after >= 1_000) return finish()
        timers.push(setTimeout(look, POLL_MS))
      }
      look()
    }
    try {
      child = system.spawn(spec.program, spec.args, { cwd: spec.cwd, env: spec.env, shell: false, detached: true, stdio: spec.stdio ?? ['ignore', 'inherit', 'inherit'] })
    } catch (error) {
      return done({ code: null, signal: null, error: error instanceof Error ? error.message : String(error), limitHit: false, why: null })
    }
    child.on('error', (error) => settle({ code: null, signal: null, error: error instanceof Error ? error.message : String(error) }))
    child.on('exit', (code, signal) => settle({ code, signal, error: null }))
    timers.push(setTimeout(() => {
      if (seen.ended !== null) return
      stop('SIGTERM')
      seen.limitHit = true
    }, limitMs))
    attempt(() => spec.onChild?.({
      pid: child.pid,
      kill: (signal) => {
        if (seen.ended !== null && !seen.limitHit && seen.stoppedBy === null) return
        stop(signal)
        seen.stoppedBy ??= seen.limitHit ? null : signal
      },
    }))
  })
}
