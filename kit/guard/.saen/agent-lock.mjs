#!/usr/bin/env node
/**
 * agent-lock.mjs — a Claude Code PreToolUse hook that refuses an agent's merges, pushes to the default branch, hook
 * skips and edits to judge files, so the owner, not an agent, merges and changes the checks.
 *
 * Part of the process kit (guard layer): identical in every repo, not edited in a repo.
 *
 * It reads the hook JSON on stdin and decides from it alone. Exit 0 with no output: no decision. Exit 2 with one
 * fixed line on stderr: refused. Claude Code reads exit 2 from a PreToolUse hook as the refusal, so this hook refuses
 * with exit 2, not the kit's usual 1 (lead ruling R1). It never prints the command. Any doubt is a refusal: a payload
 * it cannot read, a crash, stdin not ended within 5 s, a word it cannot know where it decides.
 *
 * TURNING IT ON. `node .saen/hooks.mjs add` adds the kit's hook entries to the Claude settings, on the owner's
 * command in a terminal; no agent runs it. The owner adds this one entry to `hooks.PreToolUse` in the
 * user-level Claude settings (`~/.claude/settings.json`), keeping what is there. It covers every repo: it runs the lock
 * only where the session's project has `.saen/agent-lock.mjs`, and does nothing (exit 0, no output) elsewhere, so a
 * repo without the kit is not blocked. No agent may make this edit: the lock refuses it once on.
 *
 *   { "matcher": "Bash|Monitor|Edit|Write|MultiEdit|NotebookEdit", "hooks": [{ "type": "command",
 *     "command": "d=\"${CLAUDE_PROJECT_DIR:-$PWD}\"; test -f \"$d/.saen/agent-lock.mjs\" || exit 0; exec node \"$d/.saen/agent-lock.mjs\"",
 *     "timeout": 10, "onFailure": "block" }] }
 *
 * Checked against the Claude Code hooks reference (code.claude.com/docs/en/hooks) on 2026-12-04, and again for kit
 * 1.6.0 (story 102.7):
 *   - matcher: only letters, digits, `_`, `-`, spaces, `,` and `|`, so it is a list of exact tool names. MultiEdit is
 *     not named there; it is kept so an older Claude Code that has it is covered, and it matches nothing otherwise.
 *   - command: without `args` it is run through a shell (`sh -c` on macOS and Linux, Git Bash on Windows), so `test`,
 *     `||` and `exec` work. On Windows without Git Bash it would run in PowerShell, where this text does not work.
 *   - $CLAUDE_PROJECT_DIR: exported to every command hook's process as "the project root where the session started";
 *     it "stays put" when Claude enters a worktree. The page does not single out a hook from the user-level file, and
 *     says nothing of the variable being empty. So the entry takes the hook's working directory when the variable is
 *     unset or empty (`${VAR:-…}`, POSIX sh, dash included), instead of testing /.saen/agent-lock.mjs and letting
 *     every call through (L9). Not covered: a session started in a subfolder of the repo, or outside it before a cd
 *     into it (the variable then names a folder with no .saen/), and a checkout on a branch from before the guard
 *     layer (no agent-lock.mjs there); the lock is then off for that session. Branch protection stays the boundary.
 *   - timeout: in seconds (default 600).
 *   - onFailure "block": a failure (cannot start, an exit code other than 0 or 2, a timeout) does what exit 2 does,
 *     so a crash or a hang refuses the call. It needs Claude Code 2.1.295 or later; an older one skips the key and
 *     lets such a call through.
 *   - exit 2 from PreToolUse blocks the call, with stderr as the reason. The input holds hook_event_name, tool_name,
 *     tool_input and cwd.
 *
 * THE JUDGE-FILE WATCH (kit 1.8.8, story 112.4; design attack R12). `node .saen/agent-lock.mjs watch` is a second
 * mode of this script, for three more entries in the same user-level settings, each with matcher "*" (every tool):
 *
 *   "PreToolUse", "PostToolUse" and "PostToolUseFailure" each get, beside what is there:
 *   { "matcher": "*", "hooks": [{ "type": "command",
 *     "command": "d=\"${CLAUDE_PROJECT_DIR:-$PWD}\"; test -f \"$d/.saen/agent-lock.mjs\" || exit 0; test -f \"$d/.saen/lock-sync.mjs\" || exit 0; exec node \"$d/.saen/agent-lock.mjs\" watch",
 *     "timeout": 10, "onFailure": "block" }] }
 *
 * lock-sync.mjs came with the watch, so a repo or worktree still on an older kit (whose lock has no `watch`) runs
 * nothing and prints nothing. Sync every repo and worktree before adding these entries.
 *
 * (Checked against code.claude.com/docs/en/hooks on 2026-12-15: "*" matches every tool; PostToolUse runs only after a
 * call that succeeded, PostToolUseFailure after one that failed, so both are needed; a hook's input holds tool_use_id.)
 * Before each call it keeps the SHA-256 and the bytes of every judge file of the call's repo (the worktree of the
 * payload's cwd, and the repo's main checkout when that is another folder) and of ~/.claude/settings.json and
 * ~/.claude/settings.local.json, under the call's tool_use_id; after the call it reads them again. A file that changed
 * during the call is put back from the copy, unless the story of the cwd's worktree owns it (R13, as for an edit) or
 * its new bytes are the file as committed on the default ref or on a local integration branch (a merge, a pull, a
 * switch of branch). The call then gets exit 2 with one line, an owner-only line goes to
 * <state dir>/guard-refusals.jsonl (C1: { time, repo, guard, key, ms, line, ownerOnly: true }), and the bytes found are
 * kept for the owner. This catches any tool and any program: `node -e`, a script file, `git apply`, `git stash pop`,
 * `tar`, `npx saenlabs-kit sync`, an MCP server's write. One exception (story 112.29): in the integration worktree
 * of an approved epic, a change to the kit lock and its root copies that matches the kit source committed there stands
 * and is logged in changes.jsonl; in such an epic's story worktree a lock change is put back, story or not
 * (lock-sync.mjs, beside this script, says the rules; without it there is no exception); a repo whose default branch
 * holds no kit source is synced by the owner only. In a Claude settings file only `permissions.allow` and
 * `permissions.additionalDirectories` may change (Claude Code adds to them when the owner answers "don't ask again");
 * everything else in it is compared and put back.
 *
 * AFTER READY (kit 1.9.4, story 115.1). A judge-file write this lock or the watch would refuse goes to
 * agent-lock-ready.mjs (run, not imported; its header has the rules): on an epic's branch with the owner's Ready,
 * .saen/process.json and judgeFiles' JSON data may change, logged; any other is refused, "added to the end list; carry
 * on without it", and logged there. The watch takes integration branches from the default ref only.
 *   Its store: <state dir>/check-records/judge-watch/ (the state dir is $SAEN_STATE_DIR, else ~/.saen-kit), folders
 * 0700 and files 0600: good/<top hash>.json (the last-known-good hashes of each folder), calls/<tool_use_id>.json (the
 * hashes before a call), blobs/<sha256> (the bytes, by hash) and changes.jsonl (each change seen, with where it was
 * seen). A change seen BEFORE a call (made between calls: by the owner, by Claude Code, by git in the owner's terminal,
 * or by a program left running) is taken as good and logged in changes.jsonl, never put back: the watch cannot tell
 * the owner's hand from an agent's there. After a call with no copy from before it (its PreToolUse cut off, no
 * tool_use_id, a result too large to read), the last-known-good hashes stand in for the copy and the change is put back.
 *   So the owner changes a judge file between an agent's calls. A change the owner makes while an agent's call runs
 * is put back like an agent's; its bytes stay in blobs/ and the refusal line names that copy.
 *   What the watch does not catch: a change made, used and put back inside one call; a program left running that
 * changes a file between two calls (it is logged at the next call, after it may have been used); a change committed
 * in the same call that makes it (the work tree is put back, the commit stays for review) and then merged into an
 * integration branch; a judge pattern that starts with a glob (`**` or `*`), which it cannot list; a folder outside
 * the cwd's worktree and the main checkout (another linked worktree). File modes are not a boundary either: the
 * owner's `chattr +i` (root) on a judge file is the only change an agent cannot undo.
 *
 * WHAT IT REFUSES
 *   Commands (Bash, and Monitor with a command). The text is read into words by Bash's quoting rules ($'…' escapes
 *   read), cut at ; && || | & and newlines, and read again inside $(…), backticks, `bash -c` text, `eval`, a heredoc
 *   or here-string given to a shell (also as /dev/stdin), a function body, the text of flock -c, script -c and watch,
 *   and a command find -exec runs; through the wrappers (env, sudo, xargs, nohup, timeout, time -p, command, exec,
 *   coproc, flock, strace, …) and after leading NAME=value words:
 *   - a merge: `gh pr merge` in any form; `gh api` to /merges or /pulls/<n>/merge; a write (-X other than GET, or
 *     -f/-F/--input) to a path with /rulesets or /protection (deleting a rule is a way to merge past it, R14); a
 *     graphql call whose text holds mergePullRequest, enablePullRequestAutoMerge or mergeBranch; the same after
 *     api.github.com in curl or wget; an approval (`gh pr review --approve` or -a, or an APPROVE review through the
 *     API; a review with --comment or --request-changes is not one, whatever its body);
 *     a write through the API to a commit status or check run;
 *   - a push to the default branch (main, master, and the branch refs/remotes/origin/HEAD names) in any refspec form,
 *     --mirror, --all, --branches, --prune, and a push with no refspec; a push of HEAD or @ after a command in the
 *     same text that may change the branch HEAD names (checkout, switch, rebase, bisect, pull, branch -m,
 *     symbolic-ref HEAD, stash branch, worktree add, gh pr checkout); a write through the API to git/refs or
 *     contents; a refspec that names a
 *     story branch (story/…), and any push from a story worktree (a linked worktree on a story/… branch): builders
 *     never push;
 *   - a write to the refs the default branch is read from: git update-ref, symbolic-ref, fetch and push to
 *     refs/remotes/*, also by a short name git reads as one (remotes/origin/main; for a push, origin/main when
 *     refs/remotes/origin/main is there), update-ref of refs/heads/<default branch> and a fetch into it (main,
 *     heads/main), a fetch destination or --refmap it cannot read, and `git remote set-head` other than --auto. A
 *     fetch word with only a source writes FETCH_HEAD, so it may hold a variable (`fetch origin "$BASE"`);
 *   - a move or removal of the default branch or an integration branch (a name that fits integrationBranch from the
 *     default ref's committed .saen/process.json or the disk copy; L8(b), since 1.6): git update-ref of its ref
 *     (also -d, -m, --no-deref, and update-ref HEAD while it is checked out), git branch -f / --force (and -f in a
 *     group), -C, -M, -d, -D, --delete (down to --d) and -m of it, git checkout -B, git switch -C / --force-create
 *     and git worktree add -B of it, a fetch or git pull destination naming it (also a glob destination that may
 *     write any branch, such as refs/heads/feature/*), git symbolic-ref that writes or deletes its ref, and git push .
 *     (the repo itself) into it. Creating it, merging into it and pushing it to origin are allowed; a rewrite goes
 *     onto a new branch name. A word it cannot know in git branch (unless it lists), git switch or git worktree add
 *     is refused;
 *   - a hook skip: --no-verify and its shortenings down to --no-v on any git verb, `git commit -n`, any HUSKY*=,
 *     SKIP_*= or GIT_CONFIG*= assignment or export, `git -c` with core.hooksPath (except on the read-only verbs the
 *     kit's PR skills run with hooks off: fetch, switch, rev-parse, cat-file, show, ls-tree, diff), alias.*,
 *     include.* or includeIf.*, and `git config` that sets the hooks path or an alias;
 *   - a write to a judge file: an output redirect to one, or a judge path (or a folder that may hold one) as an
 *     argument of cp, mv, rm, ln, tee, install, truncate, chmod, sed -i, perl -i (also -0pi, -lpi), dd of=,
 *     git checkout, git restore, git rm or git mv, or as the start folder of a find that deletes or runs a writer
 *     (unless each name filter of a find with no -o, !, or parentheses comes before the write and fits no judge
 *     file there); `git init` or `git clone` that makes a repo in a folder that may hold a judge file (an inner
 *     repo would hide it): the folder named, or the current one after cd, -C, env -C or sudo -D, a value of
 *     GIT_DIR, GIT_WORK_TREE or GIT_COMMON_DIR, or --separate-git-dir; one it cannot tell is refused too;
 *   - an interpreter (node, nodejs, bun, deno, python, python3, pypy, ruby, perl, php, lua, osascript) whose script
 *     text (-e, --eval, -p, --print, -c, php's -r, `deno eval`, or the text given on stdin by a heredoc, a here-string,
 *     or a pipe from echo or printf) names a judge path or its file name and holds a word that writes (write, append,
 *     copy, rename, unlink, remove, open with w, a or x, exec, spawn, system, …): letter case folded, and joins between
 *     string literals taken out first ('a'+'b', "a" "b", 'a'.'b'), so a name cut in two is found. A script text it
 *     cannot read (a variable, $(…)) is refused. A read (no write word) is allowed. A script FILE run with a judge path
 *     as an argument is refused unless it is on the read-only list: the files the kit lock lists whose bytes match
 *     the lock's hash (`node .saen/read-process.mjs …`, every kit script run by its own path). With a listed script, a
 *     file it loads first (-r, --require, --import, --loader, or NODE_OPTIONS) that is not listed is refused.
 *     `node --check <path>` and `node --test` are allowed;
 *   - a word it cannot know where it decides ($VAR, $(…), an unmatched glob in git's paths, eval of a variable, text
 *     piped to a shell, `base64 -d | sh`). Text it cannot read at all is refused only when it holds a word one of the
 *     rules is about.
 *   Edits (Edit, Write, MultiEdit, NotebookEdit, and any other tool but Read, Grep, Glob, LS and NotebookRead whose
 *   input has file_path or notebook_path). The path is made absolute from the payload's cwd, `..` removed, links
 *   resolved on the deepest part that exists. Refused: `~/.claude/settings.json` and `~/.claude/settings.local.json`,
 *   which no story owns; a path in a git repo (found with openRepo) that fits a judge pattern, unless a story owns
 *   it; every path in a repo whose settings are in error. Outside any git repo, a path is allowed.
 *
 * JUDGE PATTERNS of a repo: the union of `judgeFiles` from the default ref's committed `.saen/process.json` (the
 * branch refs/remotes/origin/HEAD names, falling back to refs/remotes/origin/main, R15) and from the disk copy; every
 * path the disk and committed `.saen/process-kit.lock.json` list (opt-in.mjs, which this script imports, among
 * them); and built-ins no setting removes: .saen/process.json, .saen/process-kit.lock.json, .saen/agent-lock.mjs,
 * .claude/settings.json, .claude/settings.local.json. A pattern fits a path by matchesPath from opt-in.mjs, with
 * letter case folded; this script has no matcher of its own.
 *
 * A JUDGE FILE A STORY OWNS (R13). A write to a judge path is allowed only when all of these hold; anything that
 * cannot be read, or that does not match exactly one story, is a refusal:
 *   - the payload's cwd is in a linked worktree of the path's repo (its .git is a file), not the main checkout;
 *   - that worktree's branch is story/<id>-<slug>;
 *   - exactly one epic folder docs/epics/<NN>-<slug>/ on the local branches named by the repo's integrationBranch
 *     (read from the default ref's committed settings, {NN} and {slug} filled from the folder) holds
 *     stories/STORY-<id>-*.md, and exactly one such file is on that folder's own integration branch;
 *   - that file, read from the integration branch's local ref and never from the work tree, lists the path in
 *     `## Files` (collision-check.mjs's rules: backticked spans outside parentheses; items starting `Read only` or
 *     `Not` skipped). So in the main checkout, where the coordinator works, every judge-file edit is refused.
 *
 * WHAT IT CATCHES, AND WHAT IT DOES NOT. It catches the direct forms an agent types by mistake or by habit; the
 * judge-file watch (above) then catches a judge file changed by any form, after the call, and puts it back. The
 * interpreter scan cannot catch: a script file written first and run second (./do.sh, `bash do.sh`, `node w.js`,
 * `python3 -c "exec(open('w.py').read())"`); a name built at run time from parts that are not literals
 * (String.fromCharCode, base64, a path read from a file or a folder listing, ['process','json'].join('.'),
 * process.env); a write word it does not list. Past both, a determined agent can still use what the watch's own
 * limits leave open (above), an alias or function from the shell profile or ~/.gitconfig, a tool that is not
 * hooked (an MCP server with GitHub write access), a repo made inside this one by a program other than git (mkdir
 * and cp of a .git folder, a tar or unzip), `git apply` or `patch` of a diff that touches a judge file, a variable
 * in a git fetch word that holds a `:` destination or an option, `git push` with the repo's own path (not `.`) as the
 * remote, `git reset` on a checked-out integration branch, `git rebase <upstream> <integration branch>` (it moves
 * that branch), a merge into the integration branch run in the main checkout (`git -C <main checkout> merge
 * story/…`, also from a story worktree; allowed by design: the lead merges stories there), `git reset` or
 * `git stash` that brings an old judge file back, a URL from a variable in curl or wget, or programs that write
 * judge files themselves (`npx saenlabs-kit sync`). It is a mistake lock, not a security boundary. What
 * closes it after 1.5: a separate bot login for agents with no merge or admin rights, and a branch rule that needs
 * the owner's review (decision 1); until then, branch protection and the owner's merge are the boundary.
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const MAX_INPUT = 1024 * 1024
const WATCH_INPUT = 16 * 1024 * 1024 // watch mode: a tool's whole result (an image, a PDF) comes after the call
const MAX_COMMAND = 128 * 1024
const MAX_PATH = 4096
const MAX_DEPTH = 20
const MAX_WORK = 4 * 1024 * 1024
const MAX_GLOB = 10000
const MAX_FILE = 1024 * 1024
const INPUT_MS = 5000
const GIT_MS = 3000

const REASONS = {
  payload: 'the hook input is not one this lock can check, so the call is refused.',
  internal: 'the check failed, so the call is refused.',
  unknown: 'this command holds a word the lock cannot know where it decides (a variable, $(…), a glob, eval, or text piped to a shell). Write it with literal words.',
  merge: 'agents do not merge or change branch rules: the owner merges pull requests.',
  main: 'pushing to the default branch, or a push that may reach it, is not allowed. Push a feature branch, naming its remote and branch.',
  movedHead: 'an earlier command in this text may change the branch HEAD names (checkout, switch, worktree add, …), so a push of HEAD or @ cannot be checked: name the branch (git push -u origin <branch>), or push in a call of its own.',
  where: 'the lock cannot tell where this git init or git clone makes its repo (a variable, $(…), a glob, GIT_DIR, --git-dir or a folder it cannot know): write the folder as a literal path.',
  storyPush: 'Builders never push story branches; the lead merges locally and pushes only the epic branch.',
  hooks: 'hooks and gates stay on: no --no-verify or -n, HUSKY, SKIP_*, GIT_CONFIG_*, hooks path or git alias. Fix what they report.',
  judge: 'this is a judge file: only a story worktree whose approved story lists it in ## Files may change it; otherwise the owner does.',
  userSettings: "Claude settings are the owner's to change.",
  settings: 'the settings of this repo are in error, so every edit in it is refused: the owner fixes .saen/process.json.',
  unsure: 'the lock cannot tell whether this path is a judge file, so the call is refused.',
  nestedRepo: 'a git repo made inside this repo would hide the judge files under it from the lock: make it outside the repo.',
  refs: 'the remote-tracking refs come from the remote with git fetch, and the default branch and the integration branches move only by a merge: agents do not set, reset or delete their refs. Put a rewrite on a new branch name, or the owner runs it.',
  status: 'agents do not post commit statuses or check runs: the checks post their own.',
  approve: 'agents do not approve pull requests: the owner reviews and merges.',
  endList: 'after Ready only .saen/process.json and judgeFiles JSON data may change: added to the end list; carry on without it.',
  watch: 'the judge-file watch cannot keep its copies in the state folder (check-records/judge-watch), so the call is refused: the owner fixes the folder.',
}
class Refusal extends Error {
  constructor(key) {
    super(key)
    this.key = key
  }
}
const refuse = (key) => {
  throw new Refusal(key)
}

// Markers inside a word's text. A command holding control characters is refused first, so none can be typed.
const VAR = '\x01' // a variable or ${…}: unknown text
const OUT = '\x02' // the output of $(…), backticks, <(…) or >(…)
const NAME = '\x03' // NAME + name + NAME: "$name", in the form text only

/** Set once opt-in.mjs is loaded: { SAFE_GIT, findTop, gitEnv, matchesPath, openRepo, pathPatternProblem, read… }. */
let kit
let grant // adopt-grant.mjs, in watch mode (118.11)

// ── the trigger: text the reader cannot read is refused only when it holds one of these ──

const TRIGGER_WORDS =
  /\b(git|gh|curl|wget|eval|cp|mv|rm|ln|tee|install|truncate|chmod|sed|perl|xargs|source|sh|bash|zsh|dash|ksh|fish|base64|export|declare|typeset|env|sudo)\b/
const TRIGGER_TEXT = ['push', 'merge', 'husky', 'skip_', 'git_config', 'hookspath', 'no-v', 'api.github', 'graphql', '>', '.saen', '.claude', '.github']
/** The text as the trigger reads it: no line continuation, quote or backslash, and in lower case. */
const plain = (text) => text.replaceAll('\\\n', '').replace(/['"\\]/g, '').toLowerCase()
function hasTrigger(text) {
  if (text.includes("$'") || text.includes('$"')) return true // text that ANSI-C quoting or a translation may turn into a trigger
  const t = plain(text)
  return TRIGGER_WORDS.test(t) || TRIGGER_TEXT.some((w) => t.includes(w))
}

// ── step 2: the words ───────────────────────────────────────────────────────

const IDENTIFIER_AHEAD = /[A-Za-z_][A-Za-z0-9_]*/y
const HEREDOC_END = /^[A-Za-z0-9_-]+$/

/**
 * A word: { value, form, raw, quoted, spans, glob, brace, nested, params }
 *   value   its text, quotes removed, with VAR and OUT for what can't be known
 *   form    the same, but "$name" keeps its name (for the hooks-off forms)
 *   raw     as typed, lines joined · lines: it holds a newline · quoted: any quote or backslash · spans: the text of each quoted part
 *   glob    an unquoted * ? [ or a leading ~ · brace: an unquoted { with a , or ..
 *   nested  the lists read inside it ({ tokens }) · params: the text of each ${…}
 * An operator token: { op, glued, target?, heredoc? }. A redirect's target is a word.
 */
class Reader {
  constructor(text, depth, budget, inSubstitution = false) {
    if (depth > MAX_DEPTH) refuse('unreadable')
    budget.work += text.length
    if (budget.work > MAX_WORK) refuse('unreadable')
    Object.assign(this, { text, depth, budget, inSubstitution, pos: 0 })
  }

  deeper() {
    if (++this.depth > MAX_DEPTH) refuse('unreadable')
  }

  /** A backslash-newline here would split an operator ($ and (, or < and <) that Bash joins again. */
  notSplit() {
    if (this.text.startsWith('\\\n', this.pos)) refuse('unreadable')
  }

  /** Reads to the end of the text, or to the `)` that closes a substitution. */
  list(closing = false) {
    const { text } = this
    const tokens = []
    const pending = [] // heredocs whose body starts after the next newline
    const parens = { open: [], patterns: 0 } // open: for each (, true when Bash may read its text as a pattern
    const before = this.inSubstitution
    this.inSubstitution = before || closing
    for (;;) {
      const c = text[this.pos]
      if (c === undefined) {
        if (closing || parens.open.length || pending.length) refuse('unreadable')
        this.inSubstitution = before
        return { tokens }
      }
      if (c === ' ' || c === '\t') this.pos++
      else if (text.startsWith('\\\n', this.pos)) this.pos += 2
      else if (c === '#') {
        // Inside a pattern's ( ), or after =~, Bash may not read this # as a comment.
        if (parens.patterns || tokens.at(-1)?.value === '=~') refuse('unreadable')
        const end = text.indexOf('\n', this.pos)
        this.pos = end < 0 ? text.length : end
      } else if (c === '\n') {
        this.pos++
        for (const h of pending.splice(0)) this.heredoc(h)
        tokens.push({ op: '\n' })
      } else if (c === '(') {
        this.pos++
        this.notSplit()
        if (text[this.pos] === '(') refuse('unreadable')
        const glued = this.pos > 1 && /[^\s;&|()<>]/.test(text[this.pos - 2]) // x( … ), @( … ), x=( … )
        const pattern = glued || tokens.at(-1)?.value === '=~'
        parens.open.push(pattern)
        if (pattern) parens.patterns++
        tokens.push({ op: '(' })
      } else if (c === ')') {
        this.pos++
        if (closing && !parens.open.length) {
          if (pending.length) refuse('unreadable')
          this.inSubstitution = before
          return { tokens }
        }
        if (parens.open.pop()) parens.patterns--
        tokens.push({ op: ')' })
      } else if (c === ';' || c === '&' || c === '|') {
        const next = text[this.pos + 1]
        if (c === '&' && next === '>') this.redirect(tokens, pending, parens, '&')
        else {
          const op = next === c || (c === '|' && next === '&') ? c + next : c
          this.pos += op.length
          tokens.push({ op })
        }
      } else if ((c === '<' || c === '>') && text[this.pos + 1] !== '(') this.redirect(tokens, pending, parens, '')
      else {
        const word = this.word()
        if (pending.length && word.lines) refuse('unreadable')
        const next = text[this.pos]
        if ((next === '<' || next === '>') && /^\d+$/.test(word.raw) && text[this.pos + 1] !== '(') this.redirect(tokens, pending, parens, word.raw)
        else tokens.push(word)
      }
    }
  }

  redirect(tokens, pending, parens, fd) {
    const { text } = this
    if (fd === '&') this.pos++
    const first = text[this.pos++]
    this.notSplit()
    let op = first
    const longer = first === '<' ? ['<<<', '<<-', '<<', '<&', '<>'] : ['>>', '>&', '>|']
    const found = longer.find((o) => text.startsWith(o, this.pos - 1))
    if (found) {
      op = found
      this.pos += found.length - 1
      this.notSplit()
    }
    while (text[this.pos] === ' ' || text[this.pos] === '\t' || text.startsWith('\\\n', this.pos)) this.pos += text[this.pos] === '\\' ? 2 : 1
    if (text[this.pos] === undefined || /[\n;&|()#]/.test(text[this.pos])) refuse('unreadable')
    const target = this.word()
    if (!target.raw || (pending.length && target.lines)) refuse('unreadable')
    const token = { op: fd + op, redirect: true, target }
    if (op === '<<' || op === '<<-') {
      if (parens.patterns || !HEREDOC_END.test(target.value)) refuse('unreadable')
      token.heredoc = { end: target.value, quoted: target.quoted, tabs: op === '<<-', body: '', nested: [], params: [] }
      pending.push(token.heredoc)
    }
    tokens.push(token)
  }

  /** The body of a heredoc, from this position to its end line. */
  heredoc(h) {
    const { text } = this
    const lines = []
    for (;;) {
      if (this.pos >= text.length) refuse('unreadable')
      let line = ''
      for (;;) {
        let end = text.indexOf('\n', this.pos)
        if (end < 0) end = text.length
        const part = text.slice(this.pos, end)
        this.pos = Math.min(end + 1, text.length)
        // With an unquoted end word, Bash joins a line that ends in an odd number of backslashes to the next one.
        let slashes = 0
        while (part[part.length - 1 - slashes] === '\\') slashes++
        if (h.quoted || slashes % 2 === 0 || end === text.length) {
          line += part
          break
        }
        line += part.slice(0, -1)
      }
      if (h.tabs) line = line.replace(/^\t+/, '')
      if (line === h.end) break
      // Older Bash versions end a heredoc inside $(…) at `EOF)`.
      if (this.inSubstitution && line.startsWith(h.end) && line.slice(h.end.length).trimStart().startsWith(')')) refuse('unreadable')
      lines.push(line)
    }
    // The newline after the end line still separates commands.
    if (this.text[this.pos - 1] === '\n') this.pos--
    h.body = lines.join('\n')
    if (h.quoted) return
    const inner = new Reader(h.body, this.depth + 1, this.budget, true)
    const word = newWord()
    inner.expansions(word, null)
    h.body = word.value
    h.nested = word.nested
    h.params = word.params
  }

  word() {
    const { text } = this
    const word = newWord()
    const start = this.pos
    let subscript = false // inside name[…], which Bash reads to its ] whatever it holds
    let name = true // the text so far could still be a name: checked one character at a time, not read again
    let open = false
    let comma = false
    for (;;) {
      const c = text[this.pos]
      if (c === undefined || ' \t\n;&|()'.includes(c)) break
      const atName = name && this.pos > start
      name = name && /[A-Za-z_]/.test(c) || (atName && /\d/.test(c))
      if (c === '<' || c === '>') {
        if (text[this.pos + 1] !== '(') break
        this.pos++
        this.substitution(word, c === '>')
      } else if (c === '\\') {
        this.pos += 2
        if (this.pos > text.length) refuse('unreadable')
        if (text[this.pos - 1] !== '\n') {
          word.quoted = true
          add(word, text[this.pos - 1])
        }
      } else if (c === "'") {
        const end = text.indexOf("'", this.pos + 1)
        if (end < 0) refuse('unreadable')
        word.quoted = true
        word.spans.push(text.slice(this.pos + 1, end))
        add(word, text.slice(this.pos + 1, end))
        this.pos = end + 1
      } else if (c === '"') {
        word.quoted = true
        const from = word.value.length
        this.pos++
        this.expansions(word, '"')
        word.spans.push(word.value.slice(from))
      } else if (c === '$') this.dollar(word, false, true)
      else if (c === '`') this.backticks(word, false)
      else {
        if (c === '[' && atName) subscript = true
        else if (c === ']') subscript = false
        if (c === '*' || c === '?' || c === '[' || (c === '~' && this.pos === start)) word.glob = true
        if (c === '{') open = true
        else if (open && (c === ',' || text.startsWith('..', this.pos))) comma = true
        add(word, c)
        this.pos++
      }
    }
    if (subscript) refuse('unreadable')
    word.brace = open && comma
    const typed = text.slice(start, this.pos)
    word.lines = typed.includes('\n')
    word.raw = typed.replaceAll('\\\n', '') // Bash joins the lines before it looks for a keyword
    if (this.inSubstitution && word.raw === 'case') refuse('unreadable')
    return word
  }

  /** Text in which only \, $ and backticks are special: "…" (quote is '"') or a heredoc body (quote is null). */
  expansions(word, quote) {
    const { text } = this
    for (;;) {
      const c = text[this.pos]
      if (c === undefined) {
        if (quote) refuse('unreadable')
        return
      }
      if (c === quote) {
        this.pos++
        return
      }
      if (c === '\\') {
        const next = text[this.pos + 1]
        if (next === undefined && quote) refuse('unreadable')
        if (next !== '\n') add(word, next !== undefined && ('$`\\'.includes(next) || next === quote) ? next : c + (next ?? ''))
        this.pos += 2
      } else if (c === '$') this.dollar(word, true)
      else if (c === '`') this.backticks(word, quote === '"')
      else {
        add(word, c)
        this.pos++
      }
    }
  }

  /** At a `$`. `ansi`: in a word's own text, where $'…' is ANSI-C quoting. */
  dollar(word, inText, ansi = false) {
    const { text } = this
    this.pos++
    this.notSplit()
    const c = text[this.pos]
    if (c === '(') return this.substitution(word)
    if (c === "'" && ansi) return this.ansiC(word)
    if (c === '[' || (!inText && (c === "'" || c === '"'))) refuse('unreadable')
    if (c === '{') return this.parameter(word)
    IDENTIFIER_AHEAD.lastIndex = this.pos
    const name = IDENTIFIER_AHEAD.exec(text)?.[0]
    if (name) {
      this.pos += name.length
      word.value += VAR
      word.form += inText ? NAME + name + NAME : VAR
    } else if (c !== undefined && /[0-9@*#?$!-]/.test(c)) {
      this.pos++
      add(word, VAR)
    } else add(word, '$')
  }

  /**
   * $'…', at its quote: the text with Bash's escapes read (L7). A control character other than a tab or a newline, a
   * \c escape, or a byte over 0x7f written as octal or hex cannot be read for certain.
   */
  ansiC(word) {
    const { text } = this
    const simple = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' }
    let out = ''
    let i = this.pos + 1
    for (;;) {
      const c = text[i]
      if (c === undefined) refuse('unreadable')
      if (c === "'") break
      if (c !== '\\') {
        out += c
        i++
        continue
      }
      const e = text[i + 1]
      let m
      if (e === undefined || e === 'c') refuse('unreadable')
      if (Object.hasOwn(simple, e)) {
        out += simple[e]
        i += 2
      } else if ((m = /^[0-7]{1,3}/.exec(text.slice(i + 1, i + 4)))) {
        const code = parseInt(m[0], 8)
        if (code > 0x7f) refuse('unreadable')
        out += String.fromCharCode(code)
        i += 1 + m[0].length
      } else if (e === 'x' && (m = /^[0-9A-Fa-f]{1,2}/.exec(text.slice(i + 2, i + 4)))) {
        const code = parseInt(m[0], 16)
        if (code > 0x7f) refuse('unreadable')
        out += String.fromCharCode(code)
        i += 2 + m[0].length
      } else if ((e === 'u' || e === 'U') && (m = (e === 'u' ? /^[0-9A-Fa-f]{1,4}/ : /^[0-9A-Fa-f]{1,8}/).exec(text.slice(i + 2, i + 10)))) {
        const code = parseInt(m[0], 16)
        if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) refuse('unreadable')
        out += String.fromCodePoint(code)
        i += 2 + m[0].length
      } else {
        out += `\\${e}`
        i += 2
      }
    }
    if (HIDDEN.test(out)) refuse('unreadable')
    this.pos = i + 1
    word.quoted = true
    word.spans.push(out)
    add(word, out)
  }

  /** At the `(` of $(…), <(…) or >(…). */
  substitution(word, output = false) {
    this.pos++
    this.notSplit()
    if (this.text[this.pos] === '(') refuse('unreadable')
    this.deeper()
    const nested = this.list(true)
    this.depth--
    word.nested.push({ ...nested, output })
    add(word, OUT)
  }

  backticks(word, inQuotes) {
    const end = this.text.indexOf('`', this.pos + 1)
    if (end < 0 || this.text[end - 1] === '\\') refuse('unreadable')
    const inner = this.text.slice(this.pos + 1, end).replace(inQuotes ? /\\([$\\"])/g : /\\([$\\])/g, '$1')
    word.nested.push(new Reader(inner, this.depth + 1, this.budget, true).list())
    this.pos = end + 1
    add(word, OUT)
  }

  /** ${…}, at its `{`: Bash ends it at the first } that isn't escaped or inside something else. */
  parameter(word) {
    const { text } = this
    this.pos++
    const inside = newWord()
    this.deeper()
    for (;;) {
      const c = text[this.pos]
      if (c === undefined || c === "'" || c === '"') refuse('unreadable')
      if (c === '}') break
      if ((c === '<' || c === '>') && text[this.pos + 1] === '(') refuse('unreadable')
      if (c === '\\') {
        if (text[this.pos + 1] !== '\n') add(inside, text[this.pos + 1] ?? '')
        this.pos += 2
      } else if (c === '$') this.dollar(inside, false)
      else if (c === '`') this.backticks(inside, false)
      else {
        add(inside, c)
        this.pos++
      }
    }
    this.depth--
    this.pos++
    word.nested.push(...inside.nested)
    word.params.push(inside.value, ...inside.params)
    add(word, inside.value.includes(OUT) ? OUT : VAR)
  }
}
const newWord = () => ({ value: '', form: '', raw: '', lines: false, quoted: false, spans: [], glob: false, brace: false, nested: [], params: [] })
function add(word, text) {
  word.value += text
  word.form += text
}

// ── step 3: the commands ────────────────────────────────────────────────────

const KEYWORDS = new Set('if then elif else fi for while until do done case in esac function select time !'.split(' '))
const NAME_FIRST = new Set(['for', 'select', 'case', 'function']) // the words after these are names, not a program
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish'])
const WRITERS = new Set(['cp', 'mv', 'rm', 'ln', 'tee', 'install', 'truncate', 'chmod'])
const SETTERS = new Set(['export', 'declare', 'typeset', 'local', 'readonly'])
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/
/** The variables that tell git where a repo or its work tree is (N4). */
const GIT_PLACE = /^(GIT_DIR|GIT_WORK_TREE|GIT_COMMON_DIR)\+?=/
/** Each wrapper: its short options that take a value, and its long ones that take the next word as a value. */
const WRAPPERS = {
  sudo: ['ughpCDrtTU', ['--user', '--group', '--host', '--prompt', '--chdir', '--role', '--type', '--close-from', '--other-user']],
  doas: ['uC', []],
  env: ['uCP', ['--unset', '--chdir']],
  xargs: ['IinPdLsEa', ['--max-args', '--max-procs', '--delimiter', '--max-lines', '--arg-file', '--eof', '--replace', '--max-chars']],
  exec: ['a', []],
  nohup: ['', []],
  command: ['', []],
  builtin: ['', []],
  time: ['fo', ['--format', '--output']],
  timeout: ['sk', ['--signal', '--kill-after']],
  nice: ['n', ['--adjustment']],
  ionice: ['cnp', ['--class', '--classdata', '--pid']],
  stdbuf: ['ioe', ['--input', '--output', '--error']],
  setsid: ['', []],
  coproc: ['', []],
  strace: ['abeEIoOpPsSuUX', ['--output', '--trace', '--signal', '--status', '--string-limit', '--user', '--attach', '--env']],
  flock: ['wE', ['--wait', '--timeout', '--conflict-exit-code']],
  watch: ['n', ['--interval']],
}

const isLiteral = (w) => w !== undefined && !w.glob && !w.brace && !w.value.includes(VAR) && !w.value.includes(OUT)
const known = (w) => w !== undefined && !w.value.includes(VAR) && !w.value.includes(OUT)
const programName = (w) => (w.glob || w.brace ? '' : w.value.slice(w.value.lastIndexOf('/') + 1).toLowerCase())
const fold = (text) => text.toLowerCase().toUpperCase()

/** Cuts a list into simple commands: { words, redirects, keyword }. */
function cutCommands({ tokens }) {
  const cmds = []
  let cmd
  const start = (keyword = '') => {
    cmd = { words: [], redirects: [], keyword }
    cmds.push(cmd)
  }
  start()
  for (const t of tokens) {
    if (t.op !== undefined && !t.redirect) {
      const before = cmd
      start()
      if (t.op === '|' || t.op === '|&') cmd.pipedFrom = before // the command whose output this one reads (112.4)
    } else if (t.redirect) cmd.redirects.push(t)
    else if (!cmd.words.length && !cmd.redirects.length && (KEYWORDS.has(t.raw) || t.raw === '{' || t.raw === '}')) start(t.raw)
    else cmd.words.push(t)
  }
  return cmds
}

function checkText(text, ctx) {
  if (ctx.depth > MAX_DEPTH) refuse('unreadable')
  checkList(new Reader(text, ctx.depth, ctx.budget).list(), ctx)
}

function checkList(list, ctx) {
  const cmds = cutCommands(list)
  ctx.budget.work += cmds.length
  if (ctx.budget.work > MAX_WORK) refuse('unreadable')
  for (const cmd of cmds) checkCommand(cmd, ctx)
}

const deeper = (ctx) => ({ ...ctx, depth: ctx.depth + 1 })

function checkCommand(cmd, ctx) {
  const { words, redirects } = cmd
  // What runs inside it runs too, whatever the command is.
  for (const w of [...words, ...redirects.map((r) => r.target)]) for (const n of w.nested) checkList(n, deeper(ctx))
  for (const r of redirects) if (r.heredoc) for (const n of r.heredoc.nested) checkList(n, deeper(ctx))
  for (const r of redirects) checkRedirect(r, ctx)
  if (cmd.keyword === 'function') {
    // `function name { body; }`: the words after the name start the body's first command (L7)
    if (ctx.depth > MAX_DEPTH) refuse('unreadable')
    let i = 1
    let keyword = ''
    while (i < words.length && (KEYWORDS.has(words[i].raw) || words[i].raw === '{' || words[i].raw === '}')) keyword = words[i++].raw
    if (i < words.length) checkCommand({ words: words.slice(i), redirects: [], keyword }, deeper(ctx))
    return
  }
  if (NAME_FIRST.has(cmd.keyword)) return

  let at = 0
  // `time -p cmd` and `time -- cmd`: Bash's time keyword takes only these (L7)
  if (cmd.keyword === 'time') while (at < words.length && /^(-p|--)$/.test(words[at].value)) at++
  let viaXargs = false
  for (;;) {
    for (; at < words.length && ASSIGNMENT.test(words[at].raw); at++) checkName(/^[A-Za-z_][A-Za-z0-9_]*/.exec(words[at].raw)[0])
    if (at >= words.length) {
      // GIT_DIR=x on its own sets it for later commands when it is already exported
      for (const w of words) if (GIT_PLACE.test(w.raw)) ctx.env.gitPlace = true
      for (const w of words) if (/^NODE_OPTIONS\+?=/.test(w.raw)) setNodeOptions(w, ctx)
      return
    }
    if (!isLiteral(words[at])) {
      if (words[at].raw.startsWith('~') && known(words[at])) break // ~/bin/x: a program, not a guarded one
      refuse('unreadable')
    }
    const name = programName(words[at])
    if (!Object.hasOwn(WRAPPERS, name)) break
    if (name === 'xargs') viaXargs = true
    const from = at + 1
    at = skipWrapper(name, words, from)
    // env -C dir and sudo -D dir run the command in another folder (N4)
    const dir = wrapperFolder(name, words.slice(from, at))
    if (dir !== null) ctx = { ...ctx, folders: dir === undefined ? { list: [], unknown: true } : gitFolders(ctx.folders, dir) }
    if (name === 'coproc') {
      // coproc NAME { …; }: the body starts after the brace
      if (words[at]?.raw === '{') at++
      else if (words[at + 1]?.raw === '{') at += 2
    } else if (name === 'flock') {
      at++ // the lock file
      if (/^(-c|--command)$/.test(words[at]?.value ?? '')) return shellText(words[at + 1], ctx)
    } else if (name === 'watch') {
      // watch runs its words joined, through sh -c; with -x it runs them as they are
      const exec = words.slice(0, at).some((w) => /^(-[a-z]*x[a-z]*|--exec)$/.test(w.value))
      if (!exec) return shellText(joined(words.slice(at)), ctx)
    }
  }
  const name = programName(words[at])
  const args = words.slice(at + 1)

  if (name === 'cd' || name === 'pushd') changeFolder(args, ctx)
  else if (name === 'git' || name.startsWith('git-')) checkGit(words, at, ctx, viaXargs)
  else if (name === 'gh') checkGh(args, viaXargs, ctx)
  else if (name === 'curl' || name === 'wget') checkHttp(args)
  else if (SHELLS.has(name)) checkShell(args, cmd, ctx)
  else if (name === 'eval') {
    if (!args.every(known)) refuse('unknown')
    checkText(args.map((w) => w.value).join(' '), deeper(ctx))
  } else if (name === 'source' || name === '.') {
    if (!args.every(known)) refuse('unreadable')
  } else if (SETTERS.has(name)) {
    for (const w of args) {
      if (w.value.startsWith('-')) continue
      const set = /^[^=+[]*/.exec(w.value)[0]
      checkName(set)
      if (GIT_PLACE.test(`${set}=`)) ctx.env.gitPlace = true
      if (set === 'NODE_OPTIONS') setNodeOptions(w, ctx)
    }
  } else if (name === 'script') {
    const text = optionValue(args, 'c', '--command', 'EIOBTm')
    if (text !== null) shellText(text, ctx)
  } else if (name === 'dd') {
    if (viaXargs || !args.every(known)) refuse('unknown')
    for (const w of args) if (w.value.startsWith('of=')) checkPathWord({ ...w, raw: w.raw.slice(3), value: w.value.slice(3) }, ctx)
  } else if (name === 'find') checkFind(args, ctx, viaXargs)
  else if (WRITERS.has(name) || ((name === 'sed' || name === 'perl') && inPlace(name, args))) {
    if (viaXargs) refuse('unknown')
    checkPathArgs(args, ctx)
  }
  if (INTERPRETER.test(name)) checkInterpreter(name, words, at, cmd, ctx)
}

// ── interpreters (kit 1.8.8, story 112.4) ───────────────────────────────────

const INTERPRETER = /^(node|nodejs|bun|deno|(python|pypy)[0-9.]*|ruby|perl|php|lua[0-9.]*|luajit|osascript)$/
/**
 * Each family: its options that take the script text (long, and short letters that may end a group), the options whose
 * value is a file it loads first, and the other options that take the next word as a value.
 */
const FAMILIES = {
  node: { inline: ['--eval', '--print'], letters: 'ep', glued: '', preload: ['-r', '--require', '--import', '--loader', '--experimental-loader'], value: ['--input-type', '--env-file', '-C', '--conditions', '--title', '--stack-size', '--test-reporter', '--test-reporter-destination', '--test-name-pattern'] },
  python: { inline: [], letters: 'c', glued: 'WX', preload: [], value: ['-W', '-X', '-Q'] },
  ruby: { inline: [], letters: 'e', glued: 'rICEF', preload: ['-r'], value: ['-I', '-C', '-E', '-F'] },
  perl: { inline: [], letters: 'eE', glued: 'MmI', preload: [], value: ['-I', '-M', '-m'] },
  php: { inline: [], letters: 'r', glued: 'd', preload: [], value: ['-d', '-c'] },
  lua: { inline: [], letters: 'e', glued: 'l', preload: ['-l'], value: [] },
  osascript: { inline: [], letters: 'e', glued: '', preload: [], value: ['-l', '-s'] },
}
const familyOf = (name) =>
  /^(node|nodejs|bun|deno)$/.test(name) ? 'node' : /^(python|pypy)/.test(name) ? 'python' : /^lua/.test(name) ? 'lua' : name
/** A word in a script text that writes, removes, moves or runs something (on the text in lower case). */
const WRITE_WORD =
  /write|append|copy|copyfile|rename|unlink|remove|delete|truncate|symlink|linksync|\.link\(|chmod|chown|utimes|shutil|move|\bmv\b|\bcp(sync)?\s*\(|\brm(sync|dir|tree)?\s*\(|os\.replace|exec|spawn|system|popen|subprocess|child_process|fileutils|put_contents|fopen|shell script|createwritestream|['"`]\s*>|['"`][rwaxbt]{0,2}[wax+][rwaxbt+]{0,2}['"`]/
/** The text with joins between string literals taken out: 'a'+'b', "a" . "b", 'a'..'b', "a" "b" (DW-2). */
const joinLiterals = (text) => text.toLowerCase().replace(/['"`]\s*(?:\+|\.{1,2})?\s*['"`]/g, '')

/**
 * node, python, ruby, perl, php, lua and osascript (see WHAT IT REFUSES): the script text, a script file given a judge
 * path, and a file loaded before a listed script. The judge-file watch catches what this cannot read.
 */
function checkInterpreter(name, words, at, cmd, ctx) {
  const family = familyOf(name)
  const f = FAMILIES[family]
  const args = words.slice(at + 1)
  const texts = []
  const preloads = []
  let checkOnly = false
  let stdin = false
  for (const w of words.slice(0, at)) {
    if (!/^NODE_OPTIONS\+?=/.test(w.raw)) continue
    if (!known(w)) preloads.push(null)
    else preloads.push(...preloadsIn(w.value.slice(w.value.indexOf('=') + 1).split(/\s+/)))
  }
  if (ctx.env.nodeOptions && family === 'node') preloads.push(...ctx.env.nodeOptions)
  let i = 0
  if (name === 'deno') {
    const sub = args[0]?.value
    if (sub === 'eval') texts.push(args[1] ?? refuse('unknown'))
    i = sub === 'eval' ? args.length : sub === 'run' ? 1 : 0
  }
  for (; i < args.length; i++) {
    const w = args[i]
    const v = w.value
    if (!v.startsWith('-') || texts.length) break
    if (!known(w)) refuse('unknown')
    if (v === '-') {
      stdin = true
      break
    }
    if (v === '--') {
      i++
      break
    }
    const eq = v.startsWith('--') ? v.indexOf('=') : -1
    const option = eq > 0 ? v.slice(0, eq) : v
    const glued = eq > 0 ? { ...w, value: v.slice(eq + 1) } : null
    if (f.inline.includes(option)) texts.push(glued ?? args[++i] ?? refuse('unknown'))
    else if (f.preload.includes(option)) preloads.push(...preloadsIn([glued ? glued.value : args[++i]?.value ?? null]))
    else if (family === 'node' && /^(--check|-c|--test)$/.test(v)) checkOnly = true
    else if ((family === 'python' && v === '-m') || (family === 'php' && v === '-f')) {
      i++ // the module or the script file: run as a script that is not on the read-only list
      break
    } else if (f.value.includes(option)) i += glued ? 0 : 1
    else if (v.length > 2 && f.glued.includes(v[1])) continue // a value glued to its letter: -MFile::Copy, -rjson
    else if (/^-[A-Za-z0-9]/.test(v)) {
      // a group of short letters: the first that takes the text ends the group (-pe, -Bc, -lne, python's -cprint(1))
      for (let k = 1; k < v.length; k++) {
        if (!f.letters.includes(v[k])) continue
        const rest = v.slice(k + 1)
        texts.push(rest && !(family === 'node' && /^[ep]+$/.test(rest)) ? { ...w, value: rest } : (args[++i] ?? refuse('unknown')))
        break
      }
    }
  }
  if (checkOnly) return
  // after the text come its arguments; otherwise the script (or `-`) is at i, and its arguments after it
  const rest = args.slice(texts.length ? i : i + 1)
  const fromStdin = !texts.length && (stdin || i >= args.length || /^\/dev\/(stdin|fd\/0)$/.test(args[i]?.value ?? ''))
  if (fromStdin) texts.push(...stdinTexts(cmd))
  const names = texts.length ? judgeNames(ctx) : []
  for (const t of texts) {
    if (!known(t)) refuse('unknown')
    const plainText = joinLiterals(t.value)
    if (!WRITE_WORD.test(plainText)) continue
    if (names.some((n) => plainText.includes(n))) refuse('judge')
    if (rest.some((w) => judgeArgument(w, ctx))) refuse('judge') // the text is given a judge path to write
  }
  if (texts.length || stdin || i >= args.length) return
  const script = args[i]
  const listed = readOnly(script, ctx)
  if (!listed && rest.some((w) => judgeArgument(w, ctx))) refuse('judge')
  if (listed && preloads.some((p) => p === null || !readOnly({ ...newWord(), raw: p, value: p }, ctx))) refuse('judge')
}

/** NODE_OPTIONS set by a word (`NODE_OPTIONS=v`, `+=v`, or the bare name): the files it preloads, null where unknown. */
function setNodeOptions(w, ctx) {
  const eq = w.value.indexOf('=')
  const files = eq < 0 || !known(w) ? [null] : preloadsIn(w.value.slice(eq + 1).split(/\s+/).filter(Boolean))
  ctx.env.nodeOptions = w.value[eq - 1] === '+' ? [...(ctx.env.nodeOptions ?? []), ...files] : files
}
/** The files among the values of -r, --require, --import, --loader (a package name is not a file); null when unknown. */
function preloadsIn(values) {
  const files = []
  for (let k = 0; k < values.length; k++) {
    let v = values[k]
    if (v === null || v === undefined) {
      files.push(null)
      continue
    }
    const option = /^(-r|--require|--import|--loader|--experimental-loader)(=(.*))?$/.exec(v)
    if (option && values !== undefined && option[3] === undefined && values.length > 1) v = values[++k] ?? null
    else if (option) v = option[3] ?? null
    if (v !== null && (/^[./~]/.test(v) || /\.(m?js|cjs|m?ts|py|rb)$/.test(v))) files.push(v)
  }
  return files
}

/** The text a command reads on stdin: a heredoc, a here-string, or the words of echo or printf piped into it. */
function stdinTexts(cmd) {
  const texts = []
  for (const r of cmd.redirects.filter((x) => /^0?<(<-?|<<)?$/.test(x.op))) {
    if (r.heredoc) texts.push({ ...newWord(), value: r.heredoc.body })
    else if (r.op.endsWith('<<<')) texts.push(r.target)
  }
  const from = cmd.pipedFrom
  const program = from?.words.length ? programName(from.words[0]) : ''
  if (program === 'echo' || program === 'printf') {
    const words = from.words.slice(1)
    texts.push(words.every(known) ? { ...newWord(), value: words.map((w) => w.value).join(' ') } : { ...newWord(), value: VAR })
  }
  return texts
}

/** The judge paths of the repos the command may run in, in lower case: each literal path, its file name, and the
 * literal folder before a glob (`.github/workflows`). Names under 4 characters are left out. */
function judgeNames(ctx) {
  const names = new Set(['.claude/settings.json', '.claude/settings.local.json', 'settings.json', 'settings.local.json'])
  for (const c of ctx.folders.unknown ? [ctx.cwd] : ctx.folders.list) {
    let patterns = BUILT_IN
    try {
      const found = kit.findTop(c)
      if (found.ok) patterns = repoInfo(found.top).patterns
    } catch {
      // a repo it cannot read: the built-in names
    }
    for (const p of patterns) {
      const parts = p.toLowerCase().split('/')
      const firstGlob = parts.findIndex((x) => /[*?[]/.test(x))
      if (firstGlob < 0) names.add(parts.join('/'))
      else if (firstGlob > 0) names.add(parts.slice(0, firstGlob).join('/'))
      if (!/[*?[]/.test(parts.at(-1))) names.add(parts.at(-1))
    }
  }
  return [...names].filter((n) => n.length >= 4)
}

/** True when a literal word (or an option's =value) is a judge file a write to which is refused (not a folder). */
function judgeArgument(w, ctx) {
  if (!isLiteral(w)) return false
  const v = w.value.startsWith('-') ? (w.value.includes('=') ? w.value.slice(w.value.indexOf('=') + 1) : '') : w.value
  if (v === '' || (!isAbsolute(v) && ctx.folders.unknown)) return false
  for (const c of isAbsolute(v) ? ['/'] : ctx.folders.list) {
    const path = resolve(c, v)
    if (isFolder(path)) continue
    try {
      const reason = judgeVerdict(path, ctx)
      if (reason === 'judge' || reason === 'userSettings') return true
    } catch {
      return true // a path it cannot tell
    }
  }
  return false
}

/** DW-4/DW-11: a script on the read-only list, a file the repo's kit lock (on disk) lists whose bytes match its hash. */
function readOnly(w, ctx) {
  if (!isLiteral(w) || w.value.startsWith('~')) return false
  for (const c of isAbsolute(w.value) ? ['/'] : ctx.folders.unknown ? [] : ctx.folders.list) {
    const path = resolve(c, w.value)
    try {
      const found = kit.findTop(dirname(path))
      if (!found.ok) return false
      const rel = relative(found.top, resolveLinks(path)).split(sep).join('/')
      const lock = JSON.parse(readFileSync(join(found.top, LOCK_FILE), 'utf8')).files
      const want = isObject(lock) && typeof lock[rel] === 'string' ? lock[rel] : null
      if (want === null || want !== `sha256-${sha256(readFileSync(path))}`) return false
    } catch {
      return false
    }
  }
  return true
}
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** Text a program hands to a shell (flock -c, script -c, watch): read as commands. */
function shellText(word, ctx) {
  if (word === undefined || word === null || !known(word)) refuse('unknown')
  checkText(word.value, deeper(ctx))
}
const joined = (words) => (words.every(known) ? { ...newWord(), value: words.map((w) => w.value).join(' ') } : null)

/** The value of a short option (-c, also at the end of a group) or a long one (--command, --command=x) anywhere in the words. */
function optionValue(args, letter, long, valueLetters) {
  for (let i = 0; i < args.length; i++) {
    const v = args[i].value
    if (v === '--') return null
    if (!v.startsWith('-') || v === '-') continue
    if (!known(args[i])) refuse('unknown')
    if (v === long) return args[i + 1] ?? refuse('unknown')
    if (v.startsWith(`${long}=`)) return { ...args[i], value: v.slice(long.length + 1) }
    if (v.startsWith('--')) continue
    for (let k = 1; k < v.length; k++) {
      if (v[k] === letter) return k < v.length - 1 ? { ...args[i], value: v.slice(k + 1) } : (args[i + 1] ?? refuse('unknown'))
      if (valueLetters.includes(v[k])) {
        if (k === v.length - 1) i++
        break
      }
    }
  }
  return null
}

const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir'])
const FIND_FILE = new Set(['-fprint', '-fprint0', '-fprintf', '-fls'])
const FIND_NAME = new Set(['-name', '-iname', '-path', '-ipath', '-wholename', '-iwholename'])
const FIND_LOGIC = new Set(['-o', '-or', ',', '!', '-not', '(', ')', '-a', '-and'])
/**
 * find: its start folders are written to when it deletes (-delete) or runs a writer on what it finds (-exec rm {} +);
 * a command it runs is checked as a command, and a file it prints to as a path (L7).
 *
 * A start folder that may hold a judge file is refused, unless every name filter (-name, -iname, -path, -ipath,
 * -wholename) comes before the first write, the expression has no -o, !, -not, , or parentheses, and no filter can
 * fit a judge file that is there (N10: `find . -name '*.pyc' -delete`). A filter is tried on each part of each judge
 * file's path (a folder it fits would be removed with what is in it), with the lock's own glob matcher; the judge
 * files are the judge paths on disk, a pattern with * found by listing the folder before its first glob part. A
 * pattern that starts with a glob part, or a folder with more than MAX_GLOB entries, counts as fitting.
 */
function checkFind(args, ctx, viaXargs) {
  let i = 0
  while (i < args.length && /^-[HLP]+$|^-[DO]/.test(args[i].value)) i += args[i].value === '-D' ? 2 : 1
  const starts = []
  for (; i < args.length && !/^[-(!)]/.test(args[i].value); i++) starts.push(args[i])
  let writes = false
  let plain = true // a conjunction, with every name filter before the first write
  const filters = []
  for (; i < args.length; i++) {
    const v = args[i].value
    if (!known(args[i])) refuse('unknown')
    if (FIND_LOGIC.has(v)) {
      if (v !== '-a' && v !== '-and') plain = false
    } else if (FIND_NAME.has(v)) {
      const pattern = args[++i]
      if (pattern === undefined || !known(pattern)) refuse('unknown')
      if (writes) plain = false
      filters.push({ pattern: pattern.value.toLowerCase(), path: !/name$/.test(v) || /wholename$/.test(v) })
    } else if (v === '-delete') writes = true
    else if (FIND_FILE.has(v)) checkPathWord(args[++i] ?? refuse('unknown'), ctx)
    else if (FIND_EXEC.has(v)) {
      const run = []
      for (i++; i < args.length && args[i].value !== ';' && args[i].value !== '+'; i++) run.push(args[i])
      if (!run.length) refuse('unknown')
      checkCommand({ words: run, redirects: [], keyword: '' }, deeper(ctx))
      const names = run.map(programName)
      if (names.some((n) => WRITERS.has(n) || n === 'dd' || ((n === 'sed' || n === 'perl') && inPlace(n, run)))) writes = true
    }
  }
  if (!writes) return
  if (viaXargs) refuse('unknown')
  for (const w of starts.length ? starts : [{ ...newWord(), raw: '.', value: '.' }]) {
    try {
      checkPathWord(w, ctx)
    } catch (error) {
      if (!(error instanceof Refusal) || error.key !== 'judge' || !plain || !filters.length) throw error
      findMissesJudgeFiles(w, filters, ctx)
    }
  }
}

/** Refuses ('judge') unless no filter fits a judge file under the start folder `w` (see checkFind). */
function findMissesJudgeFiles(w, filters, ctx) {
  if (w.glob || w.brace || w.raw.startsWith('~')) refuse('judge')
  for (const c of folderList(w.value, ctx)) {
    const start = resolveLinks(resolve(c, w.value))
    const found = kit.findTop(start)
    if (!found.ok) refuse('judge')
    const info = repoInfo(found.top)
    if (info.error) refuse(info.error)
    const startRel = relative(found.top, start).split(sep).join('/')
    for (const rel of judgeFilesOnDisk(found.top, info.patterns)) {
      if (startRel !== '' && fold(rel) !== fold(startRel) && !fold(rel).startsWith(fold(`${startRel}/`))) continue
      const below = startRel === '' ? rel : rel.slice(startRel.length + 1)
      const parts = below.split('/')
      for (let k = 1; k <= parts.length; k++) {
        const name = parts[k - 1].toLowerCase()
        const path = `${w.value.replace(/\/+$/, '')}/${parts.slice(0, k).join('/')}`.toLowerCase()
        if (filters.some((f) => globPart(f.pattern).test(f.path ? path : name))) refuse('judge')
      }
    }
  }
}

/**
 * The judge files of a repo that find may reach, relative to its top: each literal judge path (there or not), and each
 * path on disk that a judge pattern with a glob fits, found by listing the folder before its first glob part (its
 * name matched with case folded, as the patterns are). Refuses ('judge') when they cannot be listed.
 */
function judgeFilesOnDisk(top, patterns) {
  const files = []
  const list = (folder) => {
    try {
      if (lstatSync(join(top, folder)).isSymbolicLink()) return []
      return readdirSync(join(top, folder))
    } catch {
      return []
    }
  }
  for (const pattern of patterns) {
    const parts = pattern.split('/')
    const firstGlob = parts.findIndex((p) => /[*?[]/.test(p))
    if (firstGlob < 0) {
      files.push(pattern)
      continue
    }
    if (firstGlob === 0) refuse('judge')
    let bases = ['']
    for (const part of parts.slice(0, firstGlob)) {
      bases = bases.flatMap((b) => list(b).filter((n) => fold(n) === fold(part)).map((n) => (b ? `${b}/${n}` : n)))
    }
    const queue = [...bases]
    let seen = 0
    while (queue.length) {
      const folder = queue.shift()
      for (const n of list(folder)) {
        if (++seen > MAX_GLOB) refuse('judge')
        const rel = `${folder}/${n}`
        if (kit.matchesPath(pattern, rel)) files.push(rel)
        if (isFolder(join(top, rel))) queue.push(rel)
      }
    }
  }
  return files
}

/** The folder `env -C` (--chdir) or `sudo -D` (--chdir) runs its command in: null when none, undefined when unknown. */
function wrapperFolder(name, options) {
  const letter = name === 'env' ? 'C' : name === 'sudo' ? 'D' : null
  if (letter === null) return null
  const takesValue = name === 'env' ? 'uP' : 'ughpCrtTU'
  const value = (w) => (isLiteral(w) ? w.value : undefined)
  let dir = null
  for (let j = 0; j < options.length; j++) {
    const v = options[j].value
    if (v === '--chdir') dir = value(options[++j])
    else if (v.startsWith('--chdir=')) dir = value({ ...options[j], value: v.slice('--chdir='.length) })
    else if (/^-[^-]/.test(v)) {
      const at = v.indexOf(letter)
      if (at < 0 || [...v.slice(1, at)].some((c) => takesValue.includes(c))) continue
      dir = at < v.length - 1 ? value({ ...options[j], value: v.slice(at + 1) }) : value(options[++j])
    }
  }
  return dir
}

/** The index after a wrapper's options (and the duration of timeout). `env -S` text cannot be read for certain. */
function skipWrapper(name, words, from) {
  const [shortValues, longValues] = WRAPPERS[name]
  let j = from
  for (; j < words.length && words[j].value.startsWith('-') && words[j].value !== '-'; j++) {
    const w = words[j]
    if (!known(w)) refuse('unknown')
    const v = w.value
    if (v === '--') {
      j++
      break
    }
    if (v.startsWith('--')) {
      if (name === 'env' && /^--s/.test(v)) refuse('unknown')
      if (!v.includes('=') && longValues.includes(v)) j++
      continue
    }
    if (name === 'env' && v.includes('S')) refuse('unknown')
    const valueAt = [...v.slice(1)].findIndex((c) => shortValues.includes(c))
    if (valueAt === v.length - 2) j++ // the value is the next word
  }
  if (name === 'timeout' && /^\d/.test(words[j]?.value ?? '')) j++
  return j
}

/** A name set, exported or declared: no hook or gate may be turned off through it. */
function checkName(name) {
  if (name.startsWith('SKIP_') || /^HUSKY/i.test(name) || /^GIT_CONFIG/i.test(name)) refuse('hooks')
}

/** cd and pushd: the folders later commands may run in. A folder that cannot be known makes every later relative path unknown. */
function changeFolder(args, ctx) {
  const target = args.find((w) => !/^-[LPe@]+$/.test(w.value))
  if (target === undefined) return addFolder(ctx, homedir())
  if (!known(target) || target.value === '-' || target.glob || target.brace) {
    if (!(target.raw.startsWith('~') && known(target))) {
      ctx.folders.unknown = true
      return
    }
  }
  const value = target.raw.startsWith('~') ? target.value.replace(/^~(?=\/|$)/, homedir()) : target.value
  if (value.startsWith('~')) {
    ctx.folders.unknown = true
    return
  }
  for (const c of [...ctx.folders.list]) addFolder(ctx, resolve(c, value))
}
function addFolder(ctx, folder) {
  let isFolder = false
  try {
    isFolder = statSync(folder).isDirectory()
  } catch {
    // cd fails there, so the shell stays where it was
  }
  if (!isFolder || ctx.folders.list.includes(folder)) return
  ctx.folders.list.push(folder)
  if (ctx.folders.list.length > 16) ctx.folders.unknown = true
}

// ── redirects and paths ─────────────────────────────────────────────────────

function checkRedirect(r, ctx) {
  const op = r.op.replace(/^(\d+|&)/, '')
  if (!['>', '>>', '>|', '<>', '>&'].includes(op)) return
  if (op === '>&' && /^(\d+|-)$/.test(r.target.value)) return // a copy of another output
  checkPathWord(r.target, ctx)
}

/** sed -i, --in-place; perl -i, also in a group of flags before a flag that takes the rest as its value (perl -0pi). */
function inPlace(name, args) {
  const valueFlags = name === 'sed' ? 'efl' : 'eEIMmxCdDF'
  for (const w of args) {
    const v = w.value
    if (v === '--') return false
    if (name === 'sed' && v.startsWith('--in-place')) return true
    if (!/^-[^-]/.test(v)) continue
    for (let k = 1; k < v.length; k++) {
      const c = v[k]
      if (c === 'i') return true
      if (name === 'perl' && (c === '0' || c === 'l')) {
        // -0 and -l take only digits glued to them (-0 also x and hex digits), so a flag may follow (L7)
        k += (c === '0' ? /^(x[0-9A-Fa-f]*|[0-7]*)/ : /^[0-7]*/).exec(v.slice(k + 1))[0].length
        continue
      }
      if (valueFlags.includes(c)) break
    }
  }
  return false
}

/** Every argument but an option is a path; after --, every one is. An option's =value is a path too. */
function checkPathArgs(args, ctx) {
  let options = true
  for (const w of args) {
    if (options && w.value === '--') {
      options = false
      continue
    }
    if (options && w.value.startsWith('-') && w.value !== '-') {
      if (!known(w)) refuse('unknown')
      const eq = w.value.indexOf('=')
      if (eq > 0) checkPath(w.value.slice(eq + 1), ctx)
      continue
    }
    checkPathWord(w, ctx)
  }
}

/** A word as Bash makes it into paths: ~ and {a,b} expanded, a glob matched against the disk. */
function checkPathWord(word, ctx) {
  if (!known(word)) refuse('unknown')
  let value = word.value
  if (word.raw.startsWith('~')) {
    if (!/^~(\/|$)/.test(value)) refuse('unknown')
    value = homedir() + value.slice(1)
  }
  for (const v of word.brace ? expandBraces(value) : [value]) {
    if (word.glob && /[*?[]/.test(v)) {
      const found = []
      for (const c of folderList(v, ctx)) found.push(...expandGlob(resolve(c, v)))
      if (found.length > MAX_GLOB) refuse('unknown')
      if (found.length === 0) checkPath(v, ctx)
      for (const f of found) checkPath(f, ctx)
    } else checkPath(v, ctx)
  }
}
function expandBraces(text) {
  const m = /\{([^{}]*)\}/.exec(text)
  if (!m || !m[1].includes(',')) return [text]
  return m[1].split(',').flatMap((part) => expandBraces(text.slice(0, m.index) + part + text.slice(m.index + m[0].length)))
}
/** The folders a relative path may be read from. */
function folderList(path, ctx) {
  if (isAbsolute(path)) return ['/']
  if (ctx.folders.unknown) refuse('unknown')
  return ctx.folders.list
}
/** The paths on disk that a glob fits, one part at a time, as Bash matches them (no dot files unless asked). */
function expandGlob(absolute) {
  let found = ['/']
  for (const part of absolute.split('/').filter(Boolean)) {
    const next = []
    if (!/[*?[]/.test(part)) {
      for (const f of found) next.push(join(f, part))
    } else {
      const fits = globPart(part)
      for (const f of found) {
        let names = []
        try {
          names = readdirSync(f)
        } catch {
          // not a folder, or not readable: nothing in it fits
        }
        for (const n of names) if (fits.test(n) && (part.startsWith('.') || !n.startsWith('.'))) next.push(join(f, n))
        if (next.length > MAX_GLOB) refuse('unknown')
      }
    }
    found = next
  }
  return found.filter((f) => {
    try {
      lstatSync(f)
      return true
    } catch {
      return false
    }
  })
}
/**
 * One path part of a glob, as a test of a name. It reads the part into single-character steps and a `*`, and matches
 * them with one star to go back to, so the time is at most the part's length times the name's (a RegExp of `.*`s
 * backtracks without end on a long name, L5).
 */
function globPart(part) {
  const steps = []
  for (let i = 0; i < part.length; i++) {
    const c = part[i]
    if (c === '*') {
      if (steps.at(-1) !== '*') steps.push('*')
    } else if (c === '?') steps.push(() => true)
    else if (c === '[') {
      const end = part.indexOf(']', i + 2)
      if (end < 0) steps.push((n) => n === '[')
      else {
        const body = part.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\')
        let one
        try {
          one = new RegExp(`^[${body}]$`, 's')
        } catch {
          refuse('unknown')
        }
        steps.push((n) => one.test(n))
        i = end
      }
    } else steps.push((n) => n === c)
  }
  return {
    test(name) {
      let s = 0
      let n = 0
      let star = -1
      let from = 0
      while (n < name.length) {
        if (s < steps.length && steps[s] !== '*' && steps[s](name[n])) {
          s++
          n++
        } else if (s < steps.length && steps[s] === '*') {
          star = s++
          from = n
        } else if (star >= 0) {
          s = star + 1
          n = ++from
        } else return false
      }
      while (steps[s] === '*') s++
      return s === steps.length
    },
  }
}

function checkPath(path, ctx) {
  if (path === '') return
  for (const c of folderList(path, ctx)) {
    const reason = judgeVerdict(resolve(c, path), ctx)
    if (reason) refuse(reason)
  }
}

// ── git ─────────────────────────────────────────────────────────────────────

const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--config-env', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--attr-source', '--shallow-file'])
/** The verbs the kit's PR skills run with hooks off; they run no gate hook. */
const READ_VERBS = new Set(['fetch', 'switch', 'rev-parse', 'cat-file', 'show', 'ls-tree', 'diff'])
const PATH_VERBS = new Set(['checkout', 'restore', 'rm', 'mv'])
/** The verbs after which HEAD may name another branch than when the hook runs (F3); `symbolic-ref HEAD <ref>` too. */
const MOVES_HEAD = new Set(['checkout', 'switch', 'rebase', 'bisect', 'pull'])
/**
 * True when HEAD may name another branch after this git command (F3, N6): a verb of MOVES_HEAD, `branch -m` (and
 * --move, also shortened to --mo), `stash branch`, and `worktree add`, after which a `cd` into the new worktree runs
 * the later commands on the branch it checked out.
 */
function movesHead(verb, args) {
  if (MOVES_HEAD.has(verb)) return true
  const first = args.find((w) => !w.value.startsWith('-'))
  if (verb === 'branch') return args.some((w) => !known(w) || /^-[a-z]*[mM]/.test(w.value) || (w.value.length >= 4 && '--move'.startsWith(w.value)))
  if (verb === 'stash' || verb === 'worktree') return first === undefined ? false : !known(first) || first.value === (verb === 'stash' ? 'branch' : 'add')
  return false
}

function checkGit(words, at, ctx, viaXargs) {
  const dashed = programName(words[at])
  let folders = ctx.folders
  let elsewhere = false
  const keys = []
  let verbAt = at + 1
  if (dashed === 'git') {
    while (verbAt < words.length && words[verbAt].value.startsWith('-')) {
      const w = words[verbAt]
      if (!isLiteral(w)) refuse('unknown')
      const v = w.value
      if (GIT_VALUE_OPTIONS.has(v)) {
        const value = words[verbAt + 1]
        if (!isLiteral(value)) refuse('unknown')
        if (v === '-c' || v === '--config-env') keys.push(value.value)
        else if (v === '-C') folders = gitFolders(folders, value.value)
        else if (v === '--git-dir' || v === '--work-tree') elsewhere = true
        verbAt += 2
        continue
      }
      if (v.startsWith('--config-env=')) keys.push(v.slice('--config-env='.length))
      else if (/^--(git-dir|work-tree)=/.test(v)) elsewhere = true
      verbAt++
    }
    if (verbAt >= words.length) {
      if (viaXargs) refuse('unknown') // xargs adds the verb
      return
    }
    if (!isLiteral(words[verbAt])) refuse('unknown')
  } else verbAt = at
  const verb = dashed === 'git' ? words[verbAt].value.toLowerCase() : dashed.slice('git-'.length)
  for (const k of keys) {
    const key = k.split('=')[0].toLowerCase()
    if (key.includes('hookspath') && !READ_VERBS.has(verb)) refuse('hooks')
    if (/^(alias|include|includeif)\./.test(key)) refuse('hooks')
  }
  const args = words.slice(verbAt + 1)
  ctx.budget.work += args.length
  if (ctx.budget.work > MAX_WORK) refuse('unreadable')
  if (args.some((w) => w.value.length >= '--no-v'.length && '--no-verify'.startsWith(w.value))) refuse('hooks')
  if (movesHead(verb, args)) ctx.head.moved = true
  if (verb === 'commit') {
    if (viaXargs) refuse('unknown') // xargs can add -n
    const flags = commitFlags(args)
    if (flags.noVerify) refuse('hooks')
    if (flags.unknown) refuse('unknown')
  } else if (verb === 'push') checkPush(args, folders, elsewhere || viaXargs, ctx)
  else if (verb === 'send-pack' || verb === 'http-push') refuse('unknown')
  else if (verb === 'subtree' && args.some((w) => w.value === 'push' || !known(w))) refuse('unknown')
  else if (verb === 'config') checkGitConfig(args)
  else if (verb === 'init' || verb === 'clone') {
    if (viaXargs || elsewhere || folders.unknown || ctx.env.gitPlace) refuse('where')
    const places = []
    for (const w of words.slice(0, at)) {
      if (!GIT_PLACE.test(w.raw)) continue
      const value = { ...w, value: w.value.slice(w.value.indexOf('=') + 1), raw: w.raw.slice(w.raw.indexOf('=') + 1) }
      if (!known(value) || value.glob || value.brace) refuse('where')
      places.push(value)
    }
    checkNewRepo(verb, args, places, { ...ctx, folders })
  } else if (verb === 'update-ref') checkUpdateRef(args, folders)
  else if (verb === 'branch') checkBranch(args, folders)
  else if (verb === 'switch' || (verb === 'worktree' && args[0]?.value === 'add')) checkForceCreate(verb, args, folders)
  else if (verb === 'symbolic-ref') checkSymbolicRef(args, ctx)
  else if (verb === 'remote') {
    if (!args.every(known)) refuse('unknown')
    if (args[0]?.value === 'set-head' && !args.some((w) => /^(-a|--auto)$/.test(w.value))) refuse('refs')
  } else if (verb === 'fetch' || verb === 'pull') checkFetch(args, folders) // pull fetches its refspecs first (F1)
  else if (PATH_VERBS.has(verb)) {
    if (viaXargs || elsewhere || folders.unknown) refuse('unknown')
    if (verb === 'checkout') checkForceCreate(verb, args, folders)
    for (const w of args) {
      if (w.value === '--') continue
      if (!known(w)) refuse('unknown')
      if (w.value.startsWith('-')) {
        if (/^--pathspec-from-file/.test(w.value)) refuse('unknown')
        continue
      }
      // git reads its own globs and pathspec magic in a path
      if (/[*?[]/.test(w.value) || w.value.startsWith(':') || w.brace) refuse('unknown')
      checkPath(w.value, { ...ctx, folders })
    }
  }
}

/** The folders after `git -C <dir>`: each relative to the one before. One that is not there makes git fail. */
function gitFolders(folders, dir) {
  if (folders.unknown && !isAbsolute(dir)) return { list: [], unknown: true }
  const list = []
  for (const c of isAbsolute(dir) ? ['/'] : folders.list) {
    const f = resolve(c, dir)
    try {
      if (statSync(f).isDirectory() && !list.includes(f)) list.push(f)
    } catch {
      // git -C to a folder that is not there fails
    }
  }
  return { list, unknown: false }
}

const INIT_VALUES = new Set(['--template', '--separate-git-dir', '-b', '--initial-branch', '--object-format', '--ref-format'])
const CLONE_VALUES = new Set([
  '-o', '--origin', '-b', '--branch', '-u', '--upload-pack', '--template', '-c', '--config', '--depth', '--shallow-since',
  '--shallow-exclude', '--reference', '--reference-if-able', '--separate-git-dir', '-j', '--jobs', '--filter', '--server-option',
  '--bundle-uri', '--ref-format', '--revision',
])
/** The short options of git init and git clone that take a value, also at the end of a group (-qb main). */
const NEW_REPO_LETTERS = { init: 'b', clone: 'obucj' }
/**
 * git init [dir] and git clone <url> [dir] (L6, N4): a repo made inside this one is the repo the lock finds for every
 * path under it, so a folder that may hold a judge file of the outer repo may not become one. The folders checked:
 * the one named (or the current one), each GIT_DIR / GIT_WORK_TREE / GIT_COMMON_DIR given to the command, and a
 * --separate-git-dir, each with the folder above it (a git folder named .git makes that folder a repo).
 */
function checkNewRepo(verb, args, places, ctx) {
  const positional = []
  const gitDirs = [...places]
  const valueOf = (w, value) => ({ ...w, value, raw: w.raw.startsWith('~') ? w.raw : value })
  for (let i = 0; i < args.length; i++) {
    const w = args[i]
    if (!known(w) || w.brace || (w.glob && !/^~(\/|$)/.test(w.raw))) refuse('where')
    const v = w.value
    if (v === '--') positional.push(...args.slice(i + 1))
    if (v === '--') break
    if (v.startsWith('--')) {
      if (v.startsWith('--separate-git-dir=')) gitDirs.push(valueOf(w, v.slice('--separate-git-dir='.length)))
      else if ((verb === 'init' ? INIT_VALUES : CLONE_VALUES).has(v)) {
        if (v === '--separate-git-dir') gitDirs.push(args[i + 1] ?? refuse('where'))
        i++
      }
    } else if (v.startsWith('-') && v !== '-') {
      // a group of short options: the first one that takes a value takes the rest, or the next word
      for (let k = 1; k < v.length; k++) {
        if (!NEW_REPO_LETTERS[verb].includes(v[k])) continue
        if (k === v.length - 1) i++
        break
      }
    } else positional.push(w)
  }
  for (const p of [...positional, ...gitDirs]) if (!known(p) || p.brace || (p.glob && !/^~(\/|$)/.test(p.raw))) refuse('where')
  let dir
  if (verb === 'init') dir = positional[0]
  else if (positional.length) {
    // without a folder, git clone makes one named after the URL's last part
    dir = positional[1] ?? { ...newWord(), raw: 'x', value: positional[0].value.replace(/[/:]+$/, '').replace(/\.git$/, '').split(/[/:]/).at(-1) || '.' }
  }
  const pathOf = (w) => (w.raw.startsWith('~') ? homedir() + w.value.slice(1) : w.value)
  const targets = []
  if (verb === 'init' || dir !== undefined) targets.push(dir === undefined ? '.' : pathOf(dir))
  for (const g of gitDirs) targets.push(pathOf(g), join(pathOf(g), '..'))
  for (const value of targets) {
    for (const c of folderList(value, ctx)) newRepoAt(resolve(c, value))
  }
}
/** Refuses when `absolute`, made a repo, would hide a judge file of the repo it is in. */
function newRepoAt(absolute) {
  const target = resolveLinks(absolute)
  let folder = target
  while (!isFolder(folder)) folder = dirname(folder)
  const found = kit.findTop(folder)
  if (!found.ok) {
    if (found.error.includes(NOT_IN_A_REPO)) return
    refuse('unsure')
  }
  if (found.top === target) return // the repo itself, set up again
  const info = repoInfo(found.top)
  if (info.error) refuse(info.error)
  const rel = relative(found.top, target).split(sep).join('/')
  if (rel.startsWith('../')) refuse('unsure')
  if (info.patterns.some((p) => kit.matchesPath(p, rel) || mayHold(rel.split('/'), p))) refuse('nestedRepo')
}

/**
 * A ref agents do not set: refs/remotes/*, which the lock and the gates read the default branch from (L8), and the
 * ref of the default branch or of an integration branch (L8(b)).
 */
function sharedRef(name, folders) {
  if (/^refs\/remotes\//i.test(name)) return true
  const m = /^refs\/heads\/(.+)$/i.exec(name)
  return m ? protectedBranch(m[1], folders) : false
}
/**
 * True when a branch name is the default branch (main, master, and the branch refs/remotes/origin/HEAD names) or fits
 * the integrationBranch pattern of a repo the command runs in (L8(b)). storyOwns reads a story's `## Files` from the
 * local integration branch, so moving that branch onto an agent's commit would make any judge path editable. The
 * patterns are the union of the default ref's committed settings and the disk copy; settings in error refuse.
 */
function protectedBranch(name, folders) {
  if (folders.unknown) refuse('unknown')
  const states = folders.list.map((f) => folderState(f))
  const defaults = new Set(['MAIN', 'MASTER', ...states.map((s) => s.defaultBranch).filter(Boolean).map(fold)])
  if (defaults.has(fold(name))) return true
  for (const s of states) {
    if (!s.top) continue
    const info = repoInfo(s.top)
    if (info.error) refuse(info.error)
    if (info.integration.some((re) => re.test(name))) return true
  }
  return false
}
/** The branch names in a command's words that may be protected, each refused with `refs`; a word it cannot know is refused. */
function protectedNames(words, folders) {
  for (const w of words) {
    if (w === undefined) continue
    if (!isLiteral(w)) refuse('unknown')
    if (protectedBranch(w.value.replace(/^refs\/heads\//i, ''), folders)) refuse('refs')
  }
}

/** A long option written as itself or a prefix of at least `min` letters (git takes an unambiguous prefix). */
const longOption = (v, option, min) => v.length >= min && option.startsWith(v)
/**
 * git branch (L8(b)): -f/--force onto a name, -C/-M (or -f with -c/-m) onto a name, and -d/-D/-m/-M of a name move
 * or remove that branch's ref. Each such name that is the default or an integration branch is refused. Creating a
 * branch, -c without force, and the list forms are allowed; a word it cannot know is refused unless the command lists.
 */
function checkBranch(args, folders) {
  let force = false
  let remove = false
  let move = false
  let copy = false
  let list = false
  const positional = []
  for (let i = 0; i < args.length; i++) {
    const w = args[i]
    const v = w.value
    if (!isLiteral(w)) {
      positional.push(w)
      continue
    }
    if (v === '--') {
      positional.push(...args.slice(i + 1))
      break
    }
    if (v.startsWith('--')) {
      const name = v.split('=')[0]
      if (longOption(name, '--force', 4)) force = true
      else if (longOption(name, '--delete', 3)) remove = true
      else if (longOption(name, '--move', 4)) move = true
      else if (longOption(name, '--copy', 5)) copy = true
      else if (/^--(list|show-current|all|remotes|verbose|contains|no-contains|merged|no-merged|points-at)$/.test(name)) list = true
      if (name === '--set-upstream-to' && !v.includes('=')) i++
    } else if (v.startsWith('-') && v !== '-') {
      for (let k = 1; k < v.length; k++) {
        const c = v[k]
        if (c === 'f') force = true
        else if (c === 'd' || c === 'D') remove = true
        else if (c === 'm' || c === 'M') move = true
        else if (c === 'c' || c === 'C') copy = true
        else if ('larv'.includes(c)) list = true
        if (c === 'M' || c === 'C') force = true
        if (c === 'u') {
          if (k === v.length - 1) i++
          break
        }
      }
    } else positional.push(w)
  }
  if (list && !remove && !move && !copy && !force) return
  if (!args.every(isLiteral)) refuse('unknown')
  const branch = () => folders.list.map((f) => folderState(f).branch).filter(Boolean).map((b) => ({ ...newWord(), raw: b, value: b }))
  if (remove) protectedNames(positional, folders)
  else if (move || copy) {
    const [from, to] = positional.length >= 2 ? positional : [undefined, positional[0]]
    if (move) {
      if (from) protectedNames([from], folders)
      else if (positional.length) protectedNames(branch(), folders)
    }
    if (force) protectedNames([to], folders)
  } else if (force) protectedNames([positional[0]], folders)
}
/**
 * git checkout -B, git switch -C / --force-create and git worktree add -B (L8(b)) reset an existing branch to a start
 * point: refused for the default or an integration branch. A word the lock cannot know is refused (it could be the
 * option), except in git switch --detach (or -d), which git refuses with -C (the PR skills' `switch --detach "$GOT"`);
 * -b, -c and plain checkouts are allowed.
 */
function checkForceCreate(verb, args, folders) {
  const detach = verb === 'switch' && args.some((w) => isLiteral(w) && (longOption(w.value, '--detach', 5) || /^-[a-zA-Z]*d/.test(w.value)))
  if (detach) return
  if (!args.every(isLiteral)) refuse('unknown')
  const letters = verb === 'switch' ? 'cC' : 'bB'
  const force = verb === 'switch' ? 'C' : 'B'
  for (let i = verb === 'worktree' ? 1 : 0; i < args.length; i++) {
    const v = args[i].value
    if (v === '--') break
    if (verb === 'switch' && v.startsWith('--') && longOption(v.split('=')[0], '--force-create', 8)) {
      protectedNames([v.includes('=') ? { ...args[i], value: v.slice(v.indexOf('=') + 1) } : args[i + 1]], folders)
      i++
    } else if (/^-[^-]/.test(v)) {
      const k = [...v].findIndex((c, at) => at > 0 && letters.includes(c))
      if (k < 0) continue
      const name = k === v.length - 1 ? args[++i] : { ...args[i], value: v.slice(k + 1) }
      if (v[k] === force) protectedNames([name], folders)
    }
  }
}
/**
 * True when a refspec's destination, as git reads a short name, may be a remote-tracking ref or the default branch
 * (N5): refs/<d> (remotes/origin/main, heads/main), refs/heads/<d> (main), and refs/remotes/<d> or
 * refs/remotes/<d>/HEAD when that ref is there (git push . HEAD:origin/main moves refs/remotes/origin/main).
 */
function sharedDestination(d, folders) {
  return trackingDestination(d, folders) || sharedRef(/^refs\//i.test(d) ? d : `refs/heads/${d.replace(/^heads\//i, '')}`, folders)
}
/** True when a destination may be a remote-tracking ref. */
function trackingDestination(d, folders) {
  if (/^(refs\/)?remotes\//i.test(d)) return true
  if (/^refs\//i.test(d)) return false
  const tracking = new Set(folders.list.flatMap((f) => folderState(f).remoteRefs ?? []))
  return [`refs/remotes/${d}`, `refs/remotes/${d}/HEAD`].some((r) => tracking.has(fold(r)))
}

const FETCH_VALUES = new Set(['--upload-pack', '-o', '--server-option', '--depth', '--deepen', '--shallow-since', '--shallow-exclude', '--refmap', '--negotiation-tip', '-j', '--jobs', '--recurse-submodules-default', '--filter'])
/**
 * git fetch: a refspec with a destination writes that ref, so one that may be a remote-tracking ref or the default
 * branch is refused (L8, N5), and so is a destination the lock cannot read. A word with only a source writes
 * FETCH_HEAD (and, from a configured remote, the remote-tracking ref of that branch as the remote has it), so it is
 * allowed when it holds a variable (N1: the kit's PR skills run `fetch origin "$BASE"` and `"pull/$PR/head"`). An
 * accepted gap: the value of such a variable is taken to hold no `:`. An option the lock cannot read is refused.
 */
function checkFetch(args, folders) {
  for (let i = 0; i < args.length; i++) {
    const w = args[i]
    const v = w.value
    if (v === '--') continue
    if (v.startsWith('-')) {
      if (!known(w)) refuse('unknown')
      // git takes any unambiguous prefix of --refmap (--ref= in pull, --refm= in fetch), glued or as two words (N1)
      const eq = v.indexOf('=')
      const refmap = v.startsWith('--') && longOption(eq < 0 ? v : v.slice(0, eq), '--refmap', 5)
      const glued = refmap && eq >= 0 ? [v, v.slice(eq + 1)] : null
      if (refmap && eq < 0) {
        const map = args[++i]
        if (map === undefined || !known(map)) refuse('unknown')
        fetchDestination(map.value, folders)
      } else if (glued) fetchDestination(glued[1], folders)
      else if (FETCH_VALUES.has(v)) {
        if (args[i + 1] !== undefined && !known(args[i + 1])) refuse('unknown')
        i++
      }
      continue
    }
    fetchDestination(v, folders)
  }
}
function fetchDestination(refspec, folders) {
  const at = refspec.indexOf(':')
  if (at < 0) return // a source only
  const to = refspec.slice(at + 1)
  if (to.includes(VAR) || to.includes(OUT)) refuse('unknown')
  if (to === '') return // src: fetches into FETCH_HEAD only
  if (folders.unknown) refuse('unknown')
  if (sharedDestination(to, folders)) refuse('refs')
  if (to.includes('*') && globMayHitShared(to)) refuse('refs')
}
/**
 * True when a glob destination (refs/heads/tmp/*, feature/*, refs/*) may name a branch or a remote-tracking ref (F1):
 * its text before the first `*`, read as git reads a short name, overlaps refs/heads/ or refs/remotes/. Which names
 * the glob will match depends on the source side, so any branch it may write is taken as one that may be protected.
 */
function globMayHitShared(to) {
  const full = (/^refs\//i.test(to) ? to : `refs/heads/${to.replace(/^heads\//i, '')}`).toLowerCase()
  const prefix = full.slice(0, full.indexOf('*'))
  return ['refs/heads/', 'refs/remotes/'].some((r) => r.startsWith(prefix) || prefix.startsWith(r))
}

function checkUpdateRef(args, folders) {
  if (folders.unknown || !args.every(known)) refuse('unknown')
  for (let i = 0; i < args.length; i++) {
    const v = args[i].value
    if (v === '--stdin') refuse('unknown')
    if (v === '-m') i++
    else if (v === '--' || !v.startsWith('-')) {
      const ref = v === '--' ? args[i + 1]?.value : v
      if (ref !== undefined && sharedRef(ref, folders)) refuse('refs')
      // without --no-deref, update-ref HEAD moves the branch HEAD names
      if (ref === 'HEAD' && !args.some((w) => w.value === '--no-deref')) {
        for (const f of folders.list) {
          const b = folderState(f).branch
          if (b !== null && protectedBranch(b, folders)) refuse('refs')
        }
      }
      return
    }
  }
}
function checkSymbolicRef(args, ctx) {
  if (ctx.folders.unknown || !args.every(known)) refuse('unknown')
  const positional = []
  let remove = false
  for (let i = 0; i < args.length; i++) {
    const v = args[i].value
    if (v === '-m') i++
    else if (v === '-d' || longOption(v, '--delete', 3)) remove = true // git takes any unambiguous prefix (N3)
    else if (!v.startsWith('-')) positional.push(v)
  }
  if (positional.length < 2 && !remove) return // a read
  // refs/remotes/*, or the ref of the default or an integration branch (F1): a symbolic ref there moves that branch
  if (positional[0] !== undefined && sharedRef(positional[0], ctx.folders)) refuse('refs')
  // a symbolic ref that points at such a branch: a later write through it moves that branch (N2). HEAD may point there.
  if (positional[0] !== 'HEAD' && positional[1] !== undefined && sharedRef(positional[1], ctx.folders)) refuse('refs')
  if (positional[0] === 'HEAD') ctx.head.moved = true
}

function checkGitConfig(args) {
  const values = args.map((w) => w.value.toLowerCase())
  if (!args.every(known)) refuse('unknown')
  const reads = values.some((v) => /^(--get.*|--list|-l)$/.test(v)) || ['get', 'list'].includes(values[0])
  if (reads) return
  if (values.some((v) => v.includes('hookspath') || /^(alias|include|includeif)\./.test(v) || /^--(edit|rename-section|remove-section)$/.test(v) || v === '-e')) refuse('hooks')
}

const COMMIT_VALUES = ['--message', '--file', '--author', '--date', '--template', '--reuse-message', '--reedit-message', '--fixup', '--squash', '--cleanup', '--trailer', '--pathspec-from-file']
/** `git commit` flags: whether hooks are skipped (-n, also in a group), and whether a word that could hold a flag cannot be known. */
function commitFlags(args) {
  let noVerify = false
  let unknown = false
  for (let i = 0; i < args.length; i++) {
    const w = args[i]
    const v = w.value
    if (v === '--') break
    if (!w.quoted && (v.startsWith(OUT) || v.startsWith(VAR) || (w.brace && /^[-{]/.test(v)))) unknown = true // it could hold a flag
    if (v.startsWith('--')) {
      const name = v.split('=')[0]
      const option = name.length > 3 && COMMIT_VALUES.find((o) => o.startsWith(name))
      if (option && !v.includes('=')) i++
    } else if (v.startsWith('-')) {
      for (let k = 1; k < v.length; k++) {
        if (v[k] === 'n') noVerify = true
        if ('SuU'.includes(v[k])) break // the rest is its own value
        if ('mFCct'.includes(v[k])) {
          if (k === v.length - 1) i++
          break
        }
      }
    }
  }
  return { noVerify, unknown }
}

const PUSH_FLAGS = new Set([
  '--set-upstream', '--dry-run', '--quiet', '--verbose', '--progress', '--no-progress', '--porcelain', '--tags', '--follow-tags',
  '--no-follow-tags', '--atomic', '--no-atomic', '--thin', '--no-thin', '--ipv4', '--ipv6', '--delete', '--verify', '--force',
  '--force-with-lease', '--no-force-with-lease', '--force-if-includes', '--no-force-if-includes', '--signed', '--no-signed',
  '--no-recurse-submodules',
])
const PUSH_VALUE = new Set(['--push-option', '--receive-pack', '--exec', '--repo'])
const PUSH_GLUED = /^--(force-with-lease|recurse-submodules|signed|push-option|receive-pack|exec|repo)=/

function checkPush(args, folders, unknownWhere, ctx) {
  if (unknownWhere || folders.unknown) refuse('unknown')
  // From a story worktree, no push at all.
  const states = folders.list.map((f) => folderState(f))
  if (states.some((s) => s.story)) refuse('storyPush')
  if (!args.every(isLiteral)) refuse('unknown')
  const positional = []
  let options = true
  for (let i = 0; i < args.length; i++) {
    const v = args[i].value
    if (options && v === '--') options = false
    else if (options && v.startsWith('--')) {
      if (/^--(all|branches|mirror|prune)$/.test(v)) refuse('main')
      if (PUSH_VALUE.has(v)) i++
      else if (!PUSH_FLAGS.has(v) && !PUSH_GLUED.test(v)) refuse('unknown')
    } else if (options && v.startsWith('-') && v !== '-') {
      const group = v.slice(1)
      if (!/^[uqvdfn46o]+$/.test(group)) refuse('unknown')
      if (group.endsWith('o')) i++
      else if (group.includes('o')) continue // -oVALUE
    } else positional.push(v)
  }
  const refs = positional.slice(1)
  if (!refs.length) refuse('main') // it may push the default branch
  const defaults = new Set(['MAIN', 'MASTER', ...states.filter((s) => s.defaultBranch).map((s) => fold(s.defaultBranch))])
  const self = positional[0] === '.' // the repo itself as the remote: the push writes its own refs (L8(b))
  for (const ref of refs) {
    const parts = ref.replace(/^\+/, '').split(':')
    if (parts.length > 2) refuse('unknown')
    for (const part of parts) if (/^(refs\/heads\/|heads\/)?story\//i.test(part)) refuse('storyPush')
    const target = parts.at(-1)
    if (target === '') refuse('unknown')
    // an earlier command in this text may have moved HEAD: what it names now cannot be known (F3)
    if (/^(HEAD|@)$/i.test(target) && ctx.head.moved) refuse('movedHead')
    if (!/^(HEAD|@)$/i.test(target) && trackingDestination(target, folders)) refuse('refs')
    const names = /^(HEAD|@)$/i.test(target) ? states.map((s) => s.branch) : [target]
    for (const n of names) {
      if (n === null) refuse('unknown') // not on a branch, or not in a repo
      const name = n.replace(/^refs\/heads\//, '').replace(/^heads\//, '')
      if (/^story\//i.test(name)) refuse('storyPush')
      if (self && protectedBranch(name, folders)) refuse('refs')
      if (defaults.has(fold(name))) refuse('main')
    }
  }
}

// ── gh, curl and wget ───────────────────────────────────────────────────────

const GH_API_VALUES = new Set(['-X', '--method', '-f', '-F', '--field', '--raw-field', '-H', '--header', '--input', '-q', '--jq', '-t', '--template', '--hostname', '-p', '--preview', '--cache'])
const MERGE_MUTATION = /mergepullrequest|enablepullrequestautomerge|mergebranch/i
const REF_MUTATION = /updateref|createcommitonbranch/i

function checkGh(args, viaXargs, ctx) {
  const positional = []
  for (let i = 0; i < args.length && positional.length < 2; i++) {
    const v = args[i].value
    if (v === '-R' || v === '--repo') i++
    else if (!v.startsWith('-')) {
      if (!known(args[i])) refuse('unknown')
      positional.push(v.toLowerCase())
    }
  }
  if (positional.length < 2 && viaXargs) refuse('unknown')
  if (positional[0] === 'pr' && positional[1] === 'merge') refuse('merge')
  if (positional[0] === 'pr' && positional[1] === 'checkout') ctx.head.moved = true
  if (positional[0] === 'pr' && positional[1] === 'review') checkGhReview(args)
  if (positional[0] === 'api') checkGhApi(args.slice(args.findIndex((w) => w.value === 'api') + 1), viaXargs)
}

/**
 * gh pr review: only --approve (-a, also in a group of short options) is an approval (N10). The value of --body,
 * --body-file and --repo may be any text; any other word the lock cannot know may be --approve, so it is refused.
 */
function checkGhReview(args) {
  const VALUES = new Set(['-b', '--body', '-F', '--body-file', '-R', '--repo'])
  for (let i = 0; i < args.length; i++) {
    const w = args[i]
    const v = w.value
    if (VALUES.has(v)) {
      i++
      continue
    }
    if (/^--(body|body-file|repo)=/.test(v)) continue
    if (!known(w)) refuse('unknown')
    if (v === '--') break
    if (/^--approve(=|$)/.test(v)) refuse('approve')
    if (/^-[^-]/.test(v)) {
      for (let k = 1; k < v.length; k++) {
        if (v[k] === 'a') refuse('approve')
        if ('bFR'.includes(v[k])) {
          if (k === v.length - 1) i++
          break
        }
      }
    }
  }
}

function checkGhApi(args, viaXargs) {
  let endpoint = null
  let method = null
  let body = false
  const fields = []
  for (let i = 0; i < args.length; i++) {
    const w = args[i]
    const v = w.value
    const long = /^(--[a-z-]+)=(.*)$/s.exec(v)
    const short = /^(-[XfFHqtp])(.+)$/s.exec(v)
    let flag = null
    let value = null
    if (GH_API_VALUES.has(v)) {
      flag = v
      value = args[++i]
      if (value === undefined) break
    } else if (long && GH_API_VALUES.has(long[1])) [flag, value] = [long[1], { ...w, value: long[2] }]
    else if (short) [flag, value] = [short[1], { ...w, value: short[2] }]
    if (flag) {
      if (flag === '-X' || flag === '--method') {
        if (!known(value)) refuse('unknown')
        method = value.value.toUpperCase()
      } else if (['-f', '-F', '--field', '--raw-field'].includes(flag)) {
        body = true
        fields.push(value)
      } else if (flag === '--input') {
        body = true
        fields.push(null) // a file: its text cannot be known here
      }
    } else if (!v.startsWith('-') && endpoint === null) {
      if (!known(w)) refuse('unknown')
      endpoint = w.value
    }
  }
  if (endpoint === null) {
    if (viaXargs) refuse('unknown')
    return
  }
  const write = method ? method !== 'GET' : body
  checkGithubPath(endpoint, write, fields)
}

/** A GitHub API path, from gh or after api.github.com: merges, branch rules, and the graphql merge mutations. */
function checkGithubPath(endpoint, write, fields) {
  const path = endpoint.toLowerCase().replace(/^https?:\/\/api\.github\.com/, '').replace(/[?#].*$/s, '').replace(/^\/+/, '')
  const parts = path.split('/')
  if (parts.includes('merges') || /(^|\/)pulls\/[^/]+\/merge(\/|$)/.test(path)) refuse('merge')
  if (write && (parts.includes('rulesets') || parts.includes('protection'))) refuse('merge')
  // a branch moved, or a file committed, through the API is a push (L7)
  if (write && (/^repos\/[^/]+\/[^/]+\/git\/refs(\/|$)/.test(path) || /^repos\/[^/]+\/[^/]+\/contents(\/|$)/.test(path))) refuse('main')
  if (write && /^repos\/[^/]+\/[^/]+\/(statuses|check-runs|check-suites)(\/|$)/.test(path)) refuse('status')
  const unreadable = (f) => f === null || !known(f) || /^[^=]*=@/.test(f.value) || f.value.startsWith('@')
  if (write && /(^|\/)pulls\/[^/]+\/reviews(\/|$)/.test(path) && fields.some((f) => unreadable(f) || /approve/i.test(f.value))) refuse('approve')
  if (path === 'graphql' || path.startsWith('graphql')) {
    for (const f of fields) {
      if (unreadable(f)) refuse('unknown')
      if (MERGE_MUTATION.test(f.value)) refuse('merge')
      if (REF_MUTATION.test(f.value)) refuse('main')
      if (/addpullrequestreview|submitpullrequestreview/i.test(f.value) && /approve/i.test(f.value)) refuse('approve')
    }
  }
}

const HTTP_METHOD = new Set(['-X', '--request', '--method'])
const HTTP_BODY = /^(-d|-F|-T|--data.*|--form.*|--upload-file|--json|--post-data|--post-file|--body-data|--body-file)$/
function checkHttp(args) {
  let method = null
  let body = false
  const fields = []
  const urls = []
  for (let i = 0; i < args.length; i++) {
    const w = args[i]
    const v = w.value
    if (!known(w) && /github/i.test(v)) refuse('unknown')
    const glued = /^(--[a-z-]+)=(.*)$/s.exec(v) ?? /^(-[XdFT])(.+)$/s.exec(v)
    const flag = glued ? glued[1] : v
    const value = glued ? { ...w, value: glued[2] } : null
    if (HTTP_METHOD.has(flag)) {
      const m = value ?? args[++i]
      if (m === undefined || !known(m)) refuse('unknown')
      method = m.value.toUpperCase()
    } else if (HTTP_BODY.test(flag)) {
      body = true
      const d = value ?? (/^--(post-file|body-file|upload-file)$|^-T$/.test(flag) ? null : args[++i])
      fields.push(d === undefined ? null : d)
    } else if (/api\.github\.com/i.test(v)) urls.push(v.slice(v.toLowerCase().indexOf('api.github.com') + 'api.github.com'.length))
  }
  for (const url of urls) checkGithubPath(url, method ? method !== 'GET' : body, fields)
}

// ── shells ──────────────────────────────────────────────────────────────────

/** `sh -c text` is read as commands; a script file is not (an accepted gap); a shell that reads stdin needs a heredoc. */
function checkShell(args, cmd, ctx) {
  for (let j = 0; j < args.length; j++) {
    const v = args[j].value
    if (!known(args[j])) refuse('unknown')
    if (v === '--') return args[j + 1] === undefined ? stdinShell(cmd, ctx) : undefined
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(v)) {
      let k = j + 1
      while (k < args.length && /^[-+]/.test(args[k].value)) k += /^[-+][A-Za-z]*[oO]$/.test(args[k].value) ? 2 : 1
      const text = args[k]
      if (text === undefined || !known(text)) refuse('unknown')
      return checkText(text.value, deeper(ctx))
    }
    if (/^-[A-Za-z]*s[A-Za-z]*$/.test(v)) return stdinShell(cmd, ctx)
    if (/^[-+]/.test(v)) {
      if (/^[-+][A-Za-z]*[oO]$/.test(v)) j++
      continue
    }
    if (/^\/(dev\/stdin|dev\/fd\/0|proc\/self\/fd\/0)$/.test(v)) return stdinShell(cmd, ctx) // stdin named as the script (L7)
    return undefined // a script file
  }
  return stdinShell(cmd, ctx)
}
function stdinShell(cmd, ctx) {
  const input = cmd.redirects.filter((r) => /^0?<(<-?|<<)?$/.test(r.op))
  if (input.length !== 1) refuse('unknown')
  const [r] = input
  if (r.heredoc) return checkText(r.heredoc.body, deeper(ctx))
  if (r.op.endsWith('<<<')) {
    if (!known(r.target)) refuse('unknown')
    return checkText(r.target.value, deeper(ctx))
  }
  if (!known(r.target)) refuse('unknown')
  return undefined // < a script file
}

// ── judge files ─────────────────────────────────────────────────────────────

const LOCK_FILE = '.saen/process-kit.lock.json'
const SETTINGS_FILE = '.saen/process.json'
const BUILT_IN = [SETTINGS_FILE, LOCK_FILE, '.saen/agent-lock.mjs', '.claude/settings.json', '.claude/settings.local.json']
const NOT_IN_A_REPO = 'no folder from it up to the root has a .git'

/** The path with links resolved on the deepest part that exists. A link that leads nowhere is followed by hand. */
function resolveLinks(absolute, hops = 0) {
  if (hops > 40) refuse('unsure')
  let existing = absolute
  const rest = []
  for (;;) {
    try {
      lstatSync(existing)
      break
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') refuse('unsure')
      const up = dirname(existing)
      if (up === existing) break
      rest.unshift(basename(existing))
      existing = up
    }
  }
  let real
  try {
    real = realpathSync(existing)
  } catch {
    let link
    try {
      link = lstatSync(existing).isSymbolicLink() ? readlinkSync(existing) : null
    } catch {
      refuse('unsure')
    }
    if (link === null) refuse('unsure')
    return resolveLinks(join(resolve(dirname(existing), link), ...rest), hops + 1)
  }
  return rest.length ? join(real, ...rest) : real
}

const isFolder = (path) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** null when a write to `absolute` is allowed, else the reason key. */
function judgeVerdict(absolute, ctx) {
  const path = resolveLinks(resolve(absolute))
  const claude = resolveLinks(join(homedir(), '.claude'))
  if (['settings.json', 'settings.local.json'].some((n) => fold(join(claude, n)) === fold(path))) return (ctx.note.end = path), 'userSettings'
  let folder = path
  while (!isFolder(folder)) folder = dirname(folder)
  const found = kit.findTop(folder)
  if (!found.ok) return found.error.includes(NOT_IN_A_REPO) ? null : 'unsure'
  const info = repoInfo(found.top)
  const rel = relative(found.top, path).split(sep).join('/')
  // AFTER READY (above); also a .saen/process.json in error, to mend it
  const allowed = (mode = 'pre') => info.judged && ready(ctx, { mode, top: found.top, rel }).write
  if (info.error) return info.error === 'settings' && rel === SETTINGS_FILE && allowed() ? null : info.error
  if (rel.startsWith('../') || rel === '..') return 'unsure'
  if (isFolder(path)) {
    // a folder that may hold a judge file: no story owns a folder
    const parts = rel === '' ? [] : rel.split('/')
    return info.patterns.some((p) => mayHold(parts, p)) ? ((ctx.note.end = rel), 'judge') : null
  }
  if (!info.patterns.some((p) => kit.matchesPath(p, rel))) return null
  if (storyOwns(rel, found.top, ctx) ? (allowed('own'), 1) : allowed()) return null
  return (ctx.note.end = rel), 'judge'
}

/** AFTER READY: { write } or { end } (logged there), {} on any failure; note.ended: on the end list. */
function ready(ctx, ask) {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./agent-lock-ready.mjs', import.meta.url))], {
    input: JSON.stringify({ cwd: ctx.cwd, transcript: ctx.transcript, change: ctx.change, ...ask }),
    encoding: 'utf8',
    timeout: LOCK_SYNC_MS,
  })
  try {
    const answer = JSON.parse(r.status === 0 ? r.stdout : '')
    ctx.note.ended ||= answer.end === true
    return answer
  } catch {
    return {}
  }
}

/** True when a path that fits `pattern` may be inside the folder whose parts are given. */
function mayHold(folderParts, pattern) {
  const parts = pattern.split('/')
  for (let i = 0; i < folderParts.length; i++) {
    if (parts[i] === undefined) return false
    if (parts[i] === '**') return true
    if (!kit.matchesPath(parts[i], folderParts[i])) return false
  }
  return parts.length > folderParts.length
}

function git(top, args) {
  const result = spawnSync('git', ['--no-replace-objects', ...kit.SAFE_GIT, ...args], {
    cwd: top,
    env: kit.gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 16 * MAX_FILE,
    timeout: GIT_MS,
  })
  if (result.error) refuse('unsure')
  return { ok: result.status === 0, out: result.stdout }
}
const lines = (bytes) => bytes.toString('utf8').split('\n').filter(Boolean)

/** One entry of a commit's tree: { mode, id } or null. */
function treeEntry(top, commit, path) {
  const listed = git(top, ['ls-tree', '-z', '--full-tree', commit, '--', path])
  if (!listed.ok) refuse('unsure')
  const m = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t([^\0]*)\0$/.exec(listed.out.toString('utf8'))
  return m && m[4] === path ? { mode: m[1], id: m[3] } : null
}
function blobText(top, entry) {
  if (entry.mode !== '100644' && entry.mode !== '100755') return null
  const blob = git(top, ['cat-file', 'blob', entry.id])
  if (!blob.ok || blob.out.length > MAX_FILE) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(blob.out)
  } catch {
    return null
  }
}

/** The default ref (R15): the branch refs/remotes/origin/HEAD names, else refs/remotes/origin/main. */
function defaultRef(top) {
  const named = git(top, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])
  const candidates = named.ok ? [lines(named.out)[0]] : []
  candidates.push('refs/remotes/origin/main')
  for (const ref of candidates) {
    if (!ref || !ref.startsWith('refs/remotes/origin/')) continue
    const id = git(top, ['rev-parse', '--verify', '-q', `${ref}^{commit}`])
    if (id.ok) return { branch: ref.slice('refs/remotes/origin/'.length), commit: lines(id.out)[0] }
  }
  return null
}

const onlyMissing = (errors) => errors.length === 1 && /^\.saen\/process\.json is missing( in |$)/.test(errors[0])

/** The paths a lock lists, or null when the lock is there but cannot be used. */
function lockPaths(text) {
  try {
    const files = JSON.parse(text)?.files
    if (files === null || typeof files !== 'object' || Array.isArray(files)) return null
    const paths = Object.keys(files)
    return paths.every((p) => kit.pathPatternProblem(p) === null) ? paths : null
  } catch {
    return null
  }
}
function diskLock(top) {
  const path = join(top, LOCK_FILE)
  let stat
  try {
    if (lstatSync(join(top, '.saen')).isSymbolicLink()) return null
    stat = lstatSync(path)
  } catch (error) {
    return error.code === 'ENOENT' || error.code === 'ENOTDIR' ? [] : null
  }
  if (!stat.isFile() || stat.size > MAX_FILE) return null
  try {
    return lockPaths(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

const repos = new Map()
/** A repo's judge patterns and its default ref: { error, patterns, ref }, read once. */
function repoInfo(top) {
  if (repos.has(top)) return repos.get(top)
  const info = { error: null, patterns: [...BUILT_IN], ref: null, integration: [], onRef: [] }
  repos.set(top, info)
  const opened = kit.openRepo(top)
  if (!opened.ok || opened.top !== top) {
    info.error = 'unsure'
    return info
  }
  const add = (settings) => info.patterns.push(...settings.judgeFiles)
  // integrationBranch, read from the same two copies as the judge patterns (L8(b)): {NN} digits, {slug} no `/`;
  // onRef, for the watch: the default ref's only (AFTER READY)
  const integration = (text, ref) => {
    try {
      const template = JSON.parse(text).integrationBranch
      if (typeof template !== 'string' || template === '') return
      const body = escapeRegExp(template).replaceAll('\\{NN\\}', '[0-9]+').replaceAll('\\{slug\\}', '[^/]+')
      info.integration.push(new RegExp(`^${body}$`, 'i'))
      if (ref) info.onRef.push(info.integration.at(-1))
    } catch {
      info.error ??= 'settings'
    }
  }
  const disk = kit.readWorkTreeSettings(top)
  if (disk.ok) {
    add(disk.settings)
    try {
      integration(readFileSync(join(top, SETTINGS_FILE), 'utf8'))
    } catch {
      info.error ??= 'settings'
    }
  } else if (!onlyMissing(disk.errors)) info.error = 'settings'
  const locks = [diskLock(top)]
  info.ref = defaultRef(top)
  if (info.ref) {
    const committed = kit.readCommitSettings(info.ref.commit, top)
    if (committed.ok) {
      add(committed.settings)
      info.judged = committed.settings.optIn.judgeFromMain === true
      const settingsEntry = treeEntry(top, info.ref.commit, SETTINGS_FILE)
      const text = settingsEntry && blobText(top, settingsEntry)
      if (typeof text === 'string') integration(text, true)
      else info.error ??= 'settings'
    }
    else if (!onlyMissing(committed.errors)) info.error = 'settings'
    const entry = treeEntry(top, info.ref.commit, LOCK_FILE)
    if (entry) {
      const text = blobText(top, entry)
      locks.push(text === null ? null : lockPaths(text))
    }
  }
  if (locks.includes(null)) info.error ??= 'unsure'
  else for (const l of locks) info.patterns.push(...l)
  return info
}

const folders = new Map()
/** What a folder's repo says for a push: { story, branch, defaultBranch, remoteRefs (folded) }. */
function folderState(folder) {
  const found = kit.findTop(folder)
  if (!found.ok) {
    if (found.error.includes(NOT_IN_A_REPO)) return { story: false, branch: null, defaultBranch: null }
    refuse('unsure')
  }
  const { top } = found
  if (folders.has(top)) return folders.get(top)
  if (!kit.openRepo(top).ok) refuse('unsure')
  const head = git(top, ['symbolic-ref', '-q', 'HEAD'])
  const ref = head.ok ? lines(head.out)[0] ?? '' : ''
  const branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null
  const tracking = git(top, ['for-each-ref', '--format=%(refname)', 'refs/remotes/'])
  if (!tracking.ok) refuse('unsure')
  const remoteRefs = lines(tracking.out).map(fold)
  const state = { top, story: linkedWorktree(top) && /^story\//.test(branch ?? ''), branch, defaultBranch: defaultRef(top)?.branch ?? null, remoteRefs }
  folders.set(top, state)
  return state
}

/** True when `top` is a linked worktree: its .git is a file, and its git folder is not the common one. */
function linkedWorktree(top) {
  try {
    if (!lstatSync(join(top, '.git')).isFile()) return false
  } catch {
    return false
  }
  const own = git(top, ['rev-parse', '--absolute-git-dir'])
  const common = git(top, ['rev-parse', '--git-common-dir'])
  if (!own.ok || !common.ok) return false
  try {
    return realpathSync(lines(own.out)[0]) !== realpathSync(resolve(top, lines(common.out)[0]))
  } catch {
    return false
  }
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** R13: true only when the story of this worktree's branch, as committed on its integration branch, lists `rel`. */
function storyOwns(rel, top, ctx) {
  try {
    const cwdTop = kit.findTop(ctx.cwd)
    if (!cwdTop.ok || cwdTop.top !== top) return false
    const state = folderState(top)
    if (!linkedWorktree(top)) return false
    const id = /^story\/([A-Za-z0-9][A-Za-z0-9.]*)-[^\s]+$/.exec(state.branch ?? '')?.[1]
    if (!id) return false
    const info = repoInfo(top)
    if (!info.ref) return false
    const settingsEntry = treeEntry(top, info.ref.commit, SETTINGS_FILE)
    const settingsText = settingsEntry && blobText(top, settingsEntry)
    const template = settingsText && JSON.parse(settingsText).integrationBranch
    if (typeof template !== 'string' || !template.includes('{NN}') || !template.includes('{slug}')) return false
    const branchName = new RegExp(
      `^${escapeRegExp(template).replace('\\{NN\\}', '(?<NN>[0-9]+)').replace('\\{slug\\}', '(?<slug>[^/]+)')}$`,
    )
    const storyName = new RegExp(`^docs/epics/([^/]+)/stories/STORY-${escapeRegExp(id)}-[^/]*\\.md$`)
    const holding = new Set()
    let own = null
    for (const ref of lines(git(top, ['for-each-ref', '--format=%(refname)', 'refs/heads/']).out)) {
      const m = branchName.exec(ref.slice('refs/heads/'.length))
      if (!m) continue
      const folder = `${m.groups.NN}-${m.groups.slug}`
      const listed = git(top, ['ls-tree', '-r', '-z', '--full-tree', ref, '--', 'docs/epics/'])
      if (!listed.ok) return false
      const mine = []
      for (const line of listed.out.toString('utf8').split('\0')) {
        const e = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t(.*)$/s.exec(line)
        const s = e && storyName.exec(e[4])
        if (!s) continue
        holding.add(s[1])
        if (s[1] === folder) mine.push({ mode: e[1], id: e[3] })
      }
      if (mine.length > 1 || (mine.length && own)) return false
      if (mine.length) own = mine[0]
    }
    if (holding.size !== 1 || !own) return false
    const text = blobText(top, own)
    return text !== null && filesPaths(text).some((p) => kit.matchesPath(p, rel))
  } catch {
    return false
  }
}

/** The paths a story's `## Files` lists, read by collision-check.mjs's rules. */
function filesPaths(text) {
  const all = text.split(/\r?\n/)
  const start = all.findIndex((l) => /^## Files\s*$/.test(l))
  if (start === -1) return []
  const items = []
  const paragraph = []
  let current = null
  for (const line of all.slice(start + 1)) {
    if (/^## /.test(line)) break
    if (line.startsWith('- ')) {
      current = { text: line.slice(2) }
      items.push(current)
    } else if (current && /^\s+\S/.test(line)) current.text += ` ${line.trim()}`
    else {
      current = null
      if (line.trim() !== '') paragraph.push({ text: line.trim() })
    }
  }
  const paths = []
  for (const item of items.length ? items : paragraph) {
    const itemText = item.text.trim()
    if (/^(Read only|Not)\b/i.test(itemText)) continue
    let depth = 0
    for (const part of itemText.split(/(`[^`]*`)/)) {
      if (part.length >= 2 && part.startsWith('`') && part.endsWith('`')) {
        const raw = part.slice(1, -1)
        if (depth > 0 || raw === '' || /\s/.test(raw)) continue
        const span = raw.replace(/:\d+(-\d+)?$/, '')
        if (span.includes('/') || span.includes('.')) paths.push(...expandBraces(span))
        continue
      }
      for (const c of part) {
        if (c === '(') depth++
        else if (c === ')' && depth > 0) depth--
      }
    }
  }
  return paths
}

// ── the judge-file watch (kit 1.8.8, story 112.4; see THE JUDGE-FILE WATCH above) ──

const WATCH_FILE_MAX = 8 * 1024 * 1024 // a larger judge file is compared by size and time, and put back from no copy
const WATCH_FILES_MAX = 5000
const CALL_ID = /^[A-Za-z0-9_-]{1,128}$/
const ABSENT = Object.freeze({ kind: 'absent', key: 'absent' })
const SETTINGS_RELS = new Set(['.claude/settings.json', '.claude/settings.local.json'])
const DAY_MS = 24 * 60 * 60 * 1000
const KEEP_MS = 30 * DAY_MS // a copy no record names is removed after this
const EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure'])

/** The watch's folder, <state dir>/check-records/judge-watch: each folder made 0700, and this user's own. */
function watchStore() {
  const given = process.env.SAEN_STATE_DIR
  const state = given !== undefined && isAbsolute(given) ? resolve(given) : join(homedir(), '.saen-kit')
  const root = join(state, 'check-records', 'judge-watch')
  for (const folder of [state, join(state, 'check-records'), root, join(root, 'good'), join(root, 'calls'), join(root, 'blobs')]) {
    try {
      mkdirSync(folder, { mode: 0o700 })
    } catch (error) {
      if (error.code !== 'EEXIST') refuse('watch')
    }
    const stat = lstatSync(folder)
    if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) refuse('watch')
  }
  return { state, root }
}

/** Writes a whole file under a new name, then moves it over `path`, so a reader never sees half of it. */
function saveWhole(path, data, mode = 0o600) {
  const draft = join(dirname(path), `.${basename(path)}.${randomUUID()}.draft`)
  try {
    writeFileSync(draft, data, { mode, flag: 'wx' })
    chmodSync(draft, mode) // the umask may have taken bits away
    renameSync(draft, path)
  } finally {
    rmSync(draft, { force: true })
  }
}
function readJson(path) {
  try {
    const stat = lstatSync(path)
    return stat.isFile() && stat.size <= 64 * MAX_FILE ? JSON.parse(readFileSync(path, 'utf8')) : null
  } catch {
    return null
  }
}
function keepBlob(store, entry) {
  if (entry.kind !== 'file') return
  const path = join(store.root, 'blobs', entry.sha)
  if (lstatSync(path, { throwIfNoEntry: false })?.isFile()) return
  saveWhole(path, entry.bytes)
}
function readBlob(store, sha) {
  if (typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha)) return null
  try {
    const bytes = readFileSync(join(store.root, 'blobs', sha))
    return sha256(bytes) === sha ? bytes : null
  } catch {
    return null
  }
}

/** A Claude settings file read as { value, part }: part is the value without permissions.allow and
 * permissions.additionalDirectories, the two lists Claude Code itself adds to; undefined when it is not a JSON object. */
function settingsPart(bytes) {
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (!isObject(value)) return undefined
    const part = structuredClone(value)
    if (isObject(part.permissions)) {
      delete part.permissions.allow
      delete part.permissions.additionalDirectories
      if (Object.keys(part.permissions).length === 0) delete part.permissions
    }
    return { value, part }
  } catch {
    return undefined
  }
}
const stable = (v) =>
  Array.isArray(v) ? `[${v.map(stable).join(',')}]` : isObject(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v)
function settingsKey(bytes) {
  const read = settingsPart(bytes)
  if (read === undefined) return `raw ${sha256(bytes)}`
  return Object.keys(read.part).length ? `json ${sha256(stable(read.part))}` : 'absent'
}

/** What is at a path now: { kind: file|absent|other, key (what is compared), sha, mode, bytes }. */
function entryOf(abs, settings) {
  let stat
  try {
    stat = lstatSync(abs)
  } catch (error) {
    return error.code === 'ENOENT' || error.code === 'ENOTDIR' ? ABSENT : { kind: 'other', key: `error ${error.code}` }
  }
  if (stat.isSymbolicLink()) {
    let to = '?'
    try {
      to = readlinkSync(abs)
    } catch {
      // the link's text cannot be read: '?' still differs from a file
    }
    return { kind: 'other', key: `link ${to}` }
  }
  if (!stat.isFile()) return { kind: 'other', key: stat.isDirectory() ? 'folder' : 'special' }
  if (stat.size > WATCH_FILE_MAX) return { kind: 'other', key: `big ${stat.size} ${stat.mtimeMs}` }
  const bytes = readFileSync(abs)
  const sha = sha256(bytes)
  return { kind: 'file', key: settings ? settingsKey(bytes) : sha, sha, mode: stat.mode & 0o7777, bytes }
}
const stored = (files) => Object.fromEntries(Object.entries(files).map(([rel, { bytes, ...rest }]) => [rel, rest]))
const keysOf = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])]
const placeId = (top) => sha256(top).slice(0, 24)

/** The places a call may change: ~/.claude's two settings files, the cwd's worktree and the repo's main checkout. */
function watchPlaces(cwd) {
  const places = [{ top: join(homedir(), '.claude'), files: ['settings.json', 'settings.local.json'], settings: () => true, owns: () => false, onBranch: () => false }, ...grant.machinePlaces()]
  const found = cwd === null ? { ok: false } : kit.findTop(cwd)
  if (!found.ok) return places
  const tops = [found.top]
  const main = mainCheckout(found.top)
  if (main !== null && main !== found.top) tops.push(main)
  for (const top of tops) {
    let info = { patterns: BUILT_IN, ref: null, integration: [], onRef: [] }
    try {
      info = repoInfo(top)
    } catch {
      // a repo it cannot read: its built-in judge paths are still watched
    }
    places.push({
      top,
      ref: info.ref?.commit,
      files: watchList(top, info.patterns),
      settings: (rel) => SETTINGS_RELS.has(rel.toLowerCase()),
      owns: (rel) => {
        try {
          return storyOwns(rel, top, { cwd })
        } catch {
          return false
        }
      },
      onBranch: (rel, entry) => onBranch(top, info, rel, entry),
    })
  }
  return places
}
function mainCheckout(top) {
  try {
    const common = git(top, ['rev-parse', '--git-common-dir'])
    const dir = common.ok ? resolve(top, lines(common.out)[0] ?? '') : ''
    return basename(dir) === '.git' && isFolder(dirname(dir)) ? realpathSync(dirname(dir)) : null
  } catch {
    return null
  }
}
/** The judge paths of a folder to watch: each literal pattern (there or not), and the files a glob pattern fits below
 * its literal folder. A pattern that starts with a glob is not listed (the header says so). */
function watchList(top, patterns) {
  const files = new Set()
  const list = (folder) => {
    try {
      return lstatSync(join(top, folder)).isSymbolicLink() ? [] : readdirSync(join(top, folder))
    } catch {
      return []
    }
  }
  for (const pattern of patterns) {
    const parts = pattern.split('/')
    const firstGlob = parts.findIndex((p) => /[*?[]/.test(p))
    if (firstGlob < 0) files.add(pattern)
    if (firstGlob <= 0) continue
    let bases = ['']
    for (const part of parts.slice(0, firstGlob)) bases = bases.flatMap((b) => list(b).filter((n) => fold(n) === fold(part)).map((n) => (b ? `${b}/${n}` : n)))
    const queue = [...bases]
    while (queue.length && files.size < WATCH_FILES_MAX) {
      const folder = queue.shift()
      for (const n of list(folder)) {
        const rel = `${folder}/${n}`
        if (kit.matchesPath(pattern, rel)) files.add(rel)
        if (isFolder(join(top, rel))) queue.push(rel)
      }
    }
  }
  return [...files].slice(0, WATCH_FILES_MAX)
}
/** True when the file's new state is the one committed on the default ref or on a local integration branch. */
function onBranch(top, info, rel, entry) {
  if (entry.kind !== 'file' && entry.kind !== 'absent') return false
  try {
    const refs = info.ref ? [info.ref.commit] : []
    if (info.onRef.length) {
      for (const ref of lines(git(top, ['for-each-ref', '--format=%(refname)', 'refs/heads/']).out)) {
        if (info.onRef.some((re) => re.test(ref.slice('refs/heads/'.length)))) refs.push(ref)
      }
    }
    // a file gone is taken as good only when one of the branches lacks it and another has it (a switch of branch), so
    // a file no branch holds (a local settings file) is put back
    let lacks = false
    let holds = false
    for (const ref of refs) {
      const there = treeEntry(top, ref, rel)
      if (there === null) lacks = true
      else holds = true
      if (entry.kind === 'file' && there !== null && there.id === gitBlobId(entry.bytes, there.id.length)) return true
    }
    return entry.kind === 'absent' && lacks && holds
  } catch {
    // a branch it cannot read is not one the file is on
  }
  return false
}
const gitBlobId = (bytes, length) =>
  createHash(length === 64 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')

function currentOf(place) {
  const now = {}
  for (const rel of place.files) now[rel] = entryOf(join(place.top, rel), place.settings(rel))
  return now
}
const shown = (text, max = 200) => String(text).replace(/[^\P{Cc}]/gu, '?').slice(0, max)
function logChange(store, change) {
  appendFileSync(join(store.root, 'changes.jsonl'), `${JSON.stringify({ time: new Date().toISOString(), ...change })}\n`, { mode: 0o600 })
}
/** The last-known-good hashes of a place become `now`; a change from them is logged first (made between calls). */
function takeAsGood(store, place, now, tool, when) {
  const path = join(store.root, 'good', `${placeId(place.top)}.json`)
  const good = readJson(path)
  if (good?.top === place.top && isObject(good.files)) {
    for (const rel of keysOf(good.files, now)) {
      const [before, after] = [good.files[rel] ?? ABSENT, now[rel] ?? ABSENT]
      if (before.key !== after.key) logChange(store, { top: place.top, path: shown(rel), before: before.sha ?? before.key, after: after.sha ?? after.key, when, tool, done: 'taken as good' })
    }
  }
  saveWhole(path, JSON.stringify({ v: 1, top: place.top, files: stored(now) }))
}

/** Before a call: each place's hashes and bytes are kept, under the call's id; a change made since the last call is
 * taken as good and logged. */
function watchBefore(store, places, callId, tool) {
  const snapshot = {}
  for (const place of places) {
    grant.resume(store, place)
    const now = currentOf(place)
    for (const entry of Object.values(now)) keepBlob(store, entry)
    takeAsGood(store, place, now, tool, 'between calls')
    snapshot[placeId(place.top)] = { top: place.top, files: stored(now) }
  }
  if (callId) saveWhole(join(store.root, 'calls', `${callId}.json`), JSON.stringify({ v: 1, time: new Date().toISOString(), places: snapshot }))
  prune(store)
}

/** After a call: each judge file that changed during it, no story owning it and no branch holding it, is put back.
 * Returns [{ top, rel, back, kept }], one for each file put back (or that could not be). */
function watchAfter(store, places, callId, tool, run) {
  const callFile = callId ? join(store.root, 'calls', `${callId}.json`) : null
  const call = callFile ? readJson(callFile) : null
  const refused = []
  for (const place of places) {
    const now = currentOf(place)
    for (const entry of Object.values(now)) keepBlob(store, entry)
    const usable = (one) => isObject(one) && one.top === place.top && isObject(one.files)
    let before = call?.places?.[placeId(place.top)]
    // no copy from before the call (its PreToolUse cut off, no id): the last-known-good hashes stand in for it
    if (!usable(before)) before = readJson(join(store.root, 'good', `${placeId(place.top)}.json`))
    if (!usable(before)) {
      takeAsGood(store, place, now, tool, 'after a call with no copy from before it')
      continue
    }
    const changed = keysOf(before.files, now).filter((rel) => (before.files[rel] ?? ABSENT).key !== (now[rel] ?? ABSENT).key)
    const sync = run && changed.includes(LOCK_FILE) ? grant.adopt(store, place, before.files, now, changed, run) ?? lockSync(store, place, before.files, now, changed, run) : ''
    for (const rel of changed) {
      const [was, is] = [before.files[rel] ?? ABSENT, now[rel] ?? ABSENT]
      const change = { top: place.top, path: shown(rel), before: was.sha ?? was.key, after: is.sha ?? is.key, when: 'during a call', tool }
      if (sync === 'integration') {
        logChange(store, { ...change, command: shown(run.command), worktree: shown(place.top, 300), done: 'taken as good: it matches the committed kit source' })
        alignCalls(store, callFile, placeId(place.top), rel, is)
        continue
      }
      const story = (sync === 'story' || sync === 'owner') && rel === LOCK_FILE
      const why = story || sync === 'refused' ? null : place.owns(rel) ? (run && ready(run, { mode: 'own', top: place.top, rel }), 'its story owns it') : place.onBranch(rel, is) ? 'it is committed on the default or an integration branch' : run && ready(run, { mode: 'watch', top: place.top, rel }).write ? 'written after Ready (logged)' : null
      if (why) {
        logChange(store, { ...change, done: `taken as good: ${why}` })
        continue
      }
      const back = putBack(store, place, rel, was, is)
      logChange(store, { ...change, done: back ? 'put back' : 'could not be put back' })
      now[rel] = entryOf(join(place.top, rel), place.settings(rel))
      keepBlob(store, now[rel])
      if (back) alignCalls(store, callFile, placeId(place.top), rel, now[rel])
      refused.push({ top: place.top, rel, back, kept: is.kind === 'file' ? join(store.root, 'blobs', is.sha) : null, story: story && sync })
    }
    saveWhole(join(store.root, 'good', `${placeId(place.top)}.json`), JSON.stringify({ v: 1, top: place.top, files: stored(now) }))
  }
  if (callFile) rmSync(callFile, { force: true })
  return refused
}

/** lock-sync.mjs's word for a call that changed the lock: `integration`, `story`, `owner` or ''. Run, not imported
 * (the lock imports opt-in.mjs, and adopt-grant.mjs to watch); any failure is '', which puts the lock back. LOCK_SYNC_MS stays
 * well under the hook's 10 s, so the watch still puts files back after a slow check. */
const LOCK_SYNC_MS = 4000
function lockSync(store, place, files, now, changed, run) {
  const oldLock = readBlob(store, files[LOCK_FILE]?.sha)
  const lock = now[LOCK_FILE]?.bytes
  if (place.ref === undefined || !oldLock || !lock) return ''
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./lock-sync.mjs', import.meta.url))], {
    input: JSON.stringify({ top: place.top, ref: place.ref, transcript: run.transcript, oldLock: oldLock.toString('utf8'), lock: lock.toString('utf8'), changed: changed.map((path) => ({ path, sha: now[path]?.kind === 'file' ? now[path].sha : null })) }),
    encoding: 'utf8',
    timeout: LOCK_SYNC_MS,
  })
  return !result.error && result.status === 0 && ['integration', 'story', 'owner'].includes(result.stdout) ? result.stdout : ''
}

/** A call still running whose copy from before holds the change just put back (its Pre ran after the change was made)
 * gets the file as put back, so that its Post does not bring the change again. */
function alignCalls(store, own, id, rel, entry) {
  const folder = join(store.root, 'calls')
  for (const n of readdirSync(folder)) {
    const path = join(folder, n)
    if (path === own || !n.endsWith('.json')) continue
    const call = readJson(path)
    const files = call?.places?.[id]?.files
    if (!isObject(files) || (files[rel] ?? ABSENT).key === entry.key) continue
    files[rel] = stored({ [rel]: entry })[rel]
    try {
      saveWhole(path, JSON.stringify(call))
    } catch {
      // that call ended meanwhile
    }
  }
}

/** Puts a file back as it was before the call: true when done. A folder or a link from before is left to the owner. */
function putBack(store, place, rel, was, is) {
  const abs = join(place.top, rel)
  try {
    if (is.key === 'folder' || is.key === 'special' || is.key.startsWith('error ')) return false
    let bytes = null
    if (was.kind === 'file') {
      bytes = readBlob(store, was.sha)
      if (bytes === null) return false
    } else if (was.kind !== 'absent') return false
    if (place.settings(rel)) bytes = withAllowLists(bytes, is)
    if (is.kind !== 'absent') rmSync(abs, { force: true })
    if (bytes === null) return true
    mkdirSync(dirname(abs), { recursive: true })
    saveWhole(abs, bytes, was.mode ?? 0o644)
    return true
  } catch {
    return false
  }
}
/** A settings file's bytes from before, with the allow lists as they are now (Claude Code may have added to them while
 * the call waited for the owner's answer). null: no file. */
function withAllowLists(bytes, is) {
  const now = is.kind === 'file' ? settingsPart(is.bytes) : undefined
  const then = bytes === null ? { value: {} } : settingsPart(bytes)
  if (then === undefined || now === undefined || !isObject(now.value.permissions)) return bytes
  const out = then.value
  const permissions = isObject(out.permissions) ? out.permissions : {}
  for (const key of ['allow', 'additionalDirectories']) {
    if (Object.hasOwn(now.value.permissions, key)) permissions[key] = now.value.permissions[key]
    else delete permissions[key]
  }
  if (Object.keys(permissions).length) out.permissions = permissions
  else delete out.permissions
  return Object.keys(out).length || bytes !== null ? Buffer.from(`${JSON.stringify(out, null, 2)}\n`) : null
}

/** Once a day: a call's copy older than a day is removed, and a kept file no record names after KEEP_MS. */
function prune(store) {
  const mark = join(store.root, 'pruned')
  const age = (path) => Date.now() - (lstatSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0)
  if (age(mark) < DAY_MS) return
  saveWhole(mark, new Date().toISOString())
  const named = new Set()
  const collect = (record) => {
    for (const place of Object.values(isObject(record?.places) ? record.places : record ? { one: record } : {})) {
      for (const entry of Object.values(isObject(place?.files) ? place.files : {})) if (typeof entry?.sha === 'string') named.add(entry.sha)
    }
  }
  for (const n of readdirSync(join(store.root, 'calls'))) {
    const path = join(store.root, 'calls', n)
    if (age(path) > DAY_MS) rmSync(path, { force: true })
    else collect(readJson(path))
  }
  for (const n of readdirSync(join(store.root, 'good'))) collect(readJson(join(store.root, 'good', n)))
  for (const n of readdirSync(join(store.root, 'blobs'))) {
    const path = join(store.root, 'blobs', n)
    if (!named.has(n) && age(path) > KEEP_MS) rmSync(path, { force: true })
  }
}

/** `watch` mode: the hook JSON of PreToolUse, PostToolUse or PostToolUseFailure. Returns the refusal line, or null.
 * null bytes: a payload over WATCH_INPUT, only ever a tool's result, so it is read as a PostToolUse of the hook's own
 * folder with no id: the call's changes are found against the last-known-good hashes. */
function watchPayload(bytes) {
  const started = Date.now()
  const dir = process.env.CLAUDE_PROJECT_DIR
  let input = { hook_event_name: 'PostToolUse', tool_name: 'a call too large to read', cwd: dir && isAbsolute(dir) ? dir : process.cwd() }
  try {
    if (bytes !== null) input = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  } catch {
    refuse('payload')
  }
  if (!isObject(input) || !EVENTS.has(input.hook_event_name) || typeof input.tool_name !== 'string') refuse('payload')
  const cwd = typeof input.cwd === 'string' && isAbsolute(input.cwd) && input.cwd.length <= MAX_PATH && !HIDDEN.test(input.cwd) ? input.cwd : null
  const callId = typeof input.tool_use_id === 'string' && CALL_ID.test(input.tool_use_id) ? input.tool_use_id : null
  const tool = shown(input.tool_name, 64)
  const store = watchStore()
  const places = watchPlaces(cwd)
  if (input.hook_event_name === 'PreToolUse') {
    try {
      watchBefore(store, places, callId, tool)
    } catch (error) {
      if (error instanceof Refusal) throw error
      refuse('watch')
    }
    return null
  }
  const run = { command: input.tool_input?.command ?? tool, transcript: input.transcript_path, cwd, change: input.tool_input?.command ?? JSON.stringify(input.tool_input ?? tool), note: {} }
  const refused = watchAfter(store, places, callId, tool, run)
  if (!refused.length) return null
  const names = refused.slice(0, 3).map((r) => shown(r.rel, 120)).join(', ') + (refused.length > 3 ? `, and ${refused.length - 3} more` : '')
  const all = refused.every((r) => r.back)
  const line = `a judge file changed during this call and no approved story owns it (${names}): ${all ? 'it is put back, and the changed copy is kept for the owner' : 'not all of it could be put back, so the owner restores it'}${run.note.ended ? ': added to the end list; carry on without it.' : '. Stop and ask the owner: only the owner changes judge files.'}${refused.some((r) => r.story === 'owner') ? " This repo's default branch holds no kit source: the owner syncs the kit here, in a terminal." : refused.some((r) => r.story) ? ' In a story worktree the kit lock does not change: sync the lock in the integration worktree.' : ''}`
  const kept = refused.map((r) => `${shown(r.rel, 120)} in ${shown(r.top, 300)}: ${r.back ? 'put back' : 'NOT put back'}${r.kept ? `, its changed copy ${r.kept}` : ''}`).join('; ')
  const record = { time: new Date().toISOString(), repo: refused[0].top, guard: 'agent-lock', key: 'judgeWatch', ms: Date.now() - started, line: `${line} ${kept}`, ownerOnly: !run.note.ended }
  appendFileSync(join(store.state, 'guard-refusals.jsonl'), `${JSON.stringify(record)}\n`, { mode: 0o600 })
  return line
}

// ── the payload ─────────────────────────────────────────────────────────────

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead'])
const HIDDEN = /[^\P{Cc}\t\n]/u

function checkPayload(bytes) {
  let input
  try {
    input = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  } catch {
    refuse('payload')
  }
  if (!isObject(input) || input.hook_event_name !== 'PreToolUse') refuse('payload')
  const { tool_name: tool, tool_input: args, cwd } = input
  if (typeof tool !== 'string' || !tool || !isObject(args)) refuse('payload')
  const isCommand = tool === 'Bash' || (tool === 'Monitor' && Object.hasOwn(args, 'command'))
  const hasPath = Object.hasOwn(args, 'file_path') || Object.hasOwn(args, 'notebook_path')
  const isEdit = EDIT_TOOLS.has(tool) || (!READ_TOOLS.has(tool) && !isCommand && hasPath)
  if (!isCommand && !isEdit) return
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || cwd.length > MAX_PATH || HIDDEN.test(cwd)) refuse('payload')
  // head.moved: an earlier command in this text may have changed the branch HEAD names (F3)
  // env.gitPlace: GIT_DIR, GIT_WORK_TREE or GIT_COMMON_DIR was set or exported earlier in this text (N4)
  // transcript, change, note (shared by the copies of ctx): AFTER READY
  const ctx = { cwd, depth: 0, budget: { work: 0 }, folders: { list: [cwd], unknown: false }, head: { moved: false }, env: { gitPlace: false }, transcript: input.transcript_path, change: isCommand ? args.command : JSON.stringify(args), note: {} }
  try {
    checkCall(args, isEdit, ctx)
  } catch (error) {
    if (!['judge', 'userSettings'].includes(error.key) || !(ctx.note.ended || ready(ctx, { mode: 'end', rel: ctx.note.end ?? '' }).end)) throw error
    refuse('endList')
  }
}
function checkCall(args, isEdit, ctx) {
  if (isEdit) {
    const path = args.file_path ?? args.notebook_path
    if (typeof path !== 'string' || !path || path.length > MAX_PATH || HIDDEN.test(path)) refuse('payload')
    const reason = judgeVerdict(resolve(ctx.cwd, path), ctx)
    if (reason) refuse(reason)
    return
  }
  const { command } = args
  if (typeof command !== 'string' || !command.trim() || Buffer.byteLength(command) > MAX_COMMAND) refuse('payload')
  if (HIDDEN.test(command)) refuse('payload')
  try {
    checkText(command, ctx)
  } catch (error) {
    if (!(error instanceof Refusal) || error.key !== 'unreadable') throw error
    if (hasTrigger(command)) refuse('unknown')
  }
}

// The exit code is 2 until a check finishes; a finished check sets it to 0.
process.exitCode = 2
let finished = false
/** Ends the run: exit 0 with no output when `key` is empty, else exit 2 with one line (`text`, or the key's reason). */
function finish(key, text) {
  if (finished) return
  finished = true
  process.exitCode = key ? 2 : 0
  if (!key) process.exit()
  process.stderr.write(`agent-lock: ${text ?? REASONS[key] ?? REASONS.internal}\n`, () => process.exit())
}
process.on('uncaughtException', () => (finished ? process.exit(2) : finish('internal')))
process.on('unhandledRejection', () => (finished ? process.exit(2) : finish('internal')))

// No argument: the lock (PreToolUse). `watch`: the judge-file watch.
const MODE = process.argv[2]
if (process.argv.length > 3 || (MODE !== undefined && MODE !== 'watch')) finish('payload')
else {
  const chunks = []
  let size = 0
  setTimeout(() => finish('payload'), INPUT_MS)
  process.stdin.on('error', () => finish('payload'))
  process.stdin.on('data', (chunk) => {
    size += chunk.length
    if (size <= (MODE === 'watch' ? WATCH_INPUT : MAX_INPUT)) chunks.push(chunk)
    else if (MODE === 'watch') chunks.length = 0 // read on and dropped: watchPayload(null) still compares
    else finish('payload')
  })
  process.stdin.on('end', async () => {
    if (finished) return
    let reason = ''
    let line
    try {
      // Loaded here, not with a static import, so that a missing or broken opt-in.mjs is a refusal, not a crash.
      kit = await import('./opt-in.mjs')
      if (MODE === 'watch') {
        grant = await import('./adopt-grant.mjs')
        line = watchPayload(size > WATCH_INPUT ? null : Buffer.concat(chunks)) ?? undefined
        if (line) reason = 'judge'
      } else checkPayload(Buffer.concat(chunks))
    } catch (error) {
      reason = error instanceof Refusal ? error.key : 'internal'
      line = undefined
    }
    finish(reason, line)
  })
}
