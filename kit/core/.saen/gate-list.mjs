#!/usr/bin/env node
// gate-list.mjs: the gate list of an epic before its full run: what it touched, what reads those files, the key checks,
// the screens its stories name and what a batch check still owes (kit 1.9.0).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins and the kit's
// scripts beside it; it starts git from a list of arguments. Importing it runs nothing.
//
//   node .saen/gate-list.mjs --epic <folder> [--out <file>]
//
// Run on a commit that holds the integration branch's tip. touched: the files changed since the merge base with the
// default branch. readers: merge-check.mjs selectReaders (the one selection both scripts use). A touched code file that
// nothing reads is under unread with its story (by its merge) and that story's route checks. The list is not checked
// (notChecked true, exit 1; R30: never green) when one of those has no check, or the browser part is not known (rest:
// why, else null). Without --out the list is printed as lines; with --out the JSON is written
// to a temporary name and renamed (never through a link).
//
// Exit codes: 0 done; 1 not checked, or refused; 2 bad arguments. Exports: SYSTEM, buildList, main.
import { randomUUID } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { commandsAt } from './batch-records.mjs'
import { defaultRefCommits } from './check-chain.mjs'
import { isTestFile } from './check-records.mjs'
import { integrationName } from './full-check-plan.mjs'
import { findMerge, selectReaders, SYSTEM as MERGE_SYSTEM } from './merge-check.mjs'
import { openRepo } from './opt-in.mjs'
import { readOwed } from './owed.mjs'
import { safeText } from './run-ledger.mjs'
import { checksForScreens, parseScreens } from './screen-collision.mjs'

const NAME = 'gate-list'
const USAGE = 'usage: node .saen/gate-list.mjs --epic <folder> [--out <file>]'
const EPIC = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const BROWSER_FILE = /(^|\/)(e2e|journeys|browser)\/.*\.[cm]?[jt]sx?$|\.spec\.[cm]?[jt]sx?$/ // as merge-check.mjs
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const unique = (list) => [...new Set(list)].sort()

export const SYSTEM = MERGE_SYSTEM
class Refusal extends Error {}

/** The epic's stories: [{ id, routes }]. */
function storiesOf(top, epic) {
  const dir = join(top, 'docs', 'epics', epic, 'stories')
  return attempt(() => readdirSync(dir).sort(), []).flatMap((file) => {
    const id = /^STORY-(\d{1,4}\.\d{1,3}[a-z]?)(?:-.*)?\.md$/.exec(file)?.[1]
    return id ? [{ id, routes: parseScreens(readFileSync(join(dir, file), 'utf8').split(/\r?\n/)).routes }] : []
  })
}

/** The gate list of `epic` at HEAD. */
export async function buildList(top, epic, given = SYSTEM) {
  const system = { ...given, cwd: () => top }
  const run = (...args) => system.git(top, args)
  const git = (...args) => {
    const ran = run(...args)
    return ran.status === 0 ? String(ran.stdout) : null
  }
  const head = git('rev-parse', 'HEAD')?.trim()
  if (!head) throw new Refusal('git cannot read HEAD')
  const name = integrationName(git('cat-file', 'blob', `${head}:.saen/process.json`) ?? '', epic)
  const ref = `refs/heads/${name}`
  if (git('rev-parse', '--verify', '--quiet', ref) === null) throw new Refusal(`there is no branch ${name}`)
  if (git('merge-base', '--is-ancestor', ref, head) === null) {
    throw new Refusal(`HEAD does not hold the tip of ${name}: check it out and run again`)
  }
  const [main] = defaultRefCommits(run)
  const base = main === undefined ? null : git('merge-base', main, head)?.trim()
  if (!base) throw new Refusal('the merge base with the default branch cannot be found')
  const { ok, errors, settings } = commandsAt(top, head, system)
  if (!ok) throw new Refusal(`the settings in HEAD are in error: ${errors[0]}`)
  const zList = (text) => (text ?? '').split('\0').filter(Boolean)
  const touched = zList(git('diff', '--name-only', '--no-renames', '-z', base, head, '--')).sort()
  const stories = storiesOf(top, epic)
  const files = zList(git('ls-files', '-z'))
    .filter((path) => BROWSER_FILE.test(path) || (isTestFile(path, settings.checks.testFiles) && !/\.test\./.test(path)))
  const screenGroups = stories.filter((one) => one.routes.length > 0)
    .map((one) => ({ story: one.id, routes: one.routes, checks: checksForScreens(top, one.routes, files) }))

  let [units, checks, unread, rest] = [[], [], [], null]
  if (touched.length > 0) {
    const own = await selectReaders(top, base, head, [], system)
    const routes = unique(stories.flatMap((one) => one.routes))
    const all = routes.length === 0 ? own : await selectReaders(top, base, head, routes, system)
    ;[units, checks, rest] = [own.units, all.checks, own.rest]
    const merged = own.unread.length === 0 ? [] : stories.map((one) => {
      const merge = findMerge(git, ref, one.id)
      const changed = merge === null ? [] : zList(git('diff', '--name-only', '--no-renames', '-z', merge.base, merge.commit, '--'))
      return { id: one.id, changed }
    })
    unread = own.unread.map((file) => {
      const story = merged.findLast((one) => one.changed.includes(file))?.id ?? null
      return { file, story, checks: screenGroups.find((one) => one.story === story)?.checks ?? [] }
    })
    checks = unique([...checks, ...unread.flatMap((one) => one.checks)])
  }
  const owed = attempt(() => readOwed({ epic }, system), null)
  if (owed === null) throw new Refusal('the owed record cannot be read')
  const list = { commit: head, touched, readers: { units, checks },
    keyChecks: settings.commands.keyChecks ?? null, screenGroups,
    owed: unique(owed.filter((one) => git('merge-base', '--is-ancestor', one.commit, head) !== null).flatMap((one) => one.checks)),
    unread, notChecked: rest !== null || unread.some((one) => one.checks.length === 0), rest }
  return list
}

function linesOf({ commit, touched, readers, keyChecks, screenGroups, owed, unread }) {
  const block = (title, items) => [`${title} (${items.length}):`, ...items.map((one) => `  ${one}`)]
  return [`commit: ${commit}`,
    ...(touched.length === 0 ? ['touched (0): no story is merged yet'] : block('touched', touched)),
    ...block('unit readers', readers.units), ...block('check readers', readers.checks),
    `key checks: ${keyChecks ?? 'commands.keyChecks is not set'}`,
    ...block('screen groups', screenGroups.map((one) => `${one.story} ${one.routes.join(', ')}: ${one.checks.join(', ') || 'no check'}`)),
    ...block('owed', owed),
    ...block('unread', unread.map((one) => `${one.file} (${one.story ?? 'no story'}): ${one.checks.join(', ') || 'no check'}`))]
}

/** Writes through a temporary name; a link at `out` is refused. */
function write(out, list) {
  if (attempt(() => lstatSync(out).isSymbolicLink(), false)) throw new Refusal(`${out} is a link`)
  const temp = `${out}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, `${JSON.stringify(list, null, 2)}\n`, { flag: 'wx' })
    renameSync(temp, out)
  } finally {
    rmSync(temp, { force: true })
  }
}

export async function main(args, system = SYSTEM) {
  const opts = {}
  for (let at = 0; at < args.length; at += 2) {
    const key = ['--epic', '--out'].includes(args[at]) ? args[at].slice(2) : null
    if (key === null || !args[at + 1] || Object.hasOwn(opts, key)) return system.err(`${NAME}: bad arguments\n${USAGE}\n`), 2
    opts[key] = args[at + 1]
  }
  if (!EPIC.test(opts.epic ?? '')) return system.err(`${NAME}: --epic <folder> is needed\n${USAGE}\n`), 2
  try {
    const opened = openRepo(system.cwd())
    if (!opened.ok) throw new Refusal(opened.error)
    const list = await buildList(opened.top, opts.epic, system)
    if (opts.out === undefined) linesOf(list).forEach((line) => system.out(`${safeText(line)}\n`))
    else {
      write(opts.out, list)
      system.out(`${NAME}: wrote ${safeText(opts.out)}\n`)
    }
    const { rest, notChecked, unread } = list
    if (rest !== null) system.err(`${NAME}: not checked: browser checks not fully known: ${safeText(rest)}\n`)
    if (unread.some((one) => one.checks.length === 0)) system.err(`${NAME}: not checked: a changed code file has no reader (see unread)\n`)
    return notChecked ? 1 : 0
  } catch (error) {
    const what = error instanceof Refusal ? 'refused' : 'an error'
    system.err(`${NAME}: ${what}: ${safeText(error instanceof Error ? error.message : String(error)).slice(0, 300)}\n`)
    return 1
  }
}

if (process.argv[1] && attempt(() => realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)), false)) {
  process.exitCode = await main(process.argv.slice(2))
}
