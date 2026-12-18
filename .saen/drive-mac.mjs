// The driver on macOS (drive.mjs): keep the Mac awake while the keeper runs, so an unattended run does not stop
// because the machine went to sleep. `caffeinate -i` stops idle sleep; `-s` stops system sleep only while the Mac is
// on AC power (on battery it may still sleep); `-w <pid>` makes caffeinate exit when that process ends, so it ends
// with the keeper and needs no pid file. List arguments, no shell, detached from the driver's stdio. Nothing runs
// on other systems. A missing or failing caffeinate costs one line and never stops the run.
import { spawn } from 'node:child_process'
import process from 'node:process'

export const CAFFEINATE = '/usr/bin/caffeinate'
export const MISSING = 'drive: caffeinate is not available: the Mac may sleep during the run'

/** Starts caffeinate for the keeper. `system.spawn` (a test's fake) replaces child_process.spawn. Never throws. */
export function awake(system, keeperPid = process.pid) {
  if (system.platform !== 'darwin') return { started: false, line: null }
  let said = false
  const say = () => { if (!said) said = true, system.out(MISSING) }
  try {
    const child = (system.spawn ?? spawn)(CAFFEINATE, ['-is', '-w', String(keeperPid)], { detached: true, stdio: 'ignore' })
    child.on('error', say)
    child.on('exit', (code) => { if (code) say() })
    child.unref?.()
    return { started: true, line: null }
  } catch {
    say()
    return { started: false, line: MISSING }
  }
}
