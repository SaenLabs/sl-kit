#!/usr/bin/env node
// local-gate.mjs: runs the repo's own checks on this computer before a commit and before a push, keeps a record of
// each commit whose full check passed, and can tell GitHub so with a `local-verify` commit status.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins. It starts git, /bin/bash with the repo's own commands.verifyCommit, commands.lint,
// commands.typecheck or commands.verifyPr (never with any other text), and, for post-status only, `gh`. No ref
// name, commit id or URL ever reaches a shell.
//
//   node .saen/local-gate.mjs install              writes the pre-commit and pre-push hooks (see INSTALL)
//   node .saen/local-gate.mjs hook pre-commit      runs commands.verifyCommit (what the pre-commit hook runs)
//   node .saen/local-gate.mjs hook pre-push [<remote> <url>]
//                                                  decides each ref git is about to push (see PRE-PUSH)
//   node .saen/local-gate.mjs verify               runs commands.verifyPr for HEAD and saves its pass record
//   node .saen/local-gate.mjs status [<commit>]    says whether that commit (HEAD) has a pass record that counts
//   node .saen/local-gate.mjs post-status [<remote>]
//                                                  sends a `local-verify` success status for HEAD to GitHub
//   node .saen/local-gate.mjs pr-check <PR text file> --base <ref>
//                                                  checks a pull request's text against its branch (see PR-CHECK)
//
// Exit codes: 0 done, passed, or nothing to do; 1 refused, a check failed, or no pass record (status); 2 bad
// arguments, or the script was not started from its file but as a folder, through stdin or with -e; pr-check also
// 2 for a base that is no commit and 3 for settings in error at the merge base (review-tier.mjs's codes).
//
// THE SETTINGS (opt-in.mjs): optIn.localGate turns the hooks on; localGate.lightBranches and localGate.warnMinutes.
// The pre-commit hook reads the settings on disk: a commit is what makes them HEAD's. The pre-push hook reads
// optIn.localGate and localGate.lightBranches from HEAD's committed copy, so an edit that is not committed cannot
// turn the push gate off or make a branch light; when the copy on disk differs from HEAD's on either, it prints one
// line saying so (HEAD's wins). verify, status and post-status read HEAD's committed copy too. With the switch off,
// both hooks exit 0 and run nothing. With the settings in error (for the pre-push hook: HEAD's copy or the one on
// disk), both hooks refuse (exit 1) and name each error: a typo must not turn the gate off unnoticed. verify,
// status and post-status work with the switch off.
//
// JUDGE FROM MAIN (optIn.judgeFromMain). The default ref is refs/remotes/origin/<the branch that
// refs/remotes/origin/HEAD names>, or refs/remotes/origin/main when there is no refs/remotes/origin/HEAD. When the
// merge base of HEAD and the default ref has optIn.judgeFromMain on in its committed settings, the pre-push hook,
// verify, status and post-status take optIn.localGate, localGate.lightBranches and commands.verifyPr from that merge
// base, not from HEAD, and verify names the merge base's known-failure register (KNOWN FAILURES) in the pass record.
// For each of the four on which HEAD's copy differs, it prints one line naming it; the merge base's wins. HEAD's
// settings must still be good. verify gives commands.verifyPr the variable SAEN_JUDGE_BASE, the merge base's full
// id, so the repo can run `node .saen/judge-check.mjs run --base "$SAEN_JUDGE_BASE" .saen/<kit script>`. The pass
// record then keeps judgeBase, and counts only for the same merge base. With no default ref, no merge base, or the
// switch off at the merge base (or its settings in error), everything is as without this section. HEAD with no merge
// base, or more than one, is refused when the default ref's own settings (or one of the merge bases') have the switch
// on. The pre-commit hook keeps the settings on disk: it is fast feedback, not the judge.
//
// THE SIZE LIMIT (size-check.mjs). When HEAD's committed settings (the merge base's under JUDGE FROM MAIN) set
// sizeLimit.lines, the pre-push hook runs the check before anything else it runs, once for each commit the push sends
// (each ref's local id; deletes are skipped), with those settings: the files and the baseline are that commit's blobs,
// never the work tree, and the base is the merge base of that commit and the default ref (none when there is no
// default ref or no merge base). Each finding line is printed on stderr, then the push is refused
// (`local-gate: the push is refused`); a baseline or base that cannot be read refuses it too. Notes and warnings go to
// stdout. sizeLimit.lines null (the default): nothing is run or said.
//
// INSTALL. The hooks folder is the one git uses for this repo (`git rev-parse --git-path hooks`: in a linked
// worktree, the main repo's, which every worktree shares). Each hook is a small sh script that carries the line
// `# saenlabs-kit local gate` and only runs `node .saen/local-gate.mjs hook <name>` from the top folder. It changes
// no git setting. It refuses, and writes nothing, when core.hooksPath is set at any level (another hook manager
// runs the hooks: it prints the line to add to it), or when a hook file is there without that line, or is not a
// regular file. A hook file with that line is replaced by the current text; when both are already the current
// text, it says there is nothing to do. With the environment variable CI set to anything but empty, `false` or
// `0`, it installs nothing and exits 0. A checkout without .saen/local-gate.mjs (an older branch) makes both hooks
// print one line and exit 0.
//
// PRE-PUSH. git writes one line per ref: `<local ref> <local id> <remote ref> <remote id>`. Any line that is not
// exactly four fields, with ids of 40 or 64 lower-case hex digits and a remote ref under refs/ of at most 1024
// characters, with no control character, white space, $ ` ' or ", and none of the shapes git itself refuses (`..`,
// `//`, a part that starts with . or ends with .lock, an end in / or .), refuses the whole push before anything
// runs. The local ref is not read. Then, for each ref:
//   - a delete (an id of zeros) passes;
//   - a branch whose name (after refs/heads/) fits a localGate.lightBranches pattern runs commands.verifyCommit,
//     then commands.lint, then commands.typecheck, from the settings on disk, once for the whole push, on the work
//     tree as it is, not on the pushed commit. lint and typecheck run each when it is set and is not the same text
//     as a command this push already ran (one line says so); the first that fails stops the push, and its line
//     names it (`commands.lint failed (exit N)`). So a full check later does not fail on what these catch. In a
//     pattern, `*` stands for any text without /. A pattern that fits the default branch makes it light;
//   - any other ref (a tag, another branch) passes only if its commit has a pass record that counts. If it has
//     none and it is HEAD on a clean work tree, `verify` runs now, once for the whole push. Otherwise the push is
//     refused, with the command to run; nothing runs when any ref is refused.
//
// VERIFY. Only on a clean work tree (CLEAN, as in full-check.mjs): `git status --porcelain=v2
// --untracked-files=all --ignore-submodules=none` prints nothing and every file in `git ls-files -v` has the tag H.
// It prints HEAD's commands.verifyPr text, then runs it with /bin/bash -c in the top folder, with no input, its
// output shown, and the caller's environment without git's GIT_* variables (so TURBO_FORCE=true reaches it). It
// prints the minutes the run took. Only when it exits 0 and HEAD, its tree and the clean state are what they were
// before the run does it save the pass record. With localGate.warnMinutes set and passed, it prints a warning that
// names the `sl-fast-checks` skill; it never refuses for time. A command with {story} or {port} is refused: nothing
// fills it. THE REVIEW RULE (kit 1.9.7, review-gate.mjs): on an epic's integration branch verify refuses, before the
// run, a commit no done final review covers; it prints its `review rule:` line (off such a branch: `off`). passFor
// gives full-check.mjs and `broker.mjs run` verify's own checks and record (passFacts, savePass) for a run of theirs.
// THE PRE-PUSH HOOK'S OWN RUN, with the broker on, is verify in a `final` lease (review-gate.mjs leasedVerify). Each
// pushed ref that is not light meets the rule first, pass record or not (review-gate.mjs forPush).
// 1.9.8 (full-run-rule.mjs): its refusal of verify exits 1; an epic branch's push and post-status take its batch check.
//
// THE MACHINE-WIDE HOLD. Around every run of commands.verifyPr (verify, and so the pre-push hook's run for a branch
// that is not light) the gate writes a hold `local gate verify` to holds.jsonl in run-ledger.mjs's state folder, with
// workers.mjs's addHold, prints its id on stderr (`local-gate: machine-wide hold <id>`, for `workers.mjs may-start
// --own <id>`), and writes its release when the run ends, passed or failed. So another session's `workers.mjs
// may-start` sees the run from any repo; none inside a live lease, which books the room. Its runs of
// commands.verifyCommit (the pre-commit hook, a light push) write no hold. The gate runs the command with spawnSync and sets no signal handler, so a signal that ends the gate leaves no
// release: the hold is then stale by its process's identity and no longer counts. A hold that cannot be written (the
// state folder not writable, workers.mjs missing) never changes the run or the push: one line on stderr says so
// (`local-gate: the machine-wide hold could not be written: <why>`). workers.mjs is loaded only for verify and the
// pre-push hook, so a script that imports this file for githubRepo loads nothing more.
//
// KNOWN FAILURES (known-failures.mjs). Before the run, verify reads HEAD's committed `.saen/known-failures.json`, when
// HEAD has one. It must be a regular file (not a link) of at most 1 MiB, UTF-8 JSON, an object whose `entries` is a
// list of objects, each with an `id` of 1 to 64 of A-Z a-z 0-9 . _ -, every id once. Only the ids are read here;
// known-failures.mjs checks the rest. A register that cannot be read so is refused (exit 1) before anything runs: a
// pass that may stand on known failures cannot be described honestly without it. So is a register that HEAD does not
// have but that is on disk (ignored by git, so the tree still counts as clean): `check` would read it, and the gate
// could not name it. When the run passes and the register holds entries, the pass record keeps their ids (`known`)
// and verify, status and post-status say `register holds K known failures (<ids>)`. The gate does not know which
// entries this run matched: commands.verifyPr's own `known-failures.mjs check` decides that, and prints its own line;
// the gate's words name every entry HEAD's register holds, not the ones this run needed.
//
// THE PASS RECORD is `<git common folder>/saen-local-gate/passed/<commit id>`: shared by every worktree of the
// clone, never committed. It is JSON: { commit, tree, verifyPrSha256, minutes, date }, `known`, the list of
// known-failure ids, when HEAD's register holds entries, and `judgeBase` under JUDGE FROM MAIN. Its folders are made 0700 and the file 0600. A folder or file there that is a symbolic link, or not a folder or regular file, is refused.
// A record counts only when its commit and tree are the commit's, and its verifyPrSha256 is the SHA-256 of the
// commands.verifyPr text in HEAD's settings now (the merge base's under JUDGE FROM MAIN, where its judgeBase must
// also be that merge base's id): a changed full check needs a new run. A `known` that is there and is not a list of
// ids makes the record not count.
//
// POST-STATUS. The remote (default origin; a name of letters, digits, . _ and -) must point at github.com as
// https://github.com/<owner>/<repo>, git@github.com:<owner>/<repo> or ssh://git@github.com/<owner>/<repo>, each
// with or without .git, the owner and repo of letters, digits, . _ and -. The URL is never printed: it can hold a
// login. The URL is the remote's push URL (`git remote get-url --push`). HEAD must have a pass record that counts.
// It runs `gh api --hostname github.com -X POST repos/<owner>/<repo>/statuses/<HEAD>` (so GH_HOST cannot send it
// elsewhere) with state success, context local-verify and a fixed description, from a list of arguments. `gh` uses
// its own login: this script never reads, sets or prints a token or the environment. A failure from gh is shown as
// one short line, with anything shaped like a GitHub token hidden. The description is "commands.verifyPr passed on the
// developer's computer", or, when the record has known failures, "commands.verifyPr passed; register holds K known
// failures (<ids>)"; GitHub takes at most 140 characters, so the ids that do not fit are cut, and the list ends in `…`.
//
// PR-CHECK. The PR text file (a regular file of at most 1 MiB, UTF-8) is read once, then each check of PR_CHECKS runs
// on it, none skipped when an earlier one fails; the highest exit code wins. The checks:
//   - the review tier: the text must hold exactly one line that starts `Review tier` (any letter case, after any list
//     mark), of the form `Review tier: <A|B|C> — <reason>` with a reason that is not empty; review-tier.mjs's tier of
//     HEAD against the base is the floor (A > B > C). At or above it: `local-gate: review tier <X> (script <Y>)`,
//     exit 0. Below it: `local-gate: Review tier <X> is below the script's <Y>: <its first because line>`, exit 1.
//     No such line, two, or one of another form: exit 1, naming it.
//   - the open questions between stories (story-ready.mjs open-questions): for each epic folder `docs/epics/<name>`
//     (not one that starts with `_`) with a story file changed since the merge base of the base and HEAD, that has a
//     `stories` folder now. A question that is not ruled prints its `story-ready: open question between ...` line on
//     stderr and is exit 1; none prints `story-ready: no open questions between stories` on stdout. A PR that
//     changes no story file of an epic prints nothing about it.
//
// WHICH REPO. opt-in.mjs's openRepo chooses it from the working folder; every git command runs in its top folder
// with SAFE_GIT and gitEnv, so GIT_DIR, GIT_INDEX_FILE and GIT_WORK_TREE from a hook are ignored.
//
// WHAT THIS DOES NOT COVER. It is a mistake gate, not a security boundary. A person can skip a hook
// (`git commit --no-verify`, `git push --no-verify`) and can write a pass record by hand. The `local-verify`
// status says only that the developer's computer ran the check: it is as trustworthy as the people who can push
// and send statuses, so it suits a repo where only the owner merges, and does not replace CI for pull requests
// from outside contributors. The pre-commit hook checks the work tree, not exactly what is staged. It trusts the
// `git`, `node`, `/bin/bash` and `gh` that PATH and the system give, and every process of this user. Also:
//   - The hooks are shared by every worktree of the clone, and run the checked-out tree's copy of this script and
//     its commands.* on any commit or push in any of them, including a pull request checked out only to read it.
//     A pull request's own copy of this script, of commands.verifyPr and of `.saen/known-failures.json` decide its
//     verify (its register can add an entry for its own failing check): read its diff first. JUDGE FROM MAIN takes
//     the settings from the merge base, but this script and judge-check.mjs are still the checked-out copies, and
//     the merge base's commands.verifyPr runs on the pull request's files: only a CI job that runs from the default
//     branch's copy (judge-check.mjs) really judges a pull request by main.
//   - A checkout without .saen/local-gate.mjs (an older branch) lets every commit and push through, with one line.
//   - "Clean" ignores files git ignores, caches and the environment: a pass is not a pass from a fresh clone.
//   - core.hooksPath set after install makes git run other hooks: this gate then runs nothing, and says nothing.
//   - git runs no pre-commit hook for the commits of a merge without conflicts, a rebase or a cherry-pick.
//   - A light push checks the work tree as it is, not the commit being pushed.
//   - A long verify inside the pre-push hook can outlive an SSH connection that is idle meanwhile; its record is
//     saved, so the next push passes.
//   - It runs on Linux and macOS only: it needs /bin/bash and POSIX file modes.
//
// Importing this file runs nothing. It exports SYSTEM, main, HOOK_MARKER, hookText, parsePushLines, githubRepo and
// passFor, for its tests and review-gate.mjs; a test passes its own system to main, nothing else can swap it.
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { devNull } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitEnv, isCommitName, openRepo, readCommitSettings, readWorkTreeSettings, SAFE_GIT } from './opt-in.mjs'
import { repoPath, safeText } from './run-ledger.mjs'

const NAME = 'local-gate'
export const HOOK_MARKER = '# saenlabs-kit local gate'
const HOOKS = ['pre-commit', 'pre-push']
const SETTINGS_FILE = '.saen/process.json'
const RECORD_FOLDERS = ['saen-local-gate', 'passed']
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const ZEROS = /^0+$/
const COMMIT = OID
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
// a control character, white space, or a character that quotes or substitutes in a shell
const REF_REFUSED = /[\s\u0000-\u001f\u007f-\u009f$`'"]/u
const GITHUB_PART = /^[A-Za-z0-9._-]+$/
const STATUS_CONTEXT = 'local-verify'
const STATUS_DESCRIPTION = "commands.verifyPr passed on the developer's computer"
const MAX_DESCRIPTION = 140 // GitHub's limit for a status description
const ORIGIN = 'refs/remotes/origin/'
const ORIGIN_BRANCH = /^[A-Za-z0-9._/-]{1,200}$/
const KNOWN_FILE = '.saen/known-failures.json'
const KNOWN_ID = /^[A-Za-z0-9._-]{1,64}$/
const MAX_KNOWN = 1024 * 1024
const MAX_STDIN = 1024 * 1024
const MAX_SETTINGS = 1024 * 1024
const MAX_RECORD = 64 * 1024
const MAX_REF = 1024
const GIT_TIMEOUT_MS = 60_000
const GH_TIMEOUT_MS = 60_000
const MAX_GIT_BYTES = 64 * 1024 * 1024
const USAGE = [
  'usage: node .saen/local-gate.mjs install',
  '       node .saen/local-gate.mjs hook pre-commit',
  '       node .saen/local-gate.mjs hook pre-push [<remote> <url>]',
  '       node .saen/local-gate.mjs verify',
  '       node .saen/local-gate.mjs status [<commit>]',
  '       node .saen/local-gate.mjs post-status [<remote>]',
  '       node .saen/local-gate.mjs pr-check <PR text file> --base <ref>',
].join('\n')
// no hooks, no file monitor and no untracked cache while this script asks git anything (as full-check.mjs)
const GIT_CONFIG = [`core.hooksPath=${devNull}`, 'core.fsmonitor=false', 'core.untrackedCache=false'].flatMap((c) => ['-c', c])

// ── the system ───────────────────────────────────────────────────────────────

/** Everything this script asks of the system besides git and its files. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  uid: process.getuid ? process.getuid() : -1,
  cwd: () => process.cwd(),
  env: () => process.env,
  now: () => Date.now(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  /** All of stdin, up to MAX_STDIN bytes; throws when there is more. */
  readStdin: () => {
    const chunks = []
    const buffer = Buffer.alloc(64 * 1024)
    let total = 0
    for (;;) {
      let read
      try {
        read = readSync(0, buffer, 0, buffer.length, null)
      } catch (error) {
        if (error.code === 'EAGAIN') {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
          continue
        }
        if (error.code === 'EOF') break
        throw error
      }
      if (read === 0) break
      total += read
      if (total > MAX_STDIN) throw new Refusal(`git sent more than ${MAX_STDIN} bytes to the pre-push hook`)
      chunks.push(Buffer.from(buffer.subarray(0, read)))
    }
    return Buffer.concat(chunks)
  },
  /** Runs one of the repo's commands with /bin/bash -c, `extra` added to its environment: { code, signal, error }. */
  runShell: (command, cwd, extra) => {
    const ran = spawnSync('/bin/bash', ['-c', command], { cwd, env: gitEnv(extra), stdio: ['ignore', 'inherit', 'inherit'], shell: false })
    return { code: ran.status, signal: ran.signal, error: ran.error !== undefined }
  },
  /** Runs gh from a list of arguments: { missing, code, stderr }. Its output is not read. */
  runGh: (args, env) => {
    const ran = spawnSync('gh', args, {
      env: { ...env, GH_PROMPT_DISABLED: '1' },
      stdio: ['ignore', 'ignore', 'pipe'],
      timeout: GH_TIMEOUT_MS,
      maxBuffer: MAX_STDIN,
      shell: false,
    })
    if (ran.error) return { missing: ran.error.code === 'ENOENT', code: null, stderr: ran.error.code ?? 'an error' }
    return { missing: false, code: ran.status, stderr: ran.stderr ?? Buffer.alloc(0) }
  },
})

// ── small helpers ────────────────────────────────────────────────────────────

class Refusal extends Error {}
const refuse = (why) => {
  throw new Refusal(why)
}
class BadArguments extends Error {}

const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Runs git in `top` with SAFE_GIT and gitEnv. `plain` leaves out GIT_CONFIG, for the questions about hooks. */
function git(top, args, plain = false) {
  const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...(plain ? [] : GIT_CONFIG), ...args], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: MAX_GIT_BYTES,
  })
  const ok = !ran.error && ran.status === 0
  return { ok, status: ran.error ? null : ran.status, stdout: ran.stdout ?? Buffer.alloc(0), stderr: ran.stderr ?? Buffer.alloc(0) }
}

/** The repo of the working folder: { top, common }. Refuses unless openRepo and git agree. */
function openContext(system) {
  const { ok, error, top } = openRepo(system.cwd())
  if (ok !== true || typeof top !== 'string' || !isAbsolute(top)) refuse(error || 'the repo cannot be read')
  const common = repoPath(top)
  if (common.is !== 'read') refuse(`cannot read ${common.why}`)
  return { top, common: common.path, system, judge: undefined }
}

/** { commit, tree } of HEAD. */
function readHead(top) {
  const ran = git(top, ['rev-parse', 'HEAD^{commit}', 'HEAD^{tree}'])
  const match = ran.ok ? /^([0-9a-f]{40,64})\n([0-9a-f]{40,64})\n$/.exec(ran.stdout.toString('latin1')) : null
  if (match === null || !COMMIT.test(match[1])) refuse('git cannot read HEAD')
  return { commit: match[1], tree: match[2] }
}

/** 'clean', 'not clean' or 'cannot read' (CLEAN at the top of this file). */
function cleanState(top) {
  const status = git(top, ['status', '--porcelain=v2', '--untracked-files=all', '--ignore-submodules=none', '--no-show-stash'])
  const files = git(top, ['ls-files', '-v', '-z'])
  if (!status.ok || status.stderr.length > 0 || !files.ok || files.stderr.length > 0) return 'cannot read'
  if (status.stdout.length > 0) return 'not clean'
  const entries = files.stdout.toString('latin1').split('\0')
  if (entries.pop() !== '') return 'cannot read'
  return entries.every((entry) => entry.startsWith('H ')) ? 'clean' : 'not clean'
}

/** HEAD, its tree and whether the work tree is clean now; null when git cannot tell. */
function snapshot(top) {
  try {
    const head = readHead(top)
    const clean = cleanState(top)
    return clean === 'cannot read' ? null : { ...head, clean: clean === 'clean' }
  } catch {
    return null
  }
}

/** The commit a full id names (peeling a tag), or null when it is not one. `oid` is checked before it gets here. */
function commitOf(top, oid) {
  const ran = git(top, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${oid}^{commit}`])
  const id = ran.ok ? ran.stdout.toString('latin1').trim() : ''
  return COMMIT.test(id) ? id : null
}

/** The tree of a commit, or null. */
function treeOf(top, commit) {
  const ran = git(top, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${commit}^{tree}`])
  const id = ran.ok ? ran.stdout.toString('latin1').trim() : ''
  return /^[0-9a-f]{40,64}$/.test(id) ? id : null
}

/** A command with a placeholder that nothing here can fill is refused. */
function checkPlaceholders(command, key) {
  for (const holder of ['{story}', '{port}']) {
    if (command.includes(holder)) refuse(`${key} needs ${holder}, which the local gate cannot fill`)
  }
  return command
}

/** commands.<key> of a settings file's text: the text, or null when it is missing or blank. */
function commandIn(text, key) {
  let value
  try {
    value = JSON.parse(text)
  } catch {
    refuse(`${SETTINGS_FILE} is not valid JSON`)
  }
  const command = isObject(value) && isObject(value.commands) && Object.hasOwn(value.commands, key) ? value.commands[key] : null
  return typeof command === 'string' && command.trim() !== '' ? command : null
}

/** The settings file on disk, read without following a link (opt-in.mjs has already checked it). */
function workTreeText(top) {
  if (lstatSync(join(top, '.saen')).isSymbolicLink()) refuse(`${SETTINGS_FILE} is behind a symbolic link`)
  let fd
  try {
    fd = openSync(join(top, SETTINGS_FILE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > MAX_SETTINGS) refuse(`${SETTINGS_FILE} is not a regular file of at most ${MAX_SETTINGS} bytes`)
    return utf8(readFileSync(fd))
  } catch (error) {
    if (error instanceof Refusal) throw error
    refuse(`${SETTINGS_FILE} cannot be read`)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** The settings on disk, for the pre-commit hook: null when the switch is off. Refuses when they are in error. */
function hookSettings(context) {
  const { ok, errors, settings } = readWorkTreeSettings(context.top)
  if (ok !== true) refuse(`the settings are in error, so the gate refuses: ${errors.join('; ')}`)
  return settings.optIn.localGate === true ? settings : null
}

/**
 * HEAD's committed settings, for the pre-push hook: null when HEAD's switch is off. Refuses when HEAD's copy or the
 * one on disk is in error. Says so in one line when the copy on disk differs from HEAD's on the switch or the light
 * branches: HEAD's wins.
 */
function pushSettings(context) {
  const disk = readWorkTreeSettings(context.top)
  if (disk.ok !== true) refuse(`the settings are in error, so the gate refuses: ${disk.errors.join('; ')}`)
  const committed = readCommitSettings(readHead(context.top).commit, context.top)
  if (committed.ok !== true) refuse(`the settings in HEAD are in error, so the gate refuses: ${committed.errors.join('; ')}`)
  const gate = ({ optIn, localGate }) => JSON.stringify([optIn.localGate, localGate.lightBranches])
  if (gate(disk.settings) !== gate(committed.settings)) {
    context.system.err(
      `${NAME}: ${SETTINGS_FILE} on disk differs from HEAD's on optIn.localGate or localGate.lightBranches; ` +
        "this push uses HEAD's (commit the change to use it)\n",
    )
  }
  const judge = judgeBase(context)
  if (judge === null) return committed.settings.optIn.localGate === true ? committed.settings : null
  for (const [key, value] of [
    ['optIn.localGate', (settings) => settings.optIn.localGate],
    ['localGate.lightBranches', (settings) => settings.localGate.lightBranches],
  ]) {
    if (JSON.stringify(value(committed.settings)) !== JSON.stringify(value(judge.settings))) differs(context, judge, key)
  }
  return judge.settings.optIn.localGate === true ? judge.settings : null
}

/** One line: HEAD's copy of `what` differs from the merge base's, which is used (JUDGE FROM MAIN). */
function differs(context, judge, what, how = '') {
  context.system.err(
    `${NAME}: HEAD's ${what} differs from the merge base's (${judge.commit})${how}; the merge base's is used (optIn.judgeFromMain)\n`,
  )
}

/** The default ref (JUDGE FROM MAIN at the top of this file), or null when there is none. */
function defaultRef(top) {
  const asked = git(top, ['symbolic-ref', '--quiet', `${ORIGIN}HEAD`])
  let ref = `${ORIGIN}main`
  if (asked.ok) {
    const named = asked.stdout.toString('latin1').trim()
    const branch = named.startsWith(ORIGIN) ? named.slice(ORIGIN.length) : ''
    if (!ORIGIN_BRANCH.test(branch) || branch.includes('..') || branch === 'HEAD') return null
    ref = named
  }
  return commitOf(top, ref) === null ? null : ref
}

/** The settings of a commit when they are good and have optIn.judgeFromMain on; otherwise null. */
function judgeSettings(top, commit) {
  const { ok, settings } = readCommitSettings(commit, top)
  return ok === true && settings.optIn.judgeFromMain === true ? settings : null
}

/**
 * The judge base (JUDGE FROM MAIN at the top of this file): { commit, settings, command } of the merge base of HEAD
 * and the default ref when its settings turn optIn.judgeFromMain on; otherwise null. Read once per run.
 */
function judgeBase(context) {
  if (context.judge !== undefined) return context.judge
  const { top } = context
  context.judge = null
  const ref = defaultRef(top)
  if (ref === null) return null
  const asked = git(top, ['merge-base', '--all', 'HEAD', ref])
  if (!asked.ok && asked.status !== 1) refuse(`git cannot find the merge base of HEAD and ${ref}`)
  const bases = asked.ok ? asked.stdout.toString('latin1').split('\n').filter(Boolean) : []
  if (!bases.every((id) => COMMIT.test(id))) refuse(`git gave a merge base of HEAD and ${ref} that is not a commit id`)
  if (bases.length !== 1) {
    const asks = bases.length === 0 ? [ref] : bases
    if (asks.some((commit) => judgeSettings(top, commit) !== null)) {
      refuse(
        `HEAD has ${bases.length === 0 ? 'no merge base' : 'more than one merge base'} with ${ref}, and optIn.judgeFromMain ` +
          'is on there: rebase onto the default branch (fetch it first)',
      )
    }
    return null
  }
  const [commit] = bases
  const settings = judgeSettings(top, commit)
  if (settings === null) return null
  const command = commandIn(committedText(context, commit, 'the merge base'), 'verifyPr')
  if (command === null) refuse(`commands.verifyPr is missing in the merge base's ${SETTINGS_FILE} (${commit})`)
  context.judge = { commit, settings, command: checkPlaceholders(command, 'commands.verifyPr') }
  return context.judge
}

/** commands.verifyCommit from the settings on disk. */
function verifyCommitCommand(context) {
  const command = commandIn(workTreeText(context.top), 'verifyCommit')
  if (command === null) refuse(`commands.verifyCommit is missing in ${SETTINGS_FILE}`)
  return checkPlaceholders(command, 'commands.verifyCommit')
}

/**
 * The light push's commands, from the settings on disk: commands.verifyCommit, then commands.lint and
 * commands.typecheck when set, as [{ key, command, same }]; `same` names the key of an earlier one with the same text.
 */
function lightCommands(context) {
  const text = workTreeText(context.top)
  const found = [{ key: 'commands.verifyCommit', command: verifyCommitCommand(context), same: null }]
  for (const key of ['lint', 'typecheck']) {
    const command = commandIn(text, key)
    if (command === null) continue
    const earlier = found.find((one) => one.command === command)
    found.push({ key: `commands.${key}`, command: checkPlaceholders(command, `commands.${key}`), same: earlier ? (earlier.same ?? earlier.key) : null })
  }
  return found
}

/** The committed text of a commit's settings file; `who` names the commit in a refusal. */
function committedText(context, commit, who) {
  const blob = git(context.top, ['cat-file', 'blob', `${commit}:${SETTINGS_FILE}`])
  if (!blob.ok) refuse(`${who === 'HEAD' ? 'HEAD has' : `${who} (${commit}) has`} no ${SETTINGS_FILE} that can be read`)
  try {
    return utf8(blob.stdout)
  } catch {
    refuse(`${who}'s ${SETTINGS_FILE} is not valid UTF-8`)
  }
}

/**
 * HEAD's settings and the commands.verifyPr that judges it: { head, settings, command, judge }. The command is HEAD's,
 * or the merge base's under JUDGE FROM MAIN (judge is then the judge base, otherwise null). Refuses when either
 * cannot be used.
 */
function headCheck(context) {
  const head = readHead(context.top)
  const { ok, errors, settings } = readCommitSettings(head.commit, context.top)
  if (ok !== true) refuse(`the settings in HEAD are in error: ${errors.join('; ')}`)
  const command = commandIn(committedText(context, head.commit, 'HEAD'), 'verifyPr')
  const judge = judgeBase(context)
  if (judge !== null) {
    if (command !== judge.command) differs(context, judge, 'commands.verifyPr')
    return { head, settings, command: judge.command, judge }
  }
  if (command === null) refuse(`commands.verifyPr is missing in HEAD's ${SETTINGS_FILE}`)
  return { head, settings, command: checkPlaceholders(command, 'commands.verifyPr'), judge: null }
}

/**
 * The ids in a commit's committed known-failures register: [] when it has none. Refuses when it is there but cannot
 * be read (KNOWN FAILURES at the top of this file).
 */
function knownIds(context, commit, who = 'HEAD') {
  const cannot = (why) => refuse(`${who}'s ${KNOWN_FILE} ${why}, so the pass could not be described; nothing was run (see: node .saen/known-failures.mjs show)`)
  const listed = git(context.top, ['ls-tree', '-l', '-z', '--full-tree', commit, '--', KNOWN_FILE])
  if (!listed.ok) cannot('cannot be read by git')
  const text = listed.stdout.toString('latin1')
  if (text === '') {
    if (who === 'HEAD' && onDisk(context.top)) {
      refuse(`the register is on disk but not committed (${KNOWN_FILE}): commands.verifyPr's check would read it and the pass record could not name it; commit it or remove it; nothing was run`)
    }
    return []
  }
  const match = /^([0-7]{6}) ([a-z]+) ([0-9a-f]{40,64}) +(\d+|-)\t\.saen\/known-failures\.json\0$/.exec(text)
  if (match === null) cannot('cannot be read by git')
  const [, mode, type, oid, size] = match
  if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) cannot('is not a regular file (a symbolic link or a folder)')
  if (Number(size) > MAX_KNOWN) cannot(`is larger than ${MAX_KNOWN} bytes`)
  const blob = git(context.top, ['cat-file', 'blob', oid])
  if (!blob.ok) cannot('cannot be read by git')
  let value
  try {
    value = JSON.parse(utf8(blob.stdout))
  } catch {
    cannot('is not valid UTF-8 JSON')
  }
  if (!isObject(value) || !Array.isArray(value.entries)) cannot('is not an object with a list of entries')
  const ids = value.entries.map((entry) => (isObject(entry) && typeof entry.id === 'string' && KNOWN_ID.test(entry.id) ? entry.id : null))
  if (ids.includes(null)) cannot('has an entry without a good id')
  if (new Set(ids).size !== ids.length) cannot('has an id twice')
  return ids
}

/** True when something is at the register's path on disk (a file, a link or a folder), without following a link. */
function onDisk(top) {
  try {
    return lstatSync(join(top, KNOWN_FILE), { throwIfNoEntry: false }) !== undefined
  } catch (error) {
    if (error.code === 'ENOTDIR') return false
    refuse(`${KNOWN_FILE} on disk cannot be read (${error.code ?? 'an error'}); nothing was run`)
  }
}

/** The words for HEAD's known failures: `register holds K known failures (<ids>)`. */
const holds = (known) => `register holds ${known.length} known failures (${known.join(', ')})`

/** Writes the machine-wide hold for a run of commands.verifyPr: its id, or null when it could not be written. */
function takeHold(context) {
  const { system, holdWriters: writers } = context
  try {
    if (!writers?.addHold) throw new Error(`workers.mjs cannot be loaded${writers?.why ? `: ${writers.why}` : ''}`)
    const id = writers.addHold('local gate verify')
    system.err(`${NAME}: machine-wide hold ${id}\n`)
    return id
  } catch (error) {
    system.err(`${NAME}: the machine-wide hold could not be written: ${safeText(error instanceof Error ? error.message : String(error))}\n`)
    return null
  }
}

/** Writes the release of the hold takeHold gave, if any. */
function dropHold(context, id) {
  if (id === null) return
  try {
    context.holdWriters.releaseHold(id)
  } catch (error) {
    context.system.err(`${NAME}: the machine-wide hold ${id} could not be released: ${safeText(error instanceof Error ? error.message : String(error))}\n`)
  }
}

/** workers.mjs's addHold and releaseHold, or { why } when it cannot be loaded. See THE MACHINE-WIDE HOLD. */
async function loadHolds() {
  try {
    const { addHold, releaseHold } = await import('./workers.mjs')
    return { addHold, releaseHold }
  } catch (error) {
    return { why: error instanceof Error ? error.message : String(error) }
  }
}

/** size-check.mjs's sizeCheck, or null when it cannot be loaded. Loaded only for the pre-push hook. */
async function loadSizeCheck() {
  try {
    return (await import('./size-check.mjs')).sizeCheck
  } catch {
    return null
  }
}

/** Runs one of the repo's commands; true when it exited 0. */
function runCommand(context, command, key, extra) {
  const { code, signal, error } = extra === undefined ? context.system.runShell(command, context.top) : context.system.runShell(command, context.top, extra)
  if (error) context.system.err(`${NAME}: ${key} could not be started with /bin/bash\n`)
  else if (code !== 0) context.system.err(`${NAME}: ${key} failed (${signal ? `signal ${signal}` : `exit ${code}`})\n`)
  return !error && code === 0
}

// ── the pass record ──────────────────────────────────────────────────────────

/** Checks one folder under the git folder without following a link; makes it (0700) when missing and `create`. */
function checkFolder(path, uid, create) {
  let stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined) {
    if (!create) return false
    try {
      mkdirSync(path, { mode: 0o700 })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    stat = lstatSync(path)
  }
  if (stat.isSymbolicLink()) refuse(`${path} is a symbolic link`)
  if (!stat.isDirectory()) refuse(`${path} is not a folder`)
  if (uid >= 0 && stat.uid !== uid) refuse(`${path} belongs to another user`)
  return true
}

/** The record folder, checked; null when it is missing and `create` is not set. */
function recordFolder(context, create) {
  let folder = context.common
  for (const part of RECORD_FOLDERS) {
    folder = join(folder, part)
    if (!checkFolder(folder, context.system.uid, create)) return null
  }
  return folder
}

/** The record's bytes, or null when there is none. A link or a file that is not regular is refused. */
function readRecordBytes(path) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    if (error.code === 'ELOOP') refuse(`${path} is a symbolic link`)
    refuse(`${path} cannot be read`)
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) refuse(`${path} is not a regular file`)
    if (stat.size > MAX_RECORD) refuse(`${path} is larger than ${MAX_RECORD} bytes`)
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** Whether `commit` has a record that counts for `command` (HEAD's verifyPr): { ok: true } or { ok: false, why }. */
function recordCounts(context, commit, command, judge = null) {
  const touched = context.review?.touchedPass(context.top, commit)
  if (touched) return touched
  const folder = recordFolder(context, false)
  const bytes = folder === null ? null : readRecordBytes(join(folder, commit))
  if (bytes === null) return { ok: false, why: 'no pass record' }
  let record
  try {
    record = JSON.parse(utf8(bytes))
  } catch {
    return { ok: false, why: 'a pass record that is not valid JSON' }
  }
  if (!isObject(record) || record.commit !== commit) return { ok: false, why: 'a pass record for another commit' }
  const tree = treeOf(context.top, commit)
  if (tree === null || record.tree !== tree) return { ok: false, why: 'a pass record for another tree' }
  if (record.verifyPrSha256 !== sha256(command)) {
    return { ok: false, why: "a pass record made with another commands.verifyPr than HEAD's" }
  }
  if (judge !== null && record.judgeBase !== judge.commit) return { ok: false, why: 'a pass record made against another merge base' }
  const known = Object.hasOwn(record, 'known') ? record.known : []
  if (!Array.isArray(known) || !known.every((id) => typeof id === 'string' && KNOWN_ID.test(id))) {
    return { ok: false, why: 'a pass record whose known failures are not a list of ids' }
  }
  return { ok: true, known }
}

/** Saves a record, replacing an older one: written whole beside it, then renamed over it. */
function saveRecord(context, record) {
  const folder = recordFolder(context, true)
  const path = join(folder, record.commit)
  const old = lstatSync(path, { throwIfNoEntry: false })
  if (old !== undefined && !old.isFile()) refuse(`${path} is ${old.isSymbolicLink() ? 'a symbolic link' : 'not a regular file'}`)
  const draft = join(folder, `.${record.commit}.${randomUUID()}`)
  let fd
  try {
    fd = openSync(draft, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    fchmodSync(fd, 0o600)
    const bytes = Buffer.from(`${JSON.stringify(record)}\n`)
    if (writeSync(fd, bytes) !== bytes.length) throw new Error('the record was not written whole')
    closeSync(fd)
    fd = undefined
    renameSync(draft, path)
  } finally {
    if (fd !== undefined) closeSync(fd)
    if (lstatSync(draft, { throwIfNoEntry: false })) unlinkSync(draft)
  }
  return path
}

// ── verify ───────────────────────────────────────────────────────────────────

/** verify's checks before a run of commands.verifyPr: { head, settings, command, judge, known }. Refuses. */
function passFacts(context) {
  const { system, top } = context
  const { head, settings, command, judge } = headCheck(context)
  const before = cleanState(top)
  if (before === 'cannot read') refuse('git cannot say whether the work tree is clean')
  if (before !== 'clean') refuse('the work tree is not clean: commit or remove every change first; nothing was run')
  let known = knownIds(context, head.commit)
  if (judge !== null) {
    const headKnown = known
    known = knownIds(context, judge.commit, 'the merge base')
    const added = headKnown.filter((id) => !known.includes(id))
    const removed = known.filter((id) => !headKnown.includes(id))
    if (added.length > 0 || removed.length > 0) {
      const named = [...(added.length > 0 ? [`adds ${added.join(', ')}`] : []), ...(removed.length > 0 ? [`removes ${removed.join(', ')}`] : [])]
      differs(context, judge, KNOWN_FILE, `: HEAD's ${safeText(named.join('; '))}`)
    }
    system.out(`${NAME}: optIn.judgeFromMain is on at the merge base ${judge.commit}: its commands.verifyPr runs\n`)
  }
  return { head, settings, command, judge, known }
}

/** verify: see VERIFY at the top of this file. Returns the exit code. */
function verify(context) {
  const { system, top } = context
  const facts = passFacts(context)
  const { head, command, judge } = facts
  const rule = context.review.forVerify(top, head.commit)
  if (rule.run !== undefined) return system.err(`${NAME}: verify refused: ${safeText(rule.run)}\n`), 1
  if (rule.refused !== undefined) refuse(rule.refused)
  system.out(`${NAME}: ${safeText(rule.line)}\n`)
  system.out(`${NAME}: running commands.verifyPr for ${head.commit}: ${safeText(command)}\n`)
  const start = system.now()
  const hold = context.inLease ? null : takeHold(context) // in a live lease, the lease books the room
  let passed
  try {
    passed = runCommand(context, command, 'commands.verifyPr', judge === null ? undefined : { SAEN_JUDGE_BASE: judge.commit })
  } finally {
    dropHold(context, hold)
  }
  const minutes = Math.max(0, (system.now() - start) / 60_000)
  system.out(`${NAME}: commands.verifyPr took ${minutes.toFixed(1)} minutes\n`)
  if (!passed) {
    system.err(`${NAME}: no pass record was saved\n`)
    return 1
  }
  return savePass(context, facts, minutes)
}

/** verify's record after a run that passed: HEAD, its tree and the clean state must be as before. */
function savePass(context, { head, settings, command, judge, known }, minutes) {
  const { system, top } = context
  const after = snapshot(top)
  if (after === null || after.commit !== head.commit || after.tree !== head.tree || !after.clean) {
    refuse('HEAD, its tree or the clean state changed during the run, so no pass record was saved')
  }
  const { warnMinutes } = settings.localGate
  if (warnMinutes !== null && minutes > warnMinutes) {
    system.out(
      `${NAME}: warning: commands.verifyPr took longer than localGate.warnMinutes (${warnMinutes}); ` +
        'the sl-fast-checks skill shows how to make it faster without weakening it\n',
    )
  }
  saveRecord(context, {
    commit: head.commit,
    tree: head.tree,
    verifyPrSha256: sha256(command),
    minutes: Math.round(minutes * 100) / 100,
    date: new Date().toISOString(),
    ...(known.length > 0 ? { known } : {}),
    ...(judge !== null ? { judgeBase: judge.commit } : {}),
  })
  if (known.length > 0) system.out(`${NAME}: ${holds(known)}\n`)
  system.out(`${NAME}: passed: the pass record for ${head.commit} is saved\n`)
  return 0
}

/** 118.2, for review-gate.mjs and full-check-results.mjs: verify's own checks (passFacts, refusing as verify would before
 * its run) for a run of commands.verifyPr made in `top` outside verify: { commit, command, judge, save(minutes) }; judge:
 * the merge base verify gives as SAEN_JUDGE_BASE (null: none); save is verify's record after the run (savePass). */
export function passFor(top, system = SYSTEM) {
  const context = openContext({ ...system, cwd: () => top })
  if (realpathSync(context.top) !== realpathSync(top)) refuse(`${top} is not the top folder of its repo`)
  const facts = passFacts(context)
  return { commit: facts.head.commit, command: facts.command, judge: facts.judge?.commit ?? null, save: (minutes) => savePass(context, facts, minutes) }
}

// ── the hooks ────────────────────────────────────────────────────────────────

/** True when `value` is a remote ref this script accepts (PRE-PUSH at the top of this file). */
function isRemoteRef(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > MAX_REF || !value.startsWith('refs/')) return false
  if (REF_REFUSED.test(value)) return false
  if (value.startsWith('-') || value.startsWith('/') || value.endsWith('/') || value.endsWith('.')) return false
  if (value.includes('..') || value.includes('//')) return false
  return value.split('/').every((part) => part !== '' && !part.startsWith('.') && !part.endsWith('.lock'))
}

/**
 * The pre-push hook's stdin as a list of { localRef, localOid, remoteRef, remoteOid }. Throws a Refusal for anything
 * that is not exactly git's format (PRE-PUSH at the top of this file).
 */
export function parsePushLines(bytes) {
  let text
  try {
    text = utf8(bytes)
  } catch {
    refuse('the pushed refs are not valid UTF-8')
  }
  if (text === '') return []
  if (!text.endsWith('\n')) refuse('a pushed ref line does not end with a line break')
  return text
    .slice(0, -1)
    .split('\n')
    .map((line, i) => {
      const fields = line.split(' ')
      const [localRef, localOid, remoteRef, remoteOid] = fields
      const bad = (what) => refuse(`pushed ref line ${i + 1}: ${what}`)
      if (fields.length !== 4) bad('it must have exactly four fields')
      if (!OID.test(localOid) || !OID.test(remoteOid)) bad('a commit id must be 40 or 64 lower-case hex digits')
      if (!isRemoteRef(remoteRef)) bad('the remote ref is not a plain ref name under refs/')
      return { localRef, localOid, remoteRef, remoteOid }
    })
}

/** True when the branch name fits a lightBranches pattern: `*` stands for any text without /. */
function isLight(branch, patterns) {
  return patterns.some((pattern) => {
    const source = pattern
      .split('*')
      .map((piece) => piece.replace(/[.+^${}()|[\]\\]/g, '\\$&'))
      .join('[^/]*')
    return new RegExp(`^${source}$`).test(branch)
  })
}

function hookPreCommit(context) {
  if (hookSettings(context) === null) return 0
  const command = verifyCommitCommand(context)
  context.system.out(`${NAME}: running commands.verifyCommit\n`)
  if (runCommand(context, command, 'commands.verifyCommit')) return 0
  context.system.err(`${NAME}: the commit is refused; fix what failed and commit again\n`)
  return 1
}

/**
 * THE SIZE LIMIT: runs size-check.mjs's check for each commit in `commits` (the pushed local ids), with `settings'`
 * sizeLimit, that commit's own files and baseline (never the work tree), and the merge base of that commit and the
 * default ref as its base. True when every one passes (or the limit is off); false after printing why one does not.
 */
function sizeGate(context, settings, commits) {
  const { system, top } = context
  if (settings.sizeLimit.lines === null) return true
  if (typeof context.sizeCheck !== 'function') refuse('size-check.mjs cannot be loaded, so the size limit cannot be checked')
  const ref = defaultRef(top)
  let passed = true
  for (const commit of new Set(commits)) {
    const merged = ref === null ? null : git(top, ['merge-base', commit, ref])
    const id = merged?.ok ? merged.stdout.toString('latin1').trim() : ''
    const found = context.sizeCheck(top, { sizeLimit: settings.sizeLimit, base: COMMIT.test(id) ? id : null, commit })
    if (found.error !== undefined) system.err(`size-check: ${safeText(found.error)}\n`)
    for (const line of found.findings ?? []) system.err(`${line}\n`)
    for (const line of found.notes ?? []) system.out(`${line}\n`)
    if (found.code !== 0) passed = false
  }
  return passed
}

function hookPrePush(context) {
  const { system, top } = context
  const bytes = system.readStdin() // read whole before anything else, so git is never left writing
  const settings = pushSettings(context)
  if (settings === null) return 0
  const lines = parsePushLines(bytes)
  const pushed = lines.filter((line) => !ZEROS.test(line.localOid)).map((line) => line.localOid)
  if (pushed.length > 0 && !sizeGate(context, settings, pushed)) {
    system.err(`${NAME}: the push is refused\n`)
    return 1
  }

  let light = false
  const heavy = []
  for (const line of lines) {
    if (ZEROS.test(line.localOid)) continue // a delete
    if (line.remoteRef.startsWith('refs/heads/') && isLight(line.remoteRef.slice('refs/heads/'.length), settings.localGate.lightBranches)) {
      light = true
      continue
    }
    const commit = commitOf(top, line.localOid)
    if (commit === null) refuse(`${line.remoteRef}: ${line.localOid} is not a commit in this repo`)
    heavy.push({ ref: line.remoteRef, commit })
  }

  let lightRuns = null
  if (light) lightRuns = lightCommands(context)
  let needVerify = false
  if (heavy.length > 0) {
    const { head, command, judge } = headCheck(context)
    const refused = context.review.forPush(top, heavy) // the review rule for every pushed ref, pass record or not
    let clean = null
    for (const { ref, commit } of heavy) {
      const counts = recordCounts(context, commit, command, judge)
      if (counts.ok) continue
      if (commit === head.commit) {
        clean ??= cleanState(top)
        if (clean === 'clean') {
          needVerify = true
          continue
        }
        refused.push(`${ref}: ${commit} (HEAD) has ${counts.why}, and the work tree is not clean`)
        continue
      }
      refused.push(`${ref}: ${commit} has ${counts.why}`)
    }
    if (refused.length > 0) {
      for (const line of refused) system.err(`${NAME}: refused: ${safeText(line)}\n`)
      system.err(`${NAME}: check out that commit on a clean work tree, run: node .saen/local-gate.mjs verify, then push again\n`)
      return 1
    }
  }

  for (const { key, command, same } of lightRuns ?? []) {
    if (same !== null) {
      system.out(`${NAME}: ${key} is the same text as ${same}, which ran: not run again\n`)
      continue
    }
    system.out(`${NAME}: running ${key} for a light branch\n`)
    if (!runCommand(context, command, key)) {
      system.err(`${NAME}: the push is refused\n`)
      return 1
    }
  }
  if (needVerify) {
    if ((context.review.leasedVerify(top, { env: system.env }) ?? verify(context)) !== 0) { // the broker on: verify in a final lease
      system.err(`${NAME}: the push is refused\n`)
      return 1
    }
  }
  return 0
}

// ── install ──────────────────────────────────────────────────────────────────

/** The text of one hook file. */
export function hookText(name) {
  return [
    '#!/bin/sh',
    HOOK_MARKER,
    '# Written by `node .saen/local-gate.mjs install`, which may replace this file. It runs the checks of',
    `# .saen/process.json before git's ${name} (see .saen/local-gate.mjs), and changes no git setting.`,
    'top=$(git rev-parse --show-toplevel) || exit 1',
    'cd "$top" || exit 1',
    'if [ ! -f .saen/local-gate.mjs ]; then',
    '  echo "local-gate: .saen/local-gate.mjs is not in this checkout, so nothing was checked" >&2',
    '  exit 0',
    'fi',
    `exec node .saen/local-gate.mjs hook ${name} "$@"`,
    '',
  ].join('\n')
}

const addLine = (name) => `node .saen/local-gate.mjs hook ${name}${name === 'pre-push' ? ' "$@"' : ''}`

function install(context) {
  const { system, top } = context
  const hooksPath = git(top, ['config', '--get-all', 'core.hooksPath'], true)
  if (hooksPath.status === 0) {
    system.err(`${NAME}: refused: core.hooksPath is set, so another tool runs this repo's hooks; nothing was written\n`)
    for (const name of HOOKS) system.err(`${NAME}: add this line to that tool's ${name} hook: ${addLine(name)}\n`)
    return 1
  }
  if (hooksPath.status !== 1) refuse('git cannot say whether core.hooksPath is set')

  const asked = git(top, ['rev-parse', '--git-path', 'hooks'], true)
  let folder
  try {
    folder = resolve(top, utf8(asked.stdout).replace(/\n$/, ''))
  } catch {
    refuse("git's hooks folder is not a path that can be read")
  }
  if (!asked.ok || folder === top) refuse("git cannot say where this repo's hooks folder is")
  const stat = lstatSync(folder, { throwIfNoEntry: false })
  if (stat !== undefined && (stat.isSymbolicLink() || !stat.isDirectory())) refuse(`${folder} is not a folder (or is a symbolic link); nothing was written`)

  const plan = []
  const refused = []
  for (const name of HOOKS) {
    const path = join(folder, name)
    const text = hookText(name)
    const found = lstatSync(path, { throwIfNoEntry: false })
    if (found === undefined) {
      plan.push({ name, path, text })
      continue
    }
    if (found.isSymbolicLink() || !found.isFile()) {
      refused.push(`${path} is not a regular file; add this line to the hook it runs instead: ${addLine(name)}`)
      continue
    }
    const bytes = readRecordBytes(path) ?? Buffer.alloc(0)
    const now = bytes.toString('latin1')
    if (!now.split('\n').includes(HOOK_MARKER)) {
      refused.push(`${path} is there and is not the local gate's; add this line to it instead: ${addLine(name)}`)
      continue
    }
    if (now !== text || (found.mode & 0o777) !== 0o755) plan.push({ name, path, text })
  }
  if (refused.length > 0) {
    for (const line of refused) system.err(`${NAME}: refused: ${safeText(line)}\n`)
    system.err(`${NAME}: nothing was written\n`)
    return 1
  }
  if (plan.length === 0) {
    system.out(`${NAME}: the hooks are installed already; nothing to do\n`)
    return 0
  }
  if (stat === undefined) mkdirSync(folder, { mode: 0o755 })
  for (const { name, path, text } of plan) {
    const draft = join(folder, `.${name}.${randomUUID()}`)
    let fd
    try {
      fd = openSync(draft, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o755)
      fchmodSync(fd, 0o755)
      writeSync(fd, text)
      closeSync(fd)
      fd = undefined
      renameSync(draft, path)
    } finally {
      if (fd !== undefined) closeSync(fd)
      if (lstatSync(draft, { throwIfNoEntry: false })) unlinkSync(draft)
    }
    system.out(`${NAME}: installed: ${safeText(path)}\n`)
  }
  const { ok, settings } = readWorkTreeSettings(top)
  if (ok && settings.optIn.localGate !== true) system.out(`${NAME}: optIn.localGate is off, so the hooks do nothing until it is on\n`)
  return 0
}

// ── status and post-status ───────────────────────────────────────────────────

function status(context, name) {
  const { system, top } = context
  const ran = git(top, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`])
  const commit = ran.ok ? ran.stdout.toString('latin1').trim() : ''
  if (!COMMIT.test(commit)) refuse(`${name} is not a known commit`)
  const { command, judge } = headCheck(context)
  const counts = recordCounts(context, commit, command, judge)
  if (counts.ok) {
    system.out(counts.known.length > 0 ? `passed: ${commit}; ${holds(counts.known)}\n` : `passed: ${commit}\n`)
    return 0
  }
  system.out(`not passed: ${commit}: ${counts.why}\n`)
  return 1
}

/** { owner, repo } when the URL is a github.com repo in one of the three accepted forms; otherwise null. */
export function githubRepo(url) {
  if (typeof url !== 'string') return null
  const match =
    /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/.exec(url) ??
    /^git@github\.com:([^/]+)\/([^/]+)$/.exec(url) ??
    /^ssh:\/\/git@github\.com\/([^/]+)\/([^/]+)$/.exec(url)
  if (match === null) return null
  const owner = match[1]
  const repo = match[2].endsWith('.git') ? match[2].slice(0, -'.git'.length) : match[2]
  for (const part of [owner, repo]) {
    if (!GITHUB_PART.test(part) || part === '.' || part === '..' || part.startsWith('-')) return null
  }
  return { owner, repo }
}

/** The status description: the plain one, or the one with the known failures, at most MAX_DESCRIPTION characters. */
function statusDescription(known) {
  if (known.length === 0) return STATUS_DESCRIPTION
  const head = `commands.verifyPr passed; register holds ${known.length} known failures (`
  const whole = `${head}${known.join(', ')})`
  if (whole.length <= MAX_DESCRIPTION) return whole
  const kept = []
  for (const id of known) {
    if (`${head}${[...kept, id, '…'].join(', ')})`.length > MAX_DESCRIPTION) break
    kept.push(id)
  }
  return `${head}${[...kept, '…'].join(', ')})`
}

/** gh's error as one short line: the first line that is not blank, with anything shaped like a token hidden. */
function oneLine(stderr) {
  const text = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr)
  const first = text.split(/\r?\n/).find((line) => line.trim() !== '') ?? 'no message'
  const hidden = first.replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)/g, '[token hidden]')
  return safeText(hidden.length > 200 ? `${hidden.slice(0, 200)}...` : hidden)
}

function postStatus(context, remote) {
  const { system, top } = context
  const asked = git(top, ['remote', 'get-url', '--push', remote])
  if (!asked.ok) refuse(`there is no remote named ${remote}`)
  let url = ''
  try {
    url = utf8(asked.stdout).replace(/\n$/, '')
  } catch {
    // not UTF-8: not a github.com URL
  }
  const found = githubRepo(url)
  if (found === null) {
    refuse(
      `the remote ${remote} is not a github.com repo (https://github.com/<owner>/<repo>, git@github.com:<owner>/<repo> ` +
        'or ssh://git@github.com/<owner>/<repo>); nothing was sent',
    )
  }
  const { head, command, judge } = headCheck(context)
  const counts = recordCounts(context, head.commit, command, judge)
  if (!counts.ok) refuse(`HEAD (${head.commit}) has ${counts.why}: run node .saen/local-gate.mjs verify first; nothing was sent`)
  const sent = system.runGh(
    [
      'api', '--hostname', 'github.com', '-X', 'POST', `repos/${found.owner}/${found.repo}/statuses/${head.commit}`,
      '-f', 'state=success', '-f', `context=${STATUS_CONTEXT}`, '-f', `description=${statusDescription(counts.known)}`,
    ],
    system.env(),
  )
  if (sent.missing) refuse('gh (the GitHub CLI) is not installed or not on PATH; install it and run gh auth login')
  if (sent.code !== 0) refuse(`gh api failed (${sent.code === null ? 'it did not finish' : `exit ${sent.code}`}): ${oneLine(sent.stderr)}`)
  system.out(`${NAME}: sent: ${STATUS_CONTEXT} success for ${head.commit} to ${found.owner}/${found.repo}\n`)
  return 0
}

// ── pr-check ─────────────────────────────────────────────────────────────────

const TIER_LINE = /^\s*(?:[-*+>]\s*)*review[\s_-]*tier\b/i
const TIER_FORM = /^Review tier: ([ABC]) — (.*\S.*)$/

/** The review tier check (PR-CHECK): the text's `Review tier:` line against review-tier.mjs's tier. */
async function reviewTierCheck(context, text, base) {
  const found = text.split(/\r?\n/).filter((line) => TIER_LINE.test(line))
  if (found.length !== 1) refuse(found.length === 0 ? 'the PR text has no Review tier line' : `the PR text has ${found.length} Review tier lines`)
  const form = TIER_FORM.exec(found[0].trim())
  if (form === null) refuse(`the Review tier line is not of the form "Review tier: <A|B|C> — <reason>": ${found[0].trim()}`)
  const { reviewTier } = await import('./review-tier.mjs')
  const script = reviewTier(context.top, base)
  const below = form[1] > script.tier // A is the highest tier and the first letter
  if (script.code === 0 && !below) context.system.out(`${NAME}: review tier ${form[1]} (script ${script.tier})\n`)
  else context.system.err(`${NAME}: ${script.code !== 0 ? script.error : `Review tier ${form[1]} is below the script's ${script.tier}: ${script.because[0]}`}\n`)
  return script.code !== 0 ? script.code : below ? 1 : 0
}

/** The epic folders (`docs/epics/<name>`) with a story file changed between the merge base of `base` and HEAD, by name. */
function changedEpics(context, base) {
  const { top } = context
  const baseId = commitOf(top, base)
  const head = readHead(top).commit
  const merged = baseId === null ? null : git(top, ['merge-base', baseId, head])
  const mergeBase = merged?.ok ? merged.stdout.toString('latin1').trim() : ''
  if (!COMMIT.test(mergeBase)) return [] // the review tier check says why
  const ran = git(top, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--name-only', '-z', '--no-renames', mergeBase, head, '--', 'docs/epics'])
  if (!ran.ok) refuse('git cannot list the changed paths')
  const names = new Set()
  for (const path of ran.stdout.toString('utf8').split('\0')) {
    const found = /^docs\/epics\/([^/_][^/]*)\/stories\//.exec(path)
    if (found !== null) names.add(found[1])
  }
  return [...names].sort().filter((name) => existsSync(join(top, 'docs', 'epics', name, 'stories')))
}

/** The open questions check (PR-CHECK): story-ready.mjs's openQuestions for each epic the PR changed. */
async function openQuestionsCheck(context, text, base) {
  const epics = changedEpics(context, base)
  if (epics.length === 0) return 0
  const { openQuestions } = await import('./story-ready.mjs')
  let code = 0
  for (const name of epics) {
    const found = openQuestions(join(context.top, 'docs', 'epics', name))
    if (found.code === 2) context.system.err(`${NAME}: refused: ${safeText(found.error)}\n`)
    for (const line of found.lines ?? []) (found.code === 0 ? context.system.out : context.system.err)(`${line}\n`)
    code = Math.max(code, found.code === 0 ? 0 : 1)
  }
  return code
}

const PR_CHECKS = [reviewTierCheck, openQuestionsCheck]

async function prCheck(context, file, base) {
  let text
  let fd
  try {
    fd = openSync(resolve(context.system.cwd(), file), constants.O_RDONLY | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    text = stat.isFile() && stat.size <= MAX_STDIN ? utf8(readFileSync(fd)) : null
  } catch {
    text = null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
  if (text === null) refuse(`the PR text file ${file} is not a regular UTF-8 file of at most 1 MiB`)
  let code = 0
  for (const check of PR_CHECKS) {
    try {
      code = Math.max(code, await check(context, text, base))
    } catch (error) {
      if (!(error instanceof Refusal)) throw error
      context.system.err(`${NAME}: ${safeText(`refused: ${error.message}`)}\n`) // as main does; the other checks still run
      code = Math.max(code, 1)
    }
  }
  return code
}

// ── the command line ─────────────────────────────────────────────────────────

/** The command and its arguments, checked; throws BadArguments. */
function parse(args) {
  const [command, ...rest] = args
  const bad = () => {
    throw new BadArguments()
  }
  if (command === 'install' || command === 'verify') {
    if (rest.length !== 0) bad()
  } else if (command === 'hook') {
    if (rest[0] === 'pre-commit' ? rest.length !== 1 : rest[0] !== 'pre-push' || rest.length > 3) bad()
  } else if (command === 'status') {
    if (rest.length > 1 || (rest.length === 1 && !isCommitName(rest[0]))) bad()
  } else if (command === 'post-status') {
    if (rest.length > 1 || (rest.length === 1 && !REMOTE_NAME.test(rest[0]))) bad()
  } else if (command === 'pr-check') {
    if (rest.length !== 3 || rest[0] === '' || rest[1] !== '--base' || !/^[A-Za-z0-9._/~^@-]{1,256}$/.test(rest[2]) || rest[2].startsWith('-')) bad()
  } else {
    bad()
  }
  return { command, rest }
}

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(args, system = SYSTEM) {
  const err = (text) => system.err(`${NAME}: ${safeText(text)}\n`)
  let asked
  try {
    asked = parse(args)
  } catch {
    err('the arguments are missing, unknown or badly shaped') // never a value
    system.err(`${USAGE}\n`)
    return 2
  }
  const { command, rest } = asked
  try {
    if (command === 'install') {
      const ci = system.env().CI
      if (typeof ci === 'string' && !['', 'false', '0'].includes(ci)) {
        system.out(`${NAME}: CI is set, so no hooks are installed\n`)
        return 0
      }
    }
    const context = openContext(system)
    if (command === 'verify' || command === 'post-status' || (command === 'hook' && rest[0] === 'pre-push')) {
      ;[context.holdWriters, context.review] = [await loadHolds(), await import('./review-gate.mjs')]
      ;[context.inLease] = [await context.review.inLease(system.env()), await context.review.loadTouched()]
    }
    if (command === 'hook' && rest[0] === 'pre-push') context.sizeCheck = await loadSizeCheck()
    if (command === 'install') return install(context)
    if (command === 'hook') return rest[0] === 'pre-commit' ? hookPreCommit(context) : hookPrePush(context)
    if (command === 'verify') return verify(context)
    if (command === 'status') return status(context, rest[0] ?? 'HEAD')
    if (command === 'pr-check') return await prCheck(context, rest[0], rest[2])
    return postStatus(context, rest[0] ?? 'origin')
  } catch (error) {
    if (error instanceof Refusal) err(`refused: ${error.message}`)
    else err(`an error: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

/**
 * How node started this script: 'file' from its file, also through a symbolic link; 'text' when node was given
 * its text, through stdin or with -e; 'search' when node had to look for it (`node <folder>`, or `node x` for
 * x.js); null when it was not started but imported. (As in full-check.mjs.)
 */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    if (/^\[eval\d+\]$/.test(basename(own))) return 'text'
    const [, arg] = process.argv
    if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return null
    const script = realpathSync(own)
    if (existsSync(arg) && realpathSync(arg) === script) return 'file'
    if (!isAbsolute(arg)) return null
    return realpathSync(createRequire(own).resolve(arg)) === script ? 'search' : null
  } catch {
    return null
  }
}

const started = startedFrom()
if (started === 'file') {
  process.exitCode = await main(process.argv.slice(2))
} else if (started !== null) {
  process.stderr.write(`${NAME}: start this script from its file, by its full name, not from a folder, through stdin or with -e\n${USAGE}\n`)
  process.exitCode = 2
}
