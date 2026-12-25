#!/usr/bin/env node
/**
 * command-guard.mjs — a Claude Code PreToolUse hook that refuses common hook, push and process-stopping mistakes.
 *
 * A MISTAKE GUARD, NOT A SECURITY BOUNDARY: script files, variables, other tools and encoded commands can get past it.
 * It reads the hook JSON on stdin and decides from that alone. Exit 0 with no output: no decision. Exit 2 with one
 * fixed line on stderr: refused. It never prints the command.
 *
 * It does not parse Bash's grammar. Three steps, each one pass, and any doubt is a refusal:
 *   1. hasTrigger  does the text hold a word any rule is about? If not, nothing else is read.
 *   2. Reader      turns the text into words and operators by Bash's quoting rules.
 *   3. checkList   cuts the words into simple commands and checks each one. No structure is kept: cutting too
 *                  often only adds commands to check.
 *
 * BROKER COMMANDS (kit 1.8.0). With broker.commands set, a simple command whose first words match an entry's pattern
 * (after assignments, wrappers such as env and timeout, corepack, npx, bunx, pnpx, `node <x>/.bin/<program>`, and a
 * package manager with its flags and exec, x or dlx; also `<pm> run <script>` and its short forms, and that script's
 * text in package.json, read by require-lease.mjs scriptTexts from the folder a `cd`, -C or --dir names, and the
 * workspace's packages with a workspace flag) is refused unless it is the command of `node .saen/broker.mjs run <flags>
 * --` whose flags hold every name the entry names (never when the command sets SAEN_BROKER, SAEN_STATE_DIR or
 * SAEN_LEASE anywhere: then only an override passes), the hook's SAEN_LEASE names a live lease of this user that holds
 * them (leaseHolds), or SAEN_GUARD_OVERRIDE=<reason> (the command's leading assignment, else the hook's) is good and
 * logged. The refusal is one fixed line built from the entry. The settings, the lease and the log are read by
 * require-lease.mjs beside this file (its one import); without it, or with the table empty or the settings in error,
 * nothing of this applies. The table is HEAD's and the working tree's together (R50); HEAD's is cached per commit.
 *
 * THE EPIC PR (kit 1.8.0, 106.22). `gh pr create` or `gh pr new` (matched as a broker pattern is, inside a broker run
 * and in every text a shell runs) is refused when the branch it is for (its last --head or -H as gh reads them, else
 * the branch of the folder a `cd` before it names, else the current one; one that is not a literal word is unreadable:
 * 108 review A, H2) is an epic integration branch (HEAD's integrationBranch before its first `{`, `feature/epic-` by
 * default) and `release-report.mjs check` for that epic fails: the check's lines, then `command-guard: the epic PR
 * waits for the release report and the owner's answers`. The check is release-report.mjs beside this file (prGate, its
 * second import); without it nothing of this applies. SAEN_GUARD_OVERRIDE=<reason> passes and is logged, as above; an
 * override that cannot be logged is a refusal. Any other branch is never refused.
 *
 * THE APPROVALS GATE (kit 1.8.1, 107.2). With the gate on (the kit lock's approvalsExempt, or approvals.since), a git
 * command that makes a story branch or worktree, or a commit on a story branch, in a story worktree or on the epic's
 * integration branch (a commit of docs/epics/<NN>-*\/ paths only passes), is refused while approvals.mjs gate() says the
 * epic is not approved: its lines, then `command-guard: epic <folder> is not approved for building ...`. The repo and
 * branch are those of the hook's cwd, then `cd <dir>`, then `git -C <dir>`; a `cd` it cannot read, and GIT_DIR=,
 * GIT_WORK_TREE= or GIT_COMMON_DIR= in the text, are refusals, and a git the scan cannot follow (gateBlind) is
 * unreadable (M4). Refused with one fixed line each: GIT_COMMITTER_DATE= or GIT_AUTHOR_DATE= with a git command; a
 * write into the session logs' folder (~/.claude/projects; logs-guard.mjs, the fourth import, given this file's reader)
 * through Bash or the write tools (the hook entry's matcher is `Bash|Monitor|Write|Edit|MultiEdit|NotebookEdit`);
 * `tmux send-keys` or `screen -X stuff` (R7); a move of the default branch's refs (M5; also origin's settings and
 * remote, a fetch or push into refs/remotes/origin/, and a write to the ref files under .git); and a text over 64 KiB
 * that holds one of these words (R17, M2). SAEN_GUARD_OVERRIDE=<reason> passes a not-approved epic, logged as
 * `approvals <folder>`. The check is approvals-guard.mjs beside this file (its third import), run in a worker; given up
 * after 8 s, it has its own line, which an override passes too (1.8.6: settleSlow). Without it nothing of this applies.
 * 1.8.8: the timing, the stored verdict and the records are guard-timing.mjs's (see its top), loaded through it.
 *
 * THE CHECK GATES (kit 1.8.2), check-gate.mjs beside this file, loaded by approvals-guard.mjs: the records folder guard (a
 * write into <state folder>/check-records/, whatever the settings), and (review A M8) a missing check-gate.mjs the kit lock
 * lists is the internal refusal. The PR rule is release-report.mjs's. 1.9.2: no branch waits for a batch check here.
 *
 * READERS (1.9.2). Every simple command (in $(…), backticks, <(…) too) a READERS bare name (git: -C <dir> or --no-pager,
 * then a READER_GIT verb); no redirect, assignment, keyword, ${…} operator, brace, { or }; in rg and git (before `--`) no
 * --ou/--pre/--hostname-bin/--ext/--textc prefix, no unknown but one "…" not led by - (after -C: any): `unreadable` dropped.
 *
 * THE PAIR RULES (kit 1.8.3), pair-guard.mjs beside this file, loaded by approvals-guard.mjs: in pair mode, who makes
 * story branches and commits, heavy runs, sessions and role claims, and who writes SESSION-ACTIVE.md. They come first.
 *
 * TMUX (kit 1.8.5). `tmux kill-server` and `kill-session` (or a shorter `kill-ses`) are refused unless a socket of
 * one's own, -L <name> or -S <path> (never named `default`), comes before them: the default server holds every session on this computer.
 */
const [MAX_INPUT, MAX_COMMAND, MAX_DEPTH] = [1024 * 1024, 128 * 1024, 20]
const MAX_WORK = 4 * 1024 * 1024 // characters and words read in all, texts inside texts included
const INPUT_MS = 5000

const OWNER_AWAY = 'Only the owner can pass this. Tell the owner in your next message with this line, then go on with the stories that are not blocked. Do not set SAEN_GUARD_OVERRIDE for the owner.'; const REASONS = { // as the lease helper's OWNER_AWAY
  payload: 'the hook input is not one this guard can check, so the call is refused.',
  internal: 'the check failed, so the call is refused.',
  unreadable: 'this command holds something the guard cannot read with certainty. Write it more simply, or split it.',
  hooks: 'git hooks stay on: no --no-verify or -n, HUSKY, hooks path, or git setting that loads settings, defines an alias or moves a push. Fix what the hook reports.',
  hooksOff:
    "hooks-off git is allowed only in the exact forms of the kit's PR skills: run the skill's block as written. " +
    'Never retry without -c core.hooksPath=/dev/null while a PR is checked out: its hooks would run.',
  gates: 'quality gates stay on: no SKIP_* variable may be set. The owner can run the command in their own terminal.',
  main: `pushing to main or master is not allowed. Push a feature branch and open a PR.\n${OWNER_AWAY}`,
  force: 'force pushes are not allowed on any branch. The owner can run one in their own terminal.',
  push: 'a push must name its remote and its literal destination branches, with ordinary options only.',
  verb: 'the git verb must be a literal word.',
  kill: 'stop processes by PID or port: node .saen/stop-server.mjs <port>, kill <pid> or pkill -P <pid>. A name or pattern also matches other sessions. An alert is not permission to stop a process: stop only what you started.',
  tmux: 'the default tmux server holds every session on this computer. End only your own: tmux -L <your socket> kill-server.',
  redefine: 'a program this guard checks must not be redefined as a function or an alias.',
  shell: 'the text given to a shell cannot be read. Run the command directly.',
  inline: 'an inline program must not name hook, gate, git push or commit, or process-stopping actions.',
  slow: 'the approvals check took over 8 s, so the call is refused.',
  records: 'the check records are written by the broker only',
}
class Refusal extends Error {
  constructor(key, text, before) {
    super(key)
    this.key = key
    this.text = text // a fixed line of its own, for the broker's commands
    this.before = before // lines printed before it (the release check's, 106.22)
  }
}
const refuse = (key) => {
  throw new Refusal(key)
}

// Markers inside a word's text. A command holding control characters is refused first, so none can be typed.
const VAR = '\x01' // a variable or ${…}: unknown text
const OUT = '\x02' // the output of $(…), backticks, <(…) or >(…)
const NAME = '\x03' // NAME + name + NAME: "$name", in the form text only

// ── step 1: the trigger ─────────────────────────────────────────────────────

const TRIGGERS = ['no-verify', 'hookspath', 'husky', 'skip_', 'git_config', 'push', 'send-pack', 'commit', 'kill', 'snice', 'set-url', '--no-v']
const AFTER_GIT = [' -c', '--config-env', 'config']

/** Also with each $(…), backtick text and output marker left out, and a $ before a quote: they can split a word. */
function hasTrigger(text) {
  return triggerIn(text) || triggerIn(withoutSubstitutions(text))
}
/** The text as the trigger step reads it: no line continuation, quote or backslash, and in lower case. */
const plain = (text) => text.replaceAll('\\\n', '').replace(/\$(?=['"])/g, '').replace(/['"\\]/g, '').replaceAll('\t', ' ').toLowerCase()
/** The trigger words in a text, read both ways, as hasTrigger reads it. */
const triggerWords = (text) => TRIGGERS.filter((w) => [text, withoutSubstitutions(text)].some((t) => plain(t).includes(w)))
function triggerIn(text) {
  const t = plain(text)
  if (TRIGGERS.some((w) => t.includes(w))) return true
  return t.split('\n').some((line) => {
    const at = line.indexOf('git')
    return at >= 0 && (AFTER_GIT.some((w) => line.indexOf(w, at + 3) >= 0) || /\bam\b/.test(line.slice(at + 3)))
  })
}
/** One pass that counts parentheses and ignores quotes: the reader decides the rest. */
function withoutSubstitutions(text) {
  let out = ''
  let depth = 0
  let backtick = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '`') backtick = !backtick
    else if (c === '$' && text[i + 1] === '(') {
      depth++
      i++
    } else if (c === '(') depth += depth ? 1 : 0
    else if (c === ')') depth -= depth ? 1 : 0
    else if (!depth && !backtick && c !== OUT) out += c
  }
  return out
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
      } else if (c === '$') this.dollar(word, false)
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

  dollar(word, inText) {
    const { text } = this
    this.pos++
    this.notSplit()
    const c = text[this.pos]
    if (c === '(') return this.substitution(word)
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
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish'])
const KILLERS = new Set(['kill', 'pkill', 'killall', 'skill', 'snice'])
const WRAPPERS = new Set('sudo doas env xargs exec nohup command builtin time timeout nice ionice stdbuf setsid'.split(' '))
const READ_ONLY = new Set(['cat', 'cut', 'grep', 'head', 'nl', 'rg', 'tail', 'tr', 'wc']) // what a pipe may show text with
const NO_REDEFINE = new Set(['git', ...KILLERS, ...SHELLS, ...WRAPPERS, ...READ_ONLY, 'eval', 'echo', 'printf', 'tee', 'gh'])
const HEREDOC_SHELLS = new Set([...SHELLS, 'ssh', 'su', 'source', '.', 'at', 'batch'])
const SETTERS = new Set(['export', 'declare', 'typeset', 'local', 'readonly', 'read', 'mapfile', 'readarray', 'getopts', 'let'])
const NAME_FIRST = new Set(['for', 'select', 'case', 'function']) // the next word is a name, not a program: `for echo do …`
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/
const SETS_PATH = /^PATH(\[[^\]]*\])?\+?=/

const isLiteral = (w) => w !== undefined && !w.glob && !w.brace && !w.value.includes(VAR) && !w.value.includes(OUT)
const programName = (w) => (w.glob || w.brace ? '' : w.value.slice(w.value.lastIndexOf('/') + 1).toLowerCase())
/** The same for a program trusted with text that isn't run: a bare name, or one in /bin or /usr/bin. */
const textProgramName = (w) => {
  const name = w.value.replace(/^(\/usr)?\/bin\//, '')
  return w.glob || w.brace || name.includes('/') ? '' : name
}
const allNested = (cmd) => [...cmd.words, ...cmd.redirects.map((r) => r.target)].flatMap((w) => w.nested)

/** Cuts a list into simple commands: { words, redirects, keyword, pipedTo, pipedFrom, tail }. */
function cutCommands({ tokens }) {
  const cmds = []
  let cmd
  const start = () => {
    cmd = { words: [], redirects: [], keyword: '', pipedTo: false, pipedFrom: false, tail: false }
    cmds.push(cmd)
  }
  start()
  let piped = false
  for (const t of tokens) {
    if (t.op !== undefined && !t.redirect) {
      if (t.op === '(' && cmd.words.length) {
        if (NO_REDEFINE.has(programName(cmd.words.at(-1)))) refuse('redefine')
        cmd.beforeParen = true
      }
      if (t.op === '\n' && piped && !cmd.words.length && !cmd.redirects.length) continue // a | at the end of a line
      piped = t.op === '|' || t.op === '|&'
      cmd.pipedTo = piped
      cmd.after = t.op
      start()
      cmd.pipedFrom = piped
      cmd.before = t.op
      continue
    }
    if (t.redirect) {
      t.at = cmd.words.length
      cmd.redirects.push(t)
      continue
    }
    if (!cmd.words.length && !cmd.redirects.length && (KEYWORDS.has(t.raw) || t.raw === '{' || t.raw === '}')) {
      if (cmd.keyword === 'function' && NO_REDEFINE.has(t.raw)) refuse('redefine') // function time
      start()
      cmd.keyword = t.raw
      continue
    }
    if (t.raw === '{' || t.raw === '}') {
      // Bash reads this brace as an ordinary word unless it follows a name or a ;. The words before it stay a
      // command, and a guarded one with such a brace can't be read for certain.
      if (cmd.words.some((w) => programName(w) === 'git' || KILLERS.has(programName(w)))) refuse('unreadable')
      start()
      continue
    }
    cmd.words.push(t)
  }
  return cmds
}

/**
 * The index of the program: after assignments, and wrappers followed by nothing but a flag without a value. Every
 * wrapper is skipped, but one that isn't a bare name, or in /bin or /usr/bin, can do anything: `trusted` is false.
 * It is also false when PATH is set here, because a bare name can then be any program.
 */
function findProgram(words) {
  let at = 0
  let trusted = true
  for (;;) {
    for (; at < words.length && ASSIGNMENT.test(words[at].raw); at++) if (SETS_PATH.test(words[at].value)) trusted = false
    if (at >= words.length || !WRAPPERS.has(programName(words[at]))) return { at, trusted }
    if (!WRAPPERS.has(textProgramName(words[at]))) trusted = false
    const wrapper = programName(words[at++])
    while (wrapper === 'xargs' && ['-0', '-r', '-t'].includes(words[at]?.value)) at++
    if (wrapper === 'timeout' && /^\d/.test(words[at]?.value ?? '')) at++ // its duration
  }
}

/** Words that set a guarded variable, or hold a hook word. Returns the reason, or ''. */
function settingIn(text) {
  const lower = text.toLowerCase()
  if (lower.includes('hookspath')) return 'hooksOff'
  if (lower.includes('no-verify')) return 'hooks'
  for (const m of text.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) {
    const next = text[m.index + m[0].length]
    if (next !== '=' && next !== '[' && !(next === '+' && text[m.index + m[0].length + 1] === '=')) continue
    if (text[m.index - 1] !== '$' && guardedName(m[0])) return guardedName(m[0])
  }
  return ''
}
function guardedName(name) {
  if (name.startsWith('SKIP_')) return 'gates'
  return /^(HUSKY|HUSKY_SKIP_HOOKS|GIT_CONFIG.*)$/i.test(name) ? 'hooks' : ''
}

/** These choose which settings files git loads (git(1), git-config(1)). Refused when the same command runs git. */
const GIT_SETTINGS_NAME = /^(HOME|XDG_CONFIG_HOME|GIT_DIR|GIT_COMMON_DIR)$/
function noteSettingsName(name, budget) {
  if (GIT_SETTINGS_NAME.test(name)) budget.settingsName = true
}

const KILL_LISTEN_LINE = 'kill $(lsof -tiTCP:<port> -sTCP:LISTEN) checks only that the port is not one the machine file (prod.protected.ports) protects, and this port is, or the machine file cannot be read. Its listener may not be yours: node .saen/stop-server.mjs <port> makes the full checks (only your own listener, in your work tree).', LSOF_PORT =/^(tcp)?:\d{1,5}$/, KILL_LISTEN =/^kill[ \t]+\$\(lsof[ \t]+-tiTCP:([1-9]\d{0,4})[ \t]+-sTCP:LISTEN\)$/ // 1.9.8 (119.19): the one listener form, alone; judged as `lsof -ti :<port> | xargs kill`, and refused on a port the machine file protects
function isLsofCommand(cmd) {
  const v = cmd.words.map((w) => w.value)
  return v.length === 3 && v[0] === 'lsof' && v[1] === '-ti' && LSOF_PORT.test(v[2]) && cmd.words.every(isLiteral) && !cmd.redirects.length
}
function isLsofList(list) {
  const cmds = cutCommands(list).filter((c) => c.words.length || c.redirects.length)
  return cmds.length === 1 && isLsofCommand(cmds[0])
}

/**
 * Reads a text as a command list of its own.
 * ctx: { depth, budget, shown, message, xargs }
 *   shown    the output is only shown, so text that isn't run may be allowed
 *   message  this list is the value of a commit message or a gh title or body
 *   xargs    '' or how the PIDs given by an outer xargs were found: 'port' or 'other'
 */
function checkText(text, ctx) {
  // The whole command holds a trigger, so these count even in a text that holds none.
  if (ctx.depth > 0 && /\bgit\b/i.test(text)) ctx.budget.git = true
  const coproc = ctx.depth > 0 && text.replaceAll('\\\n', '').includes('coproc')
  if (!coproc && !hasTrigger(text)) return
  checkList(new Reader(text, ctx.depth, ctx.budget).list(), ctx)
}

function checkList(list, ctx) {
  const cmds = cutCommands(list)
  ctx.budget.work += cmds.length
  for (const cmd of cmds) {
    Object.assign(cmd, findProgram(cmd.words)) // at, trusted
    cmd.program = cmd.words[cmd.at] ? programName(cmd.words[cmd.at]) : ''
    cmd.textProgram = cmd.trusted && cmd.words[cmd.at] ? textProgramName(cmd.words[cmd.at]) : ''
  }
  const definesFunction = cmds.some((c) => c.beforeParen || c.keyword === 'function')
  // Is each command's output only shown? From the last to the first: a pipe may lead only to read-only programs.
  let shown = ctx.shown
  for (let i = cmds.length - 1; i >= 0; i--) {
    const cmd = cmds[i]
    const next = cmds[i + 1]
    const readOnly = next && next.at === 0 && READ_ONLY.has(next.textProgram) && !runsProgram(next)
    cmd.shown = ctx.shown && (!cmd.pipedTo || Boolean(readOnly && next.shown))
    // A pipe after `}`, `)`, `fi` or `done`, or any pipe in a list that defines a function, can carry the text of
    // any earlier command. So can a >(…) anywhere.
    const group = cmd.pipedTo && !cmd.shown && (!cmd.words.length || definesFunction)
    if (group || allNested(cmd).some((n) => n.output)) shown = false
  }
  // The usual "$(cat <<'EOF' … EOF)" message: one cat with one heredoc and nothing else.
  const only = ctx.message ? cmds.filter((c) => c.words.length || c.redirects.length) : []
  const catMessage = only.length === 1 && only[0].words.length === 1 && only[0].words[0].raw === 'cat' && only[0].redirects.length === 1 && only[0].redirects[0].heredoc
  cmds.forEach((cmd, i) => checkCommand({ ...cmd, shown: Boolean(catMessage) || (shown && cmd.shown) }, cmds[i - 1], ctx))
}

/** rg can run a program on each file. */
const runsProgram = (cmd) => cmd.program === 'rg' && cmd.words.some((w) => !isLiteral(w) ? !/^"(?:[^"\\]|\\.)*"$/s.test(w.raw) || /^[-\x01\x02]/.test(w.value) : /^--(pre|hostname-bin)/.test(w.value)) // 1.9.2: or split

const [READERS, READER_GIT] = [new Set('cat head tail grep rg ls wc stat diff git'.split(' ')), new Set(['log', 'show', 'diff', 'status', 'rev-parse'])]
function readsOnly(list) { // READERS at the top of this file
  return !list.tokens.some((t) => t.raw === '{' || t.raw === '}') && cutCommands(list).every(({ words, redirects, keyword, beforeParen }) => {
    if (keyword || beforeParen || redirects.length || (words.length && !READERS.has(words[0].raw))) return false
    let [at, ended] = [1, false]; while (words[0]?.raw === 'git' && /^(-C|--no-pager)$/.test(words[at]?.raw)) at += words[at].raw === '-C' ? 2 : 1
    if (words[0]?.raw === 'git' && !READER_GIT.has(words[at++]?.raw)) return false
    const options = words[0]?.raw === 'rg' || words[0]?.raw === 'git' // options that run a program or write: an unknown there is one "…" word not starting with - (any after -C)
    return words.slice(1).every((w, k) => !w.brace && w.params.every((p) => /^(\w+|[@*#?$!-])$/.test(p)) && w.nested.every((n) => !n.output && readsOnly(n)) &&
      (!options || (ended ||= words[0].raw === 'git' && k + 1 >= at && w.raw === '--') || (!/^--(ou|pre|hostname-bin|ext|textc)/.test(w.value) && (isLiteral(w) || (/^"(?:[^"\\]|\\.)*"$/s.test(w.raw) && (words[k].raw === '-C' || /^[^-\x01\x02]/.test(w.value)))))))
  })
}
const readerText = (command) => { try { return readsOnly(new Reader(command, 0, { work: 0 }).list()) } catch { return false } }
function checkCommand(cmd, previous, ctx) {
  const { words, redirects, program, textProgram, at, shown } = cmd
  if (!words.length && !redirects.length) return
  const inner = { depth: ctx.depth + 1, budget: ctx.budget, shown: false, message: false, xargs: '' }

  // Text can be sent to a coproc's shell later. It may follow `time -p`, or `for x do`.
  const first = words.find((w) => !w.value.startsWith('-'))
  if (first?.raw === 'coproc' || (NAME_FIRST.has(cmd.keyword) && words.some((w) => w.raw === 'coproc'))) refuse('unreadable')
  if (hasHooksOff(cmd)) {
    if (isHooksOffForm(cmd)) return
    if (!textNotRun(cmd).all) refuseHooksOffUnlessText(cmd)
  }
  if (cmd.keyword === 'function' && NO_REDEFINE.has(programName(words[0] ?? newWord()))) refuse('redefine')
  if ((cmd.keyword === 'for' || cmd.keyword === 'select') && words[0]) {
    noteSettingsName(words[0].value, ctx.budget)
    if (guardedName(words[0].value)) refuse(guardedName(words[0].value))
  }
  if (program === 'alias' && words.some((w) => NO_REDEFINE.has(w.value.split('=')[0].toLowerCase()) && w.value.includes('='))) refuse('redefine')
  const printfSets = program === 'printf' && words.some((w) => w.value.startsWith('-v'))
  if (SETTERS.has(program) || printfSets) {
    for (const w of words.slice(at + 1)) {
      const name = printfSets ? w.value.replace(/^-v/, '') : w.value
      noteSettingsName(name, ctx.budget)
      const reason = guardedName(name)
      if (reason) refuse(reason)
    }
  }

  // PATH set here, in any spelling, also counts in the texts this command gives a shell.
  const pathAt = words.findIndex((w) => SETS_PATH.test(w.value))
  const innerShown = shown && pathAt < 0
  const text = textNotRun(cmd)
  const xargsIndex = words.findIndex((w) => programName(w) === 'xargs')
  const xargs = xargsIndex < 0 ? ctx.xargs : xargsFrom(cmd, xargsIndex, previous)

  // Guarded programs: the program itself, and every argument that could be one.
  const inline = new Set()
  const shellText = new Set()
  const scan = { flag: -1, seen: new Set() } // what the two scans below have read, so that no word is read twice
  if (!text.all) {
    for (let i = 0; i < words.length; i++) {
      if (text.words.has(i)) continue
      const name = programName(words[i])
      if (name === 'git' || name.startsWith('git-')) checkGit(words, i, ctx, xargsIndex >= 0 && xargsIndex < i)
      else if (KILLERS.has(name)) {
        // `docker kill web` names one exact container, not a program.
        const container = i === at + 1 && (program === 'docker' || program === 'podman')
        checkKill(name, words.slice(i + 1), i > xargsIndex ? xargs : '', ctx, container)
      }
      else if (name === 'tmux') checkTmux(words, i, ctx)
      else if (name === 'env') checkEnv(words, i, ctx)
      else if (SHELLS.has(name)) findShellText(words, i, shellText, scan)
      else findInline(name, words, i, inline, scan)
    }
    const name = words[at]
    if (name && words.length > at + 1 && (name.glob || name.brace) && name.raw !== '[' && name.raw !== '[[') {
      if (words.some((w) => hasTrigger(w.value))) refuse('unreadable')
    }
    if (words.some((w) => w.brace && w.value.startsWith('{') && hasTrigger(w.value))) refuse('unreadable')
  }
  if (program === 'eval') {
    const joined = words.slice(at + 1).map((w) => w.value).join(' ')
    for (const m of joined.matchAll(/\b([A-Z_]+)\+?=/g)) noteSettingsName(m[1], ctx.budget)
    words.forEach((_, i) => i > at && shellText.add(i))
    if (joined !== VAR) {
      if (joined.includes(OUT)) refuse('shell')
      checkText(joined, { ...inner, shown: innerShown, xargs })
    }
  }

  words.forEach((w, i) => {
    if (inline.has(i)) checkInline(w.value, /^(node|nodejs)$/.test(program))
    else if (shellText.has(i)) {
      if (program !== 'eval' && w.value !== VAR) {
        if (w.value.includes(OUT)) refuse('shell')
        checkText(w.value, { ...inner, shown: innerShown, xargs })
      }
    } else if (!text.all && !text.words.has(i)) checkOther(w, { ...inner, shown: innerShown, xargs })
    checkParts(w, { ...inner, message: text.words.has(i) && shown })
  })

  const shell = words.some((w) => HEREDOC_SHELLS.has(programName(w)))
  // `env "PATH=…" cat` and `env -i PATH=… cat` too.
  const cat = words.some((w, i) => (i === at || (pathAt >= 0 && pathAt < i)) && ['cat', 'tee'].includes(programName(w)))
  // `git commit -F -`, `-F-` or `--file=-` reads its message from a heredoc on stdin.
  const verb = textProgram === 'git' ? gitVerb(words, at) : -1
  const stdinMessage = words[verb]?.value === 'commit' && commitFlags(words, verb + 1).stdinMessage
  for (const { op, target, heredoc } of redirects) {
    checkParts(target, inner)
    if (!heredoc) {
      checkOther(target, { ...inner, xargs })
      continue
    }
    for (const n of heredoc.nested) checkList(n, inner)
    for (const p of heredoc.params) checkParameter(p, inner)
    if ((textProgram === 'cat' || textProgram === 'tee' || (stdinMessage && /^0?<<-?$/.test(op))) && shown) continue
    if (shell || cat) checkText(heredoc.body, { ...inner, shown: shell && innerShown, xargs })
    if (!shell) {
      const reason = settingIn(heredoc.body)
      if (reason) refuse(reason)
    }
  }
}

/** Which words are text that isn't run: all of them (grep, echo…), or the ones that are message values. */
function textNotRun(cmd) {
  const { words, at, trusted, textProgram, shown } = cmd
  const none = { all: false, words: new Set() }
  if (!shown || !trusted || NAME_FIRST.has(cmd.keyword)) return none
  if (textProgram === 'grep' || textProgram === 'echo' || (textProgram === 'rg' && !runsProgram(cmd))) return { all: true, words: none.words }
  if (textProgram === 'printf') return { all: !words.some((w) => w.value.startsWith('-v')), words: none.words }
  if (textProgram === 'gh' && ['pr', 'issue', 'release'].includes(words[at + 1]?.value)) {
    return { all: false, words: literalOnly(words, messageValues(words, at + 1, ['--title', '--body'], /^-[tb]/)) }
  }
  if (textProgram === 'sed') return { all: false, words: sedText(words, at) }
  if (textProgram === 'git') {
    const verb = gitVerb(words, at)
    if (words[verb]?.value === 'commit') return { all: false, words: literalOnly(words, commitFlags(words, verb + 1).messages) }
    if (words[verb]?.value === 'log') return { all: false, words: literalOnly(words, messageValues(words, verb + 1, ['--grep', '--author', '--format', '--pretty'], /^-[SG]/)) }
  }
  return none
}
/** The scripts of a sed that only print, delete or replace: never its e and w commands, nor a hook or gate word. */
const SED = /\s*(?:(?:\d+|\$|\/(?:[^/\\\n]|\\.)*\/I?)\s*,?\s*){0,2}!?\s*(?:[dp=q]|s([^\w\s\\])(?:(?!\1)[^\\\n]|\\.)*\1(?:(?!\1)[^\\\n]|\\.)*\1[gpiI\d]*)\s*(?:[;\n]|$)/y
function sedText(words, at) {
  let [found, given] = [new Set(), false]
  for (let i = at + 1; i < words.length; i++) {
    const [, flag, own] = /^(-[nErsuz]*e|--expression(?==|$))=?([^]*)$/.exec(words[i].value) ?? []
    if (flag) given = Boolean(found.add(own ? i : ++i))
    else if (/^(-[nErsuz]*f|--file)/.test(words[i].value)) given = true
    else if (words[i].value && !words[i].value.startsWith('-') && !given) given = Boolean(found.add(i))
  }
  return new Set([...found].filter((i) => {
    const text = words[i]?.value.replace(/^(-[nErsuz]*e|--expression=)/, '') ?? ''
    for (SED.lastIndex = 0; SED.lastIndex < text.length;) if (!SED.test(text)) return false
    return isLiteral(words[i]) && !settingIn(text)
  }))
}
/** A message value is text that isn't run only when it is literal, or only a $(…), which is checked on its own. */
function literalOnly(words, found) {
  return new Set([...found].filter((i) => isLiteral(words[i]) || /^(--?[a-z]+=?)?\x02$/.test(words[i]?.value ?? '')))
}
function messageValues(words, from, long, short) {
  const found = new Set()
  for (let i = from; i < words.length; i++) {
    const v = words[i].value
    if (long.includes(v) || (short.test(v) && v.length === 2)) found.add(++i)
    else if (long.some((l) => v.startsWith(`${l}=`)) || short.test(v)) found.add(i)
  }
  return found
}

/** True when the joined word holds a trigger word that its parts, kept apart, do not: --no-veri fy holds --no-v only. */
function joinMakesTrigger(joined, apart) {
  if (!hasTrigger(joined)) return false
  if (!hasTrigger(apart)) return true
  const before = triggerWords(apart)
  return triggerWords(joined).some((w) => !before.includes(w))
}
/** A word that isn't exempt: no hook or gate word, and a quoted one that holds a trigger is read as commands. */
function checkOther(word, ctx) {
  if (ASSIGNMENT.test(word.value)) noteSettingsName(/^\w+/.exec(word.value)[0], ctx.budget)
  if (/^\w+\+?=(-[A-Za-z]*n|--no-v)/.test(word.value)) ctx.budget.flag = true // 1.9.2: N=-n; git commit $N
  const reason = settingIn(word.value)
  if (reason) refuse(reason)
  // An empty $(…) or backticks can join a guarded word or program: pu$(true)sh, g`:`it.
  const joined = word.value.replaceAll(OUT, '')
  if (joined !== word.value && (/^(.*\/)?git(-[a-z-]+)?$/i.test(joined) || joinMakesTrigger(joined, word.value.replaceAll(OUT, ' ')))) refuse('unreadable')
  if (!word.quoted || !hasTrigger(word.value)) return
  const texts = new Set([word.value, ...word.spans])
  if (word.value.includes('=')) texts.add(word.value.slice(word.value.indexOf('=') + 1))
  if (/^-[A-Za-z]./.test(word.value)) texts.add(word.value.slice(2)) // env '-Sgit …'
  for (const t of texts) checkText(t, ctx)
}
/** The $(…), backticks and ${…} in any word, exempt or not. */
function checkParts(word, ctx) {
  for (const n of word.nested) checkList(n, n.output === undefined ? { ...ctx, message: false } : ctx)
  for (const p of word.params) checkParameter(p, ctx)
}
function checkParameter(text, ctx) {
  const m = /^[!#]?([A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])?(\[[^\]]*\])?(:?[-+=?])?/.exec(text)
  if (m[3]?.endsWith('=') && guardedName(m[1] ?? '')) refuse(guardedName(m[1]))
  if (m[3]?.endsWith('=')) noteSettingsName(m[1] ?? '', ctx.budget)
  const rest = text.slice(m[0].length)
  const reason = settingIn(rest)
  if (reason) refuse(reason)
  if (m[3]) checkText(rest, { ...ctx, message: false })
}

/** `env -S`, also in a group of options: its text has its own escapes (\_ is a space), so it can't be read for certain. */
function checkEnv(words, i, ctx) {
  let j = i + 1
  for (; words[j]?.value.startsWith('-'); j++) {
    const v = words[j].value
    if (/^(-[^-uCaPLU]*S|--s)/.test(v)) refuse('shell')
    if (/^(-[^-uCaPLU]*[uCaPLU]|--(unset|chdir|argv0))$/.test(v)) j++ // its value
  }
  ctx.budget.work += j - i
  if (ctx.budget.work > MAX_WORK) refuse('unreadable')
}

/** The text after `sh -c` (or -lc…). */
function findShellText(words, i, found, scan) {
  if (scan.flag <= i) {
    scan.flag = i + 1
    while (scan.flag < words.length && !/^-[A-Za-z]*c[A-Za-z]*$/.test(words[scan.flag].value)) scan.flag++
    // Options may follow -c; -o and -O take a value. Found once for each -c, so no word is read twice.
    scan.text = scan.flag + 1
    while (scan.text < words.length && /^[-+]/.test(words[scan.text].value)) scan.text += /^[-+][A-Za-z]*[oO]$/.test(words[scan.text].value) ? 2 : 1
  }
  if (scan.text < words.length) found.add(scan.text)
}

// ── inline programs ─────────────────────────────────────────────────────────

/** Each: the programs, the flags before a program's text, the same with the text glued on, and flags with another value. */
const INLINE_FLAGS = [
  [/^(node|nodejs|bun)$/, /^(-e|-p|-pe|--eval|--print)$/, /^--(eval|print)=/, /^(-r|--require|--import|--loader|--experimental-loader|-C|--conditions)$/],
  [/^(python|pypy)[0-9.]*$/, /^-[bBdEiIOPqsSuvx]*c$/, /^-[bBdEiIOPqsSuvx]*c/, /^-[WX]$/],
  [/^perl[0-9.]*$/, /^-[nplaws0-9i]*[eE]$/, /^-[nplaws0-9i]*[eE]/, /^-I$/],
  [/^ruby[0-9.]*$/, /^-[nplaws0-9i]*[eE]$/, /^-[nplaws0-9i]*[eE]/, /^-[rIC]$/],
]
function findInline(name, words, i, found, scan) {
  if (name === 'deno' && words[i + 1]?.value === 'eval') {
    let j = i + 2
    while (words[j]?.value.startsWith('-')) j++
    if (j < words.length) found.add(j)
    return
  }
  const at = INLINE_FLAGS.findIndex(([program]) => program.test(name))
  if (at < 0) return
  const [, flag, glued, valueFlag] = INLINE_FLAGS[at]
  for (let j = i + 1; j < words.length; j++) {
    // The same rules read on from a word the same way each time.
    const key = j * INLINE_FLAGS.length + at
    if (scan.seen.has(key)) return
    scan.seen.add(key)
    const v = words[j].value
    if (flag.test(v)) found.add(++j)
    else if (glued.test(v)) found.add(j)
    else if (valueFlag.test(v)) j++
    else if (!v.startsWith('-')) return
  }
}

/** The one call `sl-pr-review` makes; only one copy is taken out before the check. */
const ALLOWED_CALL = 'execFileSync("git", ["-c", "core.hooksPath=/dev/null", "cat-file", "blob", meta[3]])'
function checkInline(text, node) {
  const at = node ? text.indexOf(ALLOWED_CALL) : -1
  const t = (at < 0 ? text : `${text.slice(0, at)} ${text.slice(at + ALLOWED_CALL.length)}`).replaceAll(OUT, '').toLowerCase()
  if (['no-verify', 'hookspath', 'husky', 'skip_', 'git_config'].some((w) => t.includes(w))) refuse('inline')
  if (/\b(kill|pkill|killall)\b/.test(t)) refuse('inline')
  if (/\bgit\b/.test(t) && /\b(push|send-pack|commit)\b/.test(t)) refuse('inline')
}

// ── stopping processes ──────────────────────────────────────────────────────

const SIGNAL = /^-(\d{1,2}|(SIG)?(HUP|INT|QUIT|KILL|TERM|USR1|USR2|STOP|CONT|ABRT|ALRM))$/
const PIDS = /^\d+(,\d+)*$/

/** What kill may be given: numeric PIDs, process groups (-12), jobs (%1) and variables, which can't be known. */
const KILL_TARGET = /^[-%]?[\d\x01]+$/
/** -1 is every process the user may signal, 0 the caller's own group; as a parent PID, 0 and 1 are the system's. */
const EVERY_PROCESS = /^-0*1$|^-?0+$/
const SYSTEM_PARENT = /(^|,)0*[01](,|$)/
/** A ${…} with a default: its own text must be a target too. */
const PARAMETER_DEFAULT = /^[A-Za-z0-9_@*#?!]+(?:\[[^\]]*\])?:?[-=+](.*)$/s

function checkKill(name, args, xargs, ctx, container) {
  ctx.budget.work += args.length
  if (ctx.budget.work > MAX_WORK) refuse('unreadable')
  if (name === 'skill' || name === 'snice') refuse('kill')
  if (name === 'killall') {
    if (!(args.length === 1 && args[0].value === '-l')) refuse('kill')
  } else if (name === 'pkill') {
    let parents = 0
    let signals = 0
    for (let i = 0; i < args.length; i++) {
      const v = args[i].value
      if (SYSTEM_PARENT.test(v === '-P' ? (args[i + 1]?.value ?? '') : v.startsWith('-P') ? v.slice(2) : '')) refuse('kill')
      if (v === '-P' && PIDS.test(args[i + 1]?.value ?? '')) {
        parents++
        i++
      } else if (v.startsWith('-P') && PIDS.test(v.slice(2))) parents++
      else if (SIGNAL.test(v)) signals++
      else refuse('kill')
    }
    if (!parents || signals > 1) refuse('kill')
  } else {
    if (xargs === 'other') refuse('kill')
    let from = 0
    const first = args[0]?.value ?? ''
    if (first === '-l' || first === '-L') from = args.length // it only lists signals
    else if (/^(-s|-n|--signal)$/.test(first)) from = 2
    else if (/^-([A-Za-z][A-Za-z0-9+-]*|\d{1,2}|\x01)$/.test(first)) from = 1
    if (args[from]?.value === '--') from++
    const oneName = container && args.every(isLiteral) && args.filter((a, n) => n >= from && !a.value.startsWith('-')).length === 1
    args.forEach((a, n) => {
      if (a.value.includes(OUT)) {
        if (a.value !== OUT || a.nested.length !== 1 || a.nested[0].output === true || !isLsofList(a.nested[0])) refuse('kill')
      } else if (a.value.includes('{}')) {
        if (xargs !== 'port') refuse('kill')
      } else if (n >= from && !oneName) {
        if (!KILL_TARGET.test(a.value) || EVERY_PROCESS.test(a.value)) refuse('kill')
        for (const p of a.params) {
          const text = PARAMETER_DEFAULT.exec(p)?.[1]
          if (text && (!KILL_TARGET.test(text) || EVERY_PROCESS.test(text))) refuse('kill')
        }
      }
    })
  }
}
const TMUX_KILL = /(?:^|[;{\s])kill-(?:s(?:e(?:r(?:v(?:er?)?)?|s(?:s(?:i(?:on?)?)?)?)?)?)?(?![\w-])/ // or shorter, or an end that can't be known
const TMUX_DEFAULT = /^$|(?:^|\/)default$/ // no socket of one's own
function checkTmux(words, i, ctx) { // TMUX at the top; -S wins over -L, as in tmux
  if ((ctx.budget.work += words.length - i) > MAX_WORK) refuse('unreadable')
  const socket = {}
  let j = i + 1
  for (let v; (v = words[j]?.value ?? '').length > 1 && v[0] === '-' && v !== '--'; j++) {
    const n = v.slice(1).search(/[cfLST]/) + 1 // the first option with a value: the rest of the word, or the next one
    if (n > 0) socket[v[n]] = v.slice(n + 1) || (words[++j]?.value ?? '')
  }
  const unknown = words.slice(j).some((w, k) => !isLiteral(w) && (k === 0 || words[j + k - 1].value.endsWith(';'))) // 1.9.2: a command word
  if (TMUX_DEFAULT.test(socket.S ?? socket.L ?? '') && (unknown || words.slice(j).some((w) => TMUX_KILL.test(w.value.replaceAll(OUT, ''))))) refuse('tmux')
}
/** 'port' when xargs reads its PIDs straight from the exact lsof command, else 'other'. */
function xargsFrom(cmd, index, previous) {
  if (!cmd.pipedFrom || !previous || !isLsofCommand(previous) || cmd.redirects.some((r) => r.op.includes('<'))) return 'other'
  for (let i = index + 1; i < cmd.words.length; i++) {
    const v = cmd.words[i].value
    if (v === '-n' || v === '-I') i++
    else if (!/^(-r|-t|--no-run-if-empty|-n\d+|-I.+)$/.test(v)) return v.startsWith('-') ? 'other' : 'port'
  }
  return 'port'
}

// ── git ─────────────────────────────────────────────────────────────────────

const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--config-env', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--attr-source', '--shallow-file'])
function gitVerb(words, i) {
  let j = i + 1
  while (j < words.length && words[j].value.startsWith('-')) j += GIT_VALUE_OPTIONS.has(words[j].value) ? 2 : 1
  return j
}

/** Settings that load other settings, define an alias or change where a push goes. The key is up to its =. */
const BAD_KEY = /^(include|includeif|alias|push|url)(\.|$)|^remote\.(.*\.)?(push|pushurl|url|mirror|pushdefault)$|^branch\..*\.(remote|pushremote|merge)$/
function checkKey(setting) {
  const key = setting.split('=')[0].toLowerCase()
  if (key.includes('hookspath')) refuse('hooksOff')
  if (!key || key.includes(VAR) || key.includes(OUT) || BAD_KEY.test(key)) refuse('hooks')
}

function checkGit(words, i, ctx, fromXargs) {
  ctx.budget.git = true
  const dashed = programName(words[i])
  const verbAt = dashed === 'git' ? gitVerb(words, i) : i
  ctx.budget.work += verbAt - i
  if (ctx.budget.work > MAX_WORK) refuse('unreadable')
  for (let j = i + 1; j < verbAt; j++) {
    const v = words[j].value
    if (/^--git-dir(=|$)/.test(v)) refuse('hooks') // another repo's settings and hooks
    if (v === '-c' || v === '--config-env') checkKey(words[++j]?.value ?? '')
    else if (v.startsWith('--config-env=')) checkKey(v.slice('--config-env='.length))
    else if (GIT_VALUE_OPTIONS.has(v)) j++
    else if (!isLiteral(words[j])) refuse('verb')
  }
  // xargs adds words that can't be known: a verb, or where a push goes.
  if (verbAt >= words.length) return fromXargs ? refuse('verb') : undefined
  if (dashed === 'git' && !isLiteral(words[verbAt])) refuse('verb')
  const verb = dashed === 'git' ? words[verbAt].value.toLowerCase() : dashed.slice('git-'.length)
  if (!['commit', 'push', 'send-pack', 'http-push', 'subtree', 'config', 'clone', 'remote', 'merge', 'rebase', 'am', 'cherry-pick', 'pull'].includes(verb)) return
  const args = words.slice(verbAt + 1)
  ctx.budget.work += args.length
  if (ctx.budget.work > MAX_WORK) refuse('unreadable')
  if (verb === 'commit') {
    if (fromXargs || commitFlags(words, verbAt + 1).noVerify) refuse('hooks') // xargs can add -n
    return
  }
  // A shortened --no-verify, down to --no-v; 1.9.2: or the output of $(…), which could be one.
  if (args.some((w) => (w.value.length >= '--no-v'.length && '--no-verify'.startsWith(w.value)) || (!w.quoted && w.value.startsWith(OUT)))) refuse('hooks')
  if (verb === 'push') fromXargs ? refuse('push') : checkPush(args)
  else if (verb === 'am' && amSkipsHooks(args)) refuse('hooks')
  else if (verb === 'send-pack' || verb === 'http-push') refuse('push')
  else if (verb === 'subtree' && args.some((w) => w.value === 'push' || !isLiteral(w))) refuse('push')
  else if (verb === 'remote' && args.some((w) => /^--(pu|mirror)/.test(w.value) || w.value === 'set-url')) refuse('hooks')
  else if (verb === 'config') checkConfig(args)
  else if (verb === 'clone') {
    args.forEach((w, n) => {
      const v = w.value
      if (v === '-c' || (v.length > 4 && '--config'.startsWith(v))) checkKey(args[n + 1]?.value ?? '')
      else if (/^(-c.|--con[a-z]*=)/.test(v)) checkKey(v.replace(/^(-c|--con[a-z]*=)/, ''))
    })
  }
}

/** `git am -n`, also in a group of flags. -C, -p and -S take the rest of the group as a value; -C and -p also the next word. */
function amSkipsHooks(args) {
  for (let i = 0; i < args.length; i++) {
    const { value: v, quoted, brace } = args[i]
    if (v === '--') return false
    if (!quoted && (v.startsWith(OUT) || (brace && /^[-{]/.test(v)))) return true // it could hold a flag
    if (!/^-[^-]/.test(v)) continue
    const valueAt = v.search(/[CpS]/)
    if ((valueAt < 0 ? v : v.slice(0, valueAt)).includes('n')) return true
    if (valueAt === v.length - 1 && v[valueAt] !== 'S') i++
  }
  return false
}

/** `git config`: reads are allowed, except of the hooks path (settingIn refuses that everywhere). */
function checkConfig(args) {
  const values = args.map((w) => w.value)
  if (values.some((v) => /^(--)?rename-section$|^(--edit|-e|edit)$/.test(v))) refuse('hooks')
  // Removing the core section removes core.hooksPath; a pattern that names hooks reads it.
  if (values.some((v) => /^(--)?remove-section$/.test(v)) && values.some((v) => v.toLowerCase() === 'core')) refuse('hooks')
  const regexp = values.some((v) => /^--get-r/.test(v)) || (values[0] === 'get' && values.some((v) => /^--regexp/.test(v)))
  if (regexp && values.some((v) => v.toLowerCase().includes('hook'))) refuse('hooks')
  if (values.some((v) => /^(--get.*|--list|-l)$/.test(v)) || ['get', 'list'].includes(values[0])) return
  const positional = values.filter((v, n) => !v.startsWith('-') && !/^(-f|--file|--blob|--type|--default|--comment|--value)$/.test(values[n - 1] ?? ''))
  if (positional.length === 1 && !values.some((v) => /^--(unset|add|replace)/.test(v)) && positional[0].includes('.')) return
  if (!positional.length) refuse('hooks')
  for (const p of positional.slice(0, 2)) checkKey(p)
}

const COMMIT_VALUES = ['--message', '--file', '--author', '--date', '--template', '--reuse-message', '--reedit-message', '--fixup', '--squash', '--cleanup', '--trailer', '--pathspec-from-file']
/** Reads `git commit` flags: whether hooks are skipped, and which words are (or hold) message values. */
function commitFlags(words, from) {
  const messages = new Set()
  let noVerify = false
  let stdinMessage = false // -F - and --file=-: the message is read from stdin
  for (let i = from; i < words.length; i++) {
    const w = words[i]
    const v = w.value
    if (v === '--') break
    if (!w.quoted && (v.startsWith(OUT) || (w.brace && /^[-{]/.test(v)))) noVerify = true // it could hold a flag
    if (v.startsWith('--')) {
      if (v.length >= '--no-v'.length && '--no-verify'.startsWith(v)) noVerify = true
      const name = v.split('=')[0]
      const option = name.length > 3 && COMMIT_VALUES.find((o) => o.startsWith(name))
      if (!option) continue
      if (!v.includes('=')) i++
      if (option === '--message') messages.add(i)
      if (v === '--file=-') stdinMessage = true
    } else if (v.startsWith('-')) {
      for (let k = 1; k < v.length; k++) {
        if (v[k] === 'n') noVerify = true
        if ('SuU'.includes(v[k])) break // the rest is its own value
        if ('mFCct'.includes(v[k])) {
          if (v[k] === 'F' && (k === v.length - 1 ? words[i + 1]?.value : v.slice(k + 1)) === '-') stdinMessage = true
          if (k === v.length - 1) i++
          if (v[k] === 'm') messages.add(i)
          break
        }
      }
    }
  }
  return { messages, noVerify, stdinMessage }
}

const PUSH_OPTIONS = new Set([
  '--set-upstream', '--dry-run', '--quiet', '--verbose', '--progress', '--no-progress', '--porcelain', '--tags', '--follow-tags',
  '--atomic', '--thin', '--no-thin', '--ipv4', '--ipv6', '--delete', '--verify',
])
function checkPush(args) {
  if (args.some((w) => /^(--forc|\+)/.test(w.value) || /^-[A-Za-z0-9]*f/.test(w.value))) refuse('force')
  if (!args.every(isLiteral)) refuse('push')
  const positional = []
  let options = true
  for (const { value: v } of args) {
    if (options && v === '--') options = false
    else if (options && v.startsWith('--')) {
      if (!PUSH_OPTIONS.has(v)) refuse('push')
    } else if (options && v.startsWith('-')) {
      if (!/^-[unqvd46]+$/.test(v)) refuse('push')
    } else positional.push(v)
  }
  const [remote, ...refs] = positional
  for (const ref of refs) {
    const parts = ref.split(':')
    const target = parts.at(-1)
    if (/^(refs\/)?(heads\/)?(main|master)$/i.test(target)) refuse('main')
    if (parts.length > 2 || !/^[\p{L}\p{N}._/#@+=,%!-]+$/u.test(target) || /^(head|@)$/i.test(target)) refuse('push')
  }
  if (!remote || !refs.length) refuse('push')
}

// ── the hooks-off forms ─────────────────────────────────────────────────────

/**
 * Each: the verb and its words, then the redirects the skills' blocks use with it (one at most, at the end).
 * <R> is "$BASE_REF" or a typed ref; <ref> is a typed ref only. $NAME must be typed "$NAME".
 */
const READ_TO = ['2>/dev/null']
const HOOKS_OFF_FORMS = [
  ['fetch origin $BASE'],
  ['fetch origin <ref>'],
  ['fetch origin pull/<digits>/head', ...READ_TO],
  ['fetch origin pull/$PR/head', ...READ_TO],
  ['switch --detach $GOT'],
  ['switch --detach origin/$BASE'],
  ['switch --detach <ref>'],
  ['switch <ref>'],
  ['rev-parse HEAD'],
  ['rev-parse --show-toplevel'],
  ['rev-parse <R>'],
  ['rev-parse --verify --quiet <R>^{commit}', '>/dev/null'],
  ['rev-parse --verify --quiet FETCH_HEAD^{commit}'],
  ['cat-file -e <R>:.saen/process.json', ...READ_TO],
  ['cat-file -e <R>:.saen/read-process.mjs', ...READ_TO],
  ['cat-file -e FETCH_HEAD:.saen/process.json', ...READ_TO],
  ['cat-file -e HEAD:.saen/process.json', ...READ_TO],
  ['cat-file -e HEAD:.saen/product.json', ...READ_TO],
  ['show FETCH_HEAD:.saen/process.json'],
  ['show HEAD:.saen/process.json', '>$KIT_TMP/head/.saen/process.json'],
  ['show HEAD:.saen/product.json'],
  ['show HEAD:$APP_ROOT/package.json', ...READ_TO],
  ['show <R>:.saen/read-process.mjs', '>$KIT_TMP/base/.saen/read-process.mjs'],
  ['show <R>:.saen/process.json', '>$KIT_TMP/base/.saen/process.json'],
  ['ls-tree HEAD -- .saen/process.json'],
  ['ls-tree HEAD -- $APP_ROOT'],
  ['diff --quiet <R> HEAD -- .saen/process.json'],
  ['diff --no-ext-diff --no-textconv <R> HEAD -- .saen/process.json'],
  ['diff --raw -z --no-abbrev --no-renames --no-ext-diff --no-textconv <R> HEAD --', '>$RAW'],
  ['diff --name-only --no-renames <R> HEAD -- *.sql'],
].map((form) => form.map((text) => text.replace(/\$([A-Z_]+)/g, (_, name) => NAME + name + NAME)))
const TYPED_REF = /^[A-Za-z0-9._/][A-Za-z0-9._/-]*$/

function matchesWord(pattern, word) {
  if (pattern === 'pull/<digits>/head') return /^pull\/\d+\/head$/.test(word)
  const tag = /^<(R|ref)>/.exec(pattern)
  if (!tag) return word === pattern
  const suffix = pattern.slice(tag[0].length)
  if (!word.endsWith(suffix)) return false
  const ref = word.slice(0, word.length - suffix.length)
  return TYPED_REF.test(ref) || (tag[1] === 'R' && ref === `${NAME}BASE_REF${NAME}`)
}

const hasHooksOff = (cmd) => cmd.words.some((w) => w.value.toLowerCase().includes('hookspath'))
function isHooksOffForm({ words, redirects }) {
  if (words[0].raw !== 'git' || words[1]?.raw !== '-c' || words[2]?.raw !== 'core.hooksPath=/dev/null') return false
  if (words[3]?.raw !== words[3]?.value || words.some((w) => w.glob || w.brace || w.nested.length)) return false
  if (redirects.length > 1 || redirects.some((r) => r.at !== words.length || r.heredoc || r.target.glob || r.target.brace)) return false
  const typed = words.slice(3).map((w) => w.form)
  return HOOKS_OFF_FORMS.some(([form, ...allowed]) => {
    const patterns = form.split(' ')
    if (patterns.length !== typed.length || !patterns.every((p, i) => matchesWord(p, typed[i]))) return false
    return redirects.every((r) => allowed.includes(r.op + r.target.form))
  })
}
/** A git command that turns hooks off with -c but matches no form gets the fixed reason before any other check. */
function refuseHooksOffUnlessText(cmd) {
  const { words: text } = textNotRun(cmd)
  const git = cmd.words.findIndex((w) => programName(w) === 'git')
  if (git < 0) return
  const verb = gitVerb(cmd.words, git)
  if (cmd.words.some((w, i) => i < verb && !text.has(i) && w.value.toLowerCase().includes('hookspath'))) refuse('hooksOff')
}

// ── the broker's commands (kit 1.8.0) ───────────────────────────────────────

/** null when the load failed because the kit file `name` beside this file is not there; any other error is thrown. */
function nullIfMissing(error, name) {
  const url = new URL(name, import.meta.url)
  if (error?.code === 'ERR_MODULE_NOT_FOUND' && (error.url === url.href || String(error.message).includes(decodeURIComponent(url.pathname)))) return null
  throw error
}
/** require-lease.mjs, beside this file in a repo's .saen/, or null when it is not there (this layer alone, a copy). */
const brokerHelper = () => import(new URL('require-lease.mjs', import.meta.url).href)
  .catch((error) => nullIfMissing(error, 'require-lease.mjs'))

const LAUNCHERS = [['npx'], ['bunx'], ['pnpx']] // a program follows (after npx's flags); package managers: packageManager
const PMS = new Set(['pnpm', 'npm', 'yarn', 'bun'])
const PM_BIN = new Set(['exec', 'x', 'dlx']) // a program follows
const PM_RUN = new Set(['run', 'run-script']) // a package.json script follows
const NPM_SCRIPTS = { test: 'test', t: 'test', start: 'start', stop: 'stop', restart: 'restart' } // npm's own script verbs
const PM_VALUE = /^(-C|--dir|--prefix|--cwd|-F|--filter|--filter-prod|-w|--workspace)$/ // a flag whose value is the next word
const PM_DIR = /^(-C|--dir|--prefix|--cwd)(=|$)/
const PM_WIDE = /^(-F|--filter|--filter-prod|-w|--workspace|-r|--recursive|--workspaces|-ws)(=|$)/ // other packages' scripts
const SCRIPT_DEPTH = 4 // a script that runs a script ...
const BROKER_ENV = /(?:^|[^a-z0-9_])(saen_broker|saen_state_dir|saen_lease)\+?=/ // on plain() text, lower case // set in the command: no run counts as held (M8)
/** The flags of a wrapper or launcher that take the next word as their value. */
const VALUE_FLAGS = {
  env: /^(-u|-C|--unset|--chdir)$/, sudo: /^-[ugCDhprtU]$/, doas: /^-[uC]$/, timeout: /^(-s|-k|--signal|--kill-after)$/, nice: /^-n$/,
  ionice: /^-[cnp]$/, xargs: /^-[nILPsdEa]$/, stdbuf: /^-[ioe]$/, npx: /^(-p|--package|-c|--call)$/,
}
const ENV_TEXT = /^(-[^-uCaPLU]*S|--s)/ // env -S: its text can't be read (as checkEnv)
const BROKER_SCRIPTS = new Set(['.saen/broker.mjs', './.saen/broker.mjs'])

/**
 * A package manager at `at` (M7): skips its flags (noting -C/--dir and the workspace flags); `exec`, `x` and `dlx`
 * give the program after them; `run <script>` (and npm's test, start, stop, restart; pnpm, yarn and bun's `<script or
 * program>`) adds the script to found.scripts and the words `<pm> <script> ...` to found.views. Returns where a program
 * starts, or -1.
 */
function packageManager(words, at, name, found) {
  const pm = at
  const where = { dir: null, wide: false }
  for (at += 1; at < words.length && words[at].value.startsWith('-') && words[at].value !== '--'; at++) {
    const flag = words[at].value
    if (PM_DIR.test(flag)) where.dir = flag.includes('=') ? flag.slice(flag.indexOf('=') + 1) : isLiteral(words[at + 1]) ? words[at + 1].value : null
    if (PM_WIDE.test(flag)) where.wide = true
    if (PM_VALUE.test(flag)) at++
  }
  if (words[at]?.value === '--') at++
  const verb = words[at]
  if (!isLiteral(verb)) return -1
  const script = (k, scriptName) => {
    if (isLiteral(words[k]) || scriptName) found.scripts.push({ name: scriptName ?? words[k].value, ...where })
    found.views.push([words[pm], ...words.slice(k)])
  }
  if (PM_BIN.has(verb.value)) return at + 1
  if (PM_RUN.has(verb.value)) return script(at + 1), -1
  if (name === 'npm') return Object.hasOwn(NPM_SCRIPTS, verb.value) && script(at, NPM_SCRIPTS[verb.value]), -1
  script(at)
  return at // pnpm, yarn and bun run a script or, without one, the program of that name
}

/** Where a pattern may start: after assignments, each wrapper or launcher (and its flags), and at each of those;
 * found.views and found.scripts get what a package manager runs (packageManager). */
function brokerStarts(words, found = { views: [], scripts: [] }) {
  const starts = []
  let at = 0
  for (;;) {
    while (at < words.length && ASSIGNMENT.test(words[at].raw)) at++
    if (at >= words.length) return starts
    starts.push(at)
    const name = programName(words[at])
    if (PMS.has(name)) {
      at = packageManager(words, at, name, found)
      if (at < 0 || at >= words.length) return starts
      if (words[at].value.startsWith('-')) for (; at < words.length && words[at].value.startsWith('-') && words[at].value !== '--'; at++) if (VALUE_FLAGS.npx.test(words[at].value)) at++
      if (words[at]?.value === '--') at++
      continue
    }
    if ((name === 'node' && /\/\.bin\/[^/]+$/.test(words[at + 1]?.value ?? '')) || name === 'corepack') { at++; continue } // node_modules/.bin/<x>; corepack pnpm
    const launcher = LAUNCHERS.find((l) => l.every((w, n) => words[at + n]?.value === w))
    if (!WRAPPERS.has(name) && !launcher) return starts
    at += launcher ? launcher.length : 1
    for (; at < words.length && words[at].value.startsWith('-') && words[at].value !== '--'; at++) {
      if (name === 'env' && ENV_TEXT.test(words[at].value)) refuse('shell')
      if (VALUE_FLAGS[launcher ? 'npx' : name]?.test(words[at].value)) at++
    }
    if (words[at]?.value === '--') at++
    if (name === 'timeout' && /^\d/.test(words[at]?.value ?? '')) at++ // its duration
  }
}

/** True when the words from `at` begin with the pattern. A word that can't be known where it is compared is a refusal. */
function startsWithPattern(words, at, pattern, fits) {
  for (let n = 0; n < pattern.length; n++) {
    const w = words[at + n]
    if (w === undefined) return false
    if (!isLiteral(w)) refuse('unreadable')
    const p = pattern[n]
    // The program may be named by its path: ./node_modules/.bin/playwright.
    const values = n === 0 ? [w.value, w.value.slice(w.value.lastIndexOf('/') + 1)] : [w.value]
    if (fits ? !fits(p, w.value, n === 0) : !values.some((v) => (p.endsWith('*') ? v.startsWith(p.slice(0, -1)) : v === p))) return false
  }
  return true
}

/** `node <x>broker.mjs run <flags> -- <command>`: { inner, held }; held is null unless it is the repo's broker with literal flags. */
function brokerRun(words, at) {
  if (programName(words[at]) !== 'node' || !words[at + 1]?.value.endsWith('broker.mjs') || words[at + 2]?.value !== 'run') return null
  const end = words.findIndex((w, n) => n > at + 2 && w.value === '--')
  if (end < 0) return null
  const flags = words.slice(at + 3, end)
  let held = BROKER_SCRIPTS.has(words[at + 1].value) && isLiteral(words[at + 1]) && flags.length % 2 === 0 && flags.every(isLiteral) ? {} : null
  for (let n = 0; held !== null && n < flags.length; n += 2) {
    const kind = /^--(needs|quiet|changes)$/.exec(flags[n].value)?.[1]
    if (kind) held[kind] = flags[n + 1].value.split(',')
  }
  return { inner: end + 1, held }
}

/**
 * `before(at)`: the value of the last SAEN_GUARD_OVERRIDE assignment before `at` (false when it can't be known,
 * undefined when none). `at` only grows, so each word is read once: a command of many starts stays linear.
 */
function overridesOf(words) {
  let read = 0
  let found
  return (at) => {
    for (; read < at; read++) {
      const w = words[read]
      if (/^SAEN_GUARD_OVERRIDE=/.test(w.raw)) found = isLiteral(w) ? w.value.slice(w.value.indexOf('=') + 1) : false
    }
    return found
  }
}

/**
 * Finds each simple command that matches an entry, in a list and every text in it that a shell runs: substitutions,
 * `sh -c` and eval text, and a heredoc given to a shell. found gets { entry, held, override } for each.
 */
function brokerList(list, held, scan) {
  const cmds = cutCommands(list)
  scan.budget.work += cmds.length
  if (scan.budget.work > MAX_WORK) refuse('unreadable')
  const saved = []
  for (const cmd of cmds) {
    for (const w of [...cmd.words, ...cmd.redirects.map((r) => r.target)]) for (const n of w.nested) brokerList(n, null, scan)
    // `cd <folder>` moves where the next commands run (B-M8: the epic PR's branch; M7: package.json)
    if (cmd.words[0]?.value === 'cd' && isLiteral(cmd.words[1]) && cmd.words.length === 2) scan.cwd = cmd.words[1].value.startsWith('/') ? cmd.words[1].value : scan.cwd === null ? null : `${scan.cwd}/${cmd.words[1].value}`
    else if (scan.strictCd && movesFolder(cmd)) scan.cwd = null // 107.2, M2: a folder it cannot read
    // 107.2, M2: a cd that may not run (after ||, or before & or |) leaves the folder unknown; ( ) gives it back after
    if (scan.strictCd && movesFolder(cmd) && (cmd.before === '||' || cmd.pipedFrom || cmd.pipedTo || cmd.after === '&')) scan.cwd = null
    brokerCommand(cmd.words, cmd.redirects, held, scan)
    if (scan.strictCd && cmd.after === '(') saved.push(scan.cwd)
    if (scan.strictCd && cmd.after === ')' && saved.length) scan.cwd = saved.pop()
  }
}
/** cd, pushd, popd, or `builtin`/`command` before one: it may move the folder (M2). */
const movesFolder = (cmd) => /^(cd|pushd|popd)$/.test(cmd.words[/^(builtin|command)$/.test(cmd.words[0]?.value) ? 1 : 0]?.value ?? '')
function brokerText(text, held, scan) {
  if (text === VAR) return
  if (text.includes(OUT)) refuse('shell') // as 1.7.0 beside a trigger: the command holds a pattern's first word
  if (scan.holds(text)) brokerList(new Reader(text, 1, scan.budget).list(), held, scan)
}
function brokerCommand(words, redirects, held, scan, outer = scan.outer) {
  let from = 0
  const pm = { views: [], scripts: [] }
  const seen = new Set()
  const match = (list, at, override) => {
    scan.each?.({ words: list, at, override, redirects, cwd: scan.cwd }) // pair-guard.mjs reads every command itself
    for (const entry of scan.table) if (!seen.has(entry) && [at, ...(entry.script?.(list, at) ?? [])].some((n) => startsWithPattern(list, n, entry.words, entry.fits))) seen.add(entry) && scan.found.push({ entry, held, override, words: list.slice(at), cwd: scan.cwd, xargs: list.slice(0, at).some((w) => programName(w) === 'xargs') })
  }
  const overrideBefore = overridesOf(words)
  for (const at of brokerStarts(words, pm)) {
    const override = overrideBefore(at) ?? outer
    const run = scan.each ? null : brokerRun(words, at)
    // The command of a run is checked as a command of its own, inside what the run holds (never when the command sets
    // the broker's own variables: M8).
    if (run !== null) return brokerCommand(words.slice(run.inner), redirects, scan.brokerEnv ? null : run.held, scan, override)
    match(words, at, override)
    for (const view of pm.views.splice(0)) match(view, 0, override)
    for (const one of pm.scripts.splice(0)) scan.scripts.push({ ...one, cwd: scan.cwd, held, override })
    from = at
  }
  const shellText = new Set()
  const flags = { flag: -1, seen: new Set() }
  words.forEach((w, i) => i >= from && SHELLS.has(programName(w)) && findShellText(words, i, shellText, flags))
  for (const i of shellText) brokerText(words[i].value, held, scan)
  const program = words[from] ? programName(words[from]) : ''
  if (program === 'eval') brokerText(words.slice(from + 1).map((w) => w.value).join(' '), held, scan)
  for (const { heredoc } of redirects) {
    if (!heredoc) continue
    for (const n of heredoc.nested) brokerList(n, null, scan)
    if (HEREDOC_SHELLS.has(program)) brokerText(heredoc.body, held, scan)
  }
}

const PM_WORDS = /(?:^|[^a-z0-9_.-])(pnpm|npm|yarn|bunx?|pnpx|npx|corepack|node)(?:$|[^a-z0-9_.-])/ // may run a script or a .bin (M7)
/** The package.json scripts a scan found, read through require-lease.mjs and checked as shell text, SCRIPT_DEPTH deep. */
async function brokerScripts(scan, helper) {
  for (let depth = 0; depth < SCRIPT_DEPTH && scan.scripts.length > 0; depth++) {
    for (const one of scan.scripts.splice(0)) {
      for (const body of await helper.scriptTexts(one.name, one.dir === null ? one.cwd : one.dir.startsWith('/') ? one.dir : `${one.cwd}/${one.dir}`, one.wide)) {
        ;[scan.cwd, scan.outer] = [one.cwd, one.override]
        brokerText(body, one.held, scan)
      }
    }
  }
  scan.outer = undefined
}

/** The broker part of the check. See the top of this file. */
async function checkBroker(command) {
  const helper = await brokerHelper()
  if (helper === null) return
  const texts = [plain(command), plain(withoutSubstitutions(command))]
  const viaPm = texts.some((t) => PM_WORDS.test(t)) && typeof helper.scriptTexts === 'function'
  const holds = (word) => viaPm || texts.some((t) => t.includes(word))
  const table = await helper.brokerTable(holds)
  if (table === null) return
  const scan = { table, found: [], scripts: [], cwd: process.cwd(), budget: { work: 0 }, brokerEnv: texts.some((t) => BROKER_ENV.test(t)), holds: (text) => PM_WORDS.test(plain(text)) || table.some((e) => plain(text).includes(e.words[0].replace(/\*$/, '').toLowerCase())) }
  brokerList(new Reader(command, 0, scan.budget).list(), null, scan)
  if (viaPm) await brokerScripts(scan, helper)
  const text = await helper.unheld(scan.found) // null: each is held, or its override is logged
  if (text !== null) throw new Refusal('broker', text)
}

// ── the epic PR (kit 1.8.0, 106.22) ────────────────────────────────────────

/** release-report.mjs, beside this file in a repo's .saen/, or null when it is not there. */
const releaseHelper = () => import(new URL('release-report.mjs', import.meta.url).href)
  .catch((error) => nullIfMissing(error, 'release-report.mjs'))

const EPIC_PR = ['gh', 'pr', 'create']
const EPIC_PRS = [EPIC_PR, ['gh', 'pr', 'new']] // H2: gh's alias
const EPIC_PR_WAITS = "the epic PR waits for the release report and the owner's answers"

/** The epic PR part of the check. See the top of this file. */
async function checkEpicPr(command) {
  const holds = (text) => [plain(text), plain(withoutSubstitutions(text))].some((t) => EPIC_PRS.some((p) => p.every((word) => t.includes(word))))
  if (!holds(command)) return
  const scan = { table: EPIC_PRS.map((words) => ({ words })), found: [], scripts: [], cwd: process.cwd(), budget: { work: 0 }, holds }
  brokerList(new Reader(command, 0, scan.budget).list(), null, scan)
  if (scan.found.length === 0) return
  const report = await releaseHelper()
  if (report === null || typeof report.prGate !== 'function') return
  // the branch the PR is for (review B M8): its last --head (-H), as gh reads it (check-gate.mjs prHead, H2), else the folder's
  const checkGate = await (await approvalsHelper())?.kitModule('./check-gate.mjs') // through approvals-guard.mjs
  const flagOf = (words, read) => ((h) => (h === null ? refuse('unreadable') : h))(read?.(words.slice(3).map((w) => ({ value: w.value, literal: isLiteral(w) }))))
  let gate = { refused: false }
  for (const one of scan.found) if (!gate.refused) gate = await report.prGate(undefined, { cwd: one.cwd, branch: flagOf(one.words, checkGate?.prHead), base: flagOf(one.words, checkGate?.prBaseName) })
  if (!gate.refused) return
  const refusal = new Refusal('epicPr', `${EPIC_PR_WAITS}\n${OWNER_AWAY}`, gate.lines.join('\n'))
  if (!(await (await brokerHelper())?.allLogged(EPIC_PR.join(' '), scan.found.map((one) => one.override)))) throw refusal
}

// ── the approvals gate (kit 1.8.1, 107.2) ──────────────────────────────────

/** approvals-guard.mjs beside this file; when missing: refused if the kit lock lists it (1.8.3), else null. */
const kitLock = () => import(new URL('process-kit.lock.json', import.meta.url).href, { with: { type: 'json' } })
const approvalsHelper = () => import(new URL('approvals-guard.mjs', import.meta.url).href).catch(async (error) => {
  nullIfMissing(error, 'approvals-guard.mjs')
  const lock = await kitLock().catch((e) => nullIfMissing(e, 'process-kit.lock.json'))
  return lock?.default?.files?.['.saen/approvals-guard.mjs'] ? refuse('internal') : null
})

const GATE_WORD = /(?:^|[^a-z0-9_-])(worktree|branch|switch|checkout|commit|merge|cherry-pick|revert|am|rebase|pull|set-head|symbolic-ref|update-ref)(?:$|[^a-z0-9_-])/
// Review D M1: a fetch or push is read only when it may write a ref by name (a refspec's colon, --refmap, --stdin, a
// remote.<name>.fetch setting, or a word that can't be known), so a plain fetch, pull or push runs no more git.
const REF_VERB = new RegExp(`(?:^|[^a-z0-9_-])(?:${['fetch', 'push'].join('|')})(?:$|[^a-z0-9_-])`)
const REF_MARK = /[:`$]|refmap|stdin/
/** The first fetch or push word, then a mark after it: one pass, so a long text of many such words stays linear. */
const refWrite = (t) => {
  const m = REF_VERB.exec(t)
  return m !== null && REF_MARK.test(t.slice(m.index))
}
const DATE_SET = /git_(committer|author)_date\+?=/
const OTHER_REPO_SET = /(?:^|[^a-z0-9_])git_(dir|work_tree|common_dir)\+?=/
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const KEYS = /\btmux\b[^]*\b(send-keys|send|paste-buffer|pasteb)\b|\bscreen\b[^]*-x\s*(stuff|paste)\b/ // R7, on plain() text
const ANY_ORDER = /\(\s*\)|(?:^|[^a-z0-9_-])(function|while|until|for|select)(?:$|[^a-z0-9_-])/ // M2: a function or a loop
const LOGS_MAX = 64 * 1024 // R17 (M2): a longer text is not scanned for the approvals (gate on: one fixed line)
const LOG_WORD = /claude|projects|\.jsonl/ // on plain() text: the logs, their parent or a log may be named
const LOGS_NAMED = /\.claude\/projects|claude_config_dir/
const LOG_CONFIG = /^(\/.+)\/projects\/[^/]+\/[^/]+$/
// Review D M1: a write under .git/refs/remotes or to .git/packed-refs may follow
const REF_FILE = { test: (t) => t.includes('.git') && /remotes|packed-refs/.test(t) }
// Review D M1: `git remote add|remove|rename` and `git config` of origin are read (a word after it: origin, or unknown)
const REMOTE_VERB = /(?:^|[^a-z0-9_-])(remote|config)(?:$|[^a-z0-9_-])/
const remoteEdit = (t) => {
  const m = REMOTE_VERB.exec(t)
  return m !== null && /origin|[`$]/.test(t.slice(m.index))
}
let hookInput = {}

/** logs-guard.mjs, beside this file, loaded by approvals-guard.mjs (this file loads no other module) and given this
 * file's reader; null when either is not there. */
async function logsHelper(approvals) {
  const logs = typeof approvals?.logsGuard === 'function' ? await approvals.logsGuard() : null
  logs?.useParser(parser)
  return logs
}
/** The reader, for logs-guard.mjs (1.8.2: the logs scan and the write targets live there). */
export const parser = Object.freeze({
  Reader, Refusal, cutCommands, allNested, findProgram, findShellText, programName, plain, withoutSubstitutions, SHELLS, HEREDOC_SHELLS, VAR, OUT,
  brokerCommand, brokerList, brokerScripts, brokerText, gateBlind, isLiteral, GATE_WORD, OTHER_REPO_SET, ANY_ORDER,
})

/** M4: a git the scan cannot follow: run by a program that is not a wrapper (find -exec, flock), named by an inline
 * program with a gate word, or in text a shell reads from a pipe or a here-string. */
function gateBlind(list) {
  for (const cmd of cutCommands(list)) {
    for (const n of allNested(cmd)) if (gateBlind(n)) return true
    Object.assign(cmd, findProgram(cmd.words), { shown: true })
    cmd.textProgram = cmd.trusted && cmd.words[cmd.at] ? textProgramName(cmd.words[cmd.at]) : ''
    const text = textNotRun(cmd)
    if (text.all) continue
    const starts = brokerStarts(cmd.words)
    const [inline, shellText, scan] = [new Set(), new Set(), { flag: -1, seen: new Set() }]
    for (const [i, w] of cmd.words.entries()) {
      if (text.words.has(i)) continue
      const name = programName(w)
      if (/^git(-|$)/.test(name) && !starts.includes(i)) return true
      if (!SHELLS.has(name)) findInline(name, cmd.words, i, inline, scan)
      else if ((findShellText(cmd.words, i, shellText, scan), shellText.size === 0) && (cmd.pipedFrom || cmd.redirects.some((r) => /^\d*<(<<)?$/.test(r.op)))) return true
    }
    for (const i of inline) if (/\bgit\b/i.test(cmd.words[i]?.value ?? '') && (GATE_WORD.test(plain(cmd.words[i].value)) || refWrite(plain(cmd.words[i].value)))) return true
  }
  return false
}

/** The approvals part of the check. See the top of this file. */
async function checkApprovals(command, input) {
  const cwd = typeof input.cwd === 'string' && input.cwd.startsWith('/') ? input.cwd : process.cwd()
  const request = { kind: 'command', cwd, transcriptPath: input.transcript_path ?? null, gits: [], logs: [], dates: false, gitEnv: false, unreadable: false }
  const texts = command === undefined ? [] : [plain(command), plain(withoutSubstitutions(command))]
  const has = (re) => texts.some((t) => re.test(t))
  // The logs scan (logs-guard.mjs) is loaded only for a text that may name the logs or their parent, or a ref file.
  const transcript = String(input.transcript_path ?? '').replace(/\/([^/]+)\/subagents\/[^/]+$/, '/$1.jsonl')
  const config = [process.env.CLAUDE_CONFIG_DIR, LOG_CONFIG.exec(transcript)?.[1]].filter((p) => p && p.length > 1)
  const hinted = command !== undefined && (has(LOG_WORD) || config.some((p) => command.includes(p)))
  const refHint = has(REF_FILE)
  const gated = texts.some((t) => t.includes('git') && (GATE_WORD.test(t) || refWrite(t) || remoteEdit(t)))
  const other = has(DATE_SET) || has(KEYS)
  if (command !== undefined && !hinted && !gated && !other && !refHint) return
  const args = input.tool_input
  const path = WRITE_TOOLS.has(input.tool_name) ? (args?.file_path ?? args?.notebook_path) : undefined
  if (command === undefined && (typeof path !== 'string' || !/projects|\.jsonl/i.test(`${cwd}/${path}`))) return
  const helper = await approvalsHelper()
  if (helper === null) return // M6: a missing approvals.mjs is checked in approvals-guard.mjs (decide)
  const logs = command === undefined || hinted || refHint ? await logsHelper(helper) : null
  if (command === undefined) {
    const one = logs === null ? { writes: /projects|\.jsonl/i.test(path), paths: [] } : logs.toolWrite(input, cwd)
    if (one === null || (!one.writes && one.paths.length === 0)) return
    Object.assign(request, { logs: [one], folders: logs?.logFolders(input) ?? [] }) // a link: approvals-guard.mjs
  } else if (Buffer.byteLength(command) > LOGS_MAX) {
    request.big = true // R17 (M2): not read; approvals-guard.mjs refuses it with one line while the gate is on
  } else {
    Object.assign(request, { dates: has(DATE_SET), gitEnv: has(OTHER_REPO_SET), keys: has(KEYS), anyOrder: has(ANY_ORDER) })
    const scan = { table: [{ words: ['git'] }], found: [], scripts: [], cwd, budget: { work: 0 }, holds: (text) => /git/i.test(text), strictCd: true }
    let list
    let failed = false
    try {
      list = new Reader(command, 0, scan.budget).list()
      brokerList(list, null, scan)
      if (gated && gateBlind(list)) request.unreadable = true
    } catch (error) {
      if (!(error instanceof Refusal)) throw error
      failed = true
    }
    let strong = has(LOGS_NAMED)
    if (hinted && logs !== null) {
      // 1.8.2: the logs scan; a text it cannot read still has its path words tested through links (review C L7)
      const found = logs.scanLogs(command, list, input, cwd)
      Object.assign(request, { logs: found.logs, folders: logs.logFolders(input) })
      strong ||= Boolean(found.strong)
      if (found.unreadable && strong) request.unreadable = true
    } else if (hinted) request.unreadable ||= strong // no logs-guard.mjs: as a text the scan cannot read
    if (failed) request.unreadable ||= gated || strong || other // R17 (M1): a mention of .claude alone is not refused
    if (refHint && logs?.refFiles(logs.writeTargets(command, cwd))) request.refFiles = true // review D M1
    request.gits = scan.found.map(({ words, cwd: at, override, xargs }) => ({ cwd: at, override, xargs, args: words.slice(1).map((w) => ({ value: w.value, literal: isLiteral(w) })) }))
    // review C L11: with no folder known, each plain absolute path of the text is also tried as a repo the gate is on in
    if (request.unreadable || request.refFiles || request.gits.some((g) => g.cwd === null)) {
      request.repos = (logs ?? (await logsHelper(helper)))?.repoPaths(command)
    }
    const logWrite = request.logs.some((c) => c.writes || c.paths.length > 0)
    if (!gated && !other && !request.unreadable && !request.refFiles && !logWrite) return
  }
  const timing = (await helper.kitModule('./guard-timing.mjs')) ?? refuse('internal') // ships with this file (1.9.0)
  const found = await timing.timedVerdict(helper, request, { gate: GATE_WORD, input, notes, slow: REASONS.slow })
  if (found) throw new Refusal(found.key, found.text, found.before)
}

// ── the records (kit 1.8.8, guard-timing.mjs) ────────────────────────────────
const STARTED = Date.now()
const notes = [] // lines printed when the call passes
let guardName = 'command-guard' // the guard a refusal is recorded for (the pair rules: pair-guard)

// ── the check gates (kit 1.8.2, 108.5): the records folder guard, from check-gate.mjs beside this file (see the top) ──
async function checkGates(command, input) {
  const cwd = typeof input.cwd === 'string' && input.cwd.startsWith('/') ? input.cwd : process.cwd()
  const texts = command === undefined ? [] : [plain(command), plain(withoutSubstitutions(command))]
  const state = process.env.SAEN_STATE_DIR || `${process.env.HOME}/.saen-kit` // M1: the hook's cwd in the state folder
  const records = command === undefined ? WRITE_TOOLS.has(input.tool_name) : texts.some((t) => /check-rec|jsonl|saen/i.test(t) || t.includes(state)) || cwd.startsWith(state)
  const approvals = records ? await approvalsHelper() : null // its kitModule loads the files beside it
  const gate = (await approvals?.kitModule('./check-gate.mjs')) ?? null
  if (gate === null) return approvals?.kitListed(cwd, ['.saen/check-gate.mjs']) ? refuse('internal') : undefined // M8
  if (gate.recordsWrite({ command, input, cwd, logs: await logsHelper(approvals) })) refuse('records')
}

/** The pair rules (kit 1.8.3), from pair-guard.mjs. See the top of this file. */
async function checkPair(command, input) {
  guardName = 'pair-guard'
  const found = await (await approvalsHelper())?.checkPair?.(command, input, parser, await brokerHelper())
  if (found?.note) notes.push(found.note) // 1.8.8: a pass after half its limit
  else if (found) throw new Refusal(found.key, found.text)
  guardName = 'command-guard'
}

// ── the payload ─────────────────────────────────────────────────────────────

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

function checkPayload(bytes) {
  let input
  try {
    input = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  } catch {
    refuse('payload')
  }
  if (!isObject(input) || input.hook_event_name !== 'PreToolUse') refuse('payload')
  const { tool_name: tool, tool_input: args } = input
  if (typeof tool !== 'string' || !tool || !isObject(args)) refuse('payload')
  hookInput = input
  if (tool !== 'Bash' && !(tool === 'Monitor' && Object.hasOwn(args, 'command'))) return
  const { command } = args
  if (typeof command !== 'string' || !command.trim() || Buffer.byteLength(command) > MAX_COMMAND) refuse('payload')
  if (/[^\P{Cc}\t\n]/u.test(command)) refuse('payload')
  const budget = { work: 0, settingsName: false, git: false, flag: false }
  killPort = Number(KILL_LISTEN.exec(command.trim())?.[1] ?? 0); if (killPort > 65535) refuse('kill'); else if (!killPort) { reader = readerText(command); softly(() => checkText(command, { depth: 0, budget, shown: true, message: false, xargs: '' })) }
  if ((budget.settingsName || budget.flag) && budget.git) refuse('hooks')
  return command
}
let reader = false, killPort = 0 // READERS: the command only reads, so softly() drops an `unreadable` refusal and the next check runs; killPort: KILL_LISTEN's port (119.19)
const drop = (error) => { if (!reader || error?.key !== 'unreadable' || !(error instanceof Refusal)) throw error; guardName = 'command-guard' }
function softly(check) { try { const done = check(); return done instanceof Promise ? done.catch(drop) : done } catch (error) { drop(error) } }

// Imported as a library (logs-guard.mjs loadParser sets process.commandGuardLibrary first, in its own process only: it
// is no variable a child inherits): no stdin is read and nothing is decided. Run as the hook, it is never set.
if (!process.commandGuardLibrary) {
  // The exit code is 2 until a check finishes; a finished check sets it to 0.
  process.exitCode = 2
  let finished = false
  function finish(key, text, before) {
    if (finished) return
    finished = true
    process.exitCode = key ? 2 : 0
    if (!key && notes.length === 0) process.exit()
    if (!key) return process.stderr.write(`${notes.join('\n')}\n`, () => process.exit())
    const line = `command-guard: ${text ?? REASONS[key] ?? REASONS.internal}`
    const record = { guard: guardName, key, ms: Date.now() - STARTED, line } // guard-timing.mjs keepRefusal
    approvalsHelper().then(async (A) => (await A?.kitModule('./guard-timing.mjs'))?.keepRefusal(A, hookInput, record)).catch(() => {}).then((said) => process.stderr.write(`${before ? `${before}\n` : ''}${said ?? line}\n`, () => process.exit()))
  }
  process.on('uncaughtException', () => (finished ? process.exit(2) : finish('internal')))

  const chunks = []
  let size = 0
  const inputTimer = setTimeout(() => finish('payload'), INPUT_MS) // M7: cleared when stdin ends, so a slow check gets its own line
  process.stdin.on('error', () => finish('payload'))
  process.stdin.on('data', (chunk) => {
    size += chunk.length
    if (size > MAX_INPUT) finish('payload')
    else chunks.push(chunk)
  })
  process.stdin.on('end', async () => {
    clearTimeout(inputTimer)
    if (finished) return
    let reason = ''
    let text
    let before
    try {
      const command = checkPayload(Buffer.concat(chunks)), P = killPort ? await (await approvalsHelper())?.kitModule('./prod-guard.mjs') : null, machine = P?.machineOf(); if (killPort && (!P || P.unsure(machine) || P.isProtectedPort(killPort, machine))) throw new Refusal('kill', KILL_LISTEN_LINE) // 119.19 DW-9: prod-guard.mjs, as check-gate.mjs is loaded; S-L6: its own line
      await softly(() => checkPair(command, hookInput))
      if (command !== undefined) await softly(() => checkBroker(command))
      if (command !== undefined) await softly(() => checkEpicPr(command))
      await softly(() => checkApprovals(command, hookInput))
      await softly(() => checkGates(command, hookInput)); const W = await approvalsHelper(), G = (await W?.kitModule('./checklist-guard.mjs')) ?? (W && (await kitLock().catch((e) => nullIfMissing(e, 'process-kit.lock.json')))?.default?.files?.['.saen/checklist-guard.mjs'] ? refuse('internal') : null), found = await G?.guardWrites({ command, input: hookInput, logs: await logsHelper(W), parser, helper: W }); if (found) throw new Refusal(found.key, found.text) // 1.9.8 (119.5): checklist-guard.mjs guardWrites
    } catch (error) {
      reason = error instanceof Refusal ? error.key : 'internal'
      text = error instanceof Refusal ? error.text : undefined
      before = error instanceof Refusal ? error.before : undefined
    }
    finish(reason, text, before)
  })
}
