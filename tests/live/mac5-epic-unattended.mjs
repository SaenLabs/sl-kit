/**
 * mac5-epic-unattended.mjs — Mac proof row M5, an epic finishes unattended on the Mac: row 12's scene
 * (row12-epic-unattended.mjs: the real driver, a two-story temp epic, real Claude sessions on Sonnet, THE COST: about
 * 45 minutes and $15 at most) run on macOS with the same arguments. scene.mjs has the darwin pieces it needs (floors
 * without user scopes, free memory from vm_stat, no systemctl in the cleanup).
 *
 * The row's own rule is narrower than row 12's: PASS when the run ends `PR ready` with 0 owner asks (no open
 * escalation, none answered by the owner, no line that asks the owner), read from row 12's RESULT figures; row 12's
 * own verdict and figures are printed as data. A SKIP of row 12 is this row's SKIP. There is NO 1.9.5 claim for M5
 * (prove.mjs marks it baseFails false): 1.9.5 lets the lead answer a cap too.
 *
 * Signals are passed to row 12, which cleans up before it ends.
 */
import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { macOnly } from './mac-measure.mjs'

/** Row 12's last RESULT line, judged by M5's rule: { word, figures }. */
export function judge(out) {
  const last = String(out ?? '').split('\n').filter((line) => line.startsWith('RESULT: ')).at(-1) ?? ''
  const m = /^RESULT: (PASS|FAIL|SKIP) (.*)$/.exec(last)
  if (m === null) return { word: 'FAIL', figures: 'row 12 printed no RESULT line' }
  if (m[1] === 'SKIP') return { word: 'SKIP', figures: m[2] }
  const end = /end "([^"]*)"/.exec(m[2])?.[1] ?? 'not said'
  const prompts = /(\d+) open, (\d+) by the owner/.exec(m[2])
  const asked = /a line that asks the owner/.test(m[2])
  const ok = /^PR ready/.test(end) && prompts !== null && prompts[1] === '0' && prompts[2] === '0' && !asked
  const said = prompts ? `${prompts[1]} open escalations, ${prompts[2]} answered by the owner${asked ? ', a line that asks the owner' : ''}` : 'owner asks not read'
  return { word: ok ? 'PASS' : 'FAIL', figures: `end "${end}"; ${said} | row 12: ${m[1]} ${m[2]}` }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url) && macOnly()) {
  const child = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'row12-epic-unattended.mjs'), ...process.argv.slice(2)], { stdio: ['ignore', 'pipe', 'inherit'] })
  let out = ''
  child.stdout.on('data', (chunk) => { out += chunk; process.stdout.write(String(chunk).replace(/^RESULT: /gm, 'ROW 12 RESULT: ')) })
  for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(name, () => child.kill(name))
  child.on('close', (code, signal) => {
    const got = judge(out)
    process.stdout.write(`row 12 ended ${code ?? signal}\nRESULT: ${got.word} ${got.figures}\n`)
    process.exitCode = got.word === 'PASS' ? 0 : got.word === 'SKIP' ? 3 : 1
  })
}
