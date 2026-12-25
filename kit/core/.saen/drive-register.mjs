// drive-register.mjs: the epic driver's final gate under the 1.9.8 rules (kit 1.9.8, story 119.4, M8). The contract:
// docs/workflow/drive.md, "The order".
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins, opt-in.mjs and
// rules-198.mjs; it starts only git, from its CLI. drive.mjs, drive-steps.mjs, drive-final.mjs and the tests import it.
// epic-pr-rules.mjs (story 119.3) is loaded only by loadRules, since it imports the check chain.
//
// THE ORDER (finalPhases), for an epic under the 1.9.8 rules (rules-198.mjs rules198; the keeper passes it as the fact
// `rules198`): the full run is for the release and the main run (full-run-rule.mjs), so the final gate has no full
// phase. In place of 1.9.7's `full:1` and `full:2` it runs the touched check, `touched:1` and `touched:2`: a batch check
// on the final commit (`node .saen/batch-check.mjs --epic <epic>`, the units, units-shared and screens parts that
// epic-pr-rules.mjs touchedLines reads). A red `touched:1` gets its own fix round (`finalfix:touched`,
// `mergefix:touched`, `units:3`, `touched:2`) and is never reviewed again; a red `touched:2` stops the driver. Then the
// tier, the retro, the gate, the push and `register`, before `pr`: the register step refuses (registerLines) while
// epic-pr-rules.mjs prRules198 prints a line for the epic (its coverage, append-only and touched lines).
//   1.9.8: units:1, failbefore, security + final, [finalfix, mergefix:final, units:2], touched:1,
//          [finalfix:touched, mergefix:touched, units:3, touched:2], tier, retro, gate, push, register, pr
//   1.9.7: units:1, failbefore, security + final, [finalfix, mergefix:final, units:2], full:1,
//          [finalfix:full, mergefix:full, units:3, full:2], tier, retro, gate, push, pr
//
// THE KEEPER (drive.mjs calls these; R22): the fact `rules198` (under), the touched and register commands (commands),
// the check a final fix round fixes (redFinal), and the push rule (pushRefusal: a green touched check's commit counts as
// a green full run's did). Run as `node .saen/drive-register.mjs register --epic <folder> --base <commit>` it is the
// register step; importing it runs nothing.
//
// Exports: KINDS_198, RED_ONCE, STOP_RED, finalPhases(facts), FIX_WHAT, registerLines(asked, given), loadRules(), CHECKS,
// ROUNDS, HEADS, under(top, epic, tip), redFinal(steps), commands(node, epic, base), pushRefusal(x), main(args).
import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitEnv, matchesPath } from './opt-in.mjs'
import { rules198 } from './rules-198.mjs'

/** The step kinds 1.9.8 adds to the integration tree's one-at-a-time steps. */
export const KINDS_198 = Object.freeze(['touched', 'register'])
/** The steps whose red ends their part of the order without a stop (their fix round follows). */
export const RED_ONCE = Object.freeze(['units:1', 'full:1', 'touched:1'])
/** The steps whose red stops the driver: still red after the final gate's one fix round. */
export const STOP_RED = Object.freeze(['units:2', 'units:3', 'full:2', 'touched:2'])
/** What each final fix round fixes, for its prompt and its story file (drive-steps.mjs, drive-final.mjs). */
export const FIX_WHAT = Object.freeze({ full: 'the red full run', touched: 'the red touched check (the batch check on the final commit)' })

/** The final gate's phases (THE ORDER above): facts { rules198, red(id), fix, screens, noPush } -> a list of lists of
 * step ids, side by side within one list. */
export function finalPhases({ rules198, red, fix, screens, noPush }) {
  const [check, round] = rules198 ? ['touched', 'touched'] : ['full', 'full']
  const reviews = [['units:1'], ['failbefore'], ['security', 'final'], ...(fix ? [['finalfix'], ['mergefix:final'], ['units:2']] : [])]
  const second = red(`${check}:1`) ? [[`finalfix:${round}`], [`mergefix:${round}`], ['units:3'], [`${check}:2`]] : [] // never a second review
  const end = screens ? [] : [['gate'], ...(noPush ? [] : rules198 ? [['push'], ['register'], ['pr']] : [['push'], ['pr']])]
  return [...reviews, [`${check}:1`], ...second, ['tier'], ['retro'], ...end]
}

const RULES = { prRules198: null }
/** Loads epic-pr-rules.mjs's prRules198 for registerLines: a promise that never rejects. */
export const loadRules = () => import('./epic-pr-rules.mjs').then((module) => { RULES.prRules198 = module.prRules198 ?? null }, () => {})

/** The register step's refusal lines for `epic` from `base` to `head` in the repo at `top` ([] lets the PR go):
 * prRules198's lines (null, an epic not under the 1.9.8 rules: []). `given.prRules198` is for tests. */
export function registerLines({ top, epic, base, head }, given = {}) {
  const rules = given.prRules198 ?? RULES.prRules198
  if (typeof rules !== 'function') return ['register: epic-pr-rules.mjs cannot be loaded, so the PR rule cannot be judged']
  try {
    return (rules(top, epic, base, head) ?? []).map((line) => `register: ${line}`)
  } catch (error) {
    return [`register: the PR rule cannot be judged: ${error instanceof Error ? error.message : String(error)}`]
  }
}

// ── the keeper's part (drive.mjs, lead ruling R22: its logic lives here, drive.mjs only calls it) ──
/** The script kinds whose red is a check's (redOf), and the final fix rounds (merged with no --branch). */
export const CHECKS = Object.freeze(['check', 'units', 'full', 'touched'])
export const ROUNDS = Object.freeze(['final', 'full', 'touched'])
/** The kinds whose green commit the push is judged from (pushRefusal). */
export const HEADS = Object.freeze(['full', 'touched'])
/** Whether the epic is under the 1.9.8 rules at `tip` (rules-198.mjs; the fact `rules198` of next()). */
export const under = (top, epic, tip) => { try { return rules198(top, epic, String(tip ?? '').trim() || 'HEAD') === true } catch { return false } }
/** The check a final fix round fixes: the red touched:1 or full:1, else units:1. */
export const redFinal = (steps) => ['touched:1', 'full:1'].find((id) => steps[id]?.state === 'red') ?? 'units:1'
/** The commands of the 1.9.8 steps for drive.mjs commandsOf: `node` is its [file, args] maker. */
export const commands = (node, epic, base) => ({ touched: [node('batch-check.mjs', '--epic', epic)],
  register: [node('drive-register.mjs', 'register', '--epic', epic, '--base', base)] })

/** Why the push may not go (drive.mjs, docs/workflow/drive.md): the default branch, judge files in the epic, or a commit
 * after the last green full run (1.9.7) or touched check (1.9.8) outside the epic's folder and docs/releases/. A line
 * that starts `report ready` is the end. x: { state, epic, git(args, cwd), tree, judgeFiles, allowed(path), problem }
 * (problem: drive-steps.mjs pushProblem, passed in: drive-steps.mjs imports this file). */
export function pushRefusal({ state, epic, git, tree, judgeFiles, allowed, problem }) {
  const id = ['touched:2', 'touched:1', 'full:2', 'full:1'].find((one) => state.steps[one]?.head)
  const [head, what] = [id ? state.steps[id].head : undefined, id?.startsWith('touched') ? 'touched check' : 'full run']
  const origin = git(['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD']).text.trim().replace(/^origin\//, '')
  if (/^(main|master)$/.test(state.branch) || state.branch === origin) return 'the driver never pushes the default branch'
  if (!head) return 'no green full run records its commit'
  const names = (from) => { const r = git(['diff', '--name-only', '--no-renames', from, 'HEAD'], tree); return r.code === 0 ? r.text.split('\n').filter(Boolean) : null }
  const [epicPaths, laterPaths] = [names(state.base), names(head)]
  if (!epicPaths || !laterPaths) return `git cannot list the files changed since ${head.slice(0, 12)}`
  const found = problem({ epicPaths, laterPaths, epic, judged: (p) => (judgeFiles ?? []).some((g) => matchesPath(g, p)), allowed })
  return found && (found.end ?? `commits after the ${what} on ${head.slice(0, 12)} change ${found.path}`)
}

/** `node .saen/drive-register.mjs register --epic <folder> --base <commit>` (the register step): exit 0 when
 * prRules198 prints nothing for HEAD of the working folder's repo, else 1 with each line; 2 for bad options. */
export async function main(args, out = (t) => process.stdout.write(t), err = (t) => process.stderr.write(t)) {
  const [command, e, epic, b, base] = args
  if (command !== 'register' || e !== '--epic' || b !== '--base' || args.length !== 5 || !/^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(epic ?? '') ||
    !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(base ?? '')) return err('usage: node .saen/drive-register.mjs register --epic <folder> --base <commit>\n'), 2
  const git = (...a) => spawnSync('git', a, { encoding: 'utf8', env: gitEnv() })
  const [top, head] = [git('rev-parse', '--show-toplevel').stdout?.trim(), git('rev-parse', '--verify', 'HEAD^{commit}').stdout?.trim()]
  if (!top || !head) return err('register: not in a git repo with a commit\n'), 1
  await loadRules()
  const lines = registerLines({ top, epic, base, head })
  if (lines.length > 0) return err(`${lines.join('\n')}\n`), 1
  return out(`register: the PR rule holds for ${epic} on ${head.slice(0, 12)}\n`), 0
}
if (process.argv[1] && attemptPath(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2))
function attemptPath(path) { try { return realpathSync(path) } catch { return null } }
