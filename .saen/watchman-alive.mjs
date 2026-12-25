// watchman-alive.mjs: the one line that answers "is the watchman alive" (kit 1.9.8, story 119.18).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by
// watchman-install.mjs (status, on Linux) and watchman-launchd.mjs (agentLines, on macOS), and loaded by name by watchman.mjs, whose
// status prints its line first (`node .saen/watchman.mjs status`), and the lines of kit 1.9.7 follow it unchanged. It uses no module, starts
// nothing and reads or writes no file: aliveLine is pure. Importing it runs nothing.
//
//   aliveLine(t, now)   t: { installed?, on, everyMin, lastRun, lastExit?, agent? } as timerState gives it (lastRun
//                       the ISO time in <state folder>/watchman/last-pass, or null; lastExit and agent only on macOS,
//                       from `launchctl print`); now: ms. The line:
//     `watchman: alive: last pass <n> min ago (<ISO time>), next in about <m> min` when the timer (the LaunchAgent)
//     is on and the last pass is at most 3 intervals old and not in the future; `next due now` in place of `next in
//     about <m> min` when the last pass plus everyMin is past. <n> is whole minutes, rounded down; <m> rounded up.
//     Else `watchman: NOT alive: <why>`, the first that applies of: not installed; timer off (macOS: agent not
//     loaded); the interval cannot be read; no pass yet; a last pass time in the future (<ISO time>); last pass <n>
//     min ago (<ISO time>), over 3 intervals; (macOS) last exit code <c>, for a code that is a whole number other
//     than 0 (launchctl's `(never exited)` is no code).
//
// It is information only: the last-pass file is a file of the user's (BATCHES.md threat model, A2-L3), so a line that
// says alive is a hint, never a proof; nothing reads this line to decide anything.
const NAME = 'watchman'
const MIN = 60_000
const AGES = 3

/** See the top of this file. */
export function aliveLine(t, now) {
  const not = (why) => `${NAME}: NOT alive: ${why}`
  const mac = typeof t?.agent === 'string'
  if (t?.installed === false) return not('not installed')
  if (t?.on !== true) return not(mac ? 'agent not loaded' : 'timer off')
  const every = t.everyMin
  if (!Number.isFinite(every) || every <= 0) return not('the interval cannot be read')
  const last = typeof t.lastRun === 'string' ? Date.parse(t.lastRun) : Number.NaN
  if (!Number.isFinite(last)) return not('no pass yet')
  const iso = new Date(last).toISOString()
  if (last > now) return not(`a last pass time in the future (${iso})`)
  const ago = Math.floor((now - last) / MIN)
  if (now - last > AGES * every * MIN) return not(`last pass ${ago} min ago (${iso}), over ${AGES} intervals`)
  const code = typeof t.lastExit === 'string' ? t.lastExit.trim() : ''
  if (/^-?\d+$/.test(code) && Number(code) !== 0) return not(`last exit code ${code}`)
  const due = last + every * MIN
  const next = due <= now ? 'next due now' : `next in about ${Math.ceil((due - now) / MIN)} min`
  return `${NAME}: alive: last pass ${ago} min ago (${iso}), ${next}`
}
