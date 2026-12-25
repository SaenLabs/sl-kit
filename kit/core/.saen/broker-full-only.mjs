// broker-full-only.mjs: the commands that run only in a full check, and the line for a computer too small for one.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker.mjs; it has
// no command line. It uses Node built-ins and starts nothing itself. Importing it runs nothing; the system argument of
// each function is for tests.
//
// FULLCHECK.ONLY. A list of patterns at HEAD, as those of broker.commands: 1 to 8 words, one space apart, a `*` at the
// end of a word for any rest. `broker.mjs run` refuses a command that holds the words of one side by side (exit 2),
// so `npm run e2e` also covers `npm run e2e -- --shard 1/2`. A program may be given by its path, and so may a word
// with a `.` or a `/` (`run-shards.mjs` covers `node scripts/run-shards.mjs`). It looks inside:
//   - the text a shell gets (`bash -c "..."`, `eval ...`), one command at a time;
//   - the package.json script that `npm|pnpm|yarn|bun run <name>` starts, with its pre and post scripts, and the
//     scripts these start (require-lease.mjs scriptTexts). `pnpm e2e` is read as `pnpm run e2e`. After an option of
//     the package manager (`--prefix app`) or a `cd`, the package.json files up to 3 folders down are read too.
// Any other quoted argument is one word and never a command: `git commit -m "fix npm run e2e"` runs. It does not see
// what a script file or another program starts.
// IN A FULL CHECK the command runs: the lease it is in belongs to a full check that is going (class final or release,
// named by its run id, or `<run id> review <id>` / `<run id> no-review` on an epic's integration branch, or a 1.9.8
// release or ruled run's label, `<run id> rel <V> rv <8 hex>`, `<run id> rv <8 hex> ruling <8 hex>`, `<run id> no-review
// ruling <8 hex>` or `<run id> ruling <8 hex>`, its run id cut from its end to fit 64 but kept at least to its time
// (runOfLabel); whose folder in the state folder has `started` and no `result`); or, for a check with no lease of its
// own (within another lease, or the broker refused it), its SAEN_CUT_FILE is in the folder of such a run.
// With SAEN_BROKER=off broker.mjs reads no settings, so it does not ask here.
//
// command-guard.mjs refuses the same patterns before anything starts, through require-lease.mjs (fitsWord, inFullCheck,
// onlyLine); it reads only the words of the command and its package.json scripts.
//
//   onlyLine(pattern)                the line for a command that holds it
//   refusal(command, lease, system)  a promise of the text to refuse `command` (a list) with, or null. lease: the id
//                                    of the live lease the caller is in, or null. Settings in error: null
//                                    (broker.mjs says so itself)
//   roomNote(spec, limits)           the line for a `final` run without --cpu that gets less than fullCheck.minShards x
//                                    fullCheck.cpuPerShard CPUs, as the computer has no more (only where
//                                    commands.unitAll is set); else null
import { readdirSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { classRange, leastCpus } from './broker-caps.mjs'
import { openState } from './run-ledger.mjs'

const RUN_ID = /^w[0-9a-f]{12}-\d{8}T\d{9}-[0-9a-f]{8}$/ // as full-check.mjs names a run
const SHELLS = ['sh', 'bash', 'zsh', 'dash', 'ksh']
const MANAGERS = ['npm', 'pnpm', 'yarn', 'bun']
const NPM_SHORT = { t: 'test', tst: 'test', test: 'test', start: 'start', stop: 'stop', restart: 'restart' }
const WITH_VALUE = ['-C', '--dir', '--cwd', '--prefix', '--filter', '-F', '-w', '--workspace']
const MAX_DEPTH = 8
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }

/** The commands of a shell text, each a list of its words without their quotes. */
function commandsIn(text) {
  const found = [[]]
  let [word, quote] = [null, null]
  const end = () => { if (word !== null) found.at(-1).push(word); word = null }
  for (let at = 0; at < text.length; at += 1) {
    const c = text[at]
    if (c === '\\' && quote !== "'" && at + 1 < text.length) {
      at += 1
      if (text[at] !== '\n') word = (word ?? '') + text[at]
    } else if (quote !== null) {
      if (c === quote) quote = null
      else word += c
    } else if (c === "'" || c === '"') [quote, word] = [c, word ?? '']
    else if (/[;&|()`\n]/.test(c)) (end(), found.push([]))
    else if (/\s/.test(c)) end()
    else word = (word ?? '') + c
  }
  end()
  return found.filter((words) => words.length > 0)
}

/** The package.json script that the words after a package manager's name start: { name, wide }, or null. */
function scriptOf(manager, words) {
  const [plain, options] = [[], []]
  for (let at = 0; at < words.length && words[at] !== '--'; at += 1) {
    if (!words[at].startsWith('-')) plain.push(words[at])
    else {
      options.push(words[at])
      if (WITH_VALUE.includes(words[at])) at += 1
    }
  }
  const wide = options.length > 0 || plain[0] === 'workspace'
  if (plain[0] === 'workspace') plain.splice(0, 2)
  const name = ['run', 'run-script'].includes(plain[0]) ? plain[1] : manager === 'npm' ? NPM_SHORT[plain[0]] : plain[0]
  return name === undefined ? null : { name, wide }
}

/** The command and every command it starts that can be seen, each a list of words. See the top of this file. */
async function allCommands(words, dir, wide = false, seen = new Set(), depth = 0) {
  const found = [words]
  if (depth >= MAX_DEPTH) return found
  const texts = []
  for (const [at, word] of words.entries()) {
    const [program, rest] = [basename(word), words.slice(at + 1)]
    if (program === 'eval') texts.push([rest.join(' '), wide])
    if (SHELLS.includes(program)) {
      const option = rest.findIndex((one) => /^-[A-Za-z]*c[A-Za-z]*$/.test(one))
      if (option >= 0 && rest[option + 1] !== undefined) texts.push([rest[option + 1], wide])
    }
    const script = MANAGERS.includes(program) ? scriptOf(program, rest) : null
    if (script === null) continue
    found.push([program, 'run', script.name])
    const [everywhere, key] = [wide || script.wide, `${script.name} ${wide || script.wide}`]
    if (seen.has(key)) continue
    seen.add(key)
    const { scriptTexts } = await import('./require-lease.mjs')
    for (const text of await scriptTexts(script.name, dir, everywhere)) texts.push([text, everywhere])
  }
  for (const [text, everywhere] of texts) {
    const commands = commandsIn(text)
    const moves = everywhere || commands.some(([program]) => ['cd', 'pushd'].includes(program))
    for (const one of commands) found.push(...(await allCommands(one, dir, moves, seen, depth + 1)))
  }
  return found
}

/** Whether a word fits a pattern's word: as it is or, for a program or a file's name, as the end of a path. */
export function fitsWord(pattern, word, first) {
  const stem = pattern.replace(/\*$/, '')
  const fits = (text) => (stem === pattern ? text === stem : text.startsWith(stem))
  if (fits(word)) return true
  return (first || /[./]/.test(stem)) && [...word.matchAll(/\//g)].some((slash) => fits(word.slice(slash.index + 1)))
}
const holds = (words, pattern) => words.some((_, at) => pattern.every((one, n) => at + n < words.length && fitsWord(one, words[at + n], n === 0)))

const CUT_RUN = /^w[0-9a-f]{12}-\d{8}T\d{9}(?:-[0-9a-f]{0,7})?$/ // a run id cut from its end, kept at least to its time
const OLD_REST = /^(?:review r[0-9a-f]{12}|no-review)$/ // review-gate.mjs labelOf (118.2); review-record.mjs ID
const NEW_REST = /^(?:rel \d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.]{1,40})?(?: rv [0-9a-f]{8})?|(?:rv [0-9a-f]{8} |no-review )?ruling [0-9a-f]{8})$/

/** Whether the full check `runId` (a run id, or one cut from its end: any run it starts) is going: its folder has
 * `started` and no `result`. */
function going(state, runId) {
  const whole = RUN_ID.test(runId ?? '')
  if (!whole && !CUT_RUN.test(runId ?? '')) return false
  return attempt(() => readdirSync(join(state.path, 'checks')), []).some((repo) => {
    const runs = whole ? [runId] : attempt(() => readdirSync(join(state.path, 'checks', repo)), []).filter((one) => RUN_ID.test(one) && one.startsWith(runId))
    return runs.some((run) => {
      const has = (name) => attempt(() => state.read(`checks/${repo}/${run}/${name}`)) !== null
      return has('started') && !has('result')
    })
  })
}
/** The run id of a full run's label: the label itself; its first word when the rest is exactly `review <review id>` or
 * `no-review` (1.9.7's); or its first word, the run id possibly cut from its end, when the rest is a 1.9.8 shape
 * (full-run-rule.mjs labelOf: `rel <V>` with ` rv <8 hex>` or not, `rv <8 hex> ruling <8 hex>`, `no-review ruling <8
 * hex>`, `ruling <8 hex>`); else null. */
export function runOfLabel(what) {
  if (typeof what !== 'string') return null
  if (RUN_ID.test(what)) return what
  const [run, ...words] = what.split(' ')
  const rest = words.join(' ')
  if (RUN_ID.test(run) && OLD_REST.test(rest)) return run
  return (RUN_ID.test(run) || CUT_RUN.test(run)) && NEW_REST.test(rest) ? run : null
}
/** Whether the caller runs in a full check. See the top of this file. */
export function inFullCheck(lease, system) {
  const state = attempt(() => openState(system))
  if (state === null) return false
  const held = lease === null ? null : attempt(() => JSON.parse(state.read(`leases/${lease}.json`)?.toString() ?? 'null'))
  if ((held?.class === 'final' || held?.class === 'release') && going(state, runOfLabel(held.what))) return true
  const cut = system.env().SAEN_CUT_FILE
  if (typeof cut !== 'string' || !resolve(cut).startsWith(`${join(state.path, 'checks')}/`)) return false
  const folder = basename(resolve(cut, '..'))
  return RUN_ID.test(folder) && going(state, folder) // a cut id only in a label
}

export const onlyLine = (pattern) =>
  `'${pattern}' runs only in a full check (fullCheck.only): node .saen/full-check.mjs start --epic <epic folder>`

/** Why `broker.mjs run` refuses a command, or null. See the top of this file. */
export async function refusal(command, lease, system) {
  const read = attempt(() => system.settings(system.cwd()))
  const only = read?.ok === true && Array.isArray(read.settings.fullCheck?.only) ? read.settings.fullCheck.only : []
  if (only.length === 0 || inFullCheck(lease, system)) return null
  const commands = await allCommands(command, system.cwd())
  const hit = only.find((one) => typeof one === 'string' && one !== '' && commands.some((words) => holds(words, one.split(' '))))
  return hit === undefined ? null : onlyLine(hit)
}

/** The line for a computer too small for a full run's least room, or null. See the top of this file. */
export function roomNote(spec, limits) {
  if (spec.class !== 'final' || spec.cpu !== undefined || (limits.settings.broker?.classCpu?.final ?? 'half-3/4') !== 'half-3/4') return null
  const [asked, { max }] = [leastCpus(limits.settings), classRange('final', limits.settings, limits.cpus, limits.prod?.cpu ?? 0)] // prod-guard.mjs's reserve (118.12)
  if (max >= asked) return null
  return `a full run asks for at least ${asked} CPUs (fullCheck.minShards x cpuPerShard); this computer has ${max} beside the reserve, so it gets ${max}`
}
