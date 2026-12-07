/**
 * process-kit-skills-pr-text.test.mjs — what the `PR#<n>` skills say, pinned: no PR text reaches a
 * shell, PR text reaches the terminal only through `LC_ALL=C cat -v`, and the Hard rule names the one
 * exception. Moved here from `process-kit-skills.test.mjs` by story 97.15 (DW-9).
 */
import { describe, it, expect } from 'vitest'
import { COPY_BASE_REF, PR_SKILLS, bashBlocks, firstBlockWith, prHardRule, skillText } from '../fixtures/kit/skills-harness.mjs'

describe('process kit: the PR-mode skills after final-gate run 5 (97.14)', () => {
  it('the PR diff and every settings text the PR controls are read through LC_ALL=C cat -v (Goal, DW-3)', () => {
    for (const name of PR_SKILLS) {
      const md = skillText(name)
      for (const l of md.split('\n').filter((x) => x.includes('gh pr diff'))) expect(l, `${name}: ${l}`).toContain('LC_ALL=C cat -v')
      for (const b of bashBlocks(md)) {
        for (const m of b.body.matchAll(/(\S*\s*)cat -v/g)) expect(m[1], `${name}: ${m[0]}`).toBe('LC_ALL=C ')
      }
      // ruling 16b: what `gh pr view` prints reaches the terminal escaped too. A `="$(gh …)"` capture
      // prints nothing itself, and a shell comment that names the command runs nothing.
      for (const l of md.split('\n')) {
        if (!l.includes('gh pr view') || /="\$\(gh /.test(l) || /^\s*#/.test(l)) continue
        expect(l, `${name}: ${l}`).toContain('LC_ALL=C cat -v')
      }
      // the files come as JSON, so a name holding a newline stays one string
      expect(md, name).not.toContain('.files[].path')
    }
  })

  it("break-it: no step hands a PR's file name to a shell (ruling 16a)", () => {
    for (const name of PR_SKILLS) {
      const md = skillText(name)
      expect(md, name).not.toMatch(/(FETCH_HEAD|HEAD):<path>/)
      expect(md, name).not.toMatch(/git[^\n]*<path>/)
      const prose = md.replace(/\s+/g, ' ')
      expect(prose, name).toContain('A file name from the PR is never put into a shell command')
      expect(prose, name).toContain('nothing is fetched or checked out')
      // ruling 17 widened the Hard rule; it still holds ruling 16a's sentence on the blocks
      expect(prose, name).toContain(prHardRule(name))
    }
  })

  it('break-it: no prompt or lens sends a name from the PR to a shell (ruling 17)', () => {
    for (const name of PR_SKILLS) {
      // The frontmatter's tool list names Grep as a tool; every other mention of grep, in prose, a
      // reviewer prompt or a lens, is the Grep tool: an agent told to "grep" a name from a PR's
      // migration (`"x$(…)"` is a valid quoted identifier) pastes it into a shell, which runs it.
      const prose = skillText(name)
        .split('\n')
        .filter((l) => !l.startsWith('allowed-tools:'))
        .join('\n')
        .replace(/\s+/g, ' ')
      for (const m of prose.matchAll(/\S*grep\S*(?: \S+)?/gi)) expect(m[0], `${name}: ${m[0]}`).toMatch(/^Grep tool/)
      expect(prose, name).toContain(
        'Never put any of it (a file name, a path, an identifier, a branch name) into a shell command, quoted or not',
      )
      expect(prose, name).toContain(prHardRule(name))
    }
    const epic = skillText('sl-epic-review')
    expect(epic).not.toContain('grep -n')
    const prose = epic.replace(/\s+/g, ' ')
    expect(prose).toContain('search the migrations folder')
    expect(prose).toContain('one line ends every Phase A prompt and the B1 and B2 prompts')
    // (i) B3 has returned before the switch back; the base block is skipped when the trust check stopped
    // story 97.15 DW-6 replaced "Switch back only after the full check and B3 have both returned."
    expect(prose).toContain('Switch back only after the full check and B3, each that was run, have returned.')
    expect(prose).not.toContain('Switch back only after the full check and B3 have both returned.')
    // story 97.15 DW-1: no reviewer fetches, checks out or runs the PR; only the full check and B3 run it
    expect(prose).toContain(
      "Do not fetch, check out or run the PR; a check that needs the PR running is reported as not run; only the coordinator's full check and B3, after the trust check, run the PR's code.",
    )
    expect(prose).toContain('5. B3 alone builds and runs high-risk surfaces.')
    expect(prose).not.toContain('5. builds and runs high-risk surfaces (B3).')
    expect(prose).toContain(
      '4. Every touched page renders at 1280 and 375 px with zero console errors and no sideways scroll; in `PR#<n>` mode, report this check as not run',
    )
    expect(prose).toContain(
      'When the trust check stopped and the user has not said to run the PR, skip this block: nothing then needs the base, and nothing of the PR is fetched.',
    )
  })
})

// ── story 97.15: the PR text pins ────────────────────────────────────────────────────────────────

describe('story 97.15: what the PR-mode skills say (DW-2, DW-3, DW-4)', () => {
  const prose = (name) => skillText(name).replace(/\s+/g, ' ')

  it('DW-3(c): every BASE_REF message and prose line says to copy the line the base block printed', () => {
    for (const name of PR_SKILLS) {
      expect(skillText(name), `${name}: a placeholder to type into a command`).not.toContain('<baseRefName>')
      for (const b of bashBlocks(skillText(name)).filter((x) => x.body.includes('BASE_REF:?'))) {
        expect(b.body, name).toContain(COPY_BASE_REF)
        if (b.body.includes('is not a commit here')) expect(b.body, name).toContain('run the base block first and copy the BASE_REF= line it printed')
      }
    }
    // the four :? messages (three in sl-pr-review, one in sl-epic-review)
    expect(bashBlocks(skillText('sl-pr-review')).filter((b) => b.body.includes(COPY_BASE_REF))).toHaveLength(3)
    expect(bashBlocks(skillText('sl-epic-review')).filter((b) => b.body.includes(COPY_BASE_REF))).toHaveLength(1)
    // the prose: sl-pr-review Phase 1 step 4 and Phase 2 step 3, sl-epic-review Phase 3
    expect(prose('sl-pr-review')).toContain("with `BASE_REF` set by copying the `BASE_REF=` line Phase 2 step 1's base block printed")
    expect(prose('sl-pr-review')).toContain("with `BASE_REF` set by copying the `BASE_REF=` line step 1's base block printed")
    expect(prose('sl-epic-review')).toContain("with `BASE_REF` set by copying the `BASE_REF=` line Phase 1's base block printed")
    // each base block prints that line, and reads the name from gh
    for (const name of PR_SKILLS) {
      const base = firstBlockWith(name, 'fetch origin "$BASE"')
      expect(base, name).toContain('BASE="$(gh pr view "$PR" --json baseRefName --jq .baseRefName)" || exit 1')
      expect(base.split('\n').filter((l) => /^echo "BASE_REF=/.test(l)), name).toHaveLength(1)
    }
  })

  it('DW-2: B2 lists the live schema into a scratchpad file and searches it with the Grep tool', () => {
    const epic = prose('sl-epic-review')
    expect(epic).toContain(
      'list the live schema with a command that holds no name from the PR, write the listing to a file in the session scratchpad and search that file with the Grep tool',
    )
    expect(epic).not.toContain('find cited columns or functions that do not exist in the live DB')
  })

  it("DW-4: sl-final-PR-check's PR mode is the coordinator's own epic PR; gh output escaped; the file argument quoted", () => {
    const md = skillText('sl-final-PR-check')
    const text = prose('sl-final-PR-check')
    expect(text).toContain(
      "`PR#<n>` mode is for the coordinator's own epic PR, never an outside PR, which goes to `/sl-pr-review` or `/sl-epic-review PR#<n>` (both check who wrote it).",
    )
    expect(md).toContain('# PR mode only: gh pr view <n> --json title,body,baseRefName,headRefName,files,commits | LC_ALL=C cat -v')
    expect(md).toContain(`git diff "$(git merge-base origin/main HEAD)" HEAD -- '<file>'`)
    expect(md).not.toContain('git diff $(git merge-base origin/main HEAD) HEAD -- <file>')
    // ruling 12, accepted in writing: the quotes are tidiness, safe only because of the scope
    expect(text).toContain("The quotes are tidiness, not a guard: a file name holding `'` still breaks the command")
  })
})

// ── story 97.15 DW-10: no listed command takes a name the PR controls ─────────────────────────────

/** The commands whose arguments the guard reads (ruling 10). */
const LISTED = ['grep', 'rg', 'find', 'cat', 'head', 'tail', 'sed', 'awk', 'ls', 'wc', 'xargs', 'node', 'git', 'gh']
/** The `$VAR`s a listed command may take in these two skills, one reason each. */
const VAR_ALLOW = {
  ROOT: "the repo root, from git rev-parse or the walk up to .saen/process.json: this machine's path",
  PWD: "the shell's current folder, where the walk up to .saen/process.json starts",
  d: 'the walk up to .saen/process.json: each parent folder of the current one',
  PR: 'the PR number, checked to be digits only before any gh or git command',
  BASE: "the PR's baseRefName as gh gives it, checked by the case pattern before any git command",
  BASE_REF: 'origin/ and a branch name, checked by the case pattern before any git command (DW-3)',
  GOT: "the commit fetched for the PR, compared equal to gh's headRefOid before the switch",
  KIT_TMP: 'a folder this block made with mktemp -d',
  RAW: 'a file this block made with mktemp',
  T: 'a folder this block made with mktemp -d',
  APP_ROOT: "the app folder: read from this repo's settings before any checkout, or in the SQL check block from the PR's commit and checked to be a plain folder inside the repo before use",
  APP: 'the app folder of this repo, $ROOT/$APP_ROOT',
  ARGUMENTS: 'the argument the user typed when starting the skill: the PR number',
  F: "the constitution files, and the two paths this repo's own settings name, read before any checkout",
  P: "an architecture-doc path from this repo's product identity file, read before any checkout",
  K: 'the loop over the three fixed command keys: commands.verifyCommit, commands.verifyPr, commands.worktreeSetup',
  STORY_ID: 'checked by its case pattern (letters, digits and . _ -, no leading -) before the sed (DW-5)',
  PORT: 'checked by its case pattern (digits only) before the sed (DW-5)',
}
/** The placeholders a listed command may take: a PR number, a commit, the branch the review started on. */
const PLACEHOLDER_ALLOW = ['n', 'tip', 'that branch']

/**
 * Split shell text into simple-command segments: at an unquoted | ; & ( ) { } or backtick, at a line
 * break, and at each `$(` (inside double quotes too, where it still runs). Inside single quotes a `$`
 * is blanked (the shell does not expand it) but a placeholder is kept; a `#` that starts a word outside
 * quotes ends the line (a comment).
 */
function segments(code) {
  const out = []
  let cur = ''
  let q = ''
  // the quote state outside each open `$(`: its `)` returns to it
  const outer = []
  const cut = () => {
    out.push(cur)
    cur = ''
  }
  for (let i = 0; i < code.length; i++) {
    const c = code[i]
    if (q === "'") {
      if (c === "'") q = ''
      cur += c === '$' ? '_' : c
      continue
    }
    if (c === '\\' && i + 1 < code.length) {
      cur += c + code[++i]
      continue
    }
    if (c === '$' && code[i + 1] === '(') {
      i++
      outer.push(q)
      q = ''
      cut()
      continue
    }
    if (c === ')' && q === '' && outer.length > 0) {
      q = outer.pop() ?? ''
      cut()
      continue
    }
    if (q === '"') {
      if (c === '"') q = ''
      cur += c
      continue
    }
    if (c === "'" || c === '"') {
      q = c
      cur += c
      continue
    }
    if (c === '#' && (cur === '' || /\s$/.test(cur))) {
      while (i + 1 < code.length && code[i + 1] !== '\n') i++
      continue
    }
    if ('|;&(){}`\n'.includes(c)) {
      cut()
      continue
    }
    cur += c
  }
  cut()
  return out.map((x) => x.trim()).filter(Boolean)
}

/**
 * What the guard flags in one piece of code: one line per finding. Shell text (a bash block, a code
 * span) is read as commands, each listed word at the start of a segment; a prompt (a fenced block
 * that is not bash, which an agent reads and acts on) is read for a listed word anywhere in a segment.
 */
function flagged(code, prompt = false) {
  const found = []
  const check = (seg, cmd, args) => {
    if (cmd === 'xargs') {
      found.push(`${seg}: xargs makes arguments of the text it reads`)
      return
    }
    for (const v of args.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)) {
      if (!(v[1] in VAR_ALLOW)) found.push(`${seg}: ${cmd} takes $${v[1]}, which is not on the allow-list`)
    }
    for (const p of args.matchAll(/<([A-Za-z][^<>]*)>/g)) {
      if (!PLACEHOLDER_ALLOW.includes(p[1])) found.push(`${seg}: ${cmd} takes <${p[1]}>, a placeholder not on the allow-list`)
    }
  }
  for (const seg of segments(code)) {
    if (prompt) {
      for (const m of seg.matchAll(/(?:^|\s)([a-z]+)\b/g)) {
        if (LISTED.includes(m[1])) check(seg, m[1], seg.slice((m.index ?? 0) + m[0].length))
      }
      continue
    }
    // drop leading keywords and assignments (`if`, `then`, `!`, `VAR=value`) to reach the command
    const words = seg.replace(/^((if|then|else|elif|do|while|until|exec|time|!)\s+|[A-Za-z_][A-Za-z0-9_]*=("[^"]*"|'[^']*'|\S*)\s*)*/, '')
    const m = /^([a-z]+)\b([\s\S]*)$/.exec(words)
    if (m && LISTED.includes(m[1])) check(seg, m[1], m[2])
  }
  return found
}

/**
 * The code of a skill: every fenced block (a prompt when it is not bash), and every code span of the
 * prose, read over line breaks.
 */
function codeOf(md) {
  const out = []
  const prose = []
  let fence = null
  let prompt = false
  for (const line of md.split('\n')) {
    const open = /^\s*```(\S*)/.exec(line)
    if (open) {
      if (fence) {
        out.push({ code: fence.join('\n'), prompt })
        fence = null
      } else {
        fence = []
        prompt = open[1] !== 'bash'
      }
      prose.push('')
      continue
    }
    if (fence) fence.push(line)
    else prose.push(line.replace(/^\s*>\s?/, ''))
  }
  for (const para of prose.join('\n').split(/\n\s*\n/)) {
    for (const m of para.replace(/\s*\n\s*/g, ' ').matchAll(/(`+)(.+?)\1/g)) out.push({ code: m[2].trim(), prompt: false })
  }
  return out
}

describe('story 97.15 DW-10: the shell-argument guard', () => {
  it('the matcher flags each must-flag case and passes each must-not-flag case', () => {
    for (const bad of [
      'rg "<name>" src/',
      'find . -name "<file>"',
      'cat "<path>"',
      'git show HEAD:<file>',
      'gh pr diff <n> -- <file>',
      'gh pr view <n> --json files | xargs cat',
      // B2's line as it read at a4fe277
      'grep -n "<name>" "$ROOT/$MIGRATIONS/"',
    ]) {
      expect(flagged(bad), bad).not.toEqual([])
    }
    // the same line inside B2's prompt at a4fe277, after the words that lead up to it
    expect(flagged('For every column, function, trigger or view cited: grep -n "<name>" "$ROOT/$MIGRATIONS/";', true)).not.toEqual([])
    // a prompt's words are commands only when listed: "find what", "list every path" take no name
    expect(flagged('Find what would break. For each pair of stories, list every path both could write.', true)).toEqual([])
    for (const ok of ['gh pr diff <n> | LC_ALL=C cat -v', "LC_ALL=C cat -v | sed 's/^/  | /'", 'head -60 "$ROOT/$F"']) {
      expect(flagged(ok), ok).toEqual([])
    }
    // the matcher reads code only: prose that starts with a listed word is not code
    expect(codeOf('Reviewers find bugs.\n\nFor each item, find its evidence with the Grep tool.\n')).toEqual([])
    expect(codeOf('one `head -60 "$ROOT/$F"` span\nand `gh pr diff <n>\n-- <file>` over a line break\n').map((c) => c.code)).toEqual([
      'head -60 "$ROOT/$F"',
      'gh pr diff <n> -- <file>',
    ])
  })

  it('every allow-listed $VAR has a reason', () => {
    for (const [name, why] of Object.entries(VAR_ALLOW)) expect(why.length, name).toBeGreaterThan(20)
  })

  it('no code span or fenced block of the two PR skills hands a listed command a name the PR controls', () => {
    const problems = PR_SKILLS.flatMap((name) => codeOf(skillText(name)).flatMap((c) => flagged(c.code, c.prompt).map((f) => `${name}: ${f}`)))
    expect(problems, problems.join("\n")).toEqual([])
  })
})
