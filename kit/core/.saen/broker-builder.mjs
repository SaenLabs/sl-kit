// broker-builder.mjs: the size of a builder's broker run, and the end time of its lease.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker.mjs (the options) and broker-run.mjs (the check); no command
// line. Node built-ins and git only. Importing it runs nothing; system arguments are for tests.
// WHAT A BUILDER MAY RUN. In a `broker.mjs run --class builder` command, the story's OWN check or test files are those its branch added or changed (against the merge
// base with the integration branch; the work tree and untracked files count), and the readers of those changes: the tests affected-tests.mjs lists, and a check-folder
// file whose imports or named paths reach one. Refused (exit 2) when (a) it is a test run (vitest, jest, mocha, pytest, `playwright test`, `node --test`, or a package
// script whose name is or starts with test, check, checks, e2e or journeys, but not a type, lint or format check such as check:lint) that names none of those files (a
// whole-suite run); in it a folder, a glob, or a filter word fitting another test file is another file; or (b) a file it names, or a list file it names, holds a check
// or test file that is not one of them, or a script is given a whole check folder, or a `for` loop runs a check folder's files, that hold another check. Any other
// command that names no such file (a build, a stack, a server) passes. A CHECK OR TEST FILE is one by check-records.mjs isTestFile (with checks.testFiles) or, here
// only, a code file or run-all script under a folder e2e, checks, journeys or browser: never a helper (by folder or name: setup, server, fixtures, utils and the like),
// a *.config.*, a .d.ts, a build output or node_modules; in a command or a list only when on disk; not a word of git, cat, a linter, `node --check`, or a loaded --import.
// A RUNNER: the script a command executes (no test run), under e2e or browser and in no checks or journeys folder, passes when that command also names, after it, one of
// the story's own checks (a path, a bare name without extension, or in a list file). Alone it is a check. Judged by the command, never by a file's text.
// KNOWN LIMIT: a bare word equal to the story's own check name lets a runner pass though it may run more (it stops habit, not a deliberate trick).
// THE UNIT SUITES. A run that is exactly commands.unitAll or commands.unitShared (words joined by one space, or `bash|sh -c` and the text) of the settings committed
// at THE BASE (never HEAD or the work tree; no base, no pass) passes, logged as a `why` line with its name; never a browser or e2e run (playwright, cypress and the
// like, an e2e word, --browser). THE BASE: the nearest, by commits, local or remote branch other than the current one that fits the settings' integrationBranch or
// `feature/epic-*`, or is `main`, `master`, `develop`, `trunk` or a remote's HEAD. With no such branch, or outside a git repo, a test run and a run naming a check file
// are refused. Shell text is split into its commands, `cd` followed; `:<line>` and `::<name>` are dropped. git runs in the top folder, without GIT_DIR and the like.
// LIST FILES. An argument that ends in .txt, .list or .lst, or starts with `@`, and names a file on disk is a list file when a line of it (first 1 MiB; blank and `#`
// lines skipped) is a check or test file; its lines are then the files named, and another line is refused. A link or unreadable file is refused. THE WAY OUT (1.9.8):
// `--why "<reason>"`, 10 to 300 characters: any reason passes, written to the broker's event log (type `why`, with `repo`; refused when it cannot be written): a logged
// speed bump, not a proof, counted in the release report (release-end-list.mjs). One naming the owner as its speaker (OWNER) passes only when the text between its double quotes is an owner
// message (H7: an answer or typed message of this repo's sessions within 24 h, used once: system.ownerWhy, broker-run.mjs's full-run-rule.mjs useOwnerWhy). An
// `R<n>` is logged as `ruling` only when on the integration branch's BATCHES.md as committed at the epic's Ready commit (M6). ONLY AN EXPLICIT `--class builder` is
// measured and gets an end. THE LEASE END: `--for <minutes>` (1 to 240; default 30), recorded as `ends` (ISO) and printed by `broker status`; nothing here ends a lease that passes it.
// KNOWN GAPS. Runs inside another live lease or with SAEN_BROKER=off; a script or package script that finds files itself (`find | xargs`, another loop or runner name); alias and package imports.
//   askProblem(asked)  null, or the usage text for a bad --why or --for (exit 2). forOf(spec), endsOf(minutes, since)  a builder lease's minutes; its { ends }. SYSTEM  what a test replaces
//   check(asked, system, state, run)  the refusal text, or null. allowedFiles(..)  { files, others, changed, readers, top, based, base, ref, folder }. unitSuiteOf(..)  'unitAll', 'unitShared' or null
import { spawnSync } from 'node:child_process'
import { closeSync, fstatSync, lstatSync, openSync, readSync, constants } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as LOG from './broker-log.mjs'
import { safeText } from './run-ledger.mjs'
import { isTestFile } from './check-records.mjs'
import { readCommitSettings } from './opt-in.mjs'; import { setupRefusal } from './worktree-setup.mjs' // 119.15

const HERE = dirname(fileURLToPath(import.meta.url))
const [WHY_MIN, WHY_MAX, LIST_MAX, LIST_NAME] = [10, 300, 1024 * 1024, /\.(?:txt|list|lst)$/]
export const FOR_DEFAULT = 30, OWNER = /\bowners?(?:'s|’s|s'|’)|\b(?:per|by|from)\s+(?:the\s+)?owners?\b|\bowners?\s+(?:said|says|asked|asks|approved|approves|agreed|agrees|wants|wanted|told|tells|ruled|rules|ruling|decided|decides|confirmed|confirms|requested|requests|chose|okayed|ok'd|accepted|allowed|gave|signed)\b/i // F-L9: the owner as the speaker ("owner said", "the owner's", "per the owner"), not the word alone; release-end-list.mjs's too
const [RULE_ID, READY_LINE, FOLDER, BASES] = [/\bR(\d{1,3})\b/g, /^- \*\*Ready to implement\*\*: \d{4}.*$/m, /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, /^(?:feature\/epic-.+|main|master|develop|trunk)$/]
const CHECK_DIR = /(?:^|\/)(?:e2e|checks|journeys|browser)\/(?:[^/]+\/)*(?:[^/]+\.(?:[cm]?[jt]sx?|py)|(?:run[-_])?all(?:[-_][\w-]+)?\.sh|run[-_](?:checks|e2e|journeys)[\w-]*\.sh)$/
const [SCRIPT_FILE, INTERPRETER, KEPT] = [/\.(?:[cm]?[jt]sx?|py|sh)$/, /^(?:node|tsx|bun|bash|sh|zsh|deno|python3?)$/, /(?:^|\/)(?:checks|journeys)\//] // KEPT: never a runner there
const bare = (path) => basename(path).replace(/\.[^.]+$/, '')
const NOT_CHECK = /(?:^|\/)(?:node_modules|dist|build|out|coverage|\.next|fixtures?|helpers?|support|utils?|lib|mocks?|page-objects)\/|^\.\.\/|\.config\.[cm]?[jt]s$|\.d\.[cm]?ts$/
const HELPER = /(?:^|\/)(?:_[^/]*|(?:[^/]*[-_.])?(?:setup|teardown|server|helpers?|fixtures?|utils?|env|support|seed|mocks?))\.[a-z]+$/
const CHECK_FOLDER = /(?:^|\/)(?:e2e|tests?)\/(?:[^/]+\/)*(?:checks|journeys|e2e)$|^(?:checks|journeys|e2e)$/
const LOADS = /^(?:-r|--(?:import|require|loader|experimental-loader|setupFiles|globalSetup))$/ // its value is loaded, not a check
const [IMPORTED, PATH_NAMED] = [/(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"`](\.{1,2}\/[^'"`\n]+)['"`]/g, /[\w.@+-]*\/[\w./@+-]+\.(?:[cm]?[jt]sx?|py|sh)\b/g]
const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '.mts', '.cts', '/index.ts', '/index.js', '/index.mjs']
const inCheckDir = (path) => CHECK_DIR.test(path) && !NOT_CHECK.test(path) && !HELPER.test(path)

function readsChanged(top, path, changed, system) { // it, or what it imports by a relative path, imports or names a changed file
  const queue = [path]
  for (let i = 0; i < queue.length && i < 200; i++) {
    const text = system.read(join(top, queue[i]), LIST_MAX).text ?? ''
    for (const [name] of text.matchAll(PATH_NAMED)) {
      const tail = name.replace(/^(?:\.{0,2}\/)+/, '')
      if (tail.includes('/') && changed.some((one) => one === tail || one.endsWith(`/${tail}`))) return true
    }
    for (const [, spec] of text.matchAll(IMPORTED)) {
      const to = relative(top, resolve(top, dirname(queue[i]), spec))
      const tries = [...EXTENSIONS.map((end) => to + end), to.replace(/\.([cm]?)js(x?)$/, '.$1ts$2')]
      if (tries.some((one) => changed.includes(one))) return true
      const next = tries.find((one) => system.read(join(top, one), 1).problem === undefined)
      if (next !== undefined && !queue.includes(next)) queue.push(next)
    }
  }
  return false
}
const isCheck = (path, patterns) => isTestFile(path, patterns) || inCheckDir(path)
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const gitFree = () => Object.fromEntries(Object.entries({ ...process.env, GIT_ALLOW_PROTOCOL: 'none' }).filter(([name]) => !['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR'].includes(name))) // the environment without what would point git at another repo than the folder's
export const SYSTEM = Object.freeze({
  git: (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, maxBuffer: 1 << 26, env: gitFree() }),
  affected: (cwd, base) => spawnSync(process.execPath, [join(HERE, 'affected-tests.mjs'), '--base', base], { cwd, encoding: 'utf8', shell: false, timeout: 120_000, maxBuffer: 1 << 26, env: gitFree() }),
  read: (path, max) => { // the first `max` bytes of a regular file that is no link: { text } or { problem }
    let fd = null
    try { if (lstatSync(path).isSymbolicLink()) return { problem: 'a link' }
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      if (!fstatSync(fd).isFile()) return { problem: 'not a file' }
      const bytes = Buffer.alloc(max)
      return { text: bytes.subarray(0, readSync(fd, bytes, 0, max, 0)).toString('utf8') }
    } catch { return { problem: 'unreadable' } } finally { if (fd !== null) closeSync(fd) }
  },
  settingsAt: (top, commit) => readCommitSettings(commit, top),
})

export function askProblem(asked) {
  if ((asked.why !== undefined || asked.for !== undefined) && !(asked.classGiven && asked.class === 'builder')) return '--why and --for are for --class builder runs'
  if (asked.for !== undefined && !(/^\d{1,3}$/.test(asked.for) && Number(asked.for) >= 1 && Number(asked.for) <= 240)) return '--for must be 1 to 240 minutes'
  if (asked.why !== undefined && !(asked.why.trim().length >= WHY_MIN && asked.why.length <= WHY_MAX)) return `--why "<reason>" must be ${WHY_MIN} to ${WHY_MAX} characters: the reason for the run, logged and counted in the release report`
  return null
}
export const forOf = (spec) => (spec.class === 'builder' && spec.for !== undefined ? Number(spec.for) : undefined)
export const endsOf = (minutes, since) => (Number.isFinite(minutes) && Number.isFinite(since) ? { ends: new Date(since + minutes * 60_000).toISOString() } : {})

function templateOf(text) {
  const template = attempt(() => JSON.parse(text).integrationBranch)
  if (typeof template !== 'string' || template === '') return null
  const plain = template.split(/(\{NN\}|\{slug\})/).map((part, i, all) => (part === '{NN}' ? (all.indexOf(part) === i ? '(?<NN>\\d+)' : '\\d+') : part === '{slug}' ? (all.indexOf(part) === i ? '(?<slug>.+)' : '.+') : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  return new RegExp(`^${plain.join('')}$`)
}

export function allowedFiles(cwd, patterns, system = SYSTEM) {
  const top = system.git(cwd, ['rev-parse', '--show-toplevel']).stdout?.trim()
  if (!top) return { files: new Set(), others: [], readers: false, top: null, based: false, base: null }
  const out = (...args) => { const r = system.git(top, args); return r.status === 0 ? r.stdout : null }
  const list = (...args) => (out(...args) ?? '').split('\n').filter(Boolean)
  const current = out('symbolic-ref', '-q', 'HEAD')?.trim().replace(/^refs\/heads\//, '')
  const template = templateOf(out('show', 'HEAD:.saen/process.json'))
  let best = null
  for (const line of list('for-each-ref', '--format=%(refname) %(symref)', 'refs/heads', 'refs/remotes')) {
    const [ref, points] = line.split(' ')
    const remote = ref.startsWith('refs/remotes/')
    const name = (points || ref).replace(/^refs\/(?:heads\/|remotes\/[^/]+\/)/, '')
    if (name === current || !(BASES.test(name) || template?.test(name) || (remote && points))) continue
    const base = out('merge-base', 'HEAD', ref)?.trim()
    const count = base ? Number(out('rev-list', '--count', `${base}..HEAD`)) : NaN
    const [named, folder] = [template?.exec(name)?.groups ?? {}, /^feature\/epic-(.+)$/.exec(name)?.[1]] // the epic folder of an integration branch
    if (Number.isFinite(count) && (best === null || count < best.count)) best = { base, count, ref, folder: [named.NN && named.slug ? `${named.NN}-${named.slug}` : folder].find((one) => FOLDER.test(one ?? '')) ?? null }
  }
  const changed = [...list('diff', '--name-only', '--no-renames', best?.base ?? 'HEAD'), ...list('ls-files', '--others', '--exclude-standard')]
  const files = new Set(changed.filter((path) => isCheck(path, patterns)))
  let readers = false
  if (best !== null && changed.length > 0) {
    const result = system.affected(top, best.base)
    if (/^affected-tests: \d+ tests for /m.test(result?.stdout ?? '') && [0, 1].includes(result.status)) { // exit 1 is also a failed git: the summary line says read
      readers = true
      for (const line of result.stdout.split('\n')) if (isCheck(line, patterns)) files.add(line)
    }
  }
  const others = list('ls-files', '--cached', '--others', '--exclude-standard').filter((path) => isCheck(path, patterns) && !files.has(path))
  return { files, others, changed, readers, top, based: best !== null, base: best?.base ?? null, ref: best?.ref ?? null, folder: best?.folder ?? null }
}
/** The R<n> of `why` on the integration branch's BATCHES.md as committed at the epic's Ready commit (M6), else none. */
function rulingsOf(top, { ref, folder }, why, run) {
  const [ids, show, readme] = [[...new Set([...why.matchAll(RULE_ID)].map((m) => m[1]))], (spec) => { const r = run.git(top, ['show', spec]); return r.status === 0 ? r.stdout : '' }, `docs/epics/${folder}/README.md`]
  const line = ids.length > 0 && folder ? READY_LINE.exec(show(`${ref}:${readme}`))?.[0] : undefined // the Ready commit: the first of the branch with this Ready line
  const ready = !line ? null : (run.git(top, ['log', '--reverse', '--format=%H', '-G', '^- \\*\\*Ready to implement\\*\\*: [0-9]{4}', ref, '--', readme]).stdout ?? '').split('\n').find((commit) => /^[0-9a-f]{40,64}$/.test(commit) && show(`${commit}:${readme}`).split('\n').includes(line))
  return ids.filter((n) => ready && new RegExp(`^\\s*- (?:\\*\\*)?R${n}(?!\\d)`, 'm').test(show(`${ready}:docs/epics/${folder}/BATCHES.md`))).map((n) => `R${n}`)
}

const [SHELLS, RUNNERS, MANAGERS, SCRIPT] = [/^(?:bash|sh|zsh|dash)$/, /^(?:vitest|jest|mocha|pytest|py\.test)$/, /^(?:npm|pnpm|yarn|bun|turbo)$/, /^(?:test|check|checks|e2e|journeys)(?:$|[:_.-])/]
const STATIC = /^checks?[:_.-](?:types?|typecheck|tsc|ts|lint|eslint|format|fmt|prettier|style)(?:$|[:_.-])/ // by name (check-types, check:lint): a build step, never a test run
const [NOT_A_RUN, READS_ONLY] = [/^(?:echo|printf|grep|rg|cat|ls|which|pkill|pgrep|git|mkdir|rm|cp|mv)$/, /^(?:eslint|prettier|biome|tsc)$/] // READS_ONLY: as after NOT_A_RUN, their words run no file of a check folder
const [INSTALLS, DIRECTED] = [/^(?:install|add|remove|uninstall|i|ci|update|up)$/, /^(?:-C|--dir|--prefix|--cwd|--filter|-F|-w|--workspace)$/]
const VALUED = /^(?:-C|-c|-g|-k|-m|--dir|--root|--rootdir|--prefix|--cwd|--config|--output\w*|--outDir|--junitxml|--reporter|--test-reporter[\w-]*|--exclude|--ignore[\w-]*|--grep|--project|--filter)$/ // the next word is its value
const nameOf = (word) => basename(word).replace(/\.[cm]?js$/, '')

function shellSegments(text) { // the commands of a shell text, each a list of words with their quotes removed
  const segments = [[]]
  let [word, quote] = [null, null]
  const push = () => { if (word !== null) segments.at(-1).push(word); word = null }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote !== null) { if (c === quote) quote = null; else word += c }
    else if (c === '"' || c === "'") { quote = c; word ??= '' }
    else if (c === ' ' || c === '\t') push()
    else if (c === '\n' || c === ';' || c === '|' || (c === '&' && text[i - 1] !== '>' && text[i + 1] !== '>')) { push(); segments.push([]) }
    else word = (word ?? '') + c
  }
  push()
  return segments.filter((one) => one.length > 0)
}
function segmentsOf(argv, depth = 0) { // the command itself, or those of its `-c` shell text
  const shell = argv.findIndex((word) => SHELLS.test(basename(word)))
  const flag = shell < 0 ? -1 : argv.findIndex((word, i) => i > shell && /^-[a-z]*c$/.test(word))
  if (flag < 0 || argv[flag + 1] === undefined || depth > 3) return [argv]
  return shellSegments(argv[flag + 1]).flatMap((one) => segmentsOf(one, depth + 1))
}
function runnerAt(words) { // the place of the word after which a test run's arguments start, or -1 when it is no test run
  const tokens = words.map((word) => word.replace(/^(?:\$?\()+|\)+$/g, ''))
  const first = tokens.find((word) => !/^\w+=/.test(word)) ?? ''
  if (NOT_A_RUN.test(basename(first)) || tokens.some((word, i) => INSTALLS.test(word) && /^(?:pip3?|npm|pnpm|yarn|bun)$/.test(tokens[i - 1] ?? ''))) return -1
  for (let i = 0; i < tokens.length; i++) {
    const name = nameOf(tokens[i])
    if (RUNNERS.test(name) && !DIRECTED.test(tokens[i - 1] ?? '')) return i
    if (name === 'playwright') { const at = tokens.indexOf('test', i + 1); if (at > 0) return at }
    if (name === 'node' && tokens.some((word, at) => at > i && /^--test(?:=|$)/.test(word))) return i
    if (MANAGERS.test(name)) {
      const at = tokens.findIndex((word, n) => n > i && !DIRECTED.test(tokens[n - 1] ?? '') && ((SCRIPT.test(word) && !STATIC.test(word)) || (name === 'npm' && word === 't')))
      if (at > 0) return at
    }
  }
  return -1
}

function namedBy(command, cwd, top, others, patterns, own, mine, system) { // what a command names (paths from the top folder)
  const [named, problems, wide, names] = [new Set(), new Set(), new Set(), new Set([...mine].map(bare))]
  let [said, lines, at, runs, unnamed, piped, quiet, loop] = [[], [], cwd, 0, 0, false, false, null] // said: one command's [path, word] pairs; lines: of its lists
  const holdsOthers = (word) => others.some((path) => path.startsWith(`${rel(word)}/`)) // the folder holds another check
  const shown = (word) => safeText(word).slice(0, 80)
  const rel = (word) => relative(top, isAbsolute(word) ? word : resolve(at, word))
  const stat = (word) => attempt(() => lstatSync(resolve(at, word), { throwIfNoEntry: false }))
  const isNamed = (word) => isTestFile(rel(word), patterns) || (inCheckDir(rel(word)) && stat(word)?.isFile() === true)
  const read = (raw, loaded, pos) => { // the check or test files of one word; true when it named any
    const word = raw.replace(/^-[^=]*=/, '').replace(/^(?:\$?\()+|^['"]|['";&|)]+$/g, '').replace(/::.*$/, '').replace(/(?::\d+)+$/, '')
    if (word === '' || word.startsWith('-') || /[*?{]/.test(word)) return false
    if (quiet || loaded ? isTestFile(rel(word), patterns) : isNamed(word)) return said.push([rel(word), pos]), true
    const listed = word.replace(/^@/, '')
    if (!(word.startsWith('@') || LIST_NAME.test(word)) || stat(listed) === undefined) return false
    const got = system.read(resolve(at, listed), LIST_MAX)
    if (got.problem) return problems.add(`${shown(word)} is ${got.problem}`), false
    const entries = got.text.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#'))
    const tests = entries.filter((line) => !/\s/.test(line) && isNamed(line))
    if (tests.length === 0) return false
    if (tests.length !== entries.length) problems.add(`${shown(word)} is not a list of check or test files only`)
    lines.push(...entries)
    for (const line of tests) said.push([rel(line), pos])
    return true
  }
  for (const words of segmentsOf(command)) {
    if (words[0] === 'cd' && words[1] !== undefined) { at = resolve(at, words[1]); continue }
    const head = words.filter((word) => !/^\w+=/.test(word)).slice(0, 3).map(nameOf)
    quiet = NOT_A_RUN.test(head[0] ?? '') || head.some((word) => READS_ONLY.test(word)) || words.includes('--check')
    ;[said, lines] = [[], []]
    const found = words.flatMap((word, i) => {
      const loaded = LOADS.test(words[i - 1] ?? '') || /^--(?:import|require|loader)=/.test(word)
      return (/\s/.test(word) ? [word, ...word.split(/\s+/)] : [word]).map((one) => read(one, loaded, i))
    })
    // a script given a whole check folder, and `for f in <check folder>/*; do node "$f"`
    const tool = words.findIndex((word) => !/^(?:\w+=.*|do|npx|exec)$/.test(word))
    const runs1 = !quiet && INTERPRETER.test(nameOf(words[tool] ?? ''))
    const exe = words.findIndex((word) => INTERPRETER.test(nameOf(word)))
    const started = words.findIndex((word, i) => i >= (exe < 0 ? tool : exe + 1) && SCRIPT_FILE.test(word) && !word.startsWith('-') && !LOADS.test(words[i - 1] ?? ''))
    const path = started < 0 || (exe < 0 && started !== tool) || words.slice(exe + 1, started).some((word) => /^(?:-[ep]|--eval|--print)/.test(word)) ? null : rel(words[started])
    const excused = path !== null && !quiet && runnerAt(words) < 0 && inCheckDir(path) && !KEPT.test(path) && !isTestFile(path, patterns) &&
      (said.some(([one, i]) => i > started && one !== path && own(one)) || [...words.slice(started + 1), ...lines].some((word) => names.has(word)))
    for (const [one, i] of said) if (!(excused && i === started)) named.add(one)
    if (words[0] === 'for') loop = words.slice(3).map((word) => word.replace(/\/\*[^/]*$/, '')).find((word) => CHECK_FOLDER.test(rel(word)) && holdsOthers(word)) ?? null
    if (runs1 && loop !== null && words[0] === 'do' && words.slice(tool).some((word) => word.includes('$'))) wide.add(shown(loop))
    const script = runs1 ? words.findIndex((word, i) => i > tool && /\.(?:[cm]?[jt]sx?|py|sh)$/.test(word)) : -1
    for (let i = script + 1; script >= 0 && i < words.length; i++) if (!words[i - 1].startsWith('-') && stat(words[i])?.isDirectory() && CHECK_FOLDER.test(rel(words[i])) && holdsOthers(words[i])) wide.add(shown(words[i]))
    const start = runnerAt(words)
    if (words.some((word) => basename(word) === 'xargs')) piped = true
    if (start < 0) continue
    runs += 1
    if (!found.includes(true)) unnamed += 1
    for (let i = start + 1; i < words.length; i++) {
      const [word, before] = [words[i], words[i - 1]]
      if (word.startsWith('-') || VALUED.test(before) || /[<>]/.test(word)) continue
      if (/[*{]/.test(word) || (/[?[]/.test(word) && word.includes('/')) || stat(word)?.isDirectory()) wide.add(shown(word))
      else if (!before.startsWith('-') && word.length > 1 && !/^(?:run|test|watch|related)$/.test(word) && stat(word) === undefined) {
        const hit = others.find((path) => path.includes(word))
        if (hit !== undefined) wide.add(`${shown(word)} (${hit})`)
      }
    }
  }
  if (piped && named.size > 0) unnamed = 0 // `cat list | xargs <runner>`: the files are named by another command of the line
  return { named: [...named], problems: [...problems], wide: [...wide], runs, unnamed }
}

const BROWSER = /^(?:playwright|cypress|wdio|testcafe|nightwatch|puppeteer)$|(?:^|[^a-z0-9])e2e(?:$|[^a-z0-9])|^--browser(?:=|$)/i // never a unit suite
export function unitSuiteOf(command, top, base, system = SYSTEM) {
  const left = (word, before = '') => /^--(?:exclude|ignore)/.test(word) || /^--(?:exclude|ignore)[\w-]*$/.test(before) // left out of the run: no browser run
  const browser = (words) => words.some((word, i) => BROWSER.test(nameOf(word)) && !left(word, words[i - 1]))
  if (top === null || !base || segmentsOf(command).some(browser)) return null
  const read = attempt(() => system.settingsAt(top, base))
  if (!read?.ok) return null
  const shell = command.length === 3 && SHELLS.test(basename(command[0])) && command[1] === '-c' ? command[2] : null
  return ['unitAll', 'unitShared'].find((name) => {
    const text = read.settings.commands?.[name]; return typeof text === 'string' && text.trim() !== '' && (text === shell || text === command.join(' '))
  }) ?? null
}

export function check(asked, system, state, run = SYSTEM) {
  if (asked.class !== 'builder' || !asked.classGiven) return null // a run with no --class is the old default: not measured
  const cwd = system.cwd()
  const patterns = attempt(() => system.settings(cwd).settings.checks?.testFiles, []) ?? []
  const { files, others, changed, readers, top, based, base, ref, folder } = allowedFiles(cwd, patterns, run)
  const own = (path) => files.has(path) || (based && inCheckDir(path) && readsChanged(top, path, changed, run)) // its own, or a check that reads its changes
  const { named, problems, wide, runs, unnamed } = namedBy(asked.command, cwd, top ?? cwd, others, patterns, own, files, run)
  const unset = runs > 0 && top !== null ? (run.setup ?? setupRefusal)(top) : null; if (unset) return `builder run refused: ${unset}` // THE SETUP (119.15): with checks.worktreeReady true on the default refs, a test run in a worktree never set up or stale (worktree-setup.mjs) is refused; no --why passes it
  const bad = [...problems, ...named.filter((path) => !own(path)), ...wide]
  const measured = runs > 0 || named.length > 0 || problems.length > 0 || wide.length > 0
  let line = null
  if (measured && (top === null || !based)) line = `${top === null ? 'not in a git repo' : 'no integration branch found'}, so the run cannot be measured`
  else if (bad.length > 0) line = `${bad.length} check or test file${bad.length === 1 ? '' : 's'} outside this branch's own and the readers of its changed files: ${bad.slice(0, 3).join(', ')}`
  else if (unnamed > 0) line = 'no check file named (a whole-suite run), count 0'
  if (line === null) return null
  const suite = unitSuiteOf(asked.command, top, base, run) // THE UNIT SUITES: logged as a why line, with the name
  const why = suite !== null ? `commands.${suite}` : asked.why
  const owned = suite === null && why !== undefined && OWNER.test(why) ? (system.ownerWhy?.({ top, why, what: asked.what }) ?? (system.ownerWhy ? null : "builder run refused: a --why that names the owner passes only when the text between its double quotes is an owner message (full-run-rule.mjs cannot be loaded to find one); give the reason without naming the owner")) : null; if (owned !== null) return owned // H7, R22: full-run-rule.mjs useOwnerWhy
  if (why !== undefined) {
    try { state()
      const ruling = suite === null && top !== null ? attempt(() => rulingsOf(top, { ref, folder }, why, run), []) : [] // M6: only a committed ruling
      LOG.write({ type: 'why', class: 'builder', what: asked.what, why: safeText(why), files: suite !== null ? [] : bad.slice(0, 20), repo: attempt(() => LOG.repoOf(top).repo) ?? top, ...(suite !== null ? { suite } : {}), ...(ruling.length > 0 ? { ruling } : {}) }, system)
      return null
    } catch (error) {
      return `builder run refused: the ${suite !== null ? why : '--why'} line could not be written to the broker log (${safeText(String(error?.message ?? error))})`
    }
  }
  const unread = top !== null && based && !readers ? ' (the readers of the changed files were not read)' : ''
  return `builder run refused: ${line}${unread}; run only the story's own checks, or add --why "<reason>" (${WHY_MIN} to ${WHY_MAX} characters, logged and counted in the release report)`
}
