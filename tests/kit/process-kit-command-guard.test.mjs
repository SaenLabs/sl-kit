/**
 * process-kit-command-guard.test.mjs — the kit's optional command guard (story 99.18).
 *
 * Every command below is plain text. It reaches the guard only as hook JSON on stdin and is never run.
 * The one exception is `bash -n` (DW-13), which checks syntax and runs nothing.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KIT, NAMES, skillText, bashBlocks, cleanScratch, tempDir } from '../fixtures/kit/skills-harness.mjs'
import {
  LOCK, PROCESS_JSON, check, cleanup, copyKit, kitContents, kitJson, makeRepo, opLines, put, rewriteConfig, runMjs, snapshot, sync, walk,
} from '../fixtures/cli/helpers.mjs'

afterAll(cleanScratch)

const GUARD = join(KIT, 'guard', '.saen', 'command-guard.mjs')
const HOOKS_OFF_REASON =
  "hooks-off git is allowed only in the exact forms of the kit's PR skills: run the skill's block as written. " +
  'Never retry without -c core.hooksPath=/dev/null while a PR is checked out: its hooks would run.'

/** R19: every command sent to a guard, with the full names of the tests that sent it. */
const collected = new Map()
function collect(stdin) {
  let command
  try {
    command = JSON.parse(String(stdin))?.tool_input?.command
  } catch {
    return // not JSON, so it holds no command
  }
  if (typeof command !== 'string') return
  collected.set(command, (collected.get(command) ?? new Set()).add(expect.getState().currentTestName ?? ''))
}
/**
 * Runs the guard with `stdin` (`null`: stdin stays open; `parts`: sent in that many parts, `every` ms apart) and extra
 * node options. This is the only place that starts a guard ("real bash" checks that), so no test can send a command without it being collected.
 */
function guard(stdin, nodeArgs = [], script = GUARD, options = {}, parts) {
  collect(stdin)
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...nodeArgs, script], { ...options, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => (stdout += c))
    child.stderr.on('data', (c) => (stderr += c))
    child.stdin.on('error', () => {}) // the guard may refuse before it has read everything
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, stdout, stderr }))
    if (stdin !== null && parts) {
      const size = Math.ceil(stdin.length / parts.count)
      let sent = 0
      const timer = setInterval(() => {
        child.stdin.write(stdin.slice(sent * size, (sent + 1) * size))
        if (++sent === parts.count) child.stdin.end()
      }, parts.every)
      child.stdin.on('close', () => clearInterval(timer))
      child.on('close', () => clearInterval(timer))
    } else if (stdin !== null) child.stdin.end(stdin)
  })
}
const payload = (command, tool = 'Bash') =>
  JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command } })

// Epic 112 (DW-4, R89): approvals, epic-PR and main refusals end with the owner-away words.
const AWAY = 'Only the owner can pass this. Tell the owner in your next message with this line, then go on with the stories that are not blocked. Do not set SAEN_GUARD_OVERRIDE for the owner.'
/** A missing script or a crash is `broken`, never a pass: a refusal needs exit 2 and one guard line (and, owner-only, AWAY). */
function verdict(r) {
  if (r.status === 0 && r.stdout === '' && r.stderr === '') return 'none'
  if (r.status === 2 && r.stdout === '' && /^command-guard: [^\n]+\n$/.test(r.stderr.replace(`${AWAY}\n`, ''))) return 'refused'
  return 'broken'
}
/** Runs the cases four at a time and fails with the list of every wrong result. */
async function expectAll(want, commands, reason) {
  const wrong = []
  const queue = [...commands]
  const worker = async () => {
    for (let c = queue.shift(); c !== undefined; c = queue.shift()) {
      const r = await guard(payload(c))
      const got = verdict(r)
      if (got !== want) wrong.push(`${got}, not ${want}: ${c}${r.stderr ? ` [${r.stderr.trim().slice(0, 120)}]` : ''}`)
      else if (reason && !r.stderr.includes(reason)) wrong.push(`another reason: ${c} [${r.stderr.trim()}]`)
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])
  expect(wrong).toEqual([])
}

/** `root` and everything in it: names, modes, times and bytes. */
const treeState = (root) => ['.', ...readdirSync(root, { recursive: true, encoding: 'utf8' })].sort().map((name) => {
  const s = statSync(join(root, name))
  return `${name} ${s.mode} ${s.mtimeMs} ${s.isFile() ? readFileSync(join(root, name), 'base64') : ''}`
})

const validBash = []
const bash = (...cases) => {
  validBash.push(...cases)
  return cases
}
/**
 * R19: the only reasons why a command that is sent need not pass `bash -n`. 'rejected': unfinished or invalid on
 * purpose, and Bash rejects it. 'accepted': unfinished on purpose, but Bash accepts it, for the reason given.
 * 'size': built only for its size, nesting or time, so it isn't checked; it must be at least SIZE bytes.
 */
/**
 * R22: syntax that Bash 3.2, which macOS ships, doesn't have, and how a command shows that it uses it. The first three
 * are in Bash's NEWS file (new in 4.0: kk and dd; new in 4.1: s). NEWS doesn't say when a ")" in a case pattern
 * stopped ending $(…) and <(…): that one is from our own knowledge. None of this has run on a real Bash 3.2.
 */
const BASH4 = {
  coproc: /(?:^|[;&|\n({!]|\b(?:do|then|else|time|time -p))\s*coproc\b/,
  '|&': /\|&/,
  'a pattern in [[ ==, without extglob': /\[\[ [^\]]*[!=]= ?[@?*+!]\(/,
  'case in $(…), <(…) or >(…)': /[$<>]\(case \S+ in [^()]*\)/,
}
/** Does the command use this feature, outside quotes that hold no $ or backtick? Lines joined by a backslash count as one. */
const usesBash4 = (command, feature) => BASH4[feature].test(command.replaceAll('\\\n', '').replace(/'[^']*'|"[^"$`]*"/g, "''"))
const bash4 = (feature, ...cases) => mark({ kind: 'bash4', feature }, ...cases)
const SIZE = 8 * 1024
const marks = new Map()
const mark = (as, ...cases) => {
  for (const c of cases) {
    if (marks.has(c) && marks.get(c).kind !== as.kind) throw new Error(`two different marks: ${c.slice(0, 80)}`)
    marks.set(c, as)
  }
  return cases
}
const REJECTED = { kind: 'rejected' }
const SIZED = { kind: 'size' }
const NO_END = 'Bash only warns about a heredoc with no end line'
const JOINED = 'the newline after the command ends its last line'
/** Unfinished on purpose, but Bash accepts it: how the text ends, and why. */
const ACCEPTED_ENDS = [
  ['cat <<EOF\nx', NO_END], ['echo $(cat <<EOF)\nx\nEOF', NO_END], ['; cat <<EOF', NO_END], ['cat <<-EOF\n\tx', NO_END],
  ['echo \\', JOINED], ['git commit -m x \\', JOINED],
]
/** Marks commands that are unfinished or invalid on purpose: Bash must reject each, except the ones above. */
const unfinished = (...cases) => cases.flatMap((c) => {
  const why = ACCEPTED_ENDS.find(([end]) => c.endsWith(end))?.[1]
  return mark(why ? { kind: 'accepted', why } : REJECTED, c)
})

const BLOCKS = NAMES.flatMap((name) => bashBlocks(skillText(name)).map((b) => ({ name, body: b.body })))
const HOOKS_OFF = 'git -c core.hooksPath=/dev/null '
const OFF_BLOCKS = BLOCKS.filter((b) => b.body.split('\n').some((l) => !/^\s*#/.test(l) && l.includes(HOOKS_OFF)))
const NODE_CALL = 'execFileSync("git", ["-c", "core.hooksPath=/dev/null", "cat-file", "blob", meta[3]])'

// ── DW-1 ────────────────────────────────────────────────────────────────────

/**
 * Every case in the source guard's own guard-bash.test.mjs (in the product repo the guard came from), in its order: each call to its guard, with the result it expects.
 * The tests can't read that repo, so SOURCE records where the list came from. Its digest was made from a log of
 * the source's own test run, not from this list. Each temporary folder in a command is written as /tmp/x.
 */
const SOURCE = {
  commit: '3c0e1a7197b0e1cb97017b7fabcbff6006f4cf6b',
  cases: 76,
  sha256: '43f8d7dfad758d2824bc3479d97572b388ba04555293dfdfb136ea25ec0b2ddb', // of one line per case: JSON of [test, result, command]
}
/** The five groups of changed results, and the rows of the rules table. */
const GROUPS = {
  ask: 'ask is now a refusal',
  push: 'a push with no remote and branch, or to HEAD, is refused whatever branch is checked out',
  skip: 'a SKIP_* assignment is refused whatever its value',
  repos: 'the push rules apply in every repo',
  text: "a guarded word in text that isn't run is allowed",
}
const kept = (source, here, ...commands) => bash(...commands).map((command) => ({ source, command, here }))
const changed = (source, here, group, row, command) => ({ source, command: bash(command)[0], here, changed: [group, row] })
const removed = (rule, source, command) => ({ source, command: bash(command)[0], removed: rule })
const prCreate = (body) => `gh pr create --title t --body "${body}"`
const PR_01_3 = prCreate('Implements docs/epics/01-front-door/stories/STORY-01.3-local-pr-gate.md')
const PR_01_5 = prCreate('Implements docs/epics/01-front-door/stories/STORY-01.5-guard-worktree-bypass-fix.md')
const PR_03_1 = prCreate('Epic 03: docs/epics/03-shell/stories/STORY-03.1-clear-desk-theme.md')
const PR_05_39 = prCreate('Epic 05: docs/epics/05-create-application/stories/STORY-05.39-retro-checks.md')
const BY_PID = 'stopping processes by name or pattern is denied, wherever the command sits; the message says to stop by PID'

const SOURCE_CASES = {
  'hook bypasses are denied': kept('deny', 'refused',
    'git commit --no-verify -m x', 'git commit -nm x', 'git push --no-verify origin feature/x', 'HUSKY=0 git push origin feature/x',
    'git -c core.hooksPath=/dev/null commit -m x'),
  'gate bypass via SKIP_* asks the user': [changed('ask', 'refused', 'ask', 'Gates stay on', 'SKIP_BUG_FIX_TEST=1 git commit -m x')],
  'pushes to main are denied; feature pushes allowed; other force-pushes ask': [
    ...kept('deny', 'refused', 'git push origin main', 'git push origin HEAD:main', 'git push --force origin main', 'git push origin +main'),
    ...kept('allow', 'none', 'git push -u origin feature/x'),
    changed('ask', 'refused', 'ask', 'No force push', 'git push --force-with-lease origin feature/x'),
    ...kept('deny', 'refused', 'cd /tmp/x && git push origin main'),
  ],
  'a bare push while on main is denied': kept('deny', 'refused', 'git push', 'git push origin'),
  'ordinary commands are allowed': kept('allow', 'none', 'git status', 'git commit -m "add x"', 'pnpm test', 'git log --oneline -n 5'),
  'gh pr create needs a story link, no --fill, and a fresh stamp on a clean tree': [
    removed('--fill', 'deny', 'gh pr create --fill'),
    removed('story link', 'deny', prCreate('no story')),
    removed('saen-verified stamp', 'deny', PR_01_3), // no stamp
    removed('saen-verified stamp', 'deny', PR_01_3), // a stale stamp
    removed('saen-verified stamp', 'allow', PR_01_3), // a fresh stamp
    removed('clean tree', 'deny', PR_01_3),
  ],
  'an epic PR needs the epic retro, with an action for every lesson': [
    removed('RETRO.md check', 'deny', PR_03_1), // no RETRO.md
    removed('RETRO.md check', 'deny', PR_03_1), // no lessons
    removed('RETRO.md check', 'deny', PR_03_1), // an unknown action
    removed('RETRO.md check', 'allow', PR_03_1), // an action for every lesson
    removed('RETRO.md check', 'allow', PR_03_1), // no repeat problems
  ],
  'an epic retro with a Cost table: only the lesson rows before the next ## heading need an Action': [
    removed('RETRO.md check', 'allow', PR_05_39), // lessons, then a Cost table
    removed('RETRO.md check', 'deny', PR_05_39), // a lesson without an action
    removed('RETRO.md check', 'deny', PR_05_39), // only a Cost table
  ],
  'a non-epic branch PR does not need a retro': [removed('RETRO.md check', 'allow', prCreate('docs/epics/03-shell/stories/STORY-03.0-x.md'))],
  'worktrees of this repo get the same protection': [
    ...kept('deny', 'refused', 'git push origin main'), // run in a worktree
    removed('saen-verified stamp', 'deny', PR_01_5), // the worktree has no stamp
    removed('saen-verified stamp', 'allow', PR_01_5), // a fresh stamp there
    ...kept('deny', 'refused', 'cd /tmp/x && git push origin main'),
  ],
  // It expects "allow" because the removed rules don't apply there, so no removed rule leaves it out.
  'gh pr create in another repository is not this guard’s business': kept('allow', 'none', 'cd /tmp/x && gh pr create --title t --body x'),
  [BY_PID]: kept('deny', 'refused',
    'pkill -f next', 'pkill -f "next dev"', "pkill -9 -f 'next start -p 3133'", 'pkill node', 'pkill -x node', 'pkill -u builder', 'pkill',
    'sudo pkill -f playwright', '/usr/bin/pkill -f next', 'cd frontend && pkill -f next || true', 'sleep 1; pkill -f next', 'killall node',
    'killall -9 next-server', 'killall', 'sh -c "pkill -f next"', "bash -c 'killall node'", 'kill $(pgrep -f next)', 'kill -9 `pgrep node`',
    'pgrep -f "next dev" | xargs kill', 'pgrep -f next | xargs -r kill -9'),
  'stopping by PID, and the stop commands builders use, stay allowed; a pattern only mentioned is not a command': kept('allow', 'none',
    'kill 12345', 'kill -9 12345 12346', 'kill -TERM 12345', 'kill $(lsof -ti :3181)', 'lsof -ti :3181 | xargs kill', 'pkill -P 12345',
    'pkill -TERM -P 12345,12346', 'pkill -P12345', 'sh frontend/scripts/worktree-setup.sh --stop-db',
    'supabase stop --workdir /tmp/x/saen-supabase --no-backup', 'pgrep -fl next', 'ps -ef | grep next',
    'grep -n pkill .claude/hooks/guard-bash.mjs', 'git commit -m "guard: deny pkill -f and killall node"', 'echo "never run pkill -f next"'),
  // Only the second one's command is compared: its payload has no hook_event_name or tool_name, which DW-7 refuses.
  'end to end: the hook prints a deny decision as JSON': [
    ...kept('deny', 'refused', 'git commit --no-verify -m x'),
    ...kept('allow', 'none', 'git status'),
  ],
}
const ALL_SOURCE_CASES = Object.values(SOURCE_CASES).flat()

/**
 * OURS, not the source guard's: no source case changes its result in these four groups. `source` is what the source guard
 * answered in a scratch run, with that branch or repo checked out, given the command only as hook JSON. Each differs
 * from the result here. A push to HEAD with main checked out is not listed: the source denies that too.
 */
const OURS = [
  ['push', 'No push to main', 'feature/x', 'allow', 'refused', bash(
    'git push', 'git push origin', 'git push -u origin', 'git push origin HEAD', 'git push -u origin HEAD', 'git push origin HEAD:HEAD')],
  ['skip', 'Gates stay on', 'feature/x', 'allow', 'refused', bash(
    'SKIP_X=0 git commit -m x', 'SKIP_X= git commit -m x', 'SKIP_X=true git commit -m x', 'SKIP_X="$V" git commit -m x', 'export SKIP_BUG_FIX_TEST=yes')],
  ['repos', 'No push to main', 'another repo', 'allow', 'refused', bash('git push origin main', 'git push origin HEAD:main', 'git push')],
  ['repos', 'No push to main', 'feature/x', 'allow', 'refused', bash('cd /tmp/other && git push origin main', 'git -C /tmp/other push origin main')],
  ['repos', 'No force push', 'another repo', 'allow', 'refused', bash(
    'git push --force origin feature/x', 'git push --force origin main', 'git push origin +feature/x')],
  ['repos', 'No force push', 'feature/x', 'allow', 'refused', bash('cd /tmp/other && git push --force-with-lease origin feature/x')],
  ['text', 'Hooks stay on', 'feature/x', 'deny', 'none', bash(
    'git commit -m "never use --no-verify or HUSKY=0"', 'grep -rn --no-verify docs', 'echo "core.hooksPath" | wc -l', 'gh issue create -t x -b "set HUSKY=0"',
    'git status # never --no-verify')],
  ['text', 'Gates stay on', 'feature/x', 'ask', 'none', bash('git commit -m "never set SKIP_X=1"', 'echo SKIP_X=1', "printf '%s\\n' ' SKIP_X=1 '")],
  ['text', 'No push to main', 'feature/x', 'deny', 'none', bash(
    'echo git push origin main', "cat > doc.md <<'EOF'\ngit push origin main\nEOF", 'git status # git push origin main')],
  ['text', 'No force push', 'feature/x', 'ask', 'none', bash(
    'echo git push --force origin feature/x', "cat > doc.md <<'EOF'\ngit push --force origin feature/x\nEOF")],
  ['text', 'Stop by PID or port', 'feature/x', 'deny', 'none', bash("cat > doc.md <<'EOF'\npkill -f next\nEOF", 'git status # ; pkill node')],
]

describe('source rules', () => {
  const sameAs = { deny: 'refused', allow: 'none', ask: '' }
  it('the list holds every source case: none is missing, added, moved or changed', () => {
    const lines = Object.entries(SOURCE_CASES).flatMap(([test, cases]) => cases.map((c) => JSON.stringify([test, c.source, c.command])))
    expect(lines.length).toBe(SOURCE.cases)
    expect(createHash('sha256').update(lines.join('\n')).digest('hex')).toBe(SOURCE.sha256)
  })
  it('only cases of the removed rules are left out: 17 of 76, each with its rule', () => {
    const counts = {}
    for (const c of ALL_SOURCE_CASES) if (c.removed) counts[c.removed] = (counts[c.removed] ?? 0) + 1
    expect(counts).toEqual({ '--fill': 1, 'story link': 1, 'saen-verified stamp': 5, 'clean tree': 1, 'RETRO.md check': 9 })
    expect(ALL_SOURCE_CASES.filter((c) => c.removed && !c.command.startsWith('gh pr create'))).toEqual([])
  })
  it('57 of the other 59 keep their result; each changed one names its group and its row', () => {
    const rest = ALL_SOURCE_CASES.filter((c) => !c.removed)
    expect(rest.filter((c) => !c.changed && sameAs[c.source] !== c.here)).toEqual([])
    expect(rest.filter((c) => c.changed && sameAs[c.source] === c.here)).toEqual([])
    expect(rest.filter((c) => !c.changed).length).toBe(57)
    expect(rest.flatMap((c) => c.changed ? [[...c.changed, c.command]] : [])).toEqual([
      ['ask', 'Gates stay on', 'SKIP_BUG_FIX_TEST=1 git commit -m x'],
      ['ask', 'No force push', 'git push --force-with-lease origin feature/x'],
    ])
  })
  it.each(Object.entries(SOURCE_CASES))('%s: each case that is not left out gives its listed result', async (test, cases) => {
    const rest = cases.filter((c) => !c.removed)
    await expectAll('refused', rest.filter((c) => c.here === 'refused').map((c) => c.command), test === BY_PID ? 'by PID' : undefined)
    await expectAll('none', rest.filter((c) => c.here === 'none').map((c) => c.command))
    // A left-out rule isn't here: no decision.
    await expectAll('none', cases.filter((c) => c.removed).map((c) => c.command))
  })
  it.each(OURS)('ours, not a source case (%s; row "%s"; %s): the source says %s, here %s', async (group, _row, _where, source, here, commands) => {
    expect(Object.keys(GROUPS)).toContain(group)
    expect(sameAs[source]).not.toBe(here)
    await expectAll(here, commands)
  })
})

// ── DW-2 ────────────────────────────────────────────────────────────────────

/** Each construct step 2 can't read, as valid Bash with no trigger in it. */
const UNREADABLE = {
  "$' outside quotes": "echo $'a'",
  '$" outside quotes': 'echo $"a"',
  '((': '(( 1 + 1 ))',
  '$((': 'echo $((1 + 1))',
  'an escaped backtick inside backticks': 'echo `echo \\`date\\``',
  'case inside $(…)': 'echo $(case x in x) echo y;; esac)',
  'case inside backticks': 'echo `case x in x) echo y;; esac`',
  'case inside <(…)': 'cat <(case x in x) echo y;; esac)',
  'a quote inside ${…}': 'echo ${x:-"y"}',
  'an odd heredoc end word': "cat <<'E.F'\nx\nE.F",
  'more than 20 levels': 'echo ' + '$(echo '.repeat(21) + 'x' + ')'.repeat(21),
  // Not a comment in Bash, so a reader that stops at the # would hide the rest (checked on Bash 5.3.9).
  'a # inside an extended pattern': '[[ a == @(a #) ]]; echo after',
  'a # inside an array subscript': 'x[0 #]=1\n]=2; echo after',
  'a # inside $[…]': 'echo $[ 2 #] \n]; echo after',
  'an operator split by a backslash-newline': 'cat <\\\n<EOF\nbody\nEOF',
}
/** Unfinished, or not valid in Bash 5.3.9, so not in DW-13. */
const UNFINISHED = {
  'an unfinished quote': "echo 'a", 'an unfinished double quote': 'echo "a', 'an unfinished $(': 'echo $(date',
  'an unfinished backtick': 'echo `date', 'an unfinished ${': 'echo ${x', 'an unfinished heredoc': 'cat <<EOF\nx',
  'an unfinished <(': 'cat <(date', 'an unfinished (': '(ls', 'a redirect with no target': 'ls >', 'a heredoc still waiting at the )': 'echo $(cat <<EOF)\nx\nEOF',
  'a # right after =~, which another version may read as a word': '[[ a =~ #b ]]; echo after',
}

/** DW-6. */
const EVERYDAY = bash(
  'git status && git diff --stat && git log -1 --format="%H (commit)"', 'git add -A && git commit -q -m "fix: don\'t push" && git push -u origin feature/x',
  'git rev-parse "HEAD^{commit}"', 'for f in a b; do echo "commit $f"; done', 'if git diff --quiet; then echo "nothing to commit"; fi',
  'pnpm add -D husky', 'cat .husky/pre-push', 'tmux -L mine kill-session -t x', "jq '.commits[0].sha' x.json", "awk '/commit/ {print $2}' log.txt",
  "sed -n '/commit/p' x", 'gh pr view 5 --json commits', 'git show "HEAD:a/b" | head -5', 'x=(a b); git commit -m x',
  'git branch --list "x*" # commit', 'git commit -m x 2>&1 | tail -3', 'case "$X" in *commit*) echo y ;; *) echo n ;; esac',
  'git commit -m x -- src/{a,b}.ts', 'echo \'{}\' > x && git commit -am x', 'arr=("$@"); echo "${arr[0]} commit"',
)
const TEXT_NOT_RUN = bash(
  'git commit -m "never use --no-verify, HUSKY=0 or SKIP_X=1"', "git commit -am 'it is core.hooksPath'", 'git commit --message="don\'t git push origin main"',
  "git commit -m \"$(cat <<'EOF'\nfix: don't use --no-verify (or pkill)\n\ngit push origin main\nEOF\n)\"",
  "gh pr create --title \"don't git push\" --body \"$(cat <<'EOF'\nIt's about --no-verify & HUSKY=0\nEOF\n)\"", "gh issue create -t 'SKIP_X=1' -b 'pkill node'",
  'grep -rn -- "--no-verify" docs | head', "rg 'core.hooksPath|HUSKY=0' -n", 'echo "HUSKY=0 git push origin main" > notes.txt', "printf '%s\\n' 'SKIP_X=1' | wc -l",
  "cat > doc.md <<'EOF'\nDon't run `git push origin main` or pkill node; HUSKY=0\nEOF", "tee doc.md <<'EOF' > /dev/null\ngit commit --no-verify\nEOF", 'echo --no-verify',
)

/** R2: more text that is refused beside a trigger, because the reader can't be sure how Bash reads it. Valid Bash. */
const DOUBTFUL = {
  // Bash joins the lines before it reads the operator, so the reader would see another operator.
  'an operator split by a backslash-newline': ['cat <\\\n<EOF\nbody\nEOF', 'cat <<\\\n-EOF\nbody\nEOF', 'echo $\\\n(date)', 'echo $(\\\n(1 + 1))', '(\\\n(1 + 1))'],
  // Bash may read this # as part of a pattern, and the text after it as commands.
  'a # inside a glued x( ) or after =~': ['[[ a == @(a #) ]]; echo after', '[[ a =~ (a #) ]]; echo after', 'x=(a #b\n)'],
  // Bash reads << there as part of the pattern or the array, so its next lines may be commands.
  'a << inside a glued x( ) or after =~': ['[[ a == @(b<<c) ]]', '[[ a =~ (b <<c) ]]'],
  // Bash reads a subscript to its ] whatever it holds, spaces and newlines too.
  'an unclosed name[': ['x[0 #]=1\n]=2; echo after', 'x[1 + 1]=2'],
  // Old arithmetic: a # or a quote in it does not mean what it means elsewhere.
  '$[': ['echo $[ 2 #] \n]; echo after', 'echo "$[1 + 1]"'],
  // Whether it is run depends on where the ${…} is and on the Bash version.
  '<( or >( inside ${…}': ['echo ${x:-<(date)}', 'echo ${x:->(cat)}'],
  // Older versions end the heredoc there, newer ones do not.
  'a heredoc line EOF) inside a substitution': ['echo $(cat <<EOF\nx\nEOF)'],
  // Bash starts the heredoc's body at the first newline it meets, which may be inside the word.
  'a newline in a word while a heredoc waits for its body': ['cat <<EOF "a\nb"\nx\nEOF', 'cat <<EOF > "a\nb"\nx\nEOF'],
  // Only Bash's grammar says whether this brace ends a command or is a word of it.
  'a lone { or } among the words of git or a kill command': ['git log }', 'git log {', 'ls git }'],
  // Text can be sent to its shell later (R9).
  'coproc as a command': ['coproc ls', 'coproc X { ls; }'],
  // Its text has its own escapes and takes in the words after it (R9).
  'env -S': ['env -S ls', "env '-vSls -l'"],
}
// R22: valid, but only from Bash 4 on (BASH4 says where each version number comes from).
const beside = (c) => [c, `git commit -m x\n${c}`, `${c}\necho commit`]
bash4('coproc', ...['coproc ls', 'coproc X { ls; }'].flatMap(beside), 'coproc git push', 'coproc echo while git push; do ls; done',
  'coproc sh; echo "git push" >&${COPROC[1]}', 'if true; then coproc sh; fi; echo commit', 'coproc S { sh; }; echo "git push" >&${S[1]}',
  'co\\\nproc sh; echo commit', '! coproc sh; echo commit', 'time -p coproc sh; echo commit', 'for x do coproc sh; done; echo commit',
  'f() { coproc sh; }; echo commit', 'echo "$(coproc ls)"; echo commit')
bash4('|&', 'echo hi |& git push origin main', 'ls |& git push', 'echo x |& git push')
bash4('a pattern in [[ ==, without extglob', ...['[[ a == @(a #) ]]; echo after', '[[ a == @(b<<c) ]]'].flatMap(beside))
bash4('case in $(…), <(…) or >(…)', ...['echo $(', 'cat <(', 'cat >('].flatMap((p) => beside(`${p}case x in x) echo y;; esac)`).slice(0, 2)),
  'echo "$(ca\\\nse x in x) git push;; esac)"', 'echo "$(ca\\\nse x in x) ls;; esac)"; echo commit')
// Valid on older versions too, but this Bash warns: it does not end the heredoc there.
for (const c of DOUBTFUL['a heredoc line EOF) inside a substitution']) {
  mark({ kind: 'accepted', why: NO_END }, c, `git commit -m x\n${c}`, `${c}\necho commit`)
}
/** R2: refused only when the words themselves hold a trigger: an expansion decides which words there are. */
const DOUBTFUL_WORDS = {
  'a pattern or braces as the program': ['/usr/bin/g?t push origin x', '{git,-v} push', '~/bin/git push origin x'],
  'a word of braces that holds a trigger': ['sudo {git,push,origin,x}', 'ls {push,x}'],
  'output as the text of a shell or eval': ['sh -c "$(cat x)" # commit', 'bash -c "ls; `cat x`" # commit', 'eval "$(cat x)" # commit'],
}

describe('gaps', () => {
  const TRIGGERS = ['no-verify', 'hookspath', 'husky', 'skip_', 'git_config', 'push', 'send-pack', 'commit', 'kill', 'git -c', 'git --config-env', 'git x config', 'git x am', '--no-v']
  it('each trigger alone starts the reader, in any case, quoted or split', async () => {
    await expectAll('refused', bash(...TRIGGERS.flatMap((t) => [`echo $'a' ${t}`, `echo $'a' ${t.toUpperCase()}`])))
    await expectAll('refused', bash("echo $'a' pu''sh", 'echo $"a" com\\mit', "echo $'a' ki\\\nll"))
    await expectAll('none', bash("git status\necho $'a' -c", "echo -c config; echo $'a'\ngit status"))
  })
  it('each unreadable construct: no decision without a trigger, refused beside one', async () => {
    bash(...Object.values(UNREADABLE), ...Object.values(UNREADABLE).map((c) => `git commit -m x\n${c}`))
    const all = [...Object.values(UNREADABLE), ...Object.values(UNFINISHED)]
    unfinished(...Object.values(UNFINISHED).flatMap((c) => [c, `git commit -m x\n${c}`]))
    await expectAll('none', all)
    await expectAll('refused', all.map((c) => `git commit -m x\n${c}`))
  })
  it('hooks stay on', async () => {
    await expectAll('refused', bash(
      'git commit --no-veri -m x', 'git commit --no-v -m x', 'git commit -anm x', 'git commit -qn -m x', 'git commit -m x -n',
      "git commit -m x --no-''verify", 'git merge --no-verify x', 'HUSKY=1 git status', 'husky=0 git status', 'export HUSKY=0',
      'export HUSKY', 'env HUSKY=0 ls', 'HUSKY+=0 ls', 'read HUSKY', 'printf -v HUSKY 0', 'for HUSKY in 0; do ls; done',
      ': "${HUSKY:=0}"', 'HUSKY_SKIP_HOOKS=1 ls', "H''USKY=0 ls", 'git config core.hooksPath', 'git config --get core.HOOKSPATH',
      'git -c CORE.HOOKSPATH=x status', 'git --config-env=core.hooksPath=X status', 'git config set core.hooksPath /x',
      'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath git status', 'GIT_CONFIG_GLOBAL=/x git status',
      'export GIT_CONFIG_PARAMETERS=x', 'git -c include.path=/x status', 'git -c alias.p=status p',
      'git -c Alias.p=status p', 'git config alias.p status', 'git config --global include.path /x',
      'git -c includeIf.gitdir:x.path=/x status', 'git -c "$KEY" status', 'git config remote.origin.push x',
      'git -c remote.origin.pushurl=x status', 'git -c url.x.pushInsteadOf=y status', 'git clone -c alias.p=x y',
      'git config --rename-section x alias', 'git remote set-url --push origin x',
    ))
    await expectAll('none', bash(
      "git commit -mn", 'git commit -m -n', 'git commit -uno -m x', 'git commit --author "n" -m x', 'git commit -m x -- -n',
      'git config user.name', 'git config --get remote.origin.url', 'git -c user.name=n commit -m x', 'git log -n 5 # commit',
      'git commit -F notes.txt', 'git add .husky/pre-commit', 'git commit --amend --no-edit',
    ))
  })
  it('gates stay on', async () => {
    await expectAll('refused', bash(
      'SKIP_X=0 ls', 'SKIP_2FA_1=1 ls', 'SKIP_X= ls', 'export SKIP_X', 'declare -x SKIP_X=1', 'env SKIP_X=1 ls',
      "SK''IP_X=1 ls", 'x=1 SKIP_X=1 ls', 'SKIP_X+=1 ls', ': ${SKIP_X:=1}', 'if true; then SKIP_X=1 ls; fi', 'f() { SKIP_X=1 ls; }',
    ))
    await expectAll('none', bash('echo "$SKIP_X"', '[ -n "$SKIP_X" ] && ls', 'MY_SKIP_X=1 ls'))
  })
  it('no push to main, and no force push', async () => {
    await expectAll('refused', bash(
      'git push origin master', 'git push origin refs/heads/main', 'git push origin heads/main', 'git push origin x:main',
      'git push origin :main', 'git push -d origin main', 'git push --delete origin main', "git push origin ma''in",
      'git push origin x main', 'git push origin HEAD', 'git push origin @', 'git push origin "$B"', 'git push "$R" x', 'git push origin "x*"',
      'git push origin {x,main}', 'git push --all origin', 'git push --branches origin x', 'git push --mirror origin',
      'git push --al origin x', 'git push origin :', 'git push origin x:', 'git send-pack origin x', 'git subtree push --prefix=a origin x',
      'git push --repo=x y', 'git push --receive-pack=x origin y', 'git push -f origin x', 'git push -uf origin x',
      'git push --forc origin x', 'git push --force-with-lease=x origin x', 'git push --force-if-includes origin x',
      'git push origin +x:y', 'git $V origin x # push', 'git "$V" push', '/usr/bin/git push origin main', 'sudo -u bob git push',
      'env -u X git push', 'nice -n 5 git push', 'flock /tmp/x git push origin main', "gi''t pu\\sh origin main", 'git \\\npush origin main',
      'git --shallow-file x push origin main', 'git-push origin main', '{git,push,origin,main}', 'git -C /x --no-pager push origin main', 'git submodule foreach git push',
      'git rebase -x "git push origin main" x', "git rebase --exec='git push' x", 'GIT push origin main',
    ))
    await expectAll('none', bash(
      'git push origin HEAD:feature/x', 'git push -u origin feature/main-page', 'git push -q --tags origin v1',
      'git stash push -m x', 'git push origin --delete feature/x', 'git push --dry-run origin x',
    ))
  })
  it('stop by PID or port', async () => {
    await expectAll('refused', bash(
      'kill $(pidof next)', "kill $(ps aux | grep next | awk '{print $2}')", 'kill "$(cat pid)"', 'ps ax | grep x | xargs kill',
      'kill $(lsof -ti :3000; pgrep x)', 'kill $(lsof -t -i :3000)', 'kill $(lsof -ti :$P)', 'kill $(pgrep x) $(lsof -ti :3000)',
      'kill ${P:-$(pgrep x)}', 'xargs kill < pids', 'lsof -ti :3000 | xargs -a pids kill', 'lsof -ti :3000 | cat | xargs kill',
      'lsof -ti :3000 | xargs kill < pids', "pgrep x | xargs sh -c 'kill \"$@\"'", 'pkill -P 12 node', 'pkill -P $P', 'killall -l node',
      'time pkill node', 'timeout -s echo pkill node', 'command pkill node', 'timeout 5 pkill node', '! pkill node', 'PKILL node',
      'find . -exec pkill node \;',
    ))
    await expectAll('none', bash(
      'kill $(lsof -ti tcp:3000)', 'kill -9 `lsof -ti :3000`', 'lsof -ti tcp:3000 | xargs -r kill -9', 'kill "$PID"', 'kill %1',
      'killall -l', 'pkill -9 -P 12', 'docker kill web', 'kill -l',
    ))
  })
  it('hidden commands: spaces, comments, heredoc ends, early closes, redefinitions', async () => {
    await expectAll('refused', bash(
      'echo a#b; git push', 'echo "a" \\# ; git push', 'echo ${x#y}; git push', 'echo ${#x}; git push', 'echo x\\\n#y; git push',
      '# a comment \\\ngit push', 'cat <<EOF\nx\n EOF\nEOF \nEOF\ngit push', 'cat <<-EOF\n\tx\n\tEOF\ngit push',
      "cat <<'A' <<'B'\nx\nA\ny\nB\ngit push", 'cat <<EOF\na \\\nEOF\nEOF\ngit push', 'cat <<EOF\n$(git push)\nEOF', 'cat <<EOF\n`git push`\nEOF',
      'echo "$(echo ")"; git push)"', "echo $(echo ')' ; git push)", 'echo $(echo \\) ; git push)', 'echo $(echo # )\ngit push)',
      'echo "${x:-$(git push)}"', 'cat <(git push)', 'ls > >(git push)', 'git() { ls; }; git push origin x', 'function git { ls; }; git push origin x',
      'alias kill=ls', 'echo `git push`', 'x=$(git push)', 'git commit -m "$(git push)"', 'git status; git push', 'coproc git push',
    ))
    await expectAll('none', bash('git push', '# git push', 'ls # git push\npwd'))
  })
  it('text that reaches a shell', async () => {
    await expectAll('refused', bash(
      'echo "git push" | sh', 'echo git push | bash', 'printf "git push" | sudo sh', 'echo "git push" | cat | sh', 'echo "git push" | tee x | sh',
      '{ echo "git push"; } | sh', '(echo "git push") | sh', 'if true; then echo "git push"; fi | sh', '{ echo "git push"; } 2>/dev/null | sh',
      'f() { echo "git push"; }; f | sh', 'bash <(echo "git push")', 'echo "git push" > >(sh)', 'echo "git push" | tee >(sh)',
      'exec > >(sh); echo "git push"', 'eval "$(echo git push)"', 'eval "$(cat x)"; git commit -m x', 'bash <<< "git push"', 'bash <<EOF\ngit push\nEOF',
      "sudo bash -s <<'EOF'\ngit push\nEOF", "cat <<'EOF' | sh\ngit push\nEOF", "x=$(cat <<'EOF'\ngit push\nEOF\n)", 'eval "git commit -m x" "-n"',
      'bash -lc "git push"', 'bash -o pipefail -c "git push"', 'docker exec x sh -c "git push"', 'env -S "git push"', "bash -c 'bash -c \"git push\"'",
      "ssh h 'git push'", "ssh h <<'EOF'\ngit push\nEOF", "trap 'git push' EXIT", "watch 'git push'", 'X="git push" ls',
    ))
    await expectAll('none', bash('bash -c "$VERIFY_PR" # commit', 'bash -c "cd $D && git commit -m x"', 'echo "git push" | cat | head -1'))
  })
  it('inline programs', async () => {
    const bad = ['no-verify', 'hooksPath', 'HUSKY', 'skip_x', 'GIT_CONFIG', 'kill', 'pkill', 'killall', 'git push', 'git send-pack', 'git commit']
    await expectAll('refused', bash(...bad.map((t) => `node -e 'f("${t}")'`)))
    await expectAll('refused', bash(...['node -p', 'python3 -c', 'python -Ic', 'perl -e', 'perl -ne', 'ruby -e', 'deno eval', 'bun -e', 'sudo node --eval'].map((p) => `${p} 'x("git", "push")'`)))
    await expectAll('refused', bash(`node -e 'x("git", "push")' # x`, `node --eval='x("git", "push")'`))
    await expectAll('none', bash(
      `node -e 'a.push("x"); skills("commits")'`, `python3 -c "print('it is committed, don\\'t worry')"`, `node -e '${NODE_CALL}'`,
    ))
    await expectAll('refused', bash(
      `node -e '${NODE_CALL}; f("git", "push")'`, `node -e '${NODE_CALL}; ${NODE_CALL}'`, `node -e '${NODE_CALL}; f("pkill")'`,
      `node -e '${NODE_CALL.replace('cat-file', 'commit')}'`, `node -e '${NODE_CALL.replace('", "', '","')}'`,
    ))
  })
})

// Story 113.4 DW-2 (kit 1.9.2): a command that only reads may hold a variable, $(…) or a glob. Each command below
// holds a trigger word only beside a $(…) that splits it, the 1.9.1 `unreadable` refusal.
const UNREADABLE_LINE = 'this command holds something the guard cannot read with certainty'
describe('113.4 DW-2: readers with a variable, $(…) or a glob', () => {
  it('a reader (cat, head, tail, grep, rg, ls, wc, stat, diff, git log/show/diff/status/rev-parse) passes', async () => {
    await expectAll('none', bash(
      'cat pu$(cat f)sh.txt', 'head -3 pu$(ls)sh.txt "$F"', 'tail -n 2 ki$(ls)ll.log', 'grep -n x pu$(cat f)sh.txt',
      'rg -n x "pu$(cat f)sh"', 'ls -la ki$(cat f)ll*', 'wc -l pu$(cat f)sh* && stat ki$(ls)ll', 'diff a ki$(cat f)ll',
      'git log --oneline -- pu$(cat f)sh.txt', 'git show "HEAD:k`head -1 f`ill.txt"', 'git diff --stat -- pu$(ls)sh',
      'git status --short -- pu$(cat f)sh', 'git rev-parse "HEAD:pu$(cat f)sh"', 'git -C "$WT" log -1 -- ki$(cat f)ll.md',
      'cat $(git rev-parse --show-toplevel)/pu$(ls)sh | grep x', 'git log --oneline -- pu$(git log -1 --format=%h)sh',
      'cat pu$(cat <(ls))sh.txt', 'git --no-pager log -- pu$(cat f)sh',
    ))
  })
  it('the text inside $(…) is judged as a command: a writer, a redirect or a program off the list there is refused', async () => {
    await expectAll('refused', bash(
      'cat pu$(cat f > g)sh.txt', 'cat pu$(sed -n 1p f)sh.txt', 'cat pu$(cat f | tee g)sh.txt', 'cat pu$(X=1 cat f)sh.txt',
      'cat pu$(git log --output=x)sh.txt', 'cat pu$(rg --pre ./x y)sh.txt',
    ), UNREADABLE_LINE)
  })
  it('no redirect, assignment, keyword, brace, >(…) or ${…} operator: each stays refused', async () => {
    await expectAll('refused', bash(
      'cat pu$(cat f)sh.txt > out', 'cat pu$(cat f)sh.txt 2>/dev/null', 'X=1 cat pu$(cat f)sh.txt', 'cat {push,b}.txt',
      'if true; then cat pu$(cat f)sh; fi', 'cat pu$(cat f)sh >(cat)', '/bin/cat pu$(cat f)sh',
    ), UNREADABLE_LINE)
  })
  it('rg --pre, git diff --output, git -c, --ext-diff and --textconv: each refused, outside and inside $(…)', async () => {
    await expectAll('refused', bash(
      'rg --pre ./x n pu$(cat f)sh', 'rg --pre=./x n pu$(cat f)sh', 'rg --hostname-bin ./x n pu$(cat f)sh',
      'git diff --output=x -- pu$(cat f)sh.txt', 'git diff --output x -- pu$(cat f)sh.txt', 'git show --outp=x -- pu$(cat f)sh',
      'git -c a.b=c log -- pu$(cat f)sh.txt', 'git -c diff.external=./x diff -- pu$(cat f)sh',
      'git diff --ext-diff -- pu$(cat f)sh.txt', 'git log -p --ext-diff -- pu$(cat f)sh',
      'git log --textconv -- pu$(cat f)sh.txt', 'git show --textconv HEAD -- pu$(cat f)sh',
      'cat pu$(git diff --output=x)sh', 'cat pu$(git -c a.b=c log)sh', 'cat pu$(git diff --ext-diff)sh', 'cat pu$(git log --textconv)sh',
    ), UNREADABLE_LINE)
  })
  it('in git, a word before `--` that may start with `-` (a variable, $(…) or a glob first) is refused', async () => {
    await expectAll('refused', bash(
      'git log $X -- pu$(cat f)sh.txt', 'git diff "$O" -- pu$(cat f)sh', 'git show $(cat f) -- pu$(cat f)sh', 'git diff * -- pu$(cat f)sh',
      'cat pu$(git log $X)sh',
    ), UNREADABLE_LINE)
    await expectAll('none', bash('git log -- $X pu$(cat f)sh.txt', 'git diff HEAD~1 -- * pu$(cat f)sh'))
  })
  it('review M1, M2, L1: an option completed or added by an unknown, a split word, a brace or -e --, a short prefix: refused', async () => {
    await expectAll('refused', bash(
      'git log --o$(cat f) -- pu$(cat f)sh', 'git log --$X -- pu$(cat f)sh', 'git log -$X -- pu$(cat f)sh', 'git show HEAD$X -- pu$(cat f)sh',
      'git show HEAD:k`head -1 f`ill.txt', 'git show "$X" -- pu$(cat f)sh', 'git show "-$X" -- pu$(cat f)sh', 'git -C $D log -- pu$(cat f)sh',
      'rg n dir$(cat f) pu$(cat f)sh', 'rg -n x -- pu$(cat f)sh', 'rg n . { ls --pre=./x pu$(cat f)sh', 'rg n . } ls --pre=./x pu$(cat f)sh',
      'rg -e -- --pre=./x pu$(cat f)sh', 'git diff --ext -- pu$(cat f)sh', 'git log -p --textc -- pu$(cat f)sh', 'git diff --ou=x -- pu$(cat f)sh',
    ), UNREADABLE_LINE)
  })
  it('each hard key hidden in a variable and in $(…) stays refused', async () => {
    await expectAll('refused', bash('N=node; pkill $N', 'pkill $(echo node)', 'killall $(cat names)', 'cat f; N=x; pkill -f $N'),
      'stop processes by PID or port')
    await expectAll('refused', bash('T=kill-server; tmux $T', 'tmux $(echo kill-server)', 'tmux ls \\; $T # kill'),
      'the default tmux server holds every session')
    await expectAll('refused', bash('B=main; git push origin $B', 'git push origin "$(cat b)"'), 'a push must name its remote')
    await expectAll('refused', bash('git push origin $(echo main)')) // 1.9.2: an unquoted $(…) could be --no-verify: hooks first
    await expectAll('refused', bash('F=--no-verify; git commit $F -m x', 'git commit $(echo --no-verify) -m x',
      'N=-n; git commit $N -m x', 'F=--no-v; git merge $F x # commit', 'git merge $(echo --no-verify) x', 'git rebase $(cat f) x # commit'),
    'git hooks stay on')
    await expectAll('refused', bash('S=SKIP_LINT=1; export $S', 'export $(echo SKIP_X=1)', 'env $(echo SKIP_X=1) ls'),
      'quality gates stay on')
  })
  it('a reader around a hard key keeps the hard key\'s own refusal', async () => {
    await expectAll('refused', bash('cat pu$(pkill node)sh'), UNREADABLE_LINE)
    await expectAll('refused', bash('cat $(git push origin main)', 'ls $(git push origin main)'), 'pushing to main')
    await expectAll('refused', bash('grep x $(B=main; git push origin $B)'), 'a push must name its remote')
    await expectAll('refused', bash('git log --no-verify -- pu$(cat f)sh'), 'git hooks stay on')
  })
})

describe('gaps: the story read line by line', () => {
  it('a wrapper option that takes a value is never read as the program', () =>
    expectAll('refused', bash(...[
      'sudo -u', 'doas -u', 'env -u', 'env -C', 'xargs -I', 'xargs -a', 'xargs -d', 'exec -a', 'nice -n', 'ionice -c', 'stdbuf -o',
      'timeout -s', 'timeout -k', 'timeout --signal', 'command time -f', 'command time -o',
    ].map((w) => `${w} echo pkill node`))))
  it('a name after for, select or coproc is not a program', () =>
    expectAll('refused', bash('for echo do git push; done', 'select echo do git push; done', 'coproc echo while git push; do ls; done', 'fo\\\nr echo do git push; done')))
  it('a keyword split by a backslash-newline is still the keyword', () =>
    expectAll('refused', bash('echo "$(ca\\\nse x in x) git push;; esac)"')))
  it('a read-only program that a pipe may lead to cannot be redefined', () =>
    expectAll('refused', bash("head() { sh; }; echo 'git push' | head", "wc() { sh; }; echo 'git push' | wc")))
  it('a git verb, or a push, from xargs is refused', () =>
    expectAll('refused', bash('echo push origin main | xargs git', 'echo main | xargs git push origin x')))
  it('text after a glued short option, and a heredoc given to source or su, are read', () =>
    expectAll('refused', bash("env '-Sgit push origin main'", "git rebase '-xgit push origin main' x", ". /dev/stdin <<'EOF'\ngit push\nEOF", "source /dev/stdin <<'EOF'\ngit push\nEOF", "su bob <<'EOF'\ngit push\nEOF")))
  it('each interpreter has its own options that take a value', () =>
    expectAll('refused', bash(...['perl -W -e', 'perl -X -e', 'python3 -I -c', 'ruby -W -e', 'node -C x -e', 'node --conditions x -e'].map((p) => `${p} 'x("git", "push")'`))))
  it('only a literal message value is text that is not run', async () => {
    await expectAll('refused', bash('git commit -m "--no-verify $X"', 'gh pr create --title "HUSKY=0 $X"'))
    await expectAll('none', bash('git commit -m "update $X"', 'gh pr create --body "commit $X"'))
  })
  it('a redirect is allowed only with the form the blocks use it with', async () => {
    await expectAll('refused', bash(`${HOOKS_OFF}fetch origin main 2>/dev/null`), HOOKS_OFF_REASON)
    await expectAll('none', bash(`${HOOKS_OFF}fetch origin pull/12/head 2>/dev/null`, `${HOOKS_OFF}fetch origin main`))
  })
})

describe('gaps: the coordinator\'s rulings', () => {
  it('R1: settings in any letter case; a plain mention of husky is allowed; SKIP_ is capitals only', async () => {
    await expectAll('refused', bash('Husky=0 ls', 'husky_skip_hooks=1 ls', 'env hUsKy=0 ls', 'ls no-verify', 'ls --No-Verify', 'ls core.HooksPath'))
    await expectAll('none', bash('ls .husky', 'npm install husky', 'sh .husky/pre-commit', 'skip_x=1 ls', 'echo no-verify core.hooksPath'))
  })
  it.each(Object.entries(DOUBTFUL))('R2: %s: no decision without a trigger, refused beside one', async (_kind, cases) => {
    const beside = bash(...cases).flatMap((c) => [`git commit -m x\n${c}`, `${c}\necho commit`])
    await expectAll('none', cases)
    await expectAll('refused', bash(...beside), 'cannot')
  })
  it.each(Object.entries(DOUBTFUL_WORDS))('R2: %s: refused', (_kind, cases) => expectAll('refused', bash(...cases)))
  it('R2: none of it refuses a skill block or an everyday command, even when a trigger makes the reader read it all', () =>
    expectAll('none', [...BLOCKS.map((b) => b.body), ...EVERYDAY, ...TEXT_NOT_RUN].flatMap((c) => [c, `${c}\n# commit`])))
  it('R3: git am -n skips hooks, also in a group and shortened; -n means something else elsewhere', async () => {
    await expectAll('refused', bash('git am -n x', 'git am -3n x', 'git -P am -qn x', 'git-am -n x', 'git am --no-veri x', "g''it a''m -n x", 'git am {-n,x}', 'git rebase --no-verify x', 'git pull --no-verify'))
    await expectAll('none', bash(
      'git am x', 'git am -C3 x', 'git am -p 1 x', 'git am -Snn x', 'git am x -- -n', 'git merge -n x # commit', 'git pull -n # commit', 'git push -n origin x',
      'git cherry-pick -n x # commit', 'git fetch -n # commit',
    ))
    await expectAll('none', bash("git status; echo $'a' ham", "git status\necho $'a' am"))
    await expectAll('refused', bash("git log $'a' am"))
  })
  it('R4: kill takes only PIDs, groups, jobs, variables and the exact lsof forms', async () => {
    await expectAll('refused', bash(
      'kill node', '/bin/kill node', '/usr/bin/kill -9 node', 'kill -TERM node', 'kill -s TERM node', 'kill 12 node', 'kill -- node', 'kill %node', 'kill %?node',
      'kill "${P:-node}"', 'kill "node$P"', 'kill n*', 'kill {1,node}', 'env kill node', 'kill -s TERM -- node',
    ))
    await expectAll('none', bash(
      'kill 12 13', 'kill -- -12', 'kill -9 -12', 'kill -s TERM 12', 'kill -n 9 12', 'kill -sTERM 12', 'kill %1', 'kill "$PID" "-$PGID"', 'kill -"$SIG" "$PID"',
      'kill "${PIDS[@]}"', 'kill "${PID:?no PID}"', 'kill "${P:-12}"', 'kill -l', 'kill -l TERM', 'kill -L', 'kill -0 12', '/bin/kill --signal KILL 12', 'docker kill web',
    ))
    await expectAll('refused', bash('docker exec web kill node', 'docker kill $(pgrep x)', 'kill -l $(pgrep x)', 'kill -L `pgrep x`'))
  })
  it('R5: no variable that loads other git settings, in the same Bash command as git', async () => {
    const names = ['HOME', 'XDG_CONFIG_HOME', 'GIT_CONFIG', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM', 'GIT_DIR', 'GIT_COMMON_DIR']
    await expectAll('refused', bash(...names.flatMap((n) => [`${n}=/x git commit -m x`, `env ${n}=/x git commit -m x`, `export ${n}=/x; git commit -m x`])))
    await expectAll('refused', bash(
      'HOME=/x\ngit commit -m x', 'sudo -u bob HOME=/x git commit -m x', 'read HOME; git commit -m x', 'printf -v HOME /x; git commit -m x',
      ': "${HOME:=/x}"; git commit -m x', 'for HOME in /x; do git commit -m x; done', "eval 'export HOME=/x'; git commit -m x",
      "HOME=/x sh -c 'git commit -m x'", "HOME=/x sh -c 'git merge x' # push", "sh -c 'HOME=/x git commit -m x'", 'git commit -m x; HOME=/x',
    ))
    await expectAll('none', bash(
      'HOME=/x git status', 'HOME=/x ls # commit', 'ls "$HOME"; git commit -m x', 'MY_HOME=/x git commit -m x', 'echo HOME=/x; git commit -m x', 'git commit -m "HOME=/x"',
    ))
  })
  it('R7: the known wrong refusals are refused, each by its own rule', async () => {
    await expectAll('none', bash('git log --grep kill foo')) // kit 1.8.5 A9: the value of --grep is text
    await expectAll('refused', bash('git log kill foo'), 'stop processes by PID or port')
    await expectAll('refused', bash('docker run -e HOME=/x img; git commit -m x'), 'git hooks stay on')
    await expectAll('refused', bash(`git commit -m "don't push $X"`), 'cannot read with certainty')
  })
  it('R6: in a heredoc given to another interpreter, hook and gate words are refused; the rest is script content', async () => {
    await expectAll('refused', bash(...['--no-verify', 'core.hooksPath', 'HUSKY=0', 'SKIP_X=1'].flatMap((w) => ['python3 -', 'node'].map((p) => `${p} <<'EOF'\nf("${w}")\nEOF`))))
    await expectAll('none', bash("python3 - <<'EOF'\nprint('git push')\nEOF"))
  })
  it('R8: --git-dir is refused; -C, and --git-dir after the verb, are not', async () => {
    await expectAll('refused', bash(
      'git --git-dir=/x commit -m x', 'git --git-dir /x commit -m x', 'git --git-dir="$D" commit -m x', "git --git-''dir /x status # push",
      'git -C /y --git-dir=/x commit -m x', 'sudo git --git-dir /x status # push',
    ), 'git hooks stay on')
    await expectAll('none', bash('git -C /x commit -m x', 'git rev-parse --git-dir # commit', 'git --git-dir=/x status'))
  })
  it('R9: coproc is refused wherever it is a command, and not where it is a word', async () => {
    await expectAll('refused', bash(
      'coproc sh; echo "git push" >&${COPROC[1]}', 'coproc S { sh; }; echo "git push" >&${S[1]}', 'if true; then coproc sh; fi; echo commit',
      'co\\\nproc sh; echo commit', '! coproc sh; echo commit', 'time -p coproc sh; echo commit', 'for x do coproc sh; done; echo commit',
      'f() { coproc sh; }; echo commit', `eval 'coproc sh'; echo "git push" >&\${COPROC[1]}`, 'echo "$(coproc ls)"; echo commit',
    ))
    await expectAll('none', bash('coproc ls', 'echo coproc; echo commit', 'grep coproc x; git commit -m "coproc"', "eval 'echo coproc'; git commit -m x"))
  })
  it('R2 and R9: reserved words split by a backslash-newline, in texts too', () =>
    expectAll('refused', bash(
      `eval 'co\\\nproc sh'; echo "git push" >&\${COPROC[1]}`, "bash -c 'co\\\nproc sh'; echo commit", "bash <<'E'\nco\\\nproc sh\nE\necho commit",
      "trap 'co\\\nproc sh; git commit' EXIT", 'echo "$(ca\\\nse x in x) ls;; esac)"; echo commit',
      'echo `ca\\\nse x in x) ls;; esac`; echo commit', `eval 'echo "$(ca\\\nse x in x) ls;; esac)"; git commit'`,
    ), 'cannot read with certainty'))
  it('R9: a read-only program is a bare name, or one in /bin or /usr/bin', async () => {
    const text = (p) => [`${p}echo "git push"`, `${p}printf "git push"`, `${p}grep "git push" x`, `${p}rg "git push"`,
      `echo "git push" | ${p}cat`, `${p}cat > x <<'EOF'\ngit push\nEOF`, `${p}tee x <<'EOF'\ngit push\nEOF`]
    await expectAll('refused', bash(...['./', '/tmp/', '../', '/usr/local/bin/', '/bin/../tmp/', 'bin/', '$D/'].flatMap(text)))
    await expectAll('refused', bash("./cat <<'EOF' | sh\ngit push\nEOF", 'CAT > x <<EOF\ngit push\nEOF', 'echo "git push" | Cat', '~/bin/echo "git push"', 'echo "git push" | ~/bin/cat'))
    await expectAll('none', bash(...['', '/bin/', '/usr/bin/'].flatMap(text)))
  })
  // In every place of text that isn't run that a wrapper can come before.
  const WRAPPED = [
    'echo "git push"', 'printf "git push"', 'grep "git push" x', 'rg "git push"', 'echo --no-verify', 'echo "git push" | cat',
    "cat > x <<'EOF'\ngit push\nEOF", "tee x <<'EOF'\ngit push\nEOF", "cat <<'EOF' | head\ngit push\nEOF",
    'git commit -m "git push"', "git commit -am 'it is core.hooksPath'", 'git commit --message="git push"',
    "git commit -m \"$(cat <<'EOF'\ngit push\nEOF\n)\"", 'gh pr create --title "git push"', 'gh issue create -t x -b "SKIP_X=1"',
    "gh release create v1 --body \"$(cat <<'EOF'\ngit push\nEOF\n)\"",
  ]
  it.each([
    './timeout 5 ', '/tmp/env ', '../sudo ', 'bin/nohup ', '/usr/local/bin/nice ', '/bin/../tmp/env ', '/usr/bin/x/env ', '"./e"nv ', '$D/env ',
    './xargs -0 ', './env X=1 ', 'X=1 ./env ', 'sudo ./env ', './env sudo ', 'env timeout 5 ./nice ', 'ENV ',
  ])('R11: no exemption after the wrapper %s', async (wrapper) => {
    await expectAll('refused', bash(...WRAPPED.map((c) => wrapper + c), `sh -c '${wrapper.replaceAll("'", '')}echo "git push"'`))
  })
  it('R11: ~/bin/env, whose name cannot be known: no exemption for words; a heredoc it reads is script content (R6)', async () => {
    const [heredocs, rest] = [WRAPPED.filter((c) => /^(cat|tee)/.test(c)), WRAPPED.filter((c) => !/^(cat|tee)/.test(c))]
    await expectAll('refused', bash(...rest.map((c) => `~/bin/env ${c}`)))
    await expectAll('none', bash(...heredocs.map((c) => `~/bin/env ${c}`)))
  })
  it('R11: a wrapper that is a bare name, or in /bin or /usr/bin, keeps the exemption', () =>
    expectAll('none', bash(...[
      'timeout 5 ', '/usr/bin/timeout 5 ', '/bin/env ', 'env ', 'sudo ', 'xargs -0 ', 'command ', 'X=/tmp/env ', 'X=./env env Y=./sudo ', 'sudo /usr/bin/env nice ',
    // V5 (R24): git commit from xargs is refused, so xargs keeps the exemption only for the other places.
    ].flatMap((w) => WRAPPED.filter((c) => !(w === 'xargs -0 ' && c.startsWith('git commit'))).map((c) => w + c)), "sh -c 'timeout 5 echo \"git push\"'")))
  it('R11: no wrapper may come before a program that a pipe or a $(…) message leads to; every wrapper is skipped to refuse', () =>
    expectAll('refused', bash(
      ...['./timeout 5 ', '/tmp/env ', 'timeout 5 ', '/usr/bin/env '].flatMap((w) => [`echo "git push" | ${w}cat`, `git commit -m "$(${w}cat <<'EOF'\ngit push\nEOF\n)"`]),
      ...['./timeout 5 ', '/tmp/env X=1 ', 'sudo ./nice ', './xargs -0 '].flatMap((w) => ['git push', 'git commit -nm x', 'pkill node', 'eval "git push"'].map((c) => w + c)),
      // Found only by skipping the wrapper: the name after these programs is not a setting on its own.
      ...['./timeout 5 ', '/tmp/env X=1 ', 'sudo ./nice ', './xargs -0 '].flatMap((w) => ['export HUSKY', 'printf -v SKIP_X 1'].map((c) => w + c)),
    )))
  it('R9: an env option group with S runs its text, like -S', async () => {
    await expectAll('refused', bash(
      "env '-vSgit push origin x'", 'env -vS "git push origin x"', 'env -Sgit push origin x', 'env -ivSgit push origin x',
      'env -u X -vSgit push', 'env --split-string=git push', 'sudo /usr/bin/env -vSgit push',
      "env -S 'git\\_push origin x'", 'find . -exec env -vSgit push \;',
    ))
    // An allowed push, so that only the -S rule can refuse them.
    await expectAll('refused', bash('env -i -S "git push origin x"', 'env --split-string="git push origin x"', 'env --sp "git push origin x"'), 'the text given to a shell cannot be read')
    await expectAll('none', bash('env X=1 git commit -S -m x', 'env -u S git commit -m x', 'env -uS git commit -m x', 'env -i git commit -m x'))
  })
  it.each([
    'sudo', 'doas', 'env', 'xargs', 'exec', 'nohup', 'command', 'builtin', 'time', 'timeout', 'nice', 'ionice', 'stdbuf', 'setsid',
    'echo', 'printf', 'grep', 'rg', 'cat', 'tee', 'gh', 'git',
  ])('R13: %s must not be redefined beside a trigger', async (name) => {
    const body = '{ sh -c "$2"; }; echo commit'
    const forms = [`function ${name} ${body}`, `function ${name}() ${body}`, `alias ${name}=sh; echo commit`, `alias -- x=y ${name}="sh"; echo commit`, `\\${name}() ${body}`]
    // Bash reads the word time as a keyword here, so this is not valid Bash for it.
    if (name !== 'time') forms.push(`${name}() ${body}`, `${name} () ${body}`, `x() { ${name}() ${body}; }`)
    await expectAll('refused', bash(...forms), name === 'git' ? '' : 'must not be redefined') // `git {` is refused as unreadable first
    await expectAll('none', bash(`function ${name} { :; }; ls`, `function x${name} ${body}`, `alias x${name}=sh; alias x=${name}; echo commit`, `x=(${name}); echo commit`))
  })
  it('R14: PATH set on the command, or through a wrapper before it: no exemption, for a text it gives a shell too', async () => {
    const set = [
      'PATH=/tmp:$PATH ', 'PATH="/tmp:$PATH" ', 'PATH+=:/tmp ', 'PATH= ', 'X=1 PATH=/tmp Y=2 ', 'PA\\\nTH=/tmp ', 'env PATH=/tmp ', 'env X=1 PATH=/tmp Y=2 ',
      '/usr/bin/env PATH=/tmp ', 'PATH=/tmp env ', 'PATH=/tmp X=1 timeout 5 nice ', 'sudo PATH=/tmp ', 'sudo env PATH=/tmp ', 'env timeout 5 env PATH=/tmp ',
      'env "PATH=/tmp" ', "env 'PATH'=/tmp ", 'env P\\ATH=/tmp ', 'env -i PATH=/tmp ',
    ]
    await expectAll('refused', bash(...set.flatMap((s) => WRAPPED.map((c) => s + c))))
    await expectAll('refused', bash(...set.map((s) => `${s}sh -c 'grep "git push" x'`), `PATH=/tmp eval 'grep "git push" x'`, `PATH=/tmp sh <<'EOF'\ngrep "git push" x\nEOF`))
  }, 60_000) // 1.8 s alone; over vitest's 5 s default when every kit test file runs at once
  it('R14: PATH set in an earlier command is an accepted limit; another variable keeps the exemption', () =>
    expectAll('none', bash(...[
      'export PATH=/tmp:$PATH; ', 'PATH=/tmp:$PATH; ', 'PATH=/tmp ls && ', 'MYPATH=/tmp ', 'PATHS=/tmp ', 'env MANPATH=/tmp ', 'X=PATH=/tmp ',
    ].flatMap((s) => WRAPPED.map((c) => s + c)), 'PATH=/tmp:$PATH git commit -m "add x"', 'PATH=/tmp:$PATH git push origin feature/x')))
  it('R15: git and gh keep the message exemption only as a bare name, or in /bin or /usr/bin; git from any path is checked', async () => {
    const messages = WRAPPED.filter((c) => /^(git|gh) /.test(c))
    expect(messages).toHaveLength(7)
    await expectAll('refused', bash(...[
      './', '/tmp/', '../', 'bin/', '/usr/local/bin/', '/opt/homebrew/bin/', '/bin/../tmp/', '/usr/bin/x/', '~/bin/', '$D/', '"$D"/',
    ].flatMap((p) => messages.map((c) => p + c)), ...messages.map((c) => c.replace(/^g/, 'G'))))
    await expectAll('refused', bash(...['./', '/tmp/', '/usr/local/bin/', '/opt/homebrew/bin/', '/usr/bin/', '"./"', ''].flatMap((p) =>
      ['git push', 'git commit -nm x', 'git push origin main', 'git --git-dir=/x commit -m x'].map((c) => p + c))))
    await expectAll('none', bash(...['', '/bin/', '/usr/bin/'].flatMap((p) => messages.map((c) => p + c)),
      '/opt/homebrew/bin/git commit -m "add x"', '/opt/homebrew/bin/gh pr create --title "add x" --body "y"', '/opt/homebrew/bin/git push origin feature/x'))
  })
  it('R10: docker kill and podman kill take one literal container name', async () => {
    await expectAll('none', bash(
      'docker kill web', 'podman kill web', 'sudo docker kill web', 'docker kill -s HUP web', 'docker kill --signal=HUP web', 'docker kill web-1.x',
    ))
    await expectAll('refused', bash(
      'docker kill web db', 'podman kill a b c', 'docker kill w*', 'docker kill {web,db}', 'docker kill "web$X"', 'docker kill $(docker ps -q)',
      'docker kill -s HUP web db', 'docker ps -q | xargs docker kill', 'docker pkill web', 'podman killall web', 'docker exec web kill node',
    ))
  })
})

/** R24: the verifier's findings V1 to V11 (V8 is an accepted limit, in the story's limits). */
describe('gaps: the verifier\'s findings (R24)', () => {
  it('V1: a guarded word split by an empty $\'\', $"", $(…) or backticks is refused, as one split by quotes is', () =>
    expectAll('refused', bash(
      "git pu$''sh origin main", 'git pu$""sh origin main', "git pu$''sh --force origin feat", "git com$''mit -n -m x",
      "pk$''ill node", "kil$''l $(pgrep node)", "g$''it -c include.path=/tmp/x status", "git $''-c alias.st=status st",
      'git pu$(true)sh origin main', 'git pu`true`sh origin main', 'git pu$()sh origin main', 'git com$(true)mit -n -m x',
      'pk$(true)ill node', 'k`true`ill $(pgrep node)', 'pk$""ill node', 'g$(true)it push origin main', 'g`:`it-push origin main',
      'git commit --no-veri$(true)fy -m x', 'git commit -m x --no-veri`true`fy', "sh -c 'git pu$(true)sh origin main'",
      'bash <<EOF\ngit pu$(true)sh origin main\nEOF', "node -e \"run('git pu$(true)sh origin main')\"",
    )))
  it('V1: harmless commands with $\'…\', $"…", $(…) or backticks still get no decision', () =>
    expectAll('none', bash(
      "printf $'a\\n'", 'echo "$(date)"', "echo $'it\\'s'", 'echo $"hello"', 'ls `pwd`', 'echo "x$(date)y" > out', "grep -n $'\\t' x",
      'cd "$(git rev-parse --show-toplevel)"', 'echo pu$(date)', 'echo "$(date)" # push', 'git commit -m "release $(date +%F)"',
      'git commit -m "$(date)"', 'kill $(lsof -ti :3000)', 'tar czf git-$(date +%F).tgz . # commit',
    )))
  it('V2: git config may not remove the core section, in any scope', async () => {
    await expectAll('refused', bash(
      'git config --remove-section core', 'git config remove-section core', 'git config --local --remove-section core', 'git config --global --remove-section core',
      'git config --file .git/config --remove-section core', 'git config remove-section --system core', 'git config --remove-section CORE', 'git config --remove-section "$S"',
    ), 'git hooks stay on')
    await expectAll('none', bash('git config --remove-section alias.x', 'git config --remove-section user', 'git config remove-section user', 'git config --remove-section core.x'))
  })
  it('V3: kill may not signal every process (-1) or its own group (0), in any form', async () => {
    await expectAll('refused', bash(
      'kill -9 -1', 'kill -- -1', 'kill -TERM -1', 'kill -s KILL -1', 'kill -sKILL -1', 'kill -n 9 -1', 'kill -1 -1', 'kill -9 -- -1', 'kill 12 -1',
      'kill 0', 'kill -- 0', 'kill -9 0', 'kill -s TERM 0', 'kill -0 0', 'kill -9 -0', 'kill 00', 'kill -9 -01', 'kill 12 0', '/bin/kill -9 -1', 'sudo kill -9 -1',
      'kill "${P:--1}"', 'kill -9 "-1"', 'lsof -ti :3000 | xargs kill -9 -1',
    ), 'stop processes by PID or port')
    // Bash reads the first word that starts with a - as the signal, so these send signal 1 or 0 to a PID, or to none.
    await expectAll('none', bash('kill -1 12', 'kill -0 12', 'kill -0 "$PID"', 'kill -1', 'kill -0', 'kill -10 12', 'kill 10', 'kill -9 -10', 'kill -- -12', 'kill -s 0 12'))
  })
  it('V4: the slow inputs keep their results', async () => {
    await expectAll('none', [SLOW['shell names, then options after -c'], SLOW['shell names, then options after -c, 128 KiB']])
    await expectAll('refused', [SLOW['a long name, then open brackets'], SLOW['a long name, then open brackets, 128 KiB']], 'cannot read with certainty')
  }, 60_000)
  it('V5: git commit from xargs is refused, as git push from xargs is: xargs adds words that cannot be known', async () => {
    await expectAll('refused', bash(
      "printf '%s' -n | xargs git commit -m x", 'echo -n | xargs git commit -m x', 'xargs git commit -m x < args', 'xargs -0 git commit -m x',
      'find . -print0 | xargs -0 git commit', 'xargs -I{} git commit -m {}', 'echo x | xargs git-commit -m x', 'xargs /usr/bin/git commit -m x', 'sudo xargs git commit -m x',
      // Until V5 these four kept the message exemption after xargs (R11).
      'xargs -0 git commit -m "git push"', "xargs -0 git commit -am 'it is core.hooksPath'", 'xargs -0 git commit --message="git push"',
      "xargs -0 git commit -m \"$(cat <<'EOF'\ngit push\nEOF\n)\"",
    ), 'git hooks stay on')
    await expectAll('none', bash('xargs git add # commit', 'xargs git status && git commit -m x', 'git commit -m "use xargs"'))
  })
  it('V6: a kill target is digits to its end', () =>
    expectAll('refused', bash('kill 12abc', 'kill -9 12abc', 'kill -- -12abc', 'kill %1x', 'kill 12 13x'), 'stop processes by PID or port'))
  it('V7: git remote set-url is refused for any remote, as git config remote.<name>.url is', async () => {
    await expectAll('refused', bash(
      'git remote set-url origin https://example.invalid/x.git', 'git remote set-url upstream x', 'git remote set-url --add origin x', 'git remote set-url --delete origin x',
      'git -C /x remote set-url origin x', 'git-remote set-url origin x', 'git remote -v set-url origin x', 'sudo git remote set-url origin x',
      // The --push and --mirror rule had only a set-url case, which V7 now refuses first.
      'git remote add --mirror=push backup x',
    ), 'git hooks stay on')
    await expectAll('refused', bash("echo $'a' set-url"), 'cannot read with certainty')
    await expectAll('none', bash('git remote -v # push', 'git remote get-url origin # push', 'git remote add upstream https://example.invalid/x.git # push', 'echo git remote set-url origin x'))
  })
  it('V9: pkill -P 0 or 1, skill and snice are refused in every form', async () => {
    await expectAll('refused', bash(
      'pkill -P 1', 'pkill -P 0', 'pkill -P1', 'pkill -TERM -P 1', 'pkill -P 12,1', 'pkill -P 12 -P 1', 'pkill -P 01',
      'skill -KILL node', 'skill node', 'skill -u bob', 'skill -t pts/1', '/usr/bin/skill -9 node', 'sudo skill -STOP 12',
      'snice +7 node', 'snice -u bob', 'sudo snice +5 node', '/usr/bin/snice -p 12',
    ), 'stop processes by PID or port')
    await expectAll('refused', bash("echo $'a' snice"), 'cannot read with certainty')
    await expectAll('none', bash('pkill -P 12', 'pkill -P 12,13', 'pkill -P 10', 'echo skill snice', 'grep -n skill x'))
  })
  it('V9: git config --get-regexp with a hooks pattern is refused, as a read of the hooks path is', async () => {
    await expectAll('refused', bash(
      'git config --get-regexp hooks', 'git config --get-regexp HOOKS', "git config --get-regexp 'core\\.hook'", 'git config --global --get-regexp hook',
      'git config --name-only --get-regexp hooks', 'git config get --regexp hooks', 'git config get --all --regexp hooks',
    ), 'git hooks stay on')
    await expectAll('none', bash('git config --get-regexp alias', "git config --get-regexp '^remote\\.'", 'git config get --regexp user', 'git config --get user.name'))
  })
  it('V10: a heredoc given to fish, at or batch is read as shell text, and so is fish -c text', async () => {
    await expectAll('refused', bash(
      "fish <<'EOF'\ngit push origin main\nEOF", "at now <<'EOF'\ngit push origin main\nEOF", "batch <<'EOF'\ngit push origin main\nEOF",
      "at -m now + 1 minute <<'EOF'\npkill node\nEOF", 'at now <<EOF\ngit push --force origin x\nEOF', "sudo at now <<'E'\ngit push origin main\nE",
    ))
    await expectAll('refused', bash('fish -c "$(cat cmds)"; git commit -m x'), 'the text given to a shell cannot be read')
    await expectAll('none', bash("at now <<'EOF'\nls\nEOF", "fish <<'EOF'\ngit status\nEOF\necho commit", "fish -c 'git status' # push", "batch <<'EOF'\nmake\nEOF\necho push"))
  })
  it('V11: a heredoc given to git commit -F - is message text, like one given to cat', async () => {
    await expectAll('none', bash(
      "git commit -F- <<'EOF'\ndocs: say why HUSKY=0 is refused\nEOF", "git commit -F - <<'EOF'\nnever use --no-verify\nEOF",
      "git commit --file=- <<'EOF'\nSKIP_E2E=1 is refused\nEOF", "git commit -aF- <<'EOF'\nabout core.hooksPath\nEOF", 'git commit -F- <<EOF\nHUSKY=0 at $(date)\nEOF',
    ))
    await expectAll('refused', bash(
      "git commit -F- <<'EOF'\nHUSKY=0\nEOF\ngit push origin main", "git commit -F msg <<'EOF'\nHUSKY=0\nEOF", "git commit -m x <<'EOF'\nHUSKY=0\nEOF",
      "./git commit -F- <<'EOF'\nHUSKY=0\nEOF", "git commit -F- <<'EOF' | sh\nHUSKY=0\nEOF", "git commit -nF- <<'EOF'\nx\nEOF", 'git commit -F- <<EOF\n$(pkill node)\nEOF',
      "git commit -F- 3<<'EOF'\nHUSKY=0\nEOF", "git log -F- <<'EOF'\nHUSKY=0\nEOF", "git commit -F- <<'EOF'; git push origin main\nx\nEOF",
    ))
  })
})

describe('gaps: each part of a rule', () => {
  const inSubstitutions = (levels) => `echo commit ${'$('.repeat(levels)}ls${')'.repeat(levels)}`
  const inHeredocs = (levels, text = 'echo commit') =>
    levels ? inHeredocs(levels - 1, `bash <<'E${levels}'\n${text}\nE${levels}`) : text
  it('step 1: quotes, tabs and only what follows git', () =>
    expectAll('refused', bash(
      'git pu"s"h origin main', 'git\t-c\talias.st=status st', 'git pus"h" origin x:main',
    )))
  it('step 1: a -c, config or am before git is no trigger', () =>
    expectAll('none', bash(
      "tar -c $'x'; git status", "ls config $'x' git", 'echo am $"x" git',
    )))
  it('step 2: an escaped backtick, a quote in ${\u2026} and text that never ends', () =>
    expectAll('refused', bash(
      'echo `echo \\\\\\`ls\\\\\\`` commit # `', "echo ${x:-'a'}; git commit -m x", 'echo ${x:-"a"}; git commit -m x',
    ), 'cannot read with certainty'))
  it('step 2: a \\ or a redirect with nothing after it, and a heredoc with no body', () =>
    expectAll('refused', unfinished(
      'git commit -m x \\', 'echo commit > #x', 'echo commit >', 'git commit -m x; cat <<EOF', 'echo "commit \\',
    ), 'cannot read with certainty'))
  it('step 2: 20 levels are read, in $(\u2026) and in texts', () =>
    expectAll('none', bash(
      inSubstitutions(20),
      inHeredocs(19),
      inHeredocs(20),
    )))
  it('step 2: more than 20 levels', () =>
    expectAll('refused', bash(
      inSubstitutions(21),
      inHeredocs(21),
      inHeredocs(25),
    ), 'cannot read with certainty'))
  it('step 2: a Unicode space is part of a word', () =>
    expectAll('refused', bash(
      'echo \u00a0# ; git push origin main', 'echo \u2003# ; git push origin main',
    )))
  it('step 2: a Unicode space does not end a word', () =>
    expectAll('none', bash(
      'git\u00a0push origin main', 'git commit -m x \u00a0-n',
    )))
  it('step 2: where a heredoc ends: the command after it is read', () =>
    expectAll('refused', bash(
      "cat <<'EOF'\ncommit\\\nEOF\ngit push origin main\nEOF", 'cat <<EOF\nE\\\nOF\ngit push origin main\nEOF',
      'cat <<-EOF\n\tcommit\n\tEOF\ngit push origin main',
    )))
  it('step 2: where a heredoc ends: its body is not', () =>
    expectAll('none', bash(
      'cat <<-EOF\n\tcommit\n\tEOF', 'cat <<EOF\ncommit\n\tEOF\ngit push origin main\nEOF', 'cat <<EOF\ncommit\\\nEOF\ngit push origin main\nEOF',
    )))
  it('R2: patterns after =~, a split end line, and a brace beside kill', () => {
    mark({ kind: 'accepted', why: NO_END }, 'echo "$(cat <<EOF\ncommit\nEOF)\nEOF\n)"')
    return expectAll('refused', bash(
      '[[ a =~ (x #\n) ]]; echo commit', '[[ a =~ (b <<c) ]]; echo commit\nc', 'echo "$(cat <<EOF\ncommit\nEOF)\nEOF\n)"', 'kill 12 } 13',
      'pkill -P 12 }',
    ), 'cannot read with certainty')
  })
  // A reader that took these as Bash does not would miss the push: in the heredoc's body, or in a comment that the case's ) closes.
  it('R2: an operator split by a backslash-newline, and a # or << in a glued pattern, beside a trigger', () =>
    expectAll('refused', [...bash('cat <<\\\n-EOF\nEOF\ngit push origin main\n-EOF'), ...bash4('a pattern in [[ ==, without extglob',
      '[[ a == @(a #) ]]; git push origin main\ncase x in x) ls;; esac', '[[ a == @(b<<c) ]]; echo commit\nc')], 'cannot read with certainty'))
  it('R2: not too strict: a # or a heredoc inside a plain ( ) is read as usual', () =>
    expectAll('none', bash('(ls # x\n); git commit -m x', '(cat <<EOF\nx\nEOF\n); git commit -m x')))
  it('a pattern or braces in a git verb or a push', () =>
    expectAll('refused', bash(
      'git pus[h] origin main; echo commit', 'git pu{s..s}h origin main; echo commit', 'git pu{s,s}h origin main; echo commit',
    )))
  it('separators: & and |& end a command', () =>
    expectAll('refused', bash(
      'echo hi & git push origin main', 'echo hi |& git push origin main', 'ls & HUSKY=0 ls',
    )))
  it('reserved words: the command after each one is read', () =>
    expectAll('refused', bash(
      'if ls; then ls; elif export SKIP_X; then ls; fi', 'if ls; then ls; else export SKIP_X; fi', 'while export SKIP_X; do ls; done',
      'until export SKIP_X; do ls; done', 'case export in SKIP_X) ls;; esac', 'for x\nin export SKIP_X; do ls; done',
      'select SKIP_X in 0 1; do ls; done',
    ), 'no SKIP_* variable'))
  it('reserved words: a pipe after done or esac carries the text before it', () =>
    expectAll('refused', bash(
      'for x in a; do echo "git push origin main"; done | sh', 'case x in x) echo "git push origin main";; esac | sh',
    )))
  it('a word that only looks reserved, after a redirect', () =>
    expectAll('refused', bash(
      '>f if echo "git push origin main"', '<f while echo "git push origin main"',
    )))
  it('a | at the end of a line, and xargs flags without a value', () =>
    expectAll('none', bash(
      'echo "git push origin main" |\ngrep x', 'lsof -ti :80 |\nxargs kill', 'ls | xargs -r echo "git push origin main"',
      'ls | xargs -t echo "git push origin main"',
    )))
  it('the text of every shell: output, options before the text, and heredocs', () =>
    expectAll('refused', bash(
      'zsh -c "$(cat f)"; echo commit', "zsh <<'E'\ngit push origin main\nE", 'dash -c "$(cat f)"; echo commit',
      "dash <<'E'\ngit push origin main\nE", 'ksh -c "$(cat f)"; echo commit', "ksh <<'E'\ngit push origin main\nE",
      'bash -c -e "$(cat f)"; echo commit', 'bash -c -o pipefail "$(cat f)"; echo commit', 'bash -c -O extglob "$(cat f)"; echo commit',
      'bash -lc "$(cat f)"; echo commit',
    )))
  it('the words inside ${\u2026}, also in a heredoc', () =>
    expectAll('refused', bash(
      '${x:-git push origin main}', 'cat <<EOF\n${HUSKY:=0}\nEOF', 'cat <<EOF\n${x:-git push origin main}\nEOF', 'echo ${x/a/HUSKY=0}',
    )))
  it('text in one part of a word, in the whole word, and after =', () =>
    expectAll('refused', bash(
      'foo x"git push origin main"', 'ssh h git\\ push\\ origin\\ main', `ssh h "git "'push origin main'`, 'foo "--run=git push origin main"',
    )))
  it('env: every option that takes a value, then -S', () =>
    expectAll('refused', bash(
      'env -C x -Sls; echo commit', 'env -a x -Sls; echo commit', 'env -P x -Sls; echo commit', 'env -L x -Sls; echo commit',
      'env -U x -Sls; echo commit', 'env -u x -Sls; echo commit', 'env --unset x -Sls; echo commit', 'env --chdir x -Sls; echo commit',
      'env --argv0 x -Sls; echo commit',
    ), 'given to a shell cannot be read'))
  it('HUSKY and SKIP_ as an array, in printf -v, and by each command that sets a name', () =>
    expectAll('refused', bash(
      'HUSKY[0]=0 ls', 'SKIP_X[0]=1 ls', 'printf -vSKIP_X 1', 'printf -v SKIP_X 1', 'declare SKIP_X', 'typeset SKIP_X', 'local SKIP_X',
      'readonly SKIP_X', 'mapfile SKIP_X', 'readarray SKIP_X', 'getopts ab SKIP_X', 'let SKIP_X++', 'export SKIP_X', 'read SKIP_X',
    )))
  it('a $NAME in quoted text is not set', () =>
    expectAll('none', bash(
      "awk '$SKIP_X=1' f",
    )))
  it('commit: a value is not a flag, whatever it holds', () =>
    expectAll('none', bash(
      'git commit -Fmain', 'git commit -F -n', 'git commit -Cmain', 'git commit -C -n', 'git commit -cmain', 'git commit -c -n',
      'git commit -tmain', 'git commit -t -n', 'git commit -mmain', 'git commit -m -n', 'git commit --message -n', 'git commit --file -n',
      'git commit --author -n', 'git commit --date -n', 'git commit --template -n', 'git commit --reuse-message -n',
      'git commit --reedit-message -n', 'git commit --fixup -n', 'git commit --squash -n', 'git commit --cleanup -n', 'git commit --trailer -n',
      'git commit --pathspec-from-file -n',
    )))
  it('commit: output or braces could hold -n', () =>
    expectAll('refused', bash(
      'git commit -m x $(cat f)', 'git commit -m x `cat f`', 'git commit -m x {-n,-q}',
    ), 'git hooks stay on'))
  it('a shortened --no-verify of every git verb that may take it', () =>
    expectAll('refused', bash(
      'git merge --no-ver x; echo commit', 'git rebase --no-ver x; echo commit', 'git cherry-pick --no-ver x; echo commit',
      'git pull --no-ver x; echo commit', 'git am --no-ver x; echo commit', 'git push --no-ver x; echo commit',
      'git commit --no-ver x; echo commit',
    ), 'git hooks stay on'))
  it('a shortened --no-verify with no other trigger word still starts the reader', () =>
    expectAll('refused', bash(
      'git rebase --no-veri main', 'git rebase --no-verif main', 'git merge --no-verif x', 'git rebase --no-v main',
      'git cherry-pick --no-ve x', 'git pull --no-veri',
    ), 'git hooks stay on'))
  it('am: what -S, -C and -p take', () =>
    expectAll('refused', bash(
      'git am -S -n x',
    ), 'git hooks stay on'))
  it('am: -C and -p take the next word', () =>
    expectAll('none', bash(
      'git am -C -n x', 'git am -p -n x',
    )))
  it('bad keys: every one, however the setting is given', () =>
    expectAll('refused', bash(
      'git --config-env alias.x=Y status', 'git --config-env=alias.x=Y status', "git -c '' status", 'git -c =x status', 'git -c $(cat f) status',
      'git -c "$K" status', 'git -c push.default=x fetch', 'git -c remote.origin.url=x fetch', 'git -c remote.origin.mirror=x fetch',
      'git -c remote.pushDefault=x fetch', 'git -c branch.x.remote=x fetch', 'git -c branch.x.pushRemote=x fetch', 'git -c branch.x.merge=x fetch',
    ), 'git hooks stay on'))
  it('git config: what changes settings', () =>
    expectAll('refused', bash(
      'git config edit', 'git config --rename-section x y', 'git config --unset alias.x', 'git config --add alias.x y',
      'git config --replace-all alias.x y', 'git config --local', 'git config set alias.x y', 'git config -f a --type bool alias.x y',
    ), 'git hooks stay on'))
  it('git config: reads, and the value of -f', () =>
    expectAll('none', bash(
      'git config --list', 'git config --get alias.x', 'git config get alias.x', 'git config alias.x', 'git config -f alias user.name x',
    )))
  it('git clone: every spelling of --config', () =>
    expectAll('refused', bash(
      'git clone --config alias.x=y u', 'git clone --conf alias.x=y u; echo commit', 'git clone -calias.x=y u', 'git clone --config=alias.x=y u',
    ), 'git hooks stay on'))
  it('a push after every git option that takes a value', () =>
    expectAll('refused', bash(
      'git -C x push origin main', 'git -c user.name=x push origin main', 'git --config-env user.name=X push origin main',
      'git --work-tree x push origin main', 'git --namespace x push origin main', 'git --super-prefix x push origin main',
      'git --attr-source x push origin main', 'git --shallow-file x push origin main',
    ), 'to main or master'))
  it('git: an option that is not literal, and a verb in capitals', () =>
    expectAll('refused', bash(
      'git --exec-path=$X status; echo commit', 'git PUSH origin main', 'git http-push https://x feature',
    )))
  it('push: force in every spelling is refused as force', () =>
    expectAll('refused', bash(
      'git push --force origin x', 'git push --force-with-lease origin x', 'git push -f origin x', 'git push -uf origin x', 'git push origin +x',
    ), 'force pushes are not allowed'))
  it('push: options that are not allowed', () =>
    expectAll('refused', bash(
      'git push --all origin feature', 'git push --mirror origin feature', 'git push --branches origin feature', 'git push --prune origin feature',
      'git push --repo origin feature', 'git push --push-option=x origin feature', 'git push -o x origin feature',
      'git subtree $X origin feature; echo push',
    ), 'a push must name'))
  it('push: after -- nothing is an option', () =>
    expectAll('none', bash(
      'git push -- -x feature',
    )))
  it('push: main in another letter case', () =>
    expectAll('refused', bash(
      'git push origin MAIN', 'git push origin Master', 'git push origin x:refs/heads/Main',
    ), 'to main or master'))
  it('push: more than one :, and head in lower case', () =>
    expectAll('refused', bash(
      'git push origin a:b:c', 'git push origin head', 'git push origin x:head',
    ), 'a push must name'))
  it('kill and pkill: only PIDs, in the exact forms', () =>
    expectAll('refused', bash(
      'pkill -9 -TERM -P 12', 'kill 1$(lsof -ti :80)', 'kill ${x:-$(lsof -ti :80)$(pgrep node)}', 'kill >(lsof -ti :80)', 'find . -exec kill {} +',
      'ls | parallel kill {}', 'systemctl kill web', 'kill $(lsof -i :80)', 'kill $(lsof -ti node)', 'kill $(lsof -ti :80 x)',
      'kill $(pgrep -ti :80)', 'kill $(lsof -ti $X)', 'kill $(lsof -ti :80 2>/dev/null)', 'kill $(lsof -ti udp:80)', 'kill $(ls; lsof -ti :80)',
      'lsof -ti :80; xargs kill',
    ), 'stop processes by PID or port'))
  it('inline programs: glued text, text after a flag with another value, and the allowed call only in node', () =>
    expectAll('refused', bash(
      "python3 -c'os.kill(1, 9)'", "python3 -W ignore -c 'os.kill(1, 9)'", "perl -e'1; # kill 1'", "perl -I lib -e '1; # kill 1'",
      "ruby -e'Process.kill(9, 1)'", "ruby -r json -e 'Process.kill(9, 1)'", "deno eval -p 'Deno.kill(1)'", `python3 -c '${NODE_CALL}'`,
    ), 'an inline program must not'))
  it('inline programs: git counts only as a whole word', () => expectAll('none', bash("node -e 'github.push(1)'")))
  it('printf -v, and a message made by anything but one cat with one heredoc, is not text that is not run', () =>
    expectAll('refused', bash(
      "printf -v x 'git push origin main'", ...['cat -', 'tee', 'cat >x'].map((c) => `git commit -m "$(${c} <<'EOF'\ngit push origin main\nEOF\n)"`),
      `git commit -m "$(cat <<'EOF' >x\ngit push origin main\nEOF\n)"`,
    )))
  it('step 2: ${\u2026} is read to its own }, past the } of one inside it', () =>
    expectAll('refused', bash(`echo commit "\${a:-\${b}'x'}"`), 'cannot read with certainty'))
  it('a pipe to a read-only program only shows text', () =>
    expectAll('none', bash(...['cut -d" " -f1', 'nl', 'tail -n 1', 'tr a b'].map((c) => `echo "git push" | ${c}`))))
  it('a pipe to any other program, to rg --pre, or from a function, can run text', () =>
    expectAll('refused', bash(
      ...['sed -n 1p', 'awk 1', 'tee x', 'xargs', 'rg --pre ./x y'].map((c) => `echo "git push" | ${c}`), 'function f { echo "git push"; }\nf | sh',
    )))
  it('a shell and eval cannot be redefined', () =>
    expectAll('refused', bash('bash() { :; }; git commit -m x', 'eval() { :; }; git commit -m x'), 'must not be redefined'))
})

describe('gaps: each separate place', () => {
  const levels = (open, close, n) => `echo ${open.repeat(n)}x${close.repeat(n)}`
  const NESTED = [['${x:-', '}'], ['<(ls ', ')'], ['>(ls ', ')']]
  /** Places of step 2's list that UNREADABLE and UNFINISHED do not hold. Valid Bash. */
  const PLACES = {
    'case inside >(…)': 'cat >(case x in x) echo y;; esac)',
    "a ' inside ${…}": "echo ${x:-'y'}",
    'an odd end word after <<-': "cat <<-'E.F'\n\tx\n\tE.F",
    ...Object.fromEntries(NESTED.map(([open, close]) => [`more than 20 levels of ${open}`, levels(open, close, 21)])),
  }
  /** The same, unfinished, so not in DW-13. */
  const UNFINISHED_PLACES = {
    // R17: the second backtick closes the first pair, so the third one starts another.
    'a plain backtick inside backticks': 'echo `date`date`',
    'a \\ with nothing after it': 'echo \\', 'an unfinished >(': 'echo x > >(cat', 'an unfinished <<- heredoc': 'cat <<-EOF\n\tx',
    'a <<< with no text': 'cat <<<', 'a < with no target': 'cat <',
  }
  bash(...Object.values(PLACES).flatMap((c) => [c, `git commit -m x\n${c}`]))
  unfinished(...Object.values(UNFINISHED_PLACES).flatMap((c) => [c, `git commit -m x\n${c}`]))
  it.each(Object.entries({ ...PLACES, ...UNFINISHED_PLACES }))('step 2: %s: no decision without a trigger, refused beside one', async (_place, c) => {
    await expectAll('none', [c])
    await expectAll('refused', [`git commit -m x\n${c}`], 'cannot read with certainty')
  })
  it('step 2: 20 levels of each are read', () =>
    expectAll('none', bash(...NESTED.map(([open, close]) => `${levels(open, close, 20)} commit`))))
  it('R17: an ordinary closed pair of backticks beside a trigger is read', async () => {
    await expectAll('none', bash('echo `date`; git commit -m x', 'git commit -m x; echo `date` `ls`'))
    await expectAll('refused', bash('git commit -m x; echo `date` `git push`'), 'a push must name')
  })

  /** Each way to give git a setting, and each setting the first row of the rules table refuses. */
  const WAYS = {
    '-c': (k) => `git -c ${k}=x fetch`,
    '--config-env=': (k) => `git --config-env=${k}=X status`,
    '--config-env and a space': (k) => `git --config-env ${k}=X status`,
    'the environment': (k) => `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=${k} GIT_CONFIG_VALUE_0=x git status`,
    'git config': (k) => `git config ${k} x`,
    'git clone -c': (k) => `git clone -c ${k}=x u`,
    'git clone --config': (k) => `git clone --config=${k}=x u`,
  }
  const KEYS = [
    'include.path', 'includeIf.gitdir:x.path', 'alias.p', 'push.default', 'remote.pushDefault', 'remote.origin.push', 'remote.origin.pushurl', 'remote.origin.url',
    'remote.origin.mirror', 'url.x.pushInsteadOf', 'branch.x.remote', 'branch.x.pushRemote', 'branch.x.merge',
  ]
  it.each(Object.entries(WAYS))('hooks stay on: each git setting, in any letter case, through %s', async (_way, set) => {
    await expectAll('refused', bash(...['core.hooksPath', 'core.hookspath', 'CORE.HOOKSPATH'].map(set)), HOOKS_OFF_REASON)
    await expectAll('refused', bash(...KEYS.flatMap((k) => [set(k), set(k.toUpperCase())])), 'git hooks stay on')
  })
  it('hooks stay on: --no-verify in full for each verb, and each HUSKY setting in each place', () =>
    expectAll('refused', bash(
      ...['commit', 'merge', 'rebase', 'cherry-pick', 'pull', 'am', 'push'].map((verb) => `git ${verb} --no-verify x`),
      ...['HUSKY', 'husky', 'HUSKY_SKIP_HOOKS', 'Husky_Skip_Hooks'].flatMap((n) => [`${n}=1 ls`, `env ${n}=1 ls`, `export ${n}=1`]),
    ), 'git hooks stay on'))
  it('a hooks path that is split', () =>
    expectAll('refused', bash(...["hooks''Path", 'hooks\\Path', 'hooks\\\nPath'].map((key) => `git -c core.${key}=/x status`)), HOOKS_OFF_REASON))

  it.each(['main', 'master'])('no push to %s, in each ref spelling, deletes included', (branch) =>
    expectAll('refused', bash(
      ...[branch, `heads/${branch}`, `refs/heads/${branch}`, branch.toUpperCase()].flatMap((ref) => [
        `git push origin ${ref}`, `git push origin x:${ref}`, `git push origin HEAD:${ref}`, `git push origin :${ref}`,
        `git push -d origin ${ref}`, `git push --delete origin ${ref}`, `git push origin --delete ${ref}`,
      ]),
    ), 'to main or master'))
  it('a push to a variable or a wildcard after the :', () =>
    expectAll('refused', bash('git push origin x:"$B"', 'git push origin x:$B', "git push origin 'x:y*'", 'git push origin x:y*'), 'a push must name'))
  it('no force push on any branch, for a delete too', () =>
    expectAll('refused', bash(
      'git push --force origin main', 'git push origin +main', 'git push origin +x:y', 'git push --force --delete origin x', 'git push -df origin x',
      'git push --force-with-lease=x origin x', 'git push --force-if-includes origin x',
    ), 'force pushes are not allowed'))
  it('pkill -P takes numeric PIDs and a signal; each exact lsof form gives kill its PIDs', () =>
    expectAll('none', bash(
      'pkill -P 12', 'pkill -P 12,13', 'pkill -TERM -P 12', ...[':3000', 'tcp:3000'].flatMap((port) =>
        [`kill $(lsof -ti ${port})`, `kill \`lsof -ti ${port}\``, `lsof -ti ${port} | xargs kill`]),
    )))
  it('PIDs found by name with any tool, in $(…), backticks and xargs', () =>
    expectAll('refused', bash(...['pgrep x', 'pidof x', 'fuser 80/tcp', "ps aux | awk '/x/ {print $2}'", 'cat x.pid'].flatMap((find) =>
      [`kill $(${find})`, `kill \`${find}\``, `${find} | xargs kill`])), 'stop processes by PID or port'))

  /** Each guarded program, as typed, and the reason for it. */
  it.each([
    ['git', ' push', 'a push must name'], ['kill', ' $(pgrep x)', 'by PID or port'], ['pkill', ' x', 'by PID or port'], ['killall', ' x', 'by PID or port'],
  ])('%s: split, or after a wrapper, a path or an assignment, or as an argument', (program, args, reason) => {
    const [first, rest] = [program.slice(0, 2), program.slice(2)]
    return expectAll('refused', bash(...[
      `${first}''${rest}`, `${first}""${rest}`, `${first}\\${rest}`, `${first}\\\n${rest}`, `sudo ${program}`, `env ${program}`, `ls | xargs ${program}`,
      `/usr/bin/${program}`, `./${program}`, `X=1 ${program}`, `foo ${program}`,
    ].map((c) => c + args)), reason)
  })
  it('R21, gap type 9: a second -c, a fetch that changes a branch, an option that runs a program, and switch with force or create', () =>
    expectAll('refused', bash(...[
      '-c core.hooksPath=/x fetch origin main', '-c a.b=c rev-parse HEAD', 'fetch origin main:main', 'fetch origin +main:main', 'fetch origin "$BASE:x"',
      'fetch --upload-pack=x origin main', 'show --ext-diff HEAD:.saen/process.json', 'diff --ext-diff "$BASE_REF" HEAD -- .saen/process.json',
      'switch -f x', 'switch --discard-changes x', 'switch -c x', 'switch -C x', 'switch --force-create x', 'switch --orphan x',
    ].map((f) => HOOKS_OFF + f)), HOOKS_OFF_REASON))
  it('R21, gap type 11: very long and deeply nested', async () => {
    await expectAll('refused', mark(SIZED, 'git push '.repeat(14_564), `ls ${'a'.repeat(128 * 1024)}`), 'the hook input is not one this guard can check')
    await expectAll('refused', mark(SIZED, `echo commit ${'$('.repeat(3000)}ls${')'.repeat(3000)}`), 'cannot read with certainty')
    await expectAll('refused', bash(`echo commit ${'$('.repeat(100)}ls${')'.repeat(100)}`), 'cannot read with certainty')
  })
  it('R21, gap type 11: never-ending', async () => {
    const started = Date.now()
    expect(verdict(await guard(null))).toBe('refused')
    expect(Date.now() - started).toBeLessThan(8_000)
  }, 15_000)
  it.each(['&&', '||', '|', '|&', ';', '&', '\n'])('step 3 cuts at %j', (cut) =>
    // With the cut missing, git push would be only arguments: of ls, which is refused too, and of echo, which isn't.
    expectAll('refused', bash(`ls ${cut} git push`, `echo x ${cut} git push`), 'a push must name'))
  it('step 3 cuts at each bracket and ;;, and after if', () =>
    expectAll('refused', bash(
      '(git push)', '(ls); git push', '(ls) && git push', '{ git push; }', '{ ls; } && git push', 'f() { ls; }\ngit push', 'if git push; then ls; fi',
      'case x in x) ls;; y) git push;; esac', 'case x in x) ls;; esac; git push',
      // With one cut missing, git push would be only arguments of echo. Bash rejects the last one, and we found no valid command that needs that cut.
      'echo x { git push', 'echo x } git push', 'case x in x) ls;; echo) git push;; esac', 'if case x in x) echo x;; esac then git push; fi',
    ).concat(unfinished('echo x (git push)')), 'a push must name'))
  // With the cut missing, the word before export would be the program, and export SKIP_X only its arguments, which is allowed.
  const X = 'export SKIP_X'
  const GATES = 'quality gates stay on'
  it.each([
    ['if', `if ${X}; then ls; fi`, GATES], ['then', `if ls; then ${X}; fi`, GATES], ['elif', `if ls; then ls; elif ${X}; then ls; fi`, GATES],
    ['else', `if ls; then ls; else ${X}; fi`, GATES], ['fi', `if if ls; then ls; fi then ${X}; fi`, GATES], ['for', 'for SKIP_X in a; do ls; done', GATES],
    ['while', `while ${X}; do ls; done`, GATES], ['until', `until ${X}; do ls; done`, GATES], ['do', `while ls; do ${X}; done`, GATES],
    ['done', `if while ls; do ls; done then ${X}; fi`, GATES], ['case', 'case export in SKIP_X) ls;; esac', GATES], ['in', `for x\nin ${X}; do ls; done`, GATES],
    ['esac', `if case x in x) ls;; esac then ${X}; fi`, GATES], ['function', 'function sudo\n{ ls; }; echo commit', 'must not be redefined'],
    ['select', 'select SKIP_X in a; do ls; done', GATES], ['time', `time if ${X}; then ls; fi`, GATES], ['!', `! ${X}`, GATES],
  ])('step 3 cuts after "%s" at the start of a command', (_word, command, reason) => expectAll('refused', bash(command), reason))
  it('the literal text of each shell', () =>
    expectAll('refused', bash(...['sh -c', 'bash -c', 'zsh -c', 'eval'].flatMap((s) => [`${s} "git push"`, `${s} 'git push'`]), 'eval "X=1 git" "push"'), 'a push must name'))
  it('the literal text of each shell is read as commands, not as a quoted word, where a hook word is always refused', () =>
    expectAll('none', bash(...['sh -c', 'bash -c', 'zsh -c', 'eval'].map((s) => `${s} 'echo "--no-verify"'`))))
  it.each(['git', 'kill', 'pkill', 'killall'])('a function or alias named %s is refused', async (name) => {
    await expectAll('refused', bash(`${name}() { ls; }; echo commit`, `function ${name} { ls; }; echo commit`, `alias ${name}=ls; echo commit`))
    // A { on the same line as "function git" is refused anyway, because the name is a guarded program (R2).
    await expectAll('refused', bash(`${name}() { ls; }; echo commit`, `function ${name}\n{ ls; }; echo commit`, `alias ${name}=ls; echo commit`), 'must not be redefined')
  })
  it('step 1 drops a double quote in a trigger too', () => expectAll('refused', bash(`echo $'a' pu""sh`)))
  it('step 2: backticks in "…", and a heredoc end word quoted with " or \\', async () => {
    await expectAll('refused', bash('echo "x `git push`"', ...['"EOF"', '\\EOF'].map((end) => `cat <<${end}\nx\nEOF\ngit push`)), 'a push must name')
    await expectAll('none', bash(...['"EOF"', '\\EOF'].map((end) => `cat <<${end}\n$(git push) \`git push\`\nEOF`)))
  })
  it('a git verb that is output is refused', () =>
    expectAll('refused', bash('git $(echo push) origin x', 'git "$(echo push)" origin x', 'git `echo push` origin x'), 'the git verb must be a literal word'))
  it('inline programs: each word counts only as a whole word', () =>
    expectAll('none', bash(
      ...['kills', 'pkills', 'xpkill', 'killalls', 'xkillall'].map((w) => `node -e 'f("${w}")'`),
      ...['pushes', 'xpush', 'send-packs', 'xsend-pack', 'commits', 'xcommit'].map((w) => `node -e 'f("git", "${w}")'`),
    )))
  it('killall by name, with and without a signal', () => expectAll('refused', bash('killall node', 'killall -9 node'), 'stop processes by PID or port'))
  it('a heredoc end word may hold letters, digits, _ and -, and nothing else', async () => {
    await expectAll('none', bash("cat <<'end_of-x2'\ngit push\nend_of-x2", "cat <<A_B-1\ncommit\nA_B-1", "cat <<-'a-b'\n\tcommit\n\ta-b"))
    await expectAll('refused', bash(...['E.F', 'E+F', 'E/F', 'E:F'].map((w) => `cat <<${w}\nx\n${w}\necho commit`)), 'cannot read with certainty')
  })
  it('the allowed call never excuses another guarded action beside it', () =>
    expectAll('refused', bash(
      ...['f("--no-verify")', 'f("core.hooksPath")', 'f("HUSKY")', 'f("SKIP_X")', 'f("GIT_CONFIG")', 'f("kill")', 'f("killall")', 'f("git", "push")',
        'f("git", "send-pack")', 'f("git", "commit")'].flatMap((bad) => [`node -e '${NODE_CALL}; ${bad}'`, `node -e '${bad}; ${NODE_CALL}'`]),
    ), 'an inline program must not'))
})

// ── DW-3 to DW-5: the hooks-off forms ───────────────────────────────────────

/** The exact text as one word: in single quotes, as the skill's "set to the exact command" needs. */
const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`
const SET_OTHERS = 'PR=12\nBASE=main\nBASE_REF=origin/main\nAPP_ROOT=frontend\nFULL_CHECK=ran\nSTORY_ID=99.18\nPORT=4398\n'
/**
 * R20. Check commands a user may confirm: the real ones of four repos, as the coordinator read them in their settings
 * on 2026-11-30. None holds a $, a backtick or a quote, so each can stand in either kind of quote.
 */
const REAL = {
  "real: this repo's": 'pnpm build && pnpm type-check && pnpm test && pnpm check:template-parity && node .saen/process-kit-check.mjs',
  'real: one script': 'pnpm --dir frontend verify',
  'real: a folder, then three checks': 'cd frontend && npm run type-check && npm run lint && node scripts/verify-test-run.mjs',
  'real: a folder, then seven checks': 'cd frontend && npm run test:org-flow && npm run type-check && npm run lint && npm run build && npm run test:integration && npm run test:unit && npm run test:rbac',
}
/** Made up, not from any repo: other kinds of command. */
const MADE_UP = {
  'made up: a script with the placeholders': 'bash scripts/verify-pr.sh --story {story} --port {port}',
  'made up: a variable in front': 'E2E_PORT={port} pnpm e2e && pnpm --filter "./apps/*" build',
  'made up: a hook script by name': 'npm run pre-push && sh .husky/pre-push',
  'made up: both kinds of quote': `sh -c 'pnpm test -- --grep "a b"'`,
}
const CONFIRMED = { ...REAL, ...MADE_UP }
const withVariables = (confirmed, quote = quoted) => `${SET_OTHERS}CONFIRMED_VERIFY_PR=${quote(confirmed)}\n`
const SET = withVariables(REAL["real: this repo's"])
/** Every other variable the blocks read, and why it isn't set above them. */
const BY_THE_BLOCK = 'the block sets it before it reads it'
const NOT_SET = {
  K: 'a loop variable', PATH: "the shell's own", ...Object.fromEntries(['OK', 'ROOT', 'KIT_TMP', 'B', 'H', 'HEAD_SETTINGS', 'VERIFY_PR', 'FROM', 'rc', 'WANT', 'GOT', 'NOW', 'RAW', 'SCRIPT', 'SQL_SCRIPT'].map((n) => [n, BY_THE_BLOCK])),
}
/** Set for another block: no hooks-off block reads it, which the test checks. */
const TOLD_ELSEWHERE = { APP: 'the block that type-checks block.ts sets it itself, and that block has no hooks-off git' }
/** Each variable a block reads, with where it is first read and first set (-1: never). Comments don't count. */
const readsOf = (body) => {
  const code = body.replace(/^\s*#.*$/gm, '')
  return [...new Set([...code.matchAll(/\$\{?([A-Za-z_]\w*)/g)].map((m) => m[1]))].map((name) => ({
    name,
    read: code.search(new RegExp(`\\$\\{?${name}\\b`)),
    set: code.search(new RegExp(`(?<![\\w$])${name}=`)),
  }))
}
/** Each variable the instructions say to set or pass. */
const toldToSet = (text) => {
  const flat = text.replace(/\s+(# )?/g, ' ')
  const lists = [...flat.matchAll(/pass them as ([A-Z_]+) and ([A-Z_]+)/g)].flatMap((m) => [m[1], m[2]])
  const taken = [...flat.matchAll(/The blocks take ([^.;]*?), and check/g)].flatMap((m) => [...m[1].matchAll(/`([A-Z_]+)`/g)].map((n) => n[1]))
  return [...new Set([...lists, ...taken, ...[...flat.matchAll(/\bset `?([A-Z][A-Z_]+)\b|\b([A-Z][A-Z_]+)`? set to\b/g)].map((m) => m[1] ?? m[2])])].sort()
}
const inSet = (set) => [...set.matchAll(/^([A-Z_]+)=/gm)].map((m) => m[1])
const SWITCH_BACK = [`${HOOKS_OFF}switch feature/epic-99`, `${HOOKS_OFF}switch main`]

describe('skill blocks', () => {
  it('the counts come from the real SKILL.md files: 27 blocks, 8 with hooks off, 55 uses, 1 node call', () => {
    const uses = OFF_BLOCKS.flatMap((b) => b.body.split('\n').filter((l) => !/^\s*#/.test(l)).flatMap((l) => l.split(HOOKS_OFF).slice(1)))
    expect(BLOCKS.length).toBe(27)
    expect(OFF_BLOCKS.map((b) => b.name).sort()).toEqual([...Array(3).fill('sl-epic-review'), ...Array(5).fill('sl-pr-review')])
    expect(uses.length).toBe(55)
    expect(BLOCKS.reduce((n, b) => n + b.body.split(NODE_CALL).length - 1, 0)).toBe(1)
  })
  it('every hooks-off block gets no decision, as it is and with its variables set above it', async () => {
    await expectAll('none', OFF_BLOCKS.flatMap((b) => [b.body, SET_OTHERS + b.body, SET + b.body]))
  })
  it('every variable the 8 blocks read, or their instructions say to set, is set above them or has a reason why not', () => {
    const reads = OFF_BLOCKS.flatMap((b) => readsOf(b.body))
    const read = [...new Set(reads.map((r) => r.name))]
    expect(read.filter((n) => !inSet(SET).includes(n) && !(n in NOT_SET))).toEqual([])
    expect(Object.keys(NOT_SET).filter((n) => !read.includes(n) || inSet(SET).includes(n))).toEqual([])
    expect(reads.filter((r) => NOT_SET[r.name] === BY_THE_BLOCK && !(r.set >= 0 && r.set < r.read))).toEqual([])
    expect(inSet(SET).filter((n) => !read.includes(n))).toEqual([])
    const told = [...new Set(OFF_BLOCKS.map((b) => b.name))].map((name) => toldToSet(skillText(name)))
    expect(told).toEqual([['APP', 'BASE_REF', 'CONFIRMED_VERIFY_PR', 'PORT', 'PR', 'STORY_ID'], ['BASE_REF', 'CONFIRMED_VERIFY_PR', 'FULL_CHECK', 'PORT', 'PR', 'STORY_ID']])
    expect(told.flat().filter((n) => !inSet(SET).includes(n) && !(n in TOLD_ELSEWHERE))).toEqual([])
    expect(Object.keys(TOLD_ELSEWHERE).filter((n) => read.includes(n) || !told.flat().includes(n))).toEqual([])
  })
  it.each(Object.entries(CONFIRMED))('both full-check blocks get no decision with a confirmed command: %s', (_kind, confirmed) => {
    const full = OFF_BLOCKS.filter((b) => readsOf(b.body).some((r) => r.name === 'CONFIRMED_VERIFY_PR'))
    expect(full.map((b) => b.name).sort()).toEqual(['sl-epic-review', 'sl-pr-review'])
    return expectAll('none', full.map((b) => withVariables(confirmed) + b.body))
  })
  it.each(Object.entries(REAL))('the same in double quotes, which cannot change it: %s', (_kind, confirmed) => {
    expect(confirmed).not.toMatch(/[$`'"\\]/)
    const full = OFF_BLOCKS.filter((b) => readsOf(b.body).some((r) => r.name === 'CONFIRMED_VERIFY_PR'))
    expect(full.length).toBe(2)
    return expectAll('none', full.map((b) => withVariables(confirmed, (c) => `"${c}"`) + b.body))
  })
  it('both switch-back forms get no decision', () => expectAll('none', bash(...SWITCH_BACK)))
})

describe('mixed', () => {
  const FORBIDDEN = ['git commit --no-verify -m x', 'HUSKY=0 ls', 'git config core.hooksPath', 'SKIP_X=1 ls', 'git push origin main', 'git push', 'git push -f origin x', 'pkill node', 'killall node', 'kill $(pgrep x)', `${HOOKS_OFF}commit -m x`]
  const PLACES = {
    plain: (f) => f,
    '$(…)': (f) => `x="$(${f})"`,
    condition: (f) => `if ${f}; then ls; fi`,
    loop: (f) => `while true; do ${f}; done`,
    function: (f) => `f() { ${f}; }`,
    'case branch': (f) => `case x in x) ${f} ;; esac`,
    pipe: (f) => `ls | ${f}`,
    'sh -c': (f) => `sh -c '${f}'`,
    'shell heredoc': (f) => `bash <<'EOF'\n${f}\nEOF`,
    trap: (f) => `trap '${f}' EXIT`,
    ssh: (f) => `ssh h '${f}'`,
    'xargs sh -c': (f) => `ls | xargs sh -c '${f}'`,
    'find -exec': (f) => `find . -exec sh -c '${f}' \;`,
  }
  /** Every other item the rules table names, which FORBIDDEN has no command for. */
  const EACH_ITEM = [
    'git commit -n -m x', 'git commit -anm x', 'HUSKY_SKIP_HOOKS=1 ls', 'git -c include.path=/x status', 'git -c alias.p=status p', 'GIT_CONFIG_GLOBAL=/x git status',
    'git -c remote.origin.pushurl=x status', 'SKIP_2FA_1=1 ls', 'git push origin master', 'git push origin HEAD', 'git push origin "$B"', 'git push origin "x*"',
    'git push --all origin', 'git push --all origin x', 'git push --branches origin x', 'git push --mirror origin', 'git push --mirror origin x', 'git send-pack origin x', 'git subtree push --prefix=a origin x',
    'git push --force origin x', 'git push --force-with-lease origin x', 'git push origin +x', 'git push --delete origin main', 'ls | xargs kill',
  ]
  /**
   * trap and ssh text is a quoted word of another program, where any hooks path is refused before the item is read.
   * So the allowed form goes beside that text, not in it; the form in it is refused on its own ("an allowed form never excuses…").
   */
  const ARGUMENT_TEXT = new Set(['trap', 'ssh'])
  const withForm = (name, place, form, f, before = true) =>
    ARGUMENT_TEXT.has(name) ? (before ? `${form}; ${place(f)}` : `${place(f)}; ${form}`) : place(before ? `${form}; ${f}` : `${f}; ${form}`)
  it('every item of the rules table, beside an allowed form, in every place', () =>
    expectAll('refused', bash(...Object.entries(PLACES).flatMap(([name, place]) => EACH_ITEM.flatMap((f) => [withForm(name, place, `${HOOKS_OFF}rev-parse HEAD`, f), `${place(f)}\n${HOOKS_OFF}rev-parse HEAD`])))), 120_000)
  it('every item of the rules table, before and after each of the 8 blocks', () =>
    expectAll('refused', OFF_BLOCKS.flatMap((b) => EACH_ITEM.flatMap((f) => [`${f}\n${b.body}`, `${b.body}\n${f}`]))), 120_000)
  const added = Object.entries(PLACES).flatMap(([, place]) => FORBIDDEN.map(place))
  bash(...added)
  for (const [i, block] of OFF_BLOCKS.entries()) {
    it(`block ${i + 1} of 8 (${block.name}): refused with each forbidden command in each place, before and after`, async () => {
      await expectAll('refused', added.flatMap((a) => [`${a}\n${block.body}`, `${block.body}\n${a}`]))
    }, 240_000)
  }
  it('an allowed form never excuses a command beside it, in any place', async () => {
    const form = `${HOOKS_OFF}rev-parse HEAD`
    await expectAll('none', bash(...Object.values(PLACES).slice(0, 7).map((place) => place(form))))
    await expectAll('refused', bash(...Object.entries(PLACES).flatMap(([name, place]) => FORBIDDEN.flatMap((f) => [
      withForm(name, place, form, f), withForm(name, place, form, f, false), `${form}\n${place(f)}`, `${place(f)}\n${form}`,
    ]))))
    await expectAll('refused', bash(...[...ARGUMENT_TEXT].map((name) => PLACES[name](form))), HOOKS_OFF_REASON)
  }, 120_000)
  /** Where a command may be added between a block's lines: Bash accepts a `:` there, and not a `)`, as it would inside quotes or a heredoc. */
  const between = (body) => {
    const lines = body.split('\n')
    const insert = (at, text) => [...lines.slice(0, at), text, ...lines.slice(at)].join('\n')
    const valid = (at, text) => spawnSync('bash', ['-n'], { input: `${insert(at, text)}\n` }).status === 0
    const places = lines.map((_, at) => at).filter((at) => at > 0 && !lines[at - 1].endsWith('\\') && valid(at, ':') && !valid(at, ')'))
    return places.map((at) => (f) => insert(at, f))
  }
  it.each(OFF_BLOCKS.map((b, i) => [i + 1, b.name, b.body]))('block %i of 8 (%s): refused with each forbidden command between its lines', async (_n, _name, body) => {
    const places = between(body)
    expect(places.length).toBeGreaterThan(0)
    await expectAll('refused', places.flatMap((place) => FORBIDDEN.map(place)))
  }, 240_000)
  it('a forbidden command in a comment is still allowed', () =>
    expectAll('none', OFF_BLOCKS.flatMap((b) => FORBIDDEN.map((f) => `# ${f}\n${b.body}\n# ${f}`))), 120_000)
})

describe('exact forms', () => {
  it('a changed form is refused with the fixed reason', async () => {
    const forms = [
      'fetch origin "$BASE"', 'fetch origin "pull/$PR/head"', 'switch --detach "$GOT"', 'switch --detach "origin/$BASE"', 'rev-parse HEAD',
      'rev-parse --show-toplevel', 'rev-parse "$BASE_REF"', 'rev-parse --verify --quiet "$BASE_REF^{commit}"',
      "cat-file -e 'FETCH_HEAD:.saen/process.json'", 'show "HEAD:$APP_ROOT/package.json"', 'show HEAD:.saen/product.json',
      'ls-tree HEAD -- "$APP_ROOT"', 'diff --quiet "$BASE_REF" HEAD -- .saen/process.json',
      'diff --raw -z --no-abbrev --no-renames --no-ext-diff --no-textconv "$BASE_REF" HEAD --', `diff --name-only --no-renames "$BASE_REF" HEAD -- '*.sql'`,
    ]
    await expectAll('none', bash(...forms.map((f) => HOOKS_OFF + f)))
    await expectAll('refused', bash(...forms.flatMap((f) => [
      `${HOOKS_OFF}${f} extra`, `${HOOKS_OFF}--no-pager ${f}`, `git -c core.hooksPath=/x ${f}`, `git -c core.hookspath=/dev/null ${f}`,
      `git -c core.hooksPath=/dev/null -c a.b=c ${f}`, `git -C /x -c core.hooksPath=/dev/null ${f}`, `git "-c" core.hooksPath=/dev/null ${f}`,
      `X=1 ${HOOKS_OFF}${f}`, `HUSKY=0 ${HOOKS_OFF}${f}`, `sudo ${HOOKS_OFF}${f}`, `env ${HOOKS_OFF}${f}`, `command ${HOOKS_OFF}${f}`,
      `xargs ${HOOKS_OFF}${f}`, `/usr/bin/${HOOKS_OFF}${f}`, `${HOOKS_OFF}${f} > out`, `${HOOKS_OFF}${f} < in`, `>/dev/null ${HOOKS_OFF}${f}`,
      ...(f.includes('"$') ? [HOOKS_OFF + f.replace(/"(\S*\$\S*)"/, '$1')] : []),
      ...['commit', 'push', 'merge', 'rebase', 'config'].map((verb) => HOOKS_OFF + [verb, ...f.split(' ').slice(1)].join(' ')),
    ])), HOOKS_OFF_REASON)
  }, 240_000)
  it('other values, options and verbs are refused with the fixed reason', () =>
    expectAll('refused', bash(...[
      'commit -m x', 'push origin x', 'merge x', 'rebase x', 'config a.b', 'fetch', 'fetch origin', 'fetch origin x:y', 'fetch origin +x',
      'fetch other x', 'fetch --upload-pack=x origin y', 'fetch origin "$OTHER"', 'switch -', 'switch -c x', 'switch -f x', 'switch "$B"',
      'switch -C x y', 'switch --detach', 'switch --detach "$OTHER"', 'switch --discard-changes x', 'cat-file -p HEAD:.saen/process.json',
      'show HEAD:package.json', 'show -e HEAD:.saen/process.json', 'show --ext-diff HEAD:.saen/process.json', 'ls-tree HEAD -- package.json',
      'diff HEAD', 'diff --ext-diff "$BASE_REF" HEAD -- .saen/process.json', 'diff --name-only --no-renames "$BASE_REF" HEAD -- *.sql',
      'rev-parse --git-dir', 'rev-parse "${BASE_REF}"', 'rev-parse "$(ls)"', 'rev-parse --verify --quiet "HEAD@{1}^{commit}"', 'checkout x', 'status',
    ].map((f) => HOOKS_OFF + f)), HOOKS_OFF_REASON))
  it('a quoted verb, a second redirect, another pull path, or a variable in the wrong place is refused with the fixed reason', () =>
    expectAll('refused', bash(...[
      "'switch' x", 'cat-file -e HEAD:.saen/process.json 2>/dev/null 2>/dev/null', 'fetch origin pull/1/head:x/head',
      'fetch origin pull/x/head 2>/dev/null', 'fetch origin "$BASE_REF"', 'rev-parse "$OTHER"',
    ].map((f) => HOOKS_OFF + f)), HOOKS_OFF_REASON))
  it.each(['fetch origin', 'switch', 'switch --detach', 'rev-parse'])('%s: a typed ref holds letters, digits and . _ / -, with no leading -', async (verb) => {
    await expectAll('none', bash(...['Rel_1.2/x-y', 'a', '_a', '.a'].map((ref) => `${HOOKS_OFF}${verb} ${ref}`)))
    await expectAll('refused', bash(...['-x', '--x', 'x@y', 'x=y', '"x y"', 'x,y', 'x~1', 'x^'].map((ref) => `${HOOKS_OFF}${verb} ${ref}`)), HOOKS_OFF_REASON)
  })
  it('a pull ref: digits only where 2>/dev/null is allowed, one digit or more', async () => {
    // With no redirect, any pull path is the typed-ref form `fetch origin <ref>`.
    await expectAll('none', bash(`${HOOKS_OFF}fetch origin pull/x/head`, ...['1', '1234'].map((n) => `${HOOKS_OFF}fetch origin pull/${n}/head 2>/dev/null`)))
    await expectAll('refused', bash(...['', 'x', '1x', 'x1'].map((n) => `${HOOKS_OFF}fetch origin pull/${n}/head 2>/dev/null`)), HOOKS_OFF_REASON)
  })
  it('--verify and --quiet only together, and no variable in braces or single quotes', () =>
    expectAll('refused', bash(...['--verify "$BASE_REF^{commit}"', '--quiet "$BASE_REF^{commit}"', '"${BASE_REF}"', "'$BASE_REF'"].map((w) => `${HOOKS_OFF}rev-parse ${w}`)), HOOKS_OFF_REASON))
  it('switch --detach takes a typed ref', () => expectAll('none', bash(`${HOOKS_OFF}switch --detach feature/x`)))
  it('the fixed reason comes before any other: in any letter case, after a wrapper and for any path of git', () =>
    expectAll('refused', bash(
      'git --git-dir=x -c core.hookspath=/dev/null status', 'git -c alias.x=y -c core.hooksPath=/dev/null status',
      'sudo git -c alias.x=y -c core.hooksPath=/dev/null status', '/usr/bin/git -c alias.x=y -c core.hooksPath=/dev/null status',
    ), HOOKS_OFF_REASON))
})

/**
 * R16: every entry of HOOKS_OFF_FORMS, and what it may not become. This list is not made from the script; two tests
 * below compare it with the script's entries and with the real blocks.
 */
const NO_VARIABLE = { 'unquoted variable': 'no word or redirect of this form is a variable' }
const TO_NULL = ['2>/dev/null']
const [HEAD_FILE, BASE_FILE, BASE_READER] = ['head/.saen/process.json', 'base/.saen/process.json', 'base/.saen/read-process.mjs'].map((f) => `>"$KIT_TMP/${f}"`)
const BAD_REFS = ['"$OTHER"', '"$BASE"', '"$BASE_REF^"', 'x~1', 'x:y', '+x']
/** Other values for a <rev>:<path> word: each bad revision with its path, the right one with each bad path, and the revision alone. */
const badPaths = (rev, path, paths) => [
  ...['$OTHER', '$BASE', 'x~1', '+x'].map((r) => `"${r}:${path}"`), ...paths.map((p) => `"${rev}:${p}"`), ...(rev === '$BASE_REF' ? ['"$BASE_REF"'] : [rev]),
]
const DIFF_VALUES = { '"$BASE_REF"': BAD_REFS, HEAD: ['main', 'FETCH_HEAD', 'HEAD~1', '"$BASE_REF"'] }
const FORMS = [
  { form: 'fetch origin $BASE', use: 'fetch origin "$BASE"', redirects: [], values: { origin: ['other', '"$BASE"'], '"$BASE"': ['"$OTHER"', '"$BASE_REF"', '"$BASE:x"', '"+$BASE"', '"origin/$BASE"'] } },
  { form: 'fetch origin <ref>', use: 'fetch origin main', redirects: [], typed: 'fetch origin $BASE', values: { origin: ['other', '"$BASE"'], main: ['main:x', '+main', 'x~1', '"$OTHER"', '"x/$BASE"'] }, why: NO_VARIABLE },
  {
    form: 'fetch origin pull/<digits>/head', use: 'fetch origin pull/12/head', redirects: TO_NULL, typed: 'fetch origin pull/$PR/head', why: NO_VARIABLE,
    values: { origin: ['other', 'other 2>/dev/null'], 'pull/12/head': ['pull/12/head:x', '+pull/12/head', ...['pull/x/head', 'pull/12/merge', 'main', '"$BASE"'].map((v) => `${v} 2>/dev/null`)] },
  },
  { form: 'fetch origin pull/$PR/head', use: 'fetch origin "pull/$PR/head"', redirects: TO_NULL, values: { origin: ['other'], '"pull/$PR/head"': ['"pull/$OTHER/head"', '"pull/$PR/merge"', '"pull/$PR/head:x"', '"+pull/$PR/head"'] } },
  { form: 'switch --detach $GOT', use: 'switch --detach "$GOT"', redirects: [], values: { '"$GOT"': ['"$OTHER"', '"$BASE"', '"$GOT^"'] } },
  { form: 'switch --detach origin/$BASE', use: 'switch --detach "origin/$BASE"', redirects: [], values: { '"origin/$BASE"': ['"other/$BASE"', '"origin/$OTHER"', '"origin/$BASE^"'] } },
  { form: 'switch --detach <ref>', use: 'switch --detach feature/x', redirects: [], typed: 'switch --detach $GOT', values: { 'feature/x': ['x~1', '"$OTHER"', '+x', '-'] }, why: NO_VARIABLE },
  { form: 'switch <ref>', use: 'switch feature/x', redirects: [], typed: 'switch --detach $GOT', values: { 'feature/x': ['-', '"$GOT"', '"$BASE"', '"origin/$BASE"', 'x~1'] }, why: NO_VARIABLE },
  { form: 'rev-parse HEAD', use: 'rev-parse HEAD', redirects: [], also: 'rev-parse <R>', values: { HEAD: ['HEAD~1', "'HEAD^{commit}'", '"$OTHER"'] }, why: NO_VARIABLE },
  { form: 'rev-parse --show-toplevel', use: 'rev-parse --show-toplevel', redirects: [], values: {}, why: { ...NO_VARIABLE, value: 'its only word is an option, which "option" changes' } },
  { form: 'rev-parse <R>', use: 'rev-parse "$BASE_REF"', redirects: [], values: { '"$BASE_REF"': BAD_REFS } },
  {
    form: 'rev-parse --verify --quiet <R>^{commit}', use: 'rev-parse --verify --quiet "$BASE_REF^{commit}"', redirects: ['>/dev/null'],
    values: { '"$BASE_REF^{commit}"': ['"$OTHER^{commit}"', '"$BASE_REF^{tree}"', '"$BASE_REF"', "'x~1^{commit}'"] },
  },
  {
    form: 'rev-parse --verify --quiet FETCH_HEAD^{commit}', use: "rev-parse --verify --quiet 'FETCH_HEAD^{commit}'", redirects: [], also: 'rev-parse --verify --quiet <R>^{commit}',
    values: { "'FETCH_HEAD^{commit}'": ["'FETCH_HEAD^{tree}'", 'FETCH_HEAD', "'FETCH_HEAD~1^{commit}'", '"$OTHER^{commit}"'] }, why: NO_VARIABLE,
  },
  ...['process.json', 'read-process.mjs'].map((f) => ({
    form: `cat-file -e <R>:.saen/${f}`, use: `cat-file -e "$BASE_REF:.saen/${f}"`, redirects: TO_NULL,
    values: { [`"$BASE_REF:.saen/${f}"`]: badPaths('$BASE_REF', `.saen/${f}`, ['package.json', '.saen/product.json']) },
  })),
  {
    form: 'cat-file -e FETCH_HEAD:.saen/process.json', use: "cat-file -e 'FETCH_HEAD:.saen/process.json'", redirects: TO_NULL, also: 'cat-file -e <R>:.saen/process.json', why: NO_VARIABLE,
    values: { "'FETCH_HEAD:.saen/process.json'": badPaths('FETCH_HEAD', '.saen/process.json', ['package.json', '.saen/product.json']) },
  },
  {
    form: 'cat-file -e HEAD:.saen/process.json', use: 'cat-file -e HEAD:.saen/process.json', redirects: TO_NULL, also: 'cat-file -e <R>:.saen/process.json', why: NO_VARIABLE,
    values: { 'HEAD:.saen/process.json': badPaths('HEAD', '.saen/process.json', ['package.json', '.saen']) },
  },
  {
    form: 'cat-file -e HEAD:.saen/product.json', use: 'cat-file -e HEAD:.saen/product.json', redirects: TO_NULL, why: NO_VARIABLE,
    values: { 'HEAD:.saen/product.json': [...badPaths('HEAD', '.saen/product.json', ['package.json']), 'main:.saen/product.json', 'FETCH_HEAD:.saen/product.json', '"$BASE_REF:.saen/product.json"'] },
  },
  {
    form: 'show FETCH_HEAD:.saen/process.json', use: "show 'FETCH_HEAD:.saen/process.json'", redirects: [], also: 'show <R>:.saen/process.json', why: NO_VARIABLE,
    values: { "'FETCH_HEAD:.saen/process.json'": badPaths('FETCH_HEAD', '.saen/process.json', ['package.json', '.saen/product.json']) },
  },
  {
    form: 'show HEAD:.saen/process.json', use: 'show HEAD:.saen/process.json', redirects: [HEAD_FILE], also: 'show <R>:.saen/process.json',
    values: { 'HEAD:.saen/process.json': [
      ...badPaths('HEAD', '.saen/process.json', ['package.json', '.saen']),
      ...['main', 'FETCH_HEAD', '"$BASE_REF"'].map((rev) => `${rev}:.saen/process.json ${HEAD_FILE}`),
    ] },
  },
  {
    form: 'show HEAD:.saen/product.json', use: 'show HEAD:.saen/product.json', redirects: [], why: NO_VARIABLE,
    values: { 'HEAD:.saen/product.json': [...badPaths('HEAD', '.saen/product.json', ['package.json']), 'main:.saen/product.json', 'FETCH_HEAD:.saen/product.json', '"$BASE_REF:.saen/product.json"'] },
  },
  {
    form: 'show HEAD:$APP_ROOT/package.json', use: 'show "HEAD:$APP_ROOT/package.json"', redirects: TO_NULL,
    values: { '"HEAD:$APP_ROOT/package.json"': ['"HEAD:$OTHER/package.json"', '"HEAD:$APP_ROOT/x.json"', '"HEAD:package.json"', '"main:$APP_ROOT/package.json"', '"$BASE_REF:$APP_ROOT/package.json"'] },
  },
  ...[['read-process.mjs', BASE_READER], ['process.json', BASE_FILE]].map(([f, to]) => ({
    form: `show <R>:.saen/${f}`, use: `show "$BASE_REF:.saen/${f}"`, redirects: [to],
    values: { [`"$BASE_REF:.saen/${f}"`]: badPaths('$BASE_REF', `.saen/${f}`, ['package.json', '.saen/product.json']) },
  })),
  ...[['.saen/process.json', ['.saen', '.saen/product.json', 'package.json', '"$OTHER"']], ['"$APP_ROOT"', ['"$OTHER"', '"$APP_ROOT/x"', '.', 'frontend']]].map(([path, others]) => ({
    form: `ls-tree HEAD -- ${(path).replaceAll('"', '')}`, use: `ls-tree HEAD -- ${path}`, redirects: [],
    values: { HEAD: ['main', 'FETCH_HEAD', 'HEAD~1', '"$BASE_REF"'], [path]: others }, ...((path).includes('$') ? {} : { why: NO_VARIABLE }),
  })),
  { form: 'diff --quiet <R> HEAD -- .saen/process.json', use: 'diff --quiet "$BASE_REF" HEAD -- .saen/process.json', redirects: [], values: { ...DIFF_VALUES, '.saen/process.json': ['package.json', '.saen'] } },
  { form: 'diff --no-ext-diff --no-textconv <R> HEAD -- .saen/process.json', use: 'diff --no-ext-diff --no-textconv "$BASE_REF" HEAD -- .saen/process.json', redirects: [], values: { ...DIFF_VALUES, '.saen/process.json': ['package.json', '.saen'] } },
  { form: 'diff --raw -z --no-abbrev --no-renames --no-ext-diff --no-textconv <R> HEAD --', use: 'diff --raw -z --no-abbrev --no-renames --no-ext-diff --no-textconv "$BASE_REF" HEAD --', redirects: ['>"$RAW"'], values: DIFF_VALUES },
  { form: 'diff --name-only --no-renames <R> HEAD -- *.sql', use: `diff --name-only --no-renames "$BASE_REF" HEAD -- '*.sql'`, redirects: [], values: { ...DIFF_VALUES, "'*.sql'": ["'*.js'", '*.sql'] } },
]
/** Options of each verb that a form must not take: each one that forces, creates or runs something, and an ordinary one. */
const OPTIONS = {
  fetch: ['--force', '--upload-pack=x', '--all'], 'rev-parse': ['--git-dir', '--all'], 'cat-file': ['-p', '--textconv'], show: ['--ext-diff', '--textconv', '--stat'],
  switch: ['-f', '--force', '--discard-changes', '-c', '--create', '-C', '--force-create', '--orphan', '--guess'],
  'ls-tree': ['-r', '--name-only'], diff: ['--ext-diff', '--textconv', '--output=x', '--stat'],
}
const FORM_WRAPPERS = [
  'sudo', 'sudo -u bob', 'doas', 'env', 'env X=1', 'env -u X', 'xargs', 'xargs -0', 'exec', 'nohup', 'command', 'builtin', 'timeout 5', 'nice', 'ionice', 'stdbuf -o0', 'setsid',
  // Not `time` alone: it is one of step 3's reserved words, so a command starts after it.
  'command time', '/usr/bin/time', '/usr/bin/env', './env',
]
const ALL_REDIRECTS = [...new Set(FORMS.flatMap((f) => f.redirects))]
const OTHER_REDIRECTS = ['>out', '>>out', '>|out', '2>out', '&>out', '2>&1', '>&2', '<in', '<<<x', '>"$OTHER"', "<<'EOF'\nx\nEOF"]
const CHANGES = {
  value: ({ use, values }) => Object.entries(values).flatMap(([word, others]) => others.map((other) => HOOKS_OFF + use.split(' ').map((w) => (w === word ? other : w)).join(' '))),
  'config value': ({ use }) => ['=/x', '=', '=/dev/null/', ''].map((v) => `git -c core.hooksPath${v} ${use}`),
  'key spelling': ({ use }) => ['core.hookspath=/dev/null', 'CORE.HOOKSPATH=/dev/null', 'Core.hooksPath=/dev/null', "core.hooks''Path=/dev/null", '"core.hooksPath=/dev/null"'].map((k) => `git -c ${k} ${use}`),
  verb: ({ use }) => ['commit', 'push', 'merge', 'rebase', 'config', 'log'].map((verb) => HOOKS_OFF + [verb, ...use.split(' ').slice(1)].join(' ')),
  option: ({ use, values }) => {
    const [verb, ...rest] = use.split(' ')
    const swapped = rest.flatMap((word, i) => (word.startsWith('-') || word in values ? OPTIONS[verb].map((o) => [verb, ...rest.slice(0, i), o, ...rest.slice(i + 1)].join(' ')) : []))
    return [
      ...[...OPTIONS[verb].flatMap((o) => [`${verb} ${o} ${rest.join(' ')}`, `${use} ${o}`]), ...swapped].map((c) => HOOKS_OFF + c),
      ...['--no-pager', '-C /x', '-c a.b=c', '--git-dir=/x'].flatMap((o) => [HOOKS_OFF + `${o} ${use}`, `git ${o} ${HOOKS_OFF.slice(4)}${use}`]),
    ]
  },
  'extra word': ({ use }) => [`${use} extra`, use.replace(' ', ' extra ')].map((c) => HOOKS_OFF + c),
  'unquoted variable': ({ use, redirects }) => [
    ...(use.includes('$') ? [use.replace(/"([^"]*\$[^"]*)"/, '$1')] : []),
    ...redirects.filter((r) => r.includes('$')).map((r) => `${use} ${r.replaceAll('"', '')}`),
  ].map((c) => HOOKS_OFF + c),
  assignment: ({ use }) => ['X=1', 'X=', 'HUSKY=0', 'PATH=/tmp:$PATH', 'X=1 Y=2'].map((a) => `${a} ${HOOKS_OFF}${use}`),
  wrapper: ({ use }) => [...FORM_WRAPPERS.map((w) => `${w} ${HOOKS_OFF}${use}`), `/usr/bin/${HOOKS_OFF}${use}`, `./${HOOKS_OFF}${use}`],
  redirect: (f) => {
    const allowed = [...f.redirects, ...FORMS.filter((x) => x.form === f.also).flatMap((x) => x.redirects)]
    const [verb, ...rest] = f.use.split(' ')
    return [
      ...[...ALL_REDIRECTS.filter((r) => !allowed.includes(r)), ...OTHER_REDIRECTS].map((r) => `${HOOKS_OFF}${f.use} ${r}`),
      // The right one, but appended to, given twice, before the command or between its words.
      ...f.redirects.flatMap((r) => [`${HOOKS_OFF}${f.use} ${r.replace('>', '>>')}`, `${HOOKS_OFF}${f.use} ${r} ${r}`, `${r} ${HOOKS_OFF}${f.use}`, `${HOOKS_OFF}${verb} ${r} ${rest.join(' ')}`]),
    ]
  },
}
const KINDS = Object.keys(CHANGES)
/** The form as its block writes it and, for an <R> form, with a typed ref; each alone and with each redirect it may have. */
const unchanged = (f) => (f.form.includes('<R>') ? [f.use, f.use.replace('$BASE_REF', 'origin/main')] : [f.use])
  .flatMap((use) => ['', ...f.redirects].map((r) => `${HOOKS_OFF}${use} ${r}`.trim()))

describe('exact forms: every form, every kind of change', () => {
  it('the list holds each entry of HOOKS_OFF_FORMS, in its order: 30', () => {
    const entries = /^const HOOKS_OFF_FORMS = \[\n([^]*?)\n\]/m.exec(readFileSync(GUARD, 'utf8')) [1].split('\n').map((l) => /^ {2}\['([^']+)'/.exec(l)?.[1])
    expect(entries).toEqual(FORMS.map((f) => f.form))
    expect(FORMS.length).toBe(30)
  })
  it('the redirects are the ones the 55 uses in the blocks have, form by form', () => {
    const found = {}
    const uses = OFF_BLOCKS.flatMap((b) => b.body.split('\n').filter((l) => !/^\s*#/.test(l)).flatMap((l) => l.split(HOOKS_OFF).slice(1)))
    for (const text of uses) {
      const forms = FORMS.filter((f) => !f.typed && text.startsWith(f.use) && !/^["'\w./-]/.test(text.slice(f.use.length)))
      expect([text, forms.length]).toEqual([text, 1])
      const redirect = /^ ?(\d?[<>]+[&|]?) ?("[^"]*"|[^\s;&|()]+)/.exec(text.slice(forms[0].use.length))
      found[forms[0].form] = [...new Set([...(found[forms[0].form] ?? []), ...(redirect ? [redirect[1] + redirect[2]] : [])])]
    }
    expect(uses.length).toBe(55)
    expect(Object.keys(found).length).toBe(FORMS.filter((f) => !f.typed).length)
    expect(FORMS.map((f) => [f.form, f.redirects])).toEqual(FORMS.map((f) => [f.form, found[f.typed ?? f.form]]))
  })
  it('each kind of change has a case for each form, or a reason why not; each value has other values', () => {
    const same = new Set(FORMS.flatMap(unchanged))
    const wrong = []
    for (const f of FORMS) {
      for (const kind of KINDS) {
        const cases = CHANGES[kind](f)
        if (cases.length === 0 ? !f.why?.[kind] : f.why?.[kind]) wrong.push(`${f.form}: ${kind}: ${cases.length} cases, reason: ${f.why?.[kind]}`)
        if (cases.some((c) => same.has(c))) wrong.push(`${f.form}: ${kind}: a case is an allowed form`)
      }
      const words = f.use.split(' ').slice(1).filter((w) => !w.startsWith('-'))
      if (words.some((w) => !f.values[w]?.length) || Object.keys(f.values).some((w) => !words.includes(w))) wrong.push(`${f.form}: values`)
    }
    expect(wrong).toEqual([])
  })
  it.each(FORMS.map((f) => [f.form, f]))('%s: allowed as it is, with each of its redirects', (_form, f) => expectAll('none', bash(...unchanged(f))))
  it.each(KINDS.flatMap((kind) => FORMS.filter((f) => !f.why?.[kind]).map((f) => [kind, f.form, f])))(
    'another %s: %s: refused with the fixed reason', (kind, _form, f) => expectAll('refused', bash(...CHANGES[kind](f)), HOOKS_OFF_REASON), 20_000)
})

// ── DW-6 ────────────────────────────────────────────────────────────────────

describe('false positives', () => {
  it('all 27 skill blocks and everyday commands get no decision', async () => {
    await expectAll('none', [...BLOCKS.map((b) => b.body), ...EVERYDAY])
  })
  const P = 'git push origin main'
  const SHOWN = [`grep -h "${P}" x`, `rg "${P}" x`, `echo "${P}"`, `printf "${P}"`, `git commit -m "${P}"`, `gh pr create --title "${P}"`, `gh pr create --body "${P}"`, `gh issue create -t x -b "${P}"`]
  it.each(SHOWN)('allowed, and refused once its output could be run in any way: %s', async (text) => {
    await expectAll('none', bash(text))
    await expectAll('refused', bash(`${text} | sh`, `${text} | bash`, `sh <(${text})`, `${text} > >(sh)`, `x=$(${text})`, `x=\`${text.replaceAll('"', "'")}\``))
  })
  it.each(['cat', 'tee x'])('the same for a heredoc given to %s', async (program) => {
    const [first, rest] = [`${program} <<'EOF'`, `\n${P}\nEOF`]
    await expectAll('none', bash(first + rest))
    await expectAll('refused', bash(`${first} | sh${rest}`, `sh <(${first}${rest}\n)`, `${first} > >(sh)${rest}`, `x=$(${first}${rest}\n)`, `x=\`${first}${rest}\n\``))
  })
  it('$(…) and backticks inside each kind of text are still read', () =>
    expectAll('refused', bash(
      ...['grep', 'rg', 'echo', 'printf', 'git commit -m', 'gh pr create --title', 'gh pr create --body'].flatMap((p) => [`${p} "$(git push)"`, `${p} "\`git push\`"`]),
      ...['cat', 'tee x'].flatMap((p) => [`${p} <<EOF\n$(git push)\nEOF`, `${p} <<EOF\n\`git push\`\nEOF`]),
    ), 'a push must name'))
  it('text that is not run is allowed', () =>
    expectAll('none', TEXT_NOT_RUN))
  it('the same text is refused in a pipe to a program that is not read-only, such as an interpreter', () =>
    expectAll('refused', bash(...['python3', 'node', 'ssh h', 'xargs'].map((p) => `echo "${P}" | ${p}`))))
  it('the same text is refused once its output could be run', () =>
    expectAll('refused', bash(
      'echo "HUSKY=0 git push origin main" | sh', "printf '%s\\n' 'SKIP_X=1 ls' | bash", 'grep -h "git push" x | xargs -I{} sh -c "git push"',
      "cat <<'EOF' | bash\nHUSKY=0 ls\nEOF", "tee x <<'EOF' | sh\ngit commit --no-verify\nEOF", 'x="$(echo --no-verify)"', 'sh <(echo "git push origin main")',
      'git commit -m "$(echo --no-verify)"', "eval \"$(cat <<'EOF'\ngit push origin main\nEOF\n)\"", "rg --pre ./x 'HUSKY=0'", 'grep -rn "HUSKY=0" | bash',
      "git commit -m \"$(cat <<'EOF' | sh\ngit push origin main\nEOF\n)\"",
    )))
})

// ── DW-7 ────────────────────────────────────────────────────────────────────

describe('fails closed', () => {
  const good = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } }
  const j = (over) => JSON.stringify({ ...good, ...over })
  it.each([
    ['not JSON', 'x'], ['empty', ''], ['null', 'null'], ['a list', '[]'], ['not UTF-8', Buffer.from([0x7b, 0xff, 0x7d])],
    ['not UTF-8, inside a command that is otherwise fine', Buffer.from(payload('ls \u00e9'), 'latin1')], ['a byte order mark', `\ufeff${payload('ls')}`],
    ['no event', j({ hook_event_name: undefined })], ['another event', j({ hook_event_name: 'PostToolUse' })], ['event type', j({ hook_event_name: 1 })],
    ['no tool', j({ tool_name: undefined })], ['empty tool', j({ tool_name: '' })], ['tool type', j({ tool_name: 1 })],
    ['no input', j({ tool_input: undefined })], ['null input', j({ tool_input: null })], ['a list input', j({ tool_input: [] })], ['input type', j({ tool_input: 'ls' })],
    ['no command', j({ tool_input: {} })], ['command type', payload(1)], ['null command', payload(null)], ['blank command', payload(' \n\t')],
    ['a control character', payload('ls \u0007')], ['a carriage return', payload('ls\r')], ['DEL', payload('ls \u007f')],
    ['command over 128 KiB', payload('a'.repeat(128 * 1024 + 1))], ['command over 128 KiB in bytes', payload('é'.repeat(64 * 1024 + 1))],
    ['input over 1 MiB', payload('ls') + ' '.repeat(1024 * 1024)],
    ['a bad Monitor command', payload(1, 'Monitor')], ['another tool without input', j({ tool_name: 'Read', tool_input: undefined })],
    ['another tool with a list input', j({ tool_name: 'Read', tool_input: [] })], ['another tool with null input', j({ tool_name: 'Read', tool_input: null })],
  ])('refused: %s', async (_name, stdin) => {
    expect(verdict(await guard(stdin))).toBe('refused')
  })
  it('refused: every control character but tab and newline, which are allowed', async () => {
    const control = [...Array(32).keys(), 127].filter((c) => c !== 9 && c !== 10)
    await expectAll('refused', control.map((c) => `ls ${String.fromCharCode(c)}`), 'the hook input is not one this guard can check')
    await expectAll('none', bash('ls\t-l\nls'))
  })
  it('a Monitor command is checked in the same way as a Bash one: blank, a control character, too long', async () => {
    for (const command of [' \n\t', 'ls \u0007', 'a'.repeat(128 * 1024 + 1)]) expect([command.slice(0, 9), verdict(await guard(payload(command, 'Monitor')))]).toEqual([command.slice(0, 9), 'refused'])
  })
  it('refused: every control character from U+0080 to U+009F too; the characters beside them are allowed', async () => {
    await expectAll('refused', [...Array(32).keys()].map((n) => `ls ${String.fromCharCode(0x80 + n)}`), 'the hook input is not one this guard can check')
    await expectAll('none', bash('ls ~ \u00a0'))
  })
  const KINDS = [['null', null], ['true', true], ['a number', 1], ['text', 'x'], ['a list', ['x']], ['an object', {}]]
  it.each([
    ...KINDS.filter(([kind]) => kind !== 'an object').map(([kind, v]) => [`an input that is ${kind}`, JSON.stringify(v)]),
    ...['Bash', 'Monitor', 'Read'].flatMap((tool) => [
      ...[undefined, ...KINDS.map(([, v]) => v), ['PreToolUse']].map((v) => [`${tool}: an event that is ${JSON.stringify(v)}`, j({ tool_name: tool, hook_event_name: v })]),
      ...[undefined, ...KINDS.filter(([kind]) => kind !== 'an object').map(([, v]) => v)].map((v) => [`${tool}: an input that is ${JSON.stringify(v)}`, j({ tool_name: tool, tool_input: v })]),
    ]),
    ...[null, true, 1, '', ['Bash'], {}].map((v) => [`a tool that is ${JSON.stringify(v)}`, j({ tool_name: v })]),
    ...['Bash', 'Monitor'].flatMap((tool) => [null, true, 1, '', ['ls'], {}].map((v) => [`${tool}: a command that is ${JSON.stringify(v)}`, payload(v, tool)])),
  ])('refused, whatever the type: %s', async (_name, stdin) => {
    const r = await guard(stdin)
    expect([verdict(r), r.stderr]).toEqual(['refused', 'command-guard: the hook input is not one this guard can check, so the call is refused.\n'])
  })
  it('each limit, on both sides: an input of 1 MiB and one byte, and a Monitor command of 128 KiB', async () => {
    const over = payload('ls').padEnd(1024 * 1024 + 1)
    expect([Buffer.byteLength(over), verdict(await guard(over))]).toEqual([1024 * 1024 + 1, 'refused'])
    expect(verdict(await guard(payload('a'.repeat(128 * 1024), 'Monitor')))).toBe('none')
  })
  it('an input in parts that ends within 5 seconds is read; one that takes longer is refused', async () => {
    const started = Date.now()
    const timed = async (parts) => [verdict(await guard(payload('ls'), [], GUARD, {}, parts)), Date.now() - started]
    // The last parts are sent after 3.5 and 14 seconds. No gap between parts is longer than 0.7 seconds.
    const [[inTime, fast], [tooSlow, slow]] = await Promise.all([timed({ count: 5, every: 700 }), timed({ count: 20, every: 700 })])
    expect([inTime, tooSlow]).toEqual(['none', 'refused'])
    expect(fast).toBeGreaterThanOrEqual(3_000) // so a limit of 3 seconds or less would fail
    expect(slow).toBeLessThan(8_000)
  }, 20_000)
  it('a Monitor command that cannot be read is refused; another tool gets no decision, even one that can run a shell', async () => {
    expect(verdict(await guard(payload("git commit -m x; echo $'a'", 'Monitor')))).toBe('refused')
    for (const tool of ['PowerShell', 'mcp__x__run']) expect([tool, verdict(await guard(payload('git push origin main', tool)))]).toEqual([tool, 'none'])
  })
  it('refused: an input that never ends', async () => {
    const started = Date.now()
    expect(verdict(await guard(null))).toBe('refused')
    expect(Date.now() - started).toBeLessThan(8_000)
  }, 15_000)
  it('refused: an error forced inside the check', async () => {
    const fault = 'data:text/javascript,String.prototype.toLowerCase = () => { throw new Error("forced") }'
    expect(verdict(await guard(payload('ls'), ['--import', fault]))).toBe('refused')
  })
  /** Node options that run `code` before the guard, to force a fault in its process. */
  const fault = (code) => ['--import', `data:text/javascript,${encodeURIComponent(code)}`]
  /** Runs `then` when the guard, after the rest of it has loaded, starts to wait for the end of the input. */
  const whenReady = (then) =>
    fault(`const { on } = process.stdin; process.stdin.on = function (e, f) { if (e === 'end') ${then}; return on.call(this, e, f) }`)
  it('refused: an error outside the check', async () => {
    const r = await guard(null, whenReady("setImmediate(() => { throw new Error('forced') })"))
    expect([verdict(r), r.stderr]).toEqual(['refused', 'command-guard: the check failed, so the call is refused.\n'])
  })
  it('exit 2 when the refusal cannot be printed', async () => {
    const r = await guard(payload('git push'), fault("process.stderr.write = () => { throw new Error('forced') }"))
    expect([r.status, r.stdout, r.stderr]).toEqual([2, '', ''])
  })
  it('exit 2 when the process ends before a check finishes', async () => {
    const r = await guard(payload('ls'), whenReady('process.exit()'))
    expect([r.status, r.stdout, r.stderr]).toEqual([2, '', ''])
  })
  it('one line only, when more input comes while the refusal is printed', async () => {
    const slow = fault('const { write } = process.stderr; process.stderr.write = (text, done) => write.call(process.stderr, text, () => setTimeout(done, 300))')
    expect(verdict(await guard(payload('ls').padEnd(4 * 1024 * 1024), slow))).toBe('refused')
  })
  it('an input of exactly 1 MiB is read', async () => {
    const input = payload('ls').padEnd(1024 * 1024)
    expect(Buffer.byteLength(input)).toBe(1024 * 1024)
    expect(verdict(await guard(input))).toBe('none')
  })
  it('a command of exactly 128 KiB is read', () => expectAll('none', ['a'.repeat(128 * 1024)]))
  it('Monitor commands are checked; a Monitor without one, and other tools, get no decision', async () => {
    expect(verdict(await guard(payload('git push', 'Monitor')))).toBe('refused')
    expect(verdict(await guard(payload('ls', 'Monitor')))).toBe('none')
    expect(verdict(await guard(j({ tool_name: 'Monitor', tool_input: { ws: { url: 'x' } } })))).toBe('none')
    expect(verdict(await guard(payload('git push', 'Read')))).toBe('none')
    expect(verdict(await guard(payload(1, 'PowerShell')))).toBe('none')
  })
})

// ── DW-8 ────────────────────────────────────────────────────────────────────

const MAX = 128 * 1024
/** `unit` repeated to fill 128 KiB exactly or almost. */
const fill = (before, unit, after = '') =>
  before + unit.repeat(Math.floor((MAX - before.length - after.length) / unit.length)) + after
/** `inner` in double quotes inside double quotes…, each level also holding a = (so each is read more than once). */
const nestQuotes = (inner, levels) => {
  let text = inner
  for (let i = 0; i < levels; i++) text = `"a=${text.replace(/[\\"]/g, '\\$&')}"`
  return text
}
/** Each is built to make a different part of the script slow, and holds a trigger. */
const SLOW = {
  'unsafe pipes': fill('push;', 'a|', 'b'),
  'unsafe pipes beside a function': fill('push;', 'a|', 'f() { x; }'),
  'pipes after groups': fill('push;', '}|', 'b'),
  'pipes to rg with flags': fill('push;', 'rg -x|', 'b'),
  'shell names': fill('push ', 'sh '),
  'shell names with flags': fill('push ', 'sh -x '),
  'shells with text': fill('push;', "sh -c 'push';"),
  'interpreters whose flag takes the next one': fill('push ', 'node -r '),
  'python, the same': fill('push ', 'python -W '),
  'git words': fill('push ', 'git '),
  'git options that take the next one': fill('push ', 'git -C '),
  'git commit words': fill('', 'git commit '),
  'git-push words': fill('', 'git-push '),
  'git config words': fill('', 'git config '),
  'a setting key with many parts': fill('git -c remote.', '.push', 'x y'),
  'refs': fill('git push o ', 'x '),
  'one long flag': fill('git push o -', 'A', '!'),
  'PIDs': fill('kill ', '1 '),
  'kill words': fill('', 'kill 1 '),
  'kill words before one long $(…)': `${'kill '.repeat(8000)}$(${'\n'.repeat(80_000)}lsof -ti :1)`,
  'lsof to xargs': fill('', 'lsof -ti :1|xargs kill;'),
  'wrappers': fill('push;', 'timeout 1 '),
  'assignments': fill('push;', 'a=1 '),
  'names in a text': fill("push 'b ", 'a=', "'"),
  'open brackets': fill('push a', '['),
  'open parentheses, then comments': `push;${'( '.repeat(20_000)}${'#\n'.repeat(40_000)}`,
  'open parentheses, then heredocs': `push;${'( '.repeat(20_000)}${'a <<E\nE\n'.repeat(10_000)}`,
  'open patterns': fill('push;', 'x('),
  'heredocs': fill('push\n', 'cat <<E\nE\n'),
  'heredocs on one line': `push;cat ${'<<E '.repeat(15_000)}\n${'E\n'.repeat(15_000)}`,
  'backslashes in a heredoc': fill('push;cat <<E\n', '\\', '\nE'),
  'joined lines in a heredoc': fill('push;cat <<E\n', '\\\n', '\nE'),
  'backticks': fill('push ', '`a`'),
  '${…} words': fill('push ', '${a:-$(b)}'),
  'text inside many ${…}': `push ${'${a:-'.repeat(18)}${'push '.repeat(25_000)}${'}'.repeat(18)}`,
  'quoted words': fill('', "'a=push' "),
  'quoted text inside quoted text': `x ${nestQuotes('push '.repeat(12_000), 13)}`,
  'eval': fill('eval ', "'push' "),
  'hooks-off words': fill('git commit ', '-m hookspath '),
  'an unmatched form': fill('git -c core.hooksPath=/dev/null diff ', 'x '),
  'message flags': fill('push;gh pr ', '-t x '),
  'an inline program': fill("push;node -e '", 'git ', "'"),
  'lines with git': fill('', 'git\n'),
  'glued words': fill('', "'push'"),
  'redirects': fill('push ', '1>a '),
  'env -u NAME': fill('', 'env -u NAME ', 'ls; git commit -m x'),
  'the session id variable, with no env before it': fill('', 'x CLAUDE_CODE_SESSION_ID '),
  'env options that take the next one': fill('', 'env -u ', 'x ls; git commit -m x'),
  // V4 (R24): the verifier's inputs. Each sh word read the options after -c again; each [ read the name before it again.
  'shell names, then options after -c': `${'sh '.repeat(20_000)}-c ${'-x '.repeat(20_000)}push`,
  'shell names, then options after -c, 128 KiB': `${`${'sh '.repeat(21_500)}-c ${'-x '.repeat(21_500)}`.slice(0, MAX - 10)} push`,
  'a long name, then open brackets': `push ${'a'.repeat(60_000)}${'['.repeat(60_000)}`,
  'a long name, then open brackets, 128 KiB': `push ${'a'.repeat(65_000)}${'['.repeat(65_000)}`,
  // Epic 107 review C M2 (R17): a logs hint (projects, .jsonl) opened a path quadratic in the cd's before it.
  'a logs hint, then cd': fill('ls projects;', 'cd a;'),
  'a logs hint, then cd, then a gate point': fill('ls projects;', 'cd a;', 'git worktree add ../wt/12.1 -b story/12.1-a'),
  'a logs hint, then rm': fill('ls projects;', 'rm a;'),
  'a logs hint, then cp': fill('ls projects;', 'cp a b;'),
}

mark(SIZED, ...Object.values(SLOW))

describe('quick and quiet', () => {
  /** Milliseconds for one run, and its result. */
  const timed = async (command) => {
    const started = performance.now()
    const r = await guard(payload(command))
    return { ms: performance.now() - started, got: verdict(r), stderr: r.stderr }
  }
  it('the largest block takes under 1 second', async () => {
    const largest = [...BLOCKS].sort((a, b) => b.body.length - a.body.length)[0].body
    const { ms, got } = await timed(largest)
    expect(got).toBe('none')
    expect(ms).toBeLessThan(1000)
  })
  it.each(Object.entries(SLOW))('under 2 seconds: %s', async (_name, command) => {
    expect(Buffer.byteLength(command)).toBeLessThanOrEqual(MAX)
    expect(Buffer.byteLength(command)).toBeGreaterThan(MAX / 2)
    const { ms, got } = await timed(command)
    expect(got).not.toBe('broken')
    expect(ms).toBeLessThan(2000)
  }, 30_000)
  it('reaching the work limit is a refusal, never a pass', () => {
    const inner = `${'ls;'.repeat(30_000)}`
    // The only forbidden command is in the last text, after the limit: a guard that stopped reading would let it through.
    return expectAll('refused', [`x ${nestQuotes(`${inner} # push`, 13)}`], 'cannot read with certainty')
  }, 30_000)
  it('the same for env options that take the next one: only the limit refuses this command', async () => {
    const tail = 'x ls; git commit -m x'
    await expectAll('refused', [SLOW['env options that take the next one']], 'cannot read with certainty')
    await expectAll('none', [`env -u env -u ${tail}`, SLOW['env -u NAME']])
  }, 30_000)
  it.each([
    ['text read again', (n) => `x ${nestQuotes(`${'a'.repeat(40 * n)} # push`, 6)}`],
    ['commands', (n) => `x ${nestQuotes(`${'\n'.repeat(16 * n)} # push`, 5)}`],
    ['words after kill', (n) => 'kill -l '.repeat(n)],
    ['git options', (n) => `: commit; ${'git -C '.repeat(n)}x`],
    ['words after git', (n) => `: commit; ${'git remote '.repeat(n)}`],
  ])('the work limit counts %s: the short command passes, and only the limit refuses the long one', async (_name, command) => {
    await expectAll('none', bash(command(2)))
    await expectAll('refused', [command(2500)], 'cannot read with certainty')
  }, 30_000)
  it('a marker secret in a refused command or a bad payload is never printed', async () => {
    const secret = 'sk-MARKER-7f3a'  // gitleaks:allow — fake marker, the test proves it is never printed
    const inputs = [
      ...[`git push ${secret}`, `git commit -n -m ${secret}`, `SKIP_X=${secret} ls`, `pkill ${secret}`, `echo $'${secret}' push`, `node -e 'kill("${secret}")'`,
        `${HOOKS_OFF}status ${secret}`, `git push --force o ${secret}`, `git push o main ${secret}`, `eval "$(${secret})" push`, `git $${secret} push`].map((c) => payload(c)),
      `{"${secret}":`, JSON.stringify({ hook_event_name: secret }), payload(`${secret}\u0007`), payload(secret.repeat(20_000)),
    ]
    for (const input of inputs) {
      const r = await guard(input)
      expect(verdict(r)).toBe('refused')
      expect(r.stdout + r.stderr).not.toContain('MARKER')
    }
    const fault = `data:text/javascript,String.prototype.toLowerCase = () => { throw new Error("${secret}") }`
    const r = await guard(payload('ls'), ['--import', fault])
    expect(verdict(r)).toBe('refused')
    expect(r.stderr).not.toContain('MARKER')
  })
  it('the same for each other reason with text from the command or the input near it', async () => {
    const secret = 'sk-MARKER-7f3a'  // gitleaks:allow — fake marker, the test proves it is never printed
    for (const [command, reason] of [[`git() { ${secret}; }; echo commit`, 'must not be redefined'], [`git ${secret}"$X" push`, 'the git verb'], [`sh -c "$(${secret})" # commit`, 'cannot be read']]) {
      const r = await guard(payload(bash(command)[0]))
      expect([verdict(r), r.stderr.includes(reason), (r.stdout + r.stderr).includes('MARKER')]).toEqual(['refused', true, false])
    }
  })
  it('it works when copied elsewhere, and its folder, HOME and the temporary folder do not change', async () => {
    const root = tempDir('kit-guard-')
    const places = ['work', 'home', 'tmp'].map((name) => join(root, name))
    for (const p of places) {
      mkdirSync(p)
      writeFileSync(join(p, 'kept.txt'), 'kept')
    }
    const script = join(root, 'work', 'copied.mjs')
    copyFileSync(GUARD, script)
    const before = treeState(root)
    const [work, HOME, TMPDIR] = places
    for (const [command, want] of [['git push', 2], ['git commit -m x', 0], ['x', 0], ["cat <<'EOF' > a\ngit push\nEOF", 0]]) {
      const r = await guard(payload(command), [], script, { cwd: work, env: { PATH: process.env.PATH, HOME, TMPDIR } })
      expect([command, r.status, r.stdout]).toEqual([command, want, ''])
    }
    expect(treeState(root)).toEqual(before)
  })
  it('the script imports nothing but Node built-ins, and has no process, network or file-write API', () => {
    const source = readFileSync(GUARD, 'utf8')
    const imported = [...source.matchAll(/^\s*(?:import|export)\b[^'"\n]*['"]([^'"]+)['"]/gm)].map((m) => m[1])
    expect(imported.filter((name) => !/^node:(buffer|util|process)$/.test(name))).toEqual([])
    // 106.9: the one load of the kit's own require-lease.mjs, beside it in .saen/, for broker.commands. It is there
    // exactly once and taken out before the check below; any other dynamic load is still found.
    const HELPER_LOAD = ['import', "(new URL('require-lease.mjs', import.meta.url).href)"].join('')
    expect(source.split(HELPER_LOAD).length - 1).toBe(1)
    // 106.22: the one load of the kit's own release-report.mjs, beside it, for the epic PR gate; the same rule.
    const RELEASE_LOAD = ['import', "(new URL('release-report.mjs', import.meta.url).href)"].join('')
    expect(source.split(RELEASE_LOAD).length - 1).toBe(1)
    // 107.2: the one load of the kit's own approvals-guard.mjs, beside it, for the approvals gate; the same rule.
    const APPROVALS_LOAD = ['import', "(new URL('approvals-guard.mjs', import.meta.url).href)"].join('')
    expect(source.split(APPROVALS_LOAD).length - 1).toBe(1)
    // 1.8.3: the one read of the kit lock beside it, as JSON, when approvals-guard.mjs is missing; the same rule.
    const LOCK_LOAD = ['import', "(new URL('process-kit.lock.json', import.meta.url).href, { with: { type: 'json' } })"].join('')
    expect(source.split(LOCK_LOAD).length - 1).toBe(1)
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(HELPER_LOAD, '').replace(RELEASE_LOAD, '').replace(APPROVALS_LOAD, '').replace(LOCK_LOAD, '')
    // Names in code, not the same words in the rule tables ('fetch origin …', --require).
    expect(code.match(/(?<![-'\w])(require|getBuiltinModule|binding|dlopen|fetch|WebSocket|EventSource|XMLHttpRequest|child_process|worker_threads|writeFile\w*|appendFile\w*|createWriteStream|mkdir\w*|globalThis|Function)\b|\bimport\s*\(|\beval\s*\(|process\.kill|process\[|\bfs\b|node:(fs|net|http|https|dns|tls|dgram)/g)).toBeNull()
  })
})

// ── DW-9 ────────────────────────────────────────────────────────────────────

describe('optional layer', () => {
  afterEach(cleanup)
  const PATH = '.saen/command-guard.mjs'
  const SETTINGS = '.claude/settings.json'
  // Not how JSON.stringify would write it, so a rewrite shows.
  const SETTINGS_BYTES = Buffer.from('{\r\n\t"hooks": { "PreToolUse" : [] },  "x":1.0\r\n}  ')
  /** A copy of the real kit. Its kit.json already lists the layer; the copy sets it again, so the cases below do not depend on that. */
  const kitWithGuard = () => copyKit(KIT, (kit) => {
    kit.layers.guard = { files: [PATH] }
  })
  /** The quality floor's four commands (kit 1.5.0 checks them), in a git repo, where the floor reads the settings. */
  const FLOOR = { lint: 'run-lint', typecheck: 'run-typecheck', secrets: 'run-secret-scan', deps: 'run-dependency-scan' }
  const repoWith = (layers) => {
    const repo = makeRepo(layers, (c) => Object.assign(c.commands, FLOOR))
    const init = spawnSync('git', ['init', '-q'], { cwd: repo, encoding: 'utf8' })
    expect(init.status, init.stderr).toBe(0)
    put(repo, SETTINGS, SETTINGS_BYTES.toString())
    return repo
  }
  const settingsOf = (repo) => readFileSync(join(repo, SETTINGS))
  const synced = (repo, kit) => {
    const r = sync(repo, [], kit)
    expect(r.code, r.text).toBe(0)
    return r
  }
  const passesCheck = (repo, kit) => {
    const r = check(repo, kit)
    expect(r.code, r.text).toBe(0)
    if (!existsSync(join(repo, '.saen/process-kit-check.mjs'))) return
    const own = runMjs(repo)
    expect(own.code, own.lines.join('\n') + own.stderr).toBe(0)
  }
  // Every layer of the public kit apart from guard.
  const ALL = ['core', 'checkpoint', 'skills']
  const BASES = [['core'], ALL]

  it.each(BASES.map((l) => [l.join(', '), l]))('a repo with %s but not guard gets no guard file', (_name, layers) => {
    const kit = kitWithGuard()
    const repo = repoWith(layers)
    synced(repo, kit)
    expect(walk(repo)).toEqual([...kitContents(kit, layers).keys(), LOCK, PROCESS_JSON, SETTINGS].sort())
    expect(existsSync(join(repo, PATH))).toBe(false)
    // the core file prod-guard.mjs (118.12) is no guard-layer file: only its name is left out of the text looked at
    expect(readFileSync(join(repo, LOCK), 'utf8').replaceAll('".saen/prod-guard.mjs"', '')).not.toContain('guard')
    passesCheck(repo, kit)
  })
  it.each([[], ...BASES].map((l) => [l.join(', ') || 'nothing else', l]))('a repo with guard and %s gets only that file more, and passes the check', (_name, layers) => {
    const kit = kitWithGuard()
    const repo = repoWith([...layers, 'guard'])
    synced(repo, kit)
    expect(walk(repo)).toEqual([...kitContents(kit, layers).keys(), PATH, LOCK, PROCESS_JSON, SETTINGS].sort())
    expect(readFileSync(join(repo, PATH))).toEqual(readFileSync(GUARD))
    passesCheck(repo, kit)
  })
  it.each(BASES.map((l) => [l.join(', '), l]))('a repo with %s that adds guard later gets only that file', (_name, layers) => {
    const kit = kitWithGuard()
    const repo = repoWith(layers)
    synced(repo, kit)
    const before = snapshot(repo)
    rewriteConfig(repo, (c) => c.layers.push('guard'))
    expect(opLines(synced(repo, kit).lines)).toEqual([`add ${PATH}`, `lock ${LOCK} (kit ${kitJson(kit).kitVersion})`])
    const after = snapshot(repo)
    expect(Object.keys(after).filter((f) => after[f] !== before[f]).sort()).toEqual([PATH, LOCK, PROCESS_JSON].sort())
    expect(Object.keys(before).filter((f) => !(f in after))).toEqual([])
    passesCheck(repo, kit)
  })
  it('.claude/settings.json keeps its bytes, with and without the layer, through sync, dry run and check', () => {
    const kit = kitWithGuard()
    for (const layers of [...BASES, ['guard'], ...BASES.map((l) => [...l, 'guard'])]) {
      const repo = repoWith(layers)
      for (const extra of [['--dry-run'], [], []]) {
        expect(sync(repo, extra, kit).code).toBe(0)
        expect(settingsOf(repo), `${layers}`).toEqual(SETTINGS_BYTES)
      }
      passesCheck(repo, kit)
      expect(settingsOf(repo), `${layers}`).toEqual(SETTINGS_BYTES)
    }
  })
  it.each([
    ['on the first sync', false],
    ['in a repo that adds the layer later', true],
  ])('another file at that path, %s: the dry run shows replace and writes nothing', (_name, later) => {
    const kit = kitWithGuard()
    const repo = repoWith(later ? ['core'] : ['core', 'guard'])
    if (later) {
      synced(repo, kit)
      rewriteConfig(repo, (c) => c.layers.push('guard'))
    }
    put(repo, PATH, '// our own guard\n')
    const before = [treeState(repo), treeState(kit)]
    const r = sync(repo, ['--dry-run'], kit)
    expect(r.code, r.text).toBe(0)
    expect(r.lines).toContain(`replace ${PATH}`)
    expect(r.lines.at(-1)).toMatch(/^\d+ would change \(dry run, nothing written\)$/)
    expect([treeState(repo), treeState(kit)]).toEqual(before)
    // Without --dry-run the file really is replaced, so the same check would see a write.
    expect(synced(repo, kit).lines).toContain(`replace ${PATH}`)
    expect(treeState(repo)).not.toEqual(before[0])
    expect(readFileSync(join(repo, PATH))).toEqual(readFileSync(GUARD))
  })
})

// ── story 106.9: broker.commands ────────────────────────────────────────────

describe('broker commands (106.9)', () => {
  const CORE = join(KIT, 'core', '.saen')
  const TABLE = [{ pattern: 'playwright test', needs: 'stack' }, { pattern: 'vitest run e2e*' }, { pattern: 'docker compose up', quiet: ['docker'] }]
  const line = (flags) => `command-guard: run it through the broker: node .saen/broker.mjs run ${flags} -- <command>\n`
  const NEEDS_STACK = line('--needs stack')
  const gitIn = (cwd, ...args) => {
    const r = spawnSync('git', ['-c', 'user.email=kit@test', '-c', 'user.name=kit', ...args], { cwd, encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(0)
  }
  /** A repo with the kit's core files and the guard in .saen/, as a repo with both layers has them, and HEAD's settings. */
  function repoWith(settings) {
    const root = tempDir('kit-guard-broker-')
    const saen = join(root, '.saen')
    mkdirSync(saen)
    for (const name of readdirSync(CORE).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(CORE, name), join(saen, name))
    copyFileSync(GUARD, join(saen, 'command-guard.mjs'))
    if (settings !== undefined) writeFileSync(join(saen, 'process.json'), typeof settings === 'string' ? settings : JSON.stringify(settings))
    gitIn(root, 'init', '-q')
    gitIn(root, 'add', '-A')
    gitIn(root, 'commit', '-qm', 'base')
    const state = join(root, 'state')
    mkdirSync(state, { mode: 0o700 })
    return { root, state, script: join(saen, 'command-guard.mjs') }
  }
  let table
  const tableRepo = () => (table ??= repoWith({ broker: { commands: TABLE } }))
  /** The guard of that repo, started in its top folder with only these variables (and PATH). */
  const inRepo = (repo, command, env = {}) =>
    guard(payload(command), [], repo.script, { cwd: repo.root, env: { PATH: process.env.PATH, HOME: repo.root, SAEN_STATE_DIR: repo.state, ...env } })
  /** Each command's exit code and stderr in that repo. */
  async function results(repo, commands, env) {
    const got = []
    for (const c of commands) {
      const r = await inRepo(repo, c, env)
      got.push([c, r.status, r.stdout, r.stderr])
    }
    return got
  }
  const want = (commands, status, stderr) => commands.map((c) => [c, status, '', stderr])
  const uuid = () => createHash('sha256').update(`${process.pid} ${performance.now()} ${Math.random()}`).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5')
  /** A lease file naming this test process (live) or an ended one (dead). */
  async function writeLease(state, needs, live = true) {
    const broker = await import(join(CORE, 'broker.mjs'))
    const me = broker.SYSTEM.identity(process.pid)
    const ident = live ? { pid: process.pid, bootId: me.bootId, start: me.start } : { pid: spawnSync('sh', ['-c', 'exit 0']).pid, bootId: me.bootId, start: '1' }
    mkdirSync(join(state, 'leases'), { recursive: true, mode: 0o700 })
    const id = uuid()
    const names = needs ? { needs, quiet: [], changes: [] } : {}
    const { repo } = (await import(join(CORE, 'broker-log.mjs'))).repoOf(join(state, '..')) // the repo the lease was taken in (review A M8)
    const value = { id, ...ident, class: 'builder', what: 'e2e', cpu: { min: 1, max: 1, grant: 1 }, mem: { min: 1, max: 1, grant: 1 }, since: Date.now(), ...names, repo }
    writeFileSync(join(state, 'leases', `${id}.json`), JSON.stringify(value), { mode: 0o600 })
    return id
  }
  const MATCHED = bash('npx playwright test', 'FOO=1 npx playwright test', 'npx playwright test | tee out', 'playwright test --grep x',
    'pnpm exec playwright test', 'npm exec playwright test', 'npx -y playwright test', './node_modules/.bin/playwright test')
  const NOT_MATCHED = bash('npm run e2e', 'echo npx playwright test', "echo 'npx playwright test'", 'npx playwright show-report',
    'grep -rn "playwright test" docs', 'git commit -m "npx playwright test"', 'ls playwright test', 'npx vitest run unit')

  it('DW-1: no table, an empty table or settings in error: each case decides as the kit-path guard (1.7.0), no refusal of its own', async () => {
    const sample = [...EVERYDAY, ...TEXT_NOT_RUN, ...bash('git push origin main', 'git commit --no-verify -m x', 'pkill node', 'SKIP_X=1 ls'),
      ...MATCHED, ...NOT_MATCHED]
    const kitPath = []
    for (const c of sample) {
      const r = await guard(payload(c))
      kitPath.push([c, r.status, r.stdout, r.stderr])
    }
    expect(kitPath.filter(([c, s]) => MATCHED.includes(c) && s !== 0)).toEqual([])
    for (const settings of [undefined, {}, { broker: {} }, { broker: { commands: [] } }, { broker: { commands: 'playwright test' } }, '{ "broker": ', { broker: { commands: [{ pattern: 'playwright test', other: 1 }] } }]) {
      expect(await results(repoWith(settings), sample), JSON.stringify(settings)).toEqual(kitPath)
    }
  }, 120_000)
  it('DW-2: a matched command is refused with exactly the contract line: --needs from the entry, or --class builder', async () => {
    const repo = tableRepo()
    expect(await results(repo, MATCHED)).toEqual(want(MATCHED, 2, NEEDS_STACK))
    const builder = bash('vitest run e2e', 'npx vitest run e2e-smoke --reporter dot', 'X=1 Y=2 vitest run e2ex')
    expect(await results(repo, builder)).toEqual(want(builder, 2, line('--class builder')))
    expect(await results(repo, bash('docker compose up -d'))).toEqual(want(['docker compose up -d'], 2, line('--quiet docker')))
    expect(await results(repo, NOT_MATCHED)).toEqual(want(NOT_MATCHED, 0, ''))
  }, 60_000)
  it('DW-2: the command is never printed', async () => {
    const r = await inRepo(tableRepo(), bash('npx playwright test sk-MARKER-7f3a')[0])
    expect([r.status, r.stderr]).toEqual([2, NEEDS_STACK])
    expect(r.stdout + r.stderr).not.toContain('MARKER')
  })
  /** A `git` first on PATH that counts its calls, then runs the real one. */
  function countedGit(repo) {
    const bin = join(repo.root, 'bin')
    mkdirSync(bin)
    const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
    const log = join(repo.root, 'git-calls.txt')
    writeFileSync(join(bin, 'git'), `#!/bin/sh\necho call >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 })
    return { env: { PATH: `${bin}:${process.env.PATH}` }, calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0) }
  }
  const emptyTable = (root) => writeFileSync(join(root, '.saen', 'process.json'), JSON.stringify({ broker: { commands: [] } }))
  it("DW-2 (R50): HEAD's table is read once per commit and cached in <stateDir>/guard-cache/<commit>.only.json (0600); a cache hit spawns no git", async () => {
    const repo = repoWith({ broker: { commands: TABLE } })
    const { env, calls } = countedGit(repo)
    expect(await results(repo, ['ls -la'], env)).toEqual(want(['ls -la'], 0, ''))
    const miss = calls() // the cache miss of this commit: opt-in.mjs's reads of that commit
    expect(miss).toBeGreaterThan(0)
    const cache = readdirSync(join(repo.state, 'guard-cache'))
    expect(cache.length).toBe(1)
    expect(cache[0]).toMatch(/^[0-9a-f]{40}\.only\.json$/)
    expect(statSync(join(repo.state, 'guard-cache', cache[0])).mode & 0o777).toBe(0o600)
    expect(await results(repo, bash('git status', 'npm run e2e'), env)).toEqual(want(['git status', 'npm run e2e'], 0, ''))
    expect((await inRepo(repo, 'npx playwright test', env)).stderr).toBe(NEEDS_STACK)
    expect(calls()).toBe(miss) // every later call was a cache hit: no git at all
    // A new commit is read once more.
    gitIn(repo.root, 'commit', '-q', '--allow-empty', '-m', 'next')
    expect((await inRepo(repo, 'npx playwright test', env)).stderr).toBe(NEEDS_STACK)
    const again = calls()
    expect(again).toBeGreaterThan(miss) // one read for the new commit
    expect(await results(repo, ['ls'], env)).toEqual(want(['ls'], 0, ''))
    expect(calls()).toBe(again) // then a hit
    expect(readdirSync(join(repo.state, 'guard-cache')).length).toBe(2)
    // An uncommitted edit adds to HEAD's table and never takes from it (the union).
    writeFileSync(join(repo.root, '.saen', 'process.json'), JSON.stringify({ broker: { commands: [{ pattern: 'playwright test' }, { pattern: 'cypress run' }] } }))
    expect(await results(repo, bash('npx playwright test', 'cypress run'))).toEqual([['npx playwright test', 2, '', NEEDS_STACK], ['cypress run', 2, '', line('--class builder')]])
  }, 60_000)
  describe('kit 1.8.5 L1: a command of fullCheck.only is refused before it starts', () => {
    const ONLY = ['npm run e2e', 'run-shards.mjs', 'pnpm run full:*']
    const only = (pattern) => `command-guard: '${pattern}' runs only in a full check (fullCheck.only): ` +
      'node .saen/full-check.mjs start --epic <epic folder>\n'
    let repo
    const onlyRepo = () => {
      if (repo) return repo
      repo = repoWith({ broker: { commands: TABLE }, fullCheck: { only: ONLY } })
      writeFileSync(join(repo.root, 'package.json'), JSON.stringify({ scripts: { all: 'npm run e2e -- --x', shards: 'node scripts/run-shards.mjs' } }))
      return repo
    }
    it.each([
      ['npm run e2e', 0], ['npm run e2e -- --shard 1/2', 0], ['npm --prefix app run e2e', 0], ['npm run all', 0],
      ['env A=1 npm run e2e', 0], ['bash -c "npm run e2e"', 0], ['node .saen/broker.mjs run --needs stack -- npm run e2e', 0],
      ['node scripts/run-shards.mjs', 1], ['node --import x ./scripts/run-shards.mjs --all', 1], ['npm run shards', 1],
      ['./scripts/run-shards.mjs', 1], ['pnpm full:a', 2], ['pnpm run full:b', 2],
    ])('%s', async (command, at) => {
      expect(await results(onlyRepo(), [command])).toEqual(want([command], 2, only(ONLY[at])))
    })
    it('text, a syntax check, a reader and the full check itself pass; broker.commands stay as they are', async () => {
      const free = ['echo npm run e2e', 'git commit -m "fix npm run e2e"', 'node --check scripts/run-shards.mjs', 'npm run lint',
        'cat scripts/run-shards.mjs', 'npm run e2e:list', 'node .saen/full-check.mjs start --epic 1-a', 'node "$SCRIPT" a']
      expect(await results(onlyRepo(), free)).toEqual(want(free, 0, ''))
      expect(await results(onlyRepo(), ['npx playwright test'])).toEqual(want(['npx playwright test'], 2, NEEDS_STACK))
      const held = ['node .saen/broker.mjs run --needs stack -- npx playwright test']
      expect(await results(onlyRepo(), held)).toEqual(want(held, 0, ''))
    })
    it('a good override passes and is logged once; a bad one does not', async () => {
      const own = repoWith({ fullCheck: { only: ONLY } })
      // Epic 112 (DW-3): a reason out of range is named
      expect((await inRepo(own, 'SAEN_GUARD_OVERRIDE=x npm run e2e')).stderr).toBe('command-guard: SAEN_GUARD_OVERRIDE was set, but the reason must be 3 to 1000 characters with no control characters.\n')
      expect((await inRepo(own, 'SAEN_GUARD_OVERRIDE="trying one spec" npm run e2e')).status).toBe(0)
      const log = readFileSync(join(own.state, 'guard-overrides.jsonl'), 'utf8').trim().split('\n').map((row) => JSON.parse(row))
      expect(log).toMatchObject([{ pattern: 'npm run e2e', reason: 'trying one spec' }])
    })
    it('the table a 1.8.4 guard kept for this commit does not hide them, nor does an uncommitted edit', async () => {
      const own = repoWith({ fullCheck: { only: ONLY } })
      mkdirSync(join(own.state, 'guard-cache'), { mode: 0o700 })
      const head = readFileSync(join(own.root, '.git', readFileSync(join(own.root, '.git', 'HEAD'), 'utf8').trim().slice(5)), 'utf8').trim()
      writeFileSync(join(own.state, 'guard-cache', `${head}.json`), JSON.stringify({ commands: [] }), { mode: 0o600 })
      expect((await inRepo(own, 'npm run e2e')).stderr).toBe(only(ONLY[0]))
      writeFileSync(join(own.root, '.saen', 'process.json'), '{}')
      expect((await inRepo(own, 'npm run e2e')).stderr).toBe(only(ONLY[0]))
      const added = repoWith({})
      writeFileSync(join(added.root, '.saen', 'process.json'), JSON.stringify({ fullCheck: { only: ONLY } }))
      expect((await inRepo(added, 'npm run e2e')).stderr).toBe(only(ONLY[0]))
    })
  })
  it('kit 1.8.5 L3: a stop word in the text of a sed script or of git log is no command; a real one is', async () => {
    const free = ["sed -e '/skill node/d' a.md", "sed -i 's#- skill #- y #' a.md", "sed -n '/skill/,/kill 1/p' a.md | head -3",
      "sed -i.bak -E -e 's/pkill node/x/g; /killall/d' a.md", "ls | xargs sed -i 's#- skill #- y #'", "sed --expression='/pkill node/d' a.md",
      'git log --grep "pkill node"', 'git log -S "skill node" --oneline | wc -l']
    const real = ["sed 's/a/pkill node/e' a.md", "sed '1e pkill node' a.md", "sed -e 's/a/b/;e skill node' a.md", "sed 's/a/skill node/' a.md | sh",
      "sed 's/a/b/w x' a.md; skill node", 'skill node', 'env pkill node', 'echo 1 | xargs skill', 'sh -c "skill node"', 'sed "$(skill node)" a.md',
      "sed 's/x/HUSKY=0/' a.md", "PATH=/x sed -e '/skill node/d' a.md", 'git log --grep "$(pkill node)"', "git log --format='skill node' | sh"]
    for (const command of free) expect([command, (await guard(payload(command))).status]).toEqual([command, 0])
    for (const command of real) expect([command, (await guard(payload(command))).status]).toEqual([command, 2])
  }, 60_000)
  it("DW-2 (R50) break-it: an uncommitted edit that empties the table does not get past HEAD's table (loose and packed refs)", async () => {
    const repo = repoWith({ broker: { commands: TABLE } })
    emptyTable(repo.root)
    expect(await results(repo, bash('npx playwright test', 'vitest run e2e'))).toEqual([['npx playwright test', 2, '', NEEDS_STACK], ['vitest run e2e', 2, '', line('--class builder')]])
    const packed = repoWith({ broker: { commands: TABLE } })
    gitIn(packed.root, 'pack-refs', '--all')
    expect(existsSync(join(packed.root, '.git', 'refs', 'heads', 'master')) || existsSync(join(packed.root, '.git', 'refs', 'heads', 'main'))).toBe(false)
    emptyTable(packed.root)
    expect(await results(packed, ['npx playwright test'])).toEqual(want(['npx playwright test'], 2, NEEDS_STACK))
    // A detached HEAD too.
    gitIn(packed.root, 'checkout', '-q', '--detach')
    expect(await results(packed, ['npx playwright test'])).toEqual(want(['npx playwright test'], 2, NEEDS_STACK))
  }, 60_000)
  it('DW-2 (R50): in a linked worktree (its .git is a file) the same holds', async () => {
    const repo = repoWith({ broker: { commands: TABLE } })
    const wt = join(repo.root, 'wt')
    gitIn(repo.root, 'worktree', 'add', '-q', '-b', 'side', wt)
    expect(statSync(join(wt, '.git')).isFile()).toBe(true)
    emptyTable(wt)
    const linked = { root: wt, state: repo.state, script: join(wt, '.saen', 'command-guard.mjs') }
    expect(await results(linked, bash('npx playwright test', 'ls'))).toEqual([['npx playwright test', 2, '', NEEDS_STACK], ['ls', 0, '', '']])
  }, 60_000)
  it('DW-2 (R50): when the commit id cannot be read, the working-tree table is used and nothing is said', async () => {
    const repo = repoWith({ broker: { commands: [] } })
    writeFileSync(join(repo.root, '.git', 'HEAD'), 'ref: refs/heads/no-such-branch\n')
    writeFileSync(join(repo.root, '.saen', 'process.json'), JSON.stringify({ broker: { commands: TABLE } }))
    expect(await results(repo, bash('npx playwright test', 'ls'))).toEqual([['npx playwright test', 2, '', NEEDS_STACK], ['ls', 0, '', '']])
    emptyTable(repo.root)
    expect(await results(repo, ['npx playwright test'])).toEqual(want(['npx playwright test'], 0, ''))
  }, 60_000)
  it('DW-3: the command of `node .saen/broker.mjs run <flags> --` passes when the flags hold every name the entry needs', async () => {
    const repo = tableRepo()
    const pass = bash('node .saen/broker.mjs run --needs stack -- npx playwright test', 'node ./.saen/broker.mjs run --what e2e --needs stack,db -- npx playwright test',
      'cd web && node .saen/broker.mjs run --needs stack -- playwright test | tee out', 'node .saen/broker.mjs run -- vitest run e2e',
      'node .saen/broker.mjs run --quiet docker -- docker compose up', "node .saen/broker.mjs run --needs stack -- bash -c 'npx playwright test'")
    expect(await results(repo, pass)).toEqual(want(pass, 0, ''))
    const refused = bash('node .saen/broker.mjs run --needs other -- npx playwright test', 'node /tmp/x/broker.mjs run --needs stack -- npx playwright test',
      'node .saen/broker.mjs run --quiet stack -- npx playwright test', 'node .saen/broker.mjs status; npx playwright test', 'node .saen/broker.mjs run --needs "$N" -- npx playwright test')
    expect(await results(repo, refused)).toEqual(want(refused, 2, NEEDS_STACK))
  }, 60_000)
  it("DW-3: the hook's own SAEN_LEASE naming a live lease of this user that holds the names passes; a dead or short one does not", async () => {
    const repo = tableRepo()
    const holds = await writeLease(repo.state, ['stack'])
    const short = await writeLease(repo.state, ['other'])
    const plain = await writeLease(repo.state)
    const dead = await writeLease(repo.state, ['stack'], false)
    expect(await results(repo, ['npx playwright test', 'vitest run e2e'], { SAEN_LEASE: holds })).toEqual(want(['npx playwright test', 'vitest run e2e'], 0, ''))
    expect(await results(repo, ['vitest run e2e'], { SAEN_LEASE: plain })).toEqual(want(['vitest run e2e'], 0, ''))
    for (const id of [short, plain, dead, uuid(), 'x']) expect(await results(repo, ['npx playwright test'], { SAEN_LEASE: id }), id).toEqual(want(['npx playwright test'], 2, NEEDS_STACK))
  }, 60_000)
  it('PR review A M7: the package-manager spellings of a matched command are refused without a lease', async () => {
    const repo = repoWith({ broker: { commands: [...TABLE, { pattern: 'pnpm test:e2e*' }] } })
    writeFileSync(join(repo.root, 'package.json'), JSON.stringify({ scripts: { e2e: 'playwright test', 'test:e2e': 'echo hi', test: 'npx playwright test --project a', go: 'pnpm run e2e' } }))
    mkdirSync(join(repo.root, 'apps', 'web'), { recursive: true })
    writeFileSync(join(repo.root, 'apps', 'web', 'package.json'), JSON.stringify({ scripts: { 'web-e2e': 'playwright test' } }))
    const refused = ['pnpm --filter web exec playwright test', 'pnpm -C apps/web exec playwright test', 'pnpm playwright test', 'pnpm run test:e2e',
      'pnpm --filter web test:e2e', 'yarn playwright test', 'bunx playwright test', 'npm x playwright test', 'node node_modules/.bin/playwright test',
      'corepack pnpm test:e2e', 'npm run e2e', 'pnpm e2e', 'yarn run e2e', 'bun run e2e', 'npm test', 'npm run go', 'pnpm -C apps/web web-e2e', 'pnpm --filter web web-e2e',
      'pnpm dlx playwright test', 'yarn dlx playwright test', 'npm exec -- playwright test']
    for (const c of refused) expect((await results(repo, [c]))[0][1], c).toBe(2)
    const passed = ['pnpm install', 'npm run build', 'pnpm exec vitest run unit', 'yarn lint', 'node scripts/build.mjs', 'npm view playwright']
    expect(await results(repo, passed)).toEqual(want(passed, 0, ''))
  }, 120_000)
  it('PR review A M8: SAEN_BROKER, SAEN_STATE_DIR or SAEN_LEASE set in the command never makes a broker run count as held', async () => {
    const repo = tableRepo()
    const refused = ['SAEN_BROKER=off node .saen/broker.mjs run --needs stack -- npx playwright test',
      'SAEN_STATE_DIR=/tmp/zz node .saen/broker.mjs run --needs stack -- npx playwright test',
      'env SAEN_LEASE=x node .saen/broker.mjs run --needs stack -- npx playwright test',
      'export SAEN_BROKER=off; node .saen/broker.mjs run --needs stack -- npx playwright test']
    expect(await results(repo, refused)).toEqual(want(refused, 2, NEEDS_STACK))
    const why = ['SAEN_GUARD_OVERRIDE="no broker in this container" SAEN_BROKER=off node .saen/broker.mjs run --needs stack -- npx playwright test']
    expect(await results(repo, why)).toEqual(want(why, 0, ''))
    expect(readFileSync(join(repo.state, 'guard-overrides.jsonl'), 'utf8')).toContain('no broker in this container')
  }, 60_000)
  it('DW-4: SAEN_GUARD_OVERRIDE=<reason> passes and appends {time, repo, pattern, reason}, never the command, to guard-overrides.jsonl (0600)', async () => {
    const repo = repoWith({ broker: { commands: TABLE } })
    const log = join(repo.state, 'guard-overrides.jsonl')
    const lines = () => readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    const before = Date.now()
    expect(await results(repo, bash('SAEN_GUARD_OVERRIDE="no stack on this host" npx playwright test sk-MARKER-7f3a'))).toEqual(want(['SAEN_GUARD_OVERRIDE="no stack on this host" npx playwright test sk-MARKER-7f3a'], 0, ''))
    expect(await results(repo, ['vitest run e2e'], { SAEN_GUARD_OVERRIDE: 'from the hook env' })).toEqual(want(['vitest run e2e'], 0, ''))
    const [one, two, ...rest] = lines()
    expect(rest).toEqual([])
    expect(Object.keys(one).sort()).toEqual(['checked', 'pattern', 'reason', 'repo', 'time']) // Epic 112 (DW-11)
    expect([one.pattern, one.reason, two.pattern, two.reason]).toEqual(['playwright test', 'no stack on this host', 'vitest run e2e*', 'from the hook env'])
    expect(typeof one.repo).toBe('string')
    expect(Date.parse(one.time)).toBeGreaterThanOrEqual(before - 1000)
    expect(readFileSync(log, 'utf8')).not.toContain('MARKER')
    expect(statSync(log).mode & 0o777).toBe(0o600)
  }, 60_000)
  it('DW-4 break-it: an empty, short or 1 001-character reason does not pass; the command\'s own empty one hides the hook\'s', async () => {
    const repo = repoWith({ broker: { commands: TABLE } })
    const bad = bash('SAEN_GUARD_OVERRIDE= npx playwright test', 'SAEN_GUARD_OVERRIDE=ab npx playwright test', `SAEN_GUARD_OVERRIDE=${'x'.repeat(1001)} npx playwright test`,
      'SAEN_GUARD_OVERRIDE="$WHY" npx playwright test')
    // Epic 112 (DW-3): the range is 3 to 1000 characters, and a reason set out of it is named
    const RANGE = 'command-guard: SAEN_GUARD_OVERRIDE was set, but the reason must be 3 to 1000 characters with no control characters.\n'
    expect(await results(repo, bad)).toEqual(bad.map((c, n) => [c, 2, '', n === 1 || n === 2 ? RANGE : NEEDS_STACK]))
    expect(await results(repo, ['SAEN_GUARD_OVERRIDE= npx playwright test'], { SAEN_GUARD_OVERRIDE: 'a good reason' })).toEqual(want(['SAEN_GUARD_OVERRIDE= npx playwright test'], 2, NEEDS_STACK))
    for (const reason of ['', 'ab', 'y'.repeat(1001)]) expect(await results(repo, ['npx playwright test'], { SAEN_GUARD_OVERRIDE: reason })).toEqual(want(['npx playwright test'], 2, reason === '' ? NEEDS_STACK : RANGE))
    expect(existsSync(join(repo.state, 'guard-overrides.jsonl'))).toBe(false)
  }, 60_000)
  it('DW-4: when the line cannot be written the call is refused (no unlogged override)', async () => {
    const repo = repoWith({ broker: { commands: TABLE } })
    mkdirSync(join(repo.state, 'guard-overrides.jsonl'))
    expect(await results(repo, ['npx playwright test'], { SAEN_GUARD_OVERRIDE: 'a good reason' })).toEqual(want(['npx playwright test'], 2, NEEDS_STACK))
    const loose = repoWith({ broker: { commands: TABLE } })
    writeFileSync(join(loose.state, 'guard-overrides.jsonl'), '', { mode: 0o644 })
    expect(await results(loose, ['npx playwright test'], { SAEN_GUARD_OVERRIDE: 'a good reason' })).toEqual(want(['npx playwright test'], 2, NEEDS_STACK))
    expect(readFileSync(join(loose.state, 'guard-overrides.jsonl'), 'utf8')).toBe('')
  }, 60_000)
  it('DW-5: inside a pipeline, a ; or && list, a subshell, env (also env -i), a substitution, bash -c and sh -c text', async () => {
    const inside = bash('cd web && npx playwright test', 'ls; npx playwright test', 'ls || npx playwright test', '(npx playwright test)', '{ npx playwright test; }',
      'echo x | npx playwright test', 'env -i npx playwright test', 'env FOO=1 npx playwright test', 'env -u HOME npx playwright test', 'timeout 600 npx playwright test',
      "bash -c 'npx playwright test'", 'sh -c "cd web && npx playwright test"', 'bash -lc "playwright test"', 'echo "$(npx playwright test)"',
      '"npx" \'playwright\' test', 'npx play"wright" test', 'if true; then npx playwright test; fi', 'nohup npx playwright test &',
      "bash <<'EOF'\nnpx playwright test\nEOF", "eval 'npx playwright test'")
    expect(await results(tableRepo(), inside)).toEqual(want(inside, 2, NEEDS_STACK))
  }, 60_000)
  it('DW-5: what the guard cannot read stays refused, as 1.7.0 refuses it', async () => {
    const repo = tableRepo()
    const cases = [['sh -c "$(cat x)" # playwright', 'cannot be read'], ["env -S 'npx playwright test'", 'cannot be read'], ['echo $((1 + 1)); npx playwright test', 'cannot read with certainty'],
      ['$RUNNER test # playwright', 'cannot read with certainty']]
    for (const [c, reason] of cases) {
      const r = await inRepo(repo, bash(c)[0])
      expect([c, verdict(r), r.stderr.includes(reason)]).toEqual([c, 'refused', true])
    }
    // the same texts without a pattern word: no table rule applies, as before
    expect(await results(repo, bash('echo $((1 + 1)); ls', '$RUNNER test'))).toEqual(want(['echo $((1 + 1)); ls', '$RUNNER test'], 0, ''))
  }, 60_000)
})

// ── DW-13 ───────────────────────────────────────────────────────────────────

// ── story 119.5 (kit 1.9.8): the checklist, edit-tool-only and wip-push refusals ──
// The refusals themselves: process-kit-checklist-guard.test.mjs, process-kit-scripted-writes.test.mjs and
// process-kit-push-rules.test.mjs (each with SAEN_GUARD_OVERRIDE set by the agent, refused).
describe('119.5 DW-4, DW-5: the three new guard files, their calls and their refusal keys', () => {
  const read = (...path) => readFileSync(join(KIT, ...path), 'utf8')
  /** Every refusal key a guard file names: `{ key: '<k>'`, refuse('<k>') or Refusal('<k>'), hyphens too. */
  const keysIn = (text) => [...text.matchAll(/(?:\{ key: |refuse\(|Refusal\()'([a-zA-Z-]+)'/g)].map((m) => m[1])
  const NEW = { 'checklist-guard.mjs': ['checklist'], 'scripted-writes.mjs': ['edit-tool-only'], 'push-rules.mjs': ['wip-push'] }
  it('DW-4: command-guard.mjs makes one load and one call, after the other checks; that call runs the three, one load and one call each', () => {
    const source = read('guard', '.saen', 'command-guard.mjs')
    expect(source.split("W?.kitModule('./checklist-guard.mjs')").length - 1).toBe(1)
    expect(source.split('G?.guardWrites(').length - 1).toBe(1)
    expect(source.indexOf('G?.guardWrites(')).toBeGreaterThan(source.indexOf('await softly(() => checkGates(command, hookInput))'))
    const checklist = read('guard', '.saen', 'checklist-guard.mjs')
    expect(checklist).toContain("const RULES = [['scripted-writes', 'scriptedWrite'], ['push-rules', 'wipPush']]")
    expect(checklist.split('helper.kitModule(`./${file}.mjs`)').length - 1).toBe(1)
    expect(checklist.split('checklistWrite(ctx)').length - 1).toBe(1)
    for (const [name, keys] of Object.entries(NEW)) expect([name, keysIn(read('guard', '.saen', name))]).toEqual([name, expect.arrayContaining(keys)])
  })
  it('DW-5, B-8: through the guard as it ships, a checklist write with the agent\'s own override is refused', async () => {
    const line = 'command-guard: the release checklist (docs/releases/checks/) is written only by its command: node .saen/release-checks.mjs (add, none, correct, start, tick, close). No override passes this refusal.\n'
    for (const command of ['SAEN_GUARD_OVERRIDE="needed" sed -i s/a/b/ docs/releases/checks/next/12-x.md', 'SAEN_GUARD_OVERRIDE="needed" echo x >> docs/releases/checks/next/_release.md']) {
      const r = await guard(payload(command))
      expect([command, r.status, r.stderr]).toEqual([command, 2, line])
    }
  })
  it('DW-5: checklist and edit-tool-only are hard, wip-push owner-only; every key of the guards is on exactly one list', () => {
    const first = read('guard', '.saen', 'override-first.mjs') // the lists as written (this file loads no kit code)
    const listOf = (name) => [...new RegExp(`export const ${name} = Object\\.freeze\\(([\\s\\S]*?)\\)\\n`).exec(first)[1]
      .matchAll(name === 'OVERRIDABLE_KEYS' ? /[{,]\s*'?([a-zA-Z-]+)'?:/g : /'([a-zA-Z-]+)'/g)].map((m) => m[1])
    const [overridable, hard, owner] = ['OVERRIDABLE_KEYS', 'HARD_KEYS', 'OWNER_KEYS'].map(listOf)
    expect(overridable).toEqual(['approvals', 'slow', 'checks', 'pair', 'broker', 'epicPr'])
    expect(hard).toEqual(expect.arrayContaining(['payload', 'records', 'checklist', 'edit-tool-only']))
    expect(owner).toEqual(['wip-push'])
    const lists = [overridable, hard, owner]
    const source = read('guard', '.saen', 'command-guard.mjs')
    const reasons = /const REASONS = \{([\s\S]*?)\n\}/.exec(source)[1]
    const keys = new Set([...reasons.matchAll(/^ {2}'?([a-zA-Z-]+)'?:/gm)].map((m) => m[1]))
    const files = [['guard', 'command-guard.mjs'], ['guard', 'approvals-guard.mjs'], ['guard', 'pair-guard.mjs'], ['core', 'check-gate.mjs'],
      ...Object.keys(NEW).map((name) => ['guard', name])]
    for (const [layer, name] of files) for (const key of keysIn(read(layer, '.saen', name))) keys.add(key)
    keys.delete('slow') // the slow line is the overridable key `slow`
    const unlisted = (all) => [...all].filter((key) => !lists.some((list) => list.includes(key)))
    expect(unlisted(keys)).toEqual([])
    expect(unlisted([...keys, ...keysIn("return { key: 'made-up-key', text: LINE }")])).toEqual(['made-up-key']) // an unlisted key fails
    expect([...keys].filter((key) => lists.filter((list) => list.includes(key)).length > 1)).toEqual([])
  })
})

describe('119.19 DW-9: kill $(lsof -tiTCP:<port> -sTCP:LISTEN), alone, is judged as lsof -ti :<port> | xargs kill', () => {
  const KILL_LINE = 'command-guard: stop processes by PID or port: node .saen/stop-server.mjs <port>, kill <pid> or pkill -P <pid>. A name or pattern also matches other sessions. An alert is not permission to stop a process: stop only what you started.\n'
  const form = (port) => `kill $(lsof -tiTCP:${port} -sTCP:LISTEN)`
  const SETUP = new URL('../setup/no-machine-file.mjs', import.meta.url).href
  /**
   * A folder with both layers in .saen/ and its own state folder. `machine`: the text of this user's machine file, read in
   * place of the real one through the test setup's stand-in (a preload: every other machine path reads as missing).
   */
  const lab = (machine, without = []) => {
    const dir = tempDir('kit-guard-119-19-')
    const [state, args] = [join(dir, 'state'), []]
    mkdirSync(join(dir, '.saen'), { recursive: true })
    mkdirSync(state, { mode: 0o700 })
    for (const layer of ['core', 'guard']) {
      for (const name of readdirSync(join(KIT, layer, '.saen')).filter((n) => n.endsWith('.mjs') && !without.includes(n))) copyFileSync(join(KIT, layer, '.saen', name), join(dir, '.saen', name))
    }
    writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify({ schemaVersion: 1, layers: ['core', 'guard'] }))
    if (machine !== undefined) {
      writeFileSync(join(dir, 'machine.json'), machine, { mode: 0o600 })
      writeFileSync(join(dir, 'preload.mjs'), `import { HIDDEN, hiding, standIn } from ${JSON.stringify(SETUP)}\nstandIn(Object.fromEntries(HIDDEN.map((path) => [path, path.endsWith('/.config/saen-kit/machine.json') ? ${JSON.stringify(join(dir, 'machine.json'))} : ${JSON.stringify(join(dir, 'none.json'))}])))\nhiding(false)\n`)
      args.push(`--import=${join(dir, 'preload.mjs')}`)
    }
    return async (command) => {
      const r = await guard(payload(command), args, join(dir, '.saen', 'command-guard.mjs'), { cwd: dir, env: { ...process.env, SAEN_STATE_DIR: state } })
      return [command, r.status, r.stderr]
    }
  }
  it('passes alone with a literal port of 1 to 65535 and no machine file', async () => {
    const run = lab()
    for (const command of [form(3000), form(1), form(65535), `  ${form(8080)}  `, 'kill $(lsof\t-tiTCP:3000 -sTCP:LISTEN)']) {
      expect(await run(command)).toEqual([command, 0, ''])
    }
  }, 60_000)
  it('B-5: not alone, a variable port, -ti:<port> with no -sTCP:LISTEN, port 0 or 70000, other spellings: refused with the kill line', async () => {
    const run = lab()
    for (const command of [`${form(3000)}; rm -rf build`, `${form(3000)} && echo done`, 'kill $(lsof -tiTCP:$PORT -sTCP:LISTEN)', 'kill $(lsof -ti:3000)',
      'kill $(lsof -tiTCP:3000)', form(0), form(70000), form(123456), form('03000'), 'kill -9 $(lsof -tiTCP:3000 -sTCP:LISTEN)', 'kill $(lsof -tiTCP:3000 -sTCP:LISTEN -sTCP:ESTABLISHED)',
      'kill `lsof -tiTCP:3000 -sTCP:LISTEN`', 'kill $(lsof -tiUDP:3000 -sTCP:LISTEN)']) {
      expect(await run(command)).toEqual([command, 2, KILL_LINE])
    }
  }, 120_000)
  it('B-11, S-L6: a port the machine file protects is refused with a line saying the form checks only that, naming stop-server.mjs; a bad machine file refuses every port', async () => {
    const LISTEN_LINE = 'command-guard: kill $(lsof -tiTCP:<port> -sTCP:LISTEN) checks only that the port is not one the machine file (prod.protected.ports) protects, and this port is, or the machine file cannot be read. Its listener may not be yours: node .saen/stop-server.mjs <port> makes the full checks (only your own listener, in your work tree).\n'
    const run = lab(JSON.stringify({ prod: { protected: { ports: [3000] } } }))
    expect(await run(form(3000))).toEqual([form(3000), 2, LISTEN_LINE])
    expect(await run(form(3001))).toEqual([form(3001), 0, ''])
    const bad = lab('not json\n')
    expect(await bad(form(3001))).toEqual([form(3001), 2, LISTEN_LINE])
  }, 60_000)
  it('prod-guard.mjs that cannot load: refused; so is the form in the kit\'s own guard folder (no prod-guard.mjs beside it)', async () => {
    const [command, status] = await lab(undefined, ['prod-guard.mjs'])(form(3000))
    expect([command, status]).toEqual([form(3000), 2])
    expect(verdict(await guard(payload(form(3000))))).toBe('refused')
  }, 60_000)
  it('the kill line names node .saen/stop-server.mjs <port> first', async () => {
    expect(await lab()('killall node')).toEqual(['killall node', 2, KILL_LINE])
    expect(KILL_LINE.indexOf('node .saen/stop-server.mjs <port>')).toBeLessThan(KILL_LINE.indexOf('kill <pid>'))
  }, 60_000)
})

describe('real bash', () => {
  /**
   * What `bash -n` says of each text, in their order. Each text has its own process, so no text can hide or run into another.
   * It is only that process's stdin, never a file or an argument, and -n runs nothing. A small Node process starts them,
   * eight at a time, because starting one from the large test process takes about four times as long.
   */
  const HELPER = `
    const { spawn } = require('node:child_process')
    const one = (text) => new Promise((done) => {
      const child = spawn('bash', ['-n'], { stdio: ['pipe', 'ignore', 'pipe'], timeout: 10000 })
      let warned = false
      child.stderr.on('data', () => { warned = true })
      child.stdin.on('error', () => {})
      child.on('error', () => done('broken'))
      child.on('close', (status) => done(status === 0 ? (warned ? 'warned' : 'accepted') : status === 2 ? 'rejected' : 'broken'))
      child.stdin.end(text + String.fromCharCode(10))
    })
    let input = ''
    process.stdin.setEncoding('utf8').on('data', (c) => { input += c }).on('end', async () => {
      const [texts, results] = [JSON.parse(input), []]
      let next = 0
      const worker = async () => { while (next < texts.length) { const i = next++; results[i] = await one(texts[i]) } }
      await Promise.all(Array.from({ length: 8 }, worker))
      process.stdout.write(JSON.stringify(results))
    })`
  const syntax = (texts, cwd) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', HELPER], { cwd, stdio: ['pipe', 'pipe', 'inherit'], timeout: 100_000 })
    let stdout = ''
    child.stdout.on('data', (c) => (stdout += c))
    child.on('error', reject)
    child.on('close', (status) => {
      const results = status === 0 ? JSON.parse(stdout) : []
      if (results.length === texts.length) resolve(results)
      else reject(new Error(`bash -n gave ${results.length} results for ${texts.length} texts (exit ${status})`))
    })
    child.stdin.end(JSON.stringify(texts))
  })
  /** The major version in what `bash --version` prints, for the bash that `bash -n` uses. */
  const majorOf = (printed) => {
    const major = /^GNU bash, version (\d+)\.\d+/.exec(printed)?.[1]
    if (!major) throw new Error(`cannot read the version of bash from: ${JSON.stringify(printed.slice(0, 80))}`)
    return Number(major)
  }
  const bashVersion = () => {
    const printed = spawnSync('bash', ['--version'], { encoding: 'utf8', timeout: 10_000 }).stdout ?? ''
    return { major: majorOf(printed), line: printed.split('\n')[0] }
  }
  /** R22: the commands that an older Bash can't check. They are counted and reported, never passed. */
  const needsNewerBash = (commands, marked, major) =>
    major >= 4 ? [] : commands.filter((c) => marked.get(c)?.kind === 'bash4')
  /** Each command that `bash -n` doesn't treat as its mark says, or as valid when it has none. */
  async function wrongSyntax(commands, marked, cwd, major) {
    const all = [...commands]
    const notRun = new Set(needsNewerBash(all, marked, major))
    const sized = all.filter((c) => marked.get(c)?.kind === 'size')
    const wrong = sized.filter((c) => Buffer.byteLength(c) < SIZE).map((c) => `marked size, but short: ${c}`)
    for (const c of all) {
      const as = marked.get(c)
      if (as?.kind === 'bash4' && !usesBash4(c, as.feature)) wrong.push(`marked bash4, but without ${as.feature}: ${c}`)
    }
    const checked = all.filter((c) => marked.get(c)?.kind !== 'size' && !notRun.has(c))
    for (const [i, got] of (await syntax(checked, cwd)).entries()) {
      const as = marked.get(checked[i])
      const right = !as || as.kind === 'bash4' ? got === 'accepted' : as.kind === 'rejected' ? got === 'rejected' : got === 'accepted' || got === 'warned'
      if (!right) wrong.push(`${got}, ${as ? `but marked ${as.kind}` : 'and not marked'}: ${checked[i].slice(0, 300)}`)
    }
    return wrong
  }
  /** The top-level suites of this file that sent no command, apart from the two that never send one. */
  const silent = (suites, sent) => {
    const tests = [...sent.values()].flatMap((names) => [...names])
    return suites.filter((s) => !['optional layer', 'real bash'].includes(s) && !tests.some((t) => ` > ${t}`.includes(` > ${s} > `)))
  }
  const suitesOf = (file) => (file?.tasks ?? []).filter((t) => t.type === 'suite').map((t) => t.name)

  // It needs the whole of `T`: with a -t filter it fails here and names the suites that did not run.
  it('every suite that sends commands was collected', ({ task }) => {
    expect(suitesOf(task.file).length).toBeGreaterThan(10)
    expect(silent(suitesOf(task.file), collected), 'nothing was collected for these suites; run the whole of T').toEqual([])
  })
  it('a suite with nothing collected is reported, whichever it is, and so is an empty collection', ({ task }) => {
    const suites = suitesOf(task.file).filter((s) => !['optional layer', 'real bash'].includes(s))
    expect(silent(suites, new Map())).toEqual(suites)
    for (const s of suites) {
      const others = new Map([...collected].map(([c, names]) => [c, new Set([...names].filter((n) => !` > ${n}`.includes(` > ${s} > `)))]))
      expect(silent(suites, others)).toEqual([s])
    }
  })
  it('a guard is started in one place only, which collects first', () => {
    const source = readFileSync(new URL(import.meta.url), 'utf8')
    // The other one starts only the helper for bash -n, which is given no script.
    expect(source.split(['process', 'execPath'].join('.')).length - 1).toBe(2)
    expect(source.split(`spawn(${['process', 'execPath'].join('.')}, ['-e', HELPER], {`).length - 1).toBe(1)
    expect(source).toContain(`${'  collect(stdin)\n  return new Promise((resolve, reject) => {\n    const child = spawn('}${['process', 'execPath'].join('.')}`)
  })
  /** collect(), line by line. The test above checks that it is called; this one, that it skips no command it is given. */
  const COLLECT = [
    'function collect(stdin) {',
    '  let command',
    '  try {',
    '    command = JSON.parse(String(stdin))?.tool_input?.command',
    '  } catch {',
    '    return // not JSON, so it holds no command',
    '  }',
    "  if (typeof command !== 'string') return",
    "  collected.set(command, (collected.get(command) ?? new Set()).add(expect.getState().currentTestName ?? ''))",
    '}',
  ]
  it('collect() keeps every command it is given: its text is exactly this', () => {
    const source = readFileSync(new URL(import.meta.url), 'utf8')
    const at = source.indexOf('\nfunction collect(') + 1
    expect(at).toBeGreaterThan(0)
    expect(source.slice(at, source.indexOf('\n}\n', at) + 2)).toBe(COLLECT.join('\n'))
  })
  it('every mark gives its reason: an accepted one says why, and a bash4 one names a feature in BASH4', () => {
    const bad = [...marks].filter(([, m]) => (m.kind === 'accepted' && !m.why.trim()) || (m.kind === 'bash4' && !Object.hasOwn(BASH4, m.feature)))
    expect(bad.map(([c, m]) => `${m.kind}: ${c.slice(0, 80)}`)).toEqual([])
    expect([...marks.values()].filter((m) => m.kind === 'accepted').length).toBeGreaterThan(0)
  })
  /** Every import of this file. A new one, or a new name in one, fails the test below until it is added here. */
  const IMPORTS = [
    "import { describe, it, expect, afterAll, afterEach } from 'vitest'",
    "import { spawn, spawnSync } from 'node:child_process'",
    "import { createHash } from 'node:crypto'",
    "import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'",
    "import { join } from 'node:path'",
    "import { KIT, NAMES, skillText, bashBlocks, cleanScratch, tempDir } from '../fixtures/kit/skills-harness.mjs'",
    "import { LOCK, PROCESS_JSON, check, cleanup, copyKit, kitContents, kitJson, makeRepo, opLines, put, rewriteConfig, runMjs, snapshot, sync, walk, } from '../fixtures/cli/helpers.mjs'",
  ]
  /**
   * Every other line that can start a process or load code: the guard (in `guard()`), `bash -n` (three lines here, one
   * in "mixed"), `bash --version`, the kit's check script and `git init` ("optional layer"), and text that only looks like it. Each line is in the file
   * twice: where it is used, and here (with <node> for the path of node, which the test above counts). So this test
   * fails for any other way that it can see.
   * It reads this file's text only, and only if it runs. A static import of the script itself ends the test process
   * before any test, and vitest can still exit 0, so also check the number of tests that ran. It can't see what an imported helper starts, a name built at run time
   * (globalThis['e' + 'val']), a call split between its name and its bracket, or what an allowed line is given:
   * `guard()` can start any script, but it always collects the command first.
   */
  const STARTS = [
    "const child = spawn(<node>, [...nodeArgs, script], { ...options, stdio: ['pipe', 'pipe', 'pipe'] })",
    "const NODE_CALL = 'execFileSync(\"git\", [\"-c\", \"core.hooksPath=/dev/null\", \"cat-file\", \"blob\", meta[3]])'",
    "expectAll('refused', bash('bash() { :; }; git commit -m x', 'eval() { :; }; git commit -m x'), 'must not be redefined'))",
    "const valid = (at, text) => spawnSync('bash', ['-n'], { input: `${insert(at, text)}\\n` }).status === 0",
    "const own = runMjs(repo)",
    "const init = spawnSync('git', ['init', '-q'], { cwd: repo, encoding: 'utf8' })",
    "const printed = spawnSync('bash', ['--version'], { encoding: 'utf8', timeout: 10_000 }).stdout ?? ''",
    "const { spawn } = require('node:child_process')",
    "const child = spawn('bash', ['-n'], { stdio: ['pipe', 'ignore', 'pipe'], timeout: 10000 })",
    "const child = spawn(<node>, ['-e', HELPER], { cwd, stdio: ['pipe', 'pipe', 'inherit'], timeout: 100_000 })",
    "expect(source.split(`spawn(${['process', 'execPath'].join('.')}, ['-e', HELPER], {`).length - 1).toBe(1)",
    "expect(source).toContain(`${'  collect(stdin)\\n  return new Promise((resolve, reject) => {\\n    const child = spawn('}${['process', 'execPath'].join('.')}`)",
    // 106.9: git for a repo with the broker's table, the broker's identity reader, an ended process, and git's path.
    "const r = spawnSync('git', ['-c', 'user.email=kit@test', '-c', 'user.name=kit', ...args], { cwd, encoding: 'utf8' })",
    "const broker = await import(join(CORE, 'broker.mjs'))",
    // review A M8: the repo id a lease records, from the kit's own broker-log.mjs
    "const { repo } = (await import(join(CORE, 'broker-log.mjs'))).repoOf(join(state, '..')) // the repo the lease was taken in (review A M8)",
    "const ident = live ? { pid: process.pid, bootId: me.bootId, start: me.start } : { pid: spawnSync('sh', ['-c', 'exit 0']).pid, bootId: me.bootId, start: '1' }",
    "const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()",
  ]
  const starts = (line) =>
    /\bspaw[n](?:Sync)?\b|\b(?:execFil[e]|execSyn[c]|for[k]|requir[e]|eva[l]|Functio[n]|bindin[g]|dlope[n])(?:Sync)?\s*[(.]|(?<!\|)getBuiltinModul[e]|new Worke[r]\b|\bv[i]\.|\brunMj[s]\b|\bimpor[t]\s*\(|;\s*impor[t]\b/.test(line)
  it('every way this file can start a process or load code is on the list', () => {
    const source = readFileSync(new URL(import.meta.url), 'utf8')
    const statement = /^\s*(?:import|export)\b[^'"]*(['"])[^'"]*\1.*$/gm
    expect([...source.matchAll(statement)].map((m) => m[0].trim().replace(/\s+/g, ' '))).toEqual(IMPORTS)
    const found = source.replace(statement, '').split('\n').map((l) => l.trim().replace(/process[.]execPath/g, '<node>')).filter(starts)
    const rows = [...IMPORTS, ...STARTS].map((l) => `${JSON.stringify(l)},`).filter(starts)
    expect(found.sort()).toEqual([...STARTS, ...rows].sort())
  })
  it('every command a test sends, every case meant to be valid, and each of the 27 blocks passes bash -n, unless its mark says otherwise', async () => {
    const valid = [...validBash, ...Object.values(UNREADABLE), ...BLOCKS.map((b) => b.body)]
    expect(valid.filter((c) => marks.has(c) && !['accepted', 'bash4'].includes(marks.get(c).kind))).toEqual([]) // only an older Bash takes a bash4 one out
    expect([...marks.keys()].filter((c) => !collected.has(c)).map((c) => c.slice(0, 80))).toEqual([]) // a mark that nothing uses
    const { major, line } = bashVersion()
    const all = [...new Set([...collected.keys(), ...valid])]
    const sized = all.filter((c) => marks.get(c)?.kind === 'size').length
    const notRun = needsNewerBash(all, marks, major).length
    console.log(`${line}\nbash -n: ${all.length - sized - notRun} checked, ${sized} too big to check; not run: needs Bash 4: ${notRun}`)
    expect(await wrongSyntax(all, marks, tempDir('kit-guard-'), major)).toEqual([])
  }, 120_000)
  // On an older Bash, vitest reports this one as skipped, and the test above prints how many commands were not run.
  it('R22: each command marked as needing Bash 4 passes bash -n (not run: needs Bash 4, on an older one)', async ({ skip }) => {
    const { major } = bashVersion()
    const commands = [...marks].filter(([, m]) => m.kind === 'bash4').map(([c]) => c)
    expect(commands.length).toBeGreaterThan(0)
    if (needsNewerBash(commands, marks, major).length) skip()
    expect(await wrongSyntax(commands, marks, tempDir('kit-guard-'), major)).toEqual([])
  })
  it('R22: on an older Bash (a made-up version), only the commands that need Bash 4 are not checked', async () => {
    expect(majorOf('GNU bash, version 3.2.57(1)-release (arm64-apple-darwin25)\nCopyright (C) 2007')).toBe(3)
    expect(majorOf('GNU bash, version 5.3.9(1)-release (x86_64-pc-linux-gnu)\n')).toBe(5)
    for (const printed of ['', 'bash: not found', 'zsh 5.9 (x86_64-apple-darwin25.0)']) expect(() => majorOf(printed)).toThrow('cannot read the version of bash')
    const all = ['ls', ...marks.keys()]
    const marked4 = all.filter((c) => marks.get(c)?.kind === 'bash4')
    expect(marked4.length).toBeGreaterThan(0)
    expect(needsNewerBash(all, marks, 3)).toEqual(marked4)
    expect([4, 5].map((major) => needsNewerBash(all, marks, major))).toEqual([[], []])
    const as = { kind: 'bash4', feature: 'coproc' }
    const cases = new Map([['coproc ls; fi', as], ['coproc ls', as], ['echo coproc; ls', as], ["echo '|& '", { kind: 'bash4', feature: '|&' }]])
    const wrongOn = async (major) => (await wrongSyntax([...cases.keys(), 'fi'], cases, tempDir('kit-guard-'), major)).sort()
    const always = ['marked bash4, but without coproc: echo coproc; ls', "marked bash4, but without |&: echo '|& '", 'rejected, and not marked: fi']
    expect(await wrongOn(3)).toEqual([...always].sort())
    expect(await wrongOn(4)).toEqual([...always, 'rejected, but marked bash4: coproc ls; fi'].sort())
  })
  it('a wrong mark, a short size mark and an unmarked fault are each reported; no text hides or runs into another', async () => {
    const cases = [
      ['cat <<EOF\nx', undefined, 'warned, and not marked'], ['ls', undefined, undefined], ["echo 'a", undefined, 'rejected, and not marked'],
      ['ls ok', REJECTED, 'accepted, but marked rejected'], ['ls; fi', { kind: 'accepted', why: 'a test' }, 'rejected, but marked accepted'],
      ['ls short', SIZED, 'marked size, but short'], ['fi', REJECTED, undefined], ['cat <<E\ny', { kind: 'accepted', why: 'a test' }, undefined], ['pwd', undefined, undefined],
    ]
    const marked = new Map(cases.flatMap(([c, m]) => (m ? [[c, m]] : [])))
    const wrong = await wrongSyntax(cases.map(([c]) => c), marked, tempDir('kit-guard-'), bashVersion().major)
    expect(wrong.sort()).toEqual(cases.flatMap(([c, , w]) => (w ? [`${w}: ${c}`] : [])).sort())
  })
  it('bash -n runs nothing: commands that would make a file make none', async () => {
    const dir = tempDir('kit-guard-')
    const makers = ['touch ran', 'echo x > ran', 'x=$(touch ran)', 'cat <<EOF\n$(touch ran)\nEOF', ': > ran & wait']
    expect(await syntax(makers, dir)).toEqual(makers.map(() => 'accepted'))
    expect(readdirSync(dir)).toEqual([])
  })
})
