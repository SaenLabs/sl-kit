/**
 * process-kit-1-8-rules.test.mjs — story 106.19: the 1.8.0 rules in the kit's words, and the 120-column test.
 *
 * Each text of kit 1.8.0 (the watchdog, the waiting line, rule 6 and its stop line, the guard, the stack pool and the
 * doctor, the review tiers, the watchman, the token log, the feedback channel, the agent roles and the model check,
 * and the small texts of the brief's item 14) is pinned once: in its file and section, and once in all kit Markdown.
 * The commands, messages and settings the texts name are the epic's contract (its BATCHES.md): each contract string
 * is inside a pinned text, and the messages of the scripts that exist (batches 1 and 2) are also in the script that
 * prints them. The settings table has one row for each 1.8.0 setting, with its default, and each row says it is off
 * or harmless until set (DW-3).
 *
 * The 120-column check (DW-5) reads `docs/WORKFLOW.md`, the five stage files, `RULES.md` and `CONSTITUTION-CORE.md`:
 * a line over 120 characters (counted as characters) is a failure, except a Markdown table row (a line that starts with
 * `|`), which cannot be wrapped.
 *
 * Each check is a function of the texts it reads, so the same check runs on the kit and on a broken copy of it. The
 * broken copies live in memory only; no kit file is changed.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const REPO = join(__dirname, '..', '..')
const KIT = join(REPO, 'kit')
const DOCS = join(KIT, 'core', 'docs')
const SAEN = join(KIT, 'core', '.saen')
const SKILLS = join(KIT, 'skills', '.claude', 'skills')
const F = {
  WORKFLOW: join(DOCS, 'WORKFLOW.md'),
  SETTINGS: join(DOCS, 'workflow', 'settings.md'),
  PLAN: join(DOCS, 'workflow', 'plan.md'),
  BUILD: join(DOCS, 'workflow', 'build.md'),
  FINISH: join(DOCS, 'workflow', 'finish-and-release.md'),
  BUG: join(DOCS, 'workflow', 'bug-path.md'),
  RULES: join(DOCS, 'process', 'RULES.md'),
  CONST: join(DOCS, 'process', 'CONSTITUTION-CORE.md'),
  BLUEPRINT: join(DOCS, 'epics', 'EPIC-BLUEPRINT.md'),
  BATCHES: join(DOCS, 'epics', '_batches-template.md'),
  RETRO: join(DOCS, 'epics', '_retro-template.md'),
  STORY: join(DOCS, 'epics', '_story-template.md'),
  RECIPE: join(DOCS, 'workflow', 'recipes', 'story-database-supabase.md'),
  FAST: join(SKILLS, 'sl-fast-checks', 'SKILL.md'),
  EPICNEW: join(SKILLS, 'sl-epic-new', 'SKILL.md'),
  PRREVIEW: join(SKILLS, 'sl-pr-review', 'SKILL.md'),
  REFERENCE: join(REPO, 'docs', 'reference.md'),
  README: join(REPO, 'README.md'),
}
const RULE_FILES = [F.WORKFLOW, F.SETTINGS, F.PLAN, F.BUILD, F.FINISH, F.BUG, F.RULES, F.CONST]

const read = (path) => readFileSync(path, 'utf8')
/** Lines trimmed, a leading blockquote `>` dropped, joined with single spaces, runs of spaces made one. */
const joined = (text) =>
  text
    .split('\n')
    .map((l) => l.trim().replace(/^>\s?/, ''))
    .join(' ')
    .replace(/ {2,}/g, ' ')
/** The lines after the first line matching `start`, up to the next line matching `end`; '' when no line matches. */
function section(text, start, end) {
  const all = text.split('\n')
  const from = all.findIndex((l) => start.test(l))
  if (from === -1) return ''
  const rest = all.slice(from + 1)
  const to = rest.findIndex((l) => end.test(l))
  return (to === -1 ? rest : rest.slice(0, to)).join('\n')
}
const count = (hay, needle) => hay.split(needle).length - 1
const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]))
/** Every Markdown file of the kit, `docs/reference.md` and the README, as a map of path to text; `overrides` replaces a file's text. */
function corpus(overrides = {}) {
  const map = new Map(walk(KIT).filter((p) => p.endsWith('.md')).map((p) => [p, read(p)]))
  map.set(F.REFERENCE, read(F.REFERENCE))
  map.set(F.README, read(F.README))
  for (const [p, text] of Object.entries(overrides)) map.set(p, text)
  return map
}
const name = (p) => relative(REPO, p)

// ── where each text goes ─────────────────────────────────────────────────────────────────────────────────────────────

const H2 = /^## /
const NEXT = /^#{2,3} /
const S = {
  top: [/^## 2\. Run a batch$/, /^### Prepare \(step 1\)$/],
  prepare: [/^### Prepare \(step 1\)$/, NEXT],
  start: [/^### Start the workers \(step 2\)$/, NEXT],
  rules: [/^### Worker rules \(step 3\)$/, NEXT],
  merge: [/^### Merge \(step 4\)$/, NEXT],
  step8: [/^### While a check runs \(step 8\)$/, NEXT],
  gate: [/^### Final gate$/, NEXT],
  retro: [/^### The retro$/, NEXT],
  pr: [/^### The PR$/, NEXT],
  report: [/^### The release report$/, NEXT],
  risk: [/^## The model follows the risk$/, H2],
  habits: [/^### Token habits \(the coordinator, every session\)$/, NEXT],
  quality: [/^## Code quality standard$/, H2],
  broker: [/^### Run it through the broker$/, NEXT],
  waste: [/^## 4\. Remove waste inside the checks$/, H2],
  proof: [/^## 5\. Proof that nothing was weakened$/, H2],
  after: [/^## After the sync$/, H2],
  done: [/^## Done When — phrasing guidance$/, H2],
  blueRules: [/^## Rules$/, H2],
  whole: [/^/, /^\0never$/],
  files: [/^## Files$/, H2],
  pool: [/^## Pool stacks$/, H2],
  models: [/^### Models$/, NEXT],
  stage: [/^## Which model runs each stage$/, H2],
  expansion: [/^## Phase 2\.5: AI story expansion/, H2],
  find: [/^## Find, then disprove$/, H2],
  limits: [/^## Limits shared across stories$/, H2],
  actions: [/^\*\*Action\*\*, in order of preference:$/, /^The owner approves each row/],
}

/** [id, file, section, text]: the text, joined, is in the section once, and in the kit's Markdown once. */
const PINS = [
  // the broker, in the top of § 2
  ['W1', F.BUILD, 'top', 'A run that waits says why: `node .saen/broker.mjs status [<lease>]` shows each lease\'s class, what it runs, its repo and age, its progress line and its expected end, and each wait\'s age and reason.'],
  ['W2', F.BUILD, 'top', 'A run stopped with Ctrl-Z that still waits holds the line: `status` shows its id, and `node .saen/broker.mjs release <id>` frees it.'],
  ['W3', F.BUILD, 'top', 'Rule 6: a lease that gains no CPU time and shows no change in its progress file or output for `broker.idle.reportMin` minutes is reported, and at `broker.idle.stopMin` minutes a `builder` or `nightly` run is stopped; a `final` or `release` run is only reported.'],
  ['W4', F.BUILD, 'top', 'A stopped run\'s `broker.mjs run` prints `broker: stopped \'<what>\' after <m> min idle (rule 6); do not retry, report it` and exits 75.'],
  ['W5', F.BUILD, 'top', 'A repo may list its heavy commands in `broker.commands`; the command guard then refuses one that runs outside the broker, with exit 2 and `command-guard: run it through the broker: node .saen/broker.mjs run <flags> -- <command>`.'],
  ['W6', F.BUILD, 'top', 'A repo\'s browser setup and `commands.stackUp` call `node .saen/require-lease.mjs [--needs <name>[,<name>]]`, which refuses a run that holds no lease with the same words after `require-lease:`.'],
  ['W7', F.BUILD, 'top', 'Where a repo sets `commands.stackUp`, a run that names `--needs stack` takes a stack from a pool: the broker starts one with `commands.stackUp` when none is free and there is room, resets it with `commands.stackReset` when the run ends, and stops one that has sat idle for `broker.stacks.idleStopMin` minutes with `commands.stackDown`.'],
  // the stack doctor and the stack a builder uses (S2)
  ['W8', F.BUILD, 'prepare', 'Before the builders start, and before a browser run, the lead runs `node .saen/stack-doctor.mjs [--stack <n>]`: it runs the repo\'s own `commands.stackDoctor` hook (the checks are the repo\'s) and prints `stack-doctor: ok` or `stack-doctor: commands.stackDoctor failed (exit <c>)` with the last lines of its output.'],
  ['W9', F.BUILD, 'prepare', 'The brief says which stack a builder uses: after a migration story merges, the lead applies the pending migrations to the shared stack, or builders use the epic\'s own stack.'],
  // the watchdog, the brief, the agent roles
  ['W10', F.BUILD, 'start', 'In the same turn it starts a background agent or a long run, the lead arms `node .saen/watch-agent.mjs <output-file> <done-file> [--stale 15m]`. It prints one line and ends: `STALE <file> <m> min` when the output file has been silent that long, `DONE <file>` when the done file exists, or `INCIDENT <id>` when the repo opens an incident for the lead or the owner; the lead wakes on those and on nothing else.'],
  ['W11', F.BUILD, 'start', 'Each brief carries a wall-clock budget: past N minutes the agent writes what it has and stops.'],
  ['W12', F.BUILD, 'start', 'Each brief says that the commit-msg hook rejects AI trailers, whatever a global reminder says.'],
  ['W13', F.BUILD, 'start', 'Start an agent of the kit\'s type for its stage: `sl-builder` builds, `sl-reviewer` reviews, `sl-walker` walks and `sl-merger` merges; each pins its model and tools.'],
  ['W14', F.BUILD, 'start', '`sl-reviewer` and `sl-walker` keep Bash to run checks, so their tool list stops the edit tools and not a shell write; the release report\'s model check and the READY check of the diff against `## Files` are the backstop.'],
  ['W15', F.BUILD, 'start', '`node .saen/model-check.mjs --epic <folder>` checks each token line\'s model against the stage table and the story\'s `**Model**:` line, and exits 1 for Fable outside the design attack, the security review and the final review, and for a missing or unreadable token log.'],
  // the worker rules
  ['W16', F.BUILD, 'rules', '- When you end a turn to wait for a run, leave one line: `Waiting: <lease> for <Done When n>, <progress>, ends ~HH:MM UTC; then <next>`, with the end time from `node .saen/broker.mjs status <lease>`.'],
  ['W17', F.BUILD, 'rules', '- Exit 75 from `broker.mjs run` means rule 6 stopped the run for being idle: report it and do not retry.'],
  ['W18', F.BUILD, 'rules', '- The scope check reads two kinds of `## Files` item. An item starting `Sync` lists the kit paths a sync changed, which must match `.saen/process-kit.lock.json`. An item starting `Changed test` names a test file and quotes its `old:` and `new:` lines: those are then the only lines of it that may change. A file added to split a listed file that got too long is a companion when its text moved out of that file, which shrank by at least what moved (at most 10 lines of its own).'],
  ['W19', F.BUILD, 'rules', '- Browser tests wait for a navigation with `toHaveURL`, never with a one-time `page.url()` read after a client-side navigation.'],
  // the READY check
  ['W20', F.BUILD, 'merge', 'Run `node .saen/story-ready.mjs --story <story file>` before those three checks: it prints `story-ready: unticked: <ID>`, `story-ready: no evidence: <ID>` or `story-ready: missing: <path> (<ID>)` for each finding, or `story-ready: ready (<n> items)`, and a story with a finding is not READY. An item marked `**Final gate:**` is skipped at READY and ticked at the final gate.'],
  ['W21', F.BUILD, 'merge', 'A lead that commits in a builder\'s worktree names the file, `git commit -- <file>`, so what the builder staged is not swept in.'],
  // the watchman
  ['W22', F.BUILD, 'step8', 'The watchman is one script for the whole computer, `node .saen/watchman.mjs`. It is off until a repo sets `watchman.enabled` and runs the adoption step `node .saen/watchman.mjs install`, which sets up one user timer.'],
  ['W23', F.BUILD, 'step8', 'It spends no tokens while all is well: it checks leases, waits, stacks, memory, disk and silent agents, and fixes only what `watchman.fix` allows (`kit-owned` by default, `off` only reports, `all` fixes every safe row).'],
  ['W24', F.BUILD, 'step8', 'At the start of a turn the session guard prints `watchman: <n> open; newest <id>: rule <rule>, <level>, open <m> min; see node .saen/watchman.mjs status`.'],
  ['W25', F.BUILD, 'step8', 'The lead takes an incident up and acknowledges it with `node .saen/watchman.mjs ack <id>`; an incident open 30 minutes and not acknowledged becomes an open decision for the lead, and only an end-list item reaches the owner.'],
  ['W26', F.BUILD, 'step8', '`node .saen/watchman.mjs hooks --print` prints the hook entries a repo\'s `.claude/settings.json` needs.'],
  // the final gate, the retro, the PR, the release report
  ['W27', F.FINISH, 'gate', 'An open question that one story leaves to another fails the gate until it is ruled: `node .saen/story-ready.mjs open-questions --epic <folder>` prints `story-ready: open question between <a> and <b>: <text>` and exits 1 unless the row carries `Ruled: R<n>`.'],
  // Changed by kit 1.8.1 R11 (the check order): no fix-diff review.
  ['W28', F.FINISH, 'gate', 'On a tier-A PR the find stage is split by risk: one **Fable** agent with a security lens reads the risky stories and the shared files, and one **Opus** agent reads the rest of the diff, so every line is read once. The disprove stage runs on **Opus**, and on **Fable** only for a High finding or a file the Fable agent read.'],
  ['W29', F.FINISH, 'retro', 'A lesson about the kit itself is written as a draft with `node .saen/kit-feedback.mjs new <slug>`. `node .saen/kit-feedback.mjs send` scans it, prints it and, where `kitFeedback` is `form`, opens GitHub\'s issue form for a person to read and submit; nothing posts by itself, and `kitFeedback` is `off` by default.'],
  ['W30', F.FINISH, 'pr', 'A script picks the review a PR gets: `node .saen/review-tier.mjs --base <ref>` prints `tier: A`, `tier: B` or `tier: C` and a `because:` line for each path that set it, 20 at most on the screen; `--paths <file>` writes them all to a file, and that file, not the screen, is the list a reviewer reads. A is the full final review (Fable over the risky files, Opus over the rest, every changed line read once), B is one narrow review, and C is the READY check only.'],
  ['W31', F.FINISH, 'pr', 'The PR text carries one line, `Review tier: <A|B|C> — <reason>`, and `node .saen/local-gate.mjs pr-check <file> --base <ref>` fails when its tier is below the script\'s.'],
  ['W32', F.FINISH, 'pr', 'The lead may raise the tier and never lowers it; rule files are at least tier B; a Must finding of a tier-B review raises the PR to tier A once.'],
  ['W33', F.FINISH, 'report', 'Where the repo takes the `guard` layer, two hook entries, `SubagentStop` and `SessionEnd`, run `node .saen/agent-runs.mjs`, which adds one line to the token log for each agent that stops and one for the main session when it ends, and never fails the agent. The repo\'s committed `.claude/settings.json` is the place for them; `release-report.mjs check` also accepts `.claude/settings.local.json` or the user\'s `~/.claude/settings.json`.'],
  // Changed by kit 1.8.1 R9: the retro's rows no longer block the PR.
  ['W34', F.FINISH, 'report', 'Before the epic PR opens, `node .saen/release-report.mjs check --version <v> --epic <folder>` must print `release-report: ready`: it fails until the report exists, every row of the report has the owner\'s answer and every agent run has a token line (the retro\'s rows are answered after the PR), and the command guard refuses `gh pr create` from an epic branch meanwhile.'],
  // the core: the watchdog and the watchman are the allowed loops; F15; AB2
  // Changed by kit 1.8.1 R11: the risk section's copy of the background line gave way to the check order's key line.
  ['W35', F.WORKFLOW, 'risk', '- **Check order:** builders write and commit their tests, run their own new or changed test and check files once'],
  ['W36', F.WORKFLOW, 'habits', '`full-check.mjs wait`: no re-verification agents, no agent or timer loop that spends tokens; the watchdog and the watchman, both scripts, are allowed; idle local stacks are stopped.'],
  // Changed by kit 1.9.2 (story 113.4, DW-5): the guard holds no stop for a status ping
  ['W37', F.WORKFLOW, 'habits', 'From kit 1.9.2 the session guard holds no stop for it: it holds a stop only when files changed in the last 30 minutes and the work has no handoff at all, and its 5th-prompt reminder names a stale handoff.'],
  ['W38', F.WORKFLOW, 'risk', 'no loosened check; a selector that selects nothing fails.'],
  ['W39', F.WORKFLOW, 'habits', '3. Do not poll: arm the watchdog (`docs/workflow/build.md`, step 2) in the turn an agent or a long run starts.'],
  // RULES: AB3
  ['W40', F.RULES, 'quality', '- **No silent catch**: a `catch` that returns a default says so on stderr.'],
  // sl-fast-checks: the wait line (R42), the reasons, a strict task runner, S7, AB2
  ['W41', F.FAST, 'broker', '- **Waiting is automatic.** The run prints `broker: <class> \'<what>\' waits <m> min: <reason> (queue <k>)` and starts by itself, printing `broker: <class> \'<what>\' starts with <n> CPUs, <m> GB`. Nobody polls the load, sleeps or asks again.'],
  ['W42', F.FAST, 'broker', '- **The reason** is one of `<n> CPUs / <m> GB short`, `memory pressure <p>%`, `<name> held by <class> \'<what>\'`, `stack: <k> of <k> busy; one more needs <g> GB, <f> GB free` or `behind <class> \'<what>\'`.'],
  ['W43', F.FAST, 'broker', '- **A task runner with a strict environment** (turbo\'s, for one) must pass `SAEN_*` through, or the run inside it loses `SAEN_LEASE`.'],
  ['W44', F.FAST, 'waste', '- Wait for a navigation with `toHaveURL`; a `page.url()` read once after a client-side navigation races it.'],
  ['W45', F.FAST, 'proof', '- A selector that selects nothing fails: a run that named no test, or fewer groups than it should have, exits non-zero, never 0.'],
  // the blueprint, the templates, the epic skill, the PR skill (S2 to S4, the limits, the tier-B brief)
  ['W46', F.BLUEPRINT, 'done', '- An integration story\'s Done When says that every value sent to an outside service is one it accepts, with an audit table: each value sent, and whether it is valid, mapped or never sent.'],
  ['W47', F.BLUEPRINT, 'done', '- A story that compares its output with an earlier epic\'s says `exact match` or `listed differences` in its Done When, and lists each difference.'],
  ['W48', F.BLUEPRINT, 'blueRules', '8. **A limit shared across stories** (a size, a count, a time, a port) is listed in `BATCHES.md` with the test that pins it. A story that changes one names that test in its Done When; `grep -rn <the value>` finds the other places that state it.'],
  ['W49', F.BATCHES, 'limits', 'Each limit that two or more stories rely on (a size, a count, a time, a port) is listed with the test that pins it. A story that changes one names that test in its Done When.'],
  ['W50', F.STORY, 'files', 'An item that starts `Sync` lists the kit paths a sync changed; an item that starts `Changed test` names a test file and quotes the `old:` and `new:` lines (`docs/workflow/build.md`, worker rules).'],
  ['W51', F.RETRO, 'actions', '- `kit-feedback`: a lesson about a kit file, written as a draft with `node .saen/kit-feedback.mjs new <slug>`; it leaves the repo only through the form `kit-feedback.mjs send` opens, where `kitFeedback` is `form`.'],
  ['W52', F.EPICNEW, 'expansion', '- A story that sends values to an outside service gets the Done When of `docs/epics/EPIC-BLUEPRINT.md` that every value sent is one the service accepts, with an audit table; a story that compares its output with an earlier epic\'s says `exact match` or `listed differences`; a story that changes a limit the plan lists names the test that pins it.'],
  ['W53', F.PRREVIEW, 'find', '- **Tier B.** When `RAW="$(mktemp)"; node .saen/review-tier.mjs --base "$BASE_REF" --paths "$RAW"` prints `tier: B`, one fresh agent, on **Sonnet**, reviews every path the `$RAW` file lists, and only those (the screen shows 20 `because:` lines; the file holds them all), for correctness against the story\'s Done When and the rule that set the tier. There is no disprove pass. A Must finding raises the PR to tier A once; a tier-A review is not raised again.'],
  // the recipe: a stack the broker starts for a waiting run (R49)
  ['W54', F.RECIPE, 'pool', 'The broker starts a stack with `SAEN_LEASE` set: the lease of the run that takes it, and the lease of the waiting run when it starts a stack ahead of one.'],
  // the reference: the repo id, the group rule (R48), the status ping (F15), the 1.8.0 scripts
  ['W55', F.REFERENCE, 'after', '- Kit 1.8.0 adds scripts that do nothing until a repo sets them: `node .saen/watchman.mjs install` (the watchman\'s adoption step, once per computer, after `watchman.enabled` is set), `node .saen/stack-doctor.mjs`, `node .saen/review-tier.mjs --base <ref>`, `node .saen/story-ready.mjs`, `node .saen/size-check.mjs`, `node .saen/kit-feedback.mjs` and `node .saen/watch-agent.mjs`. Each setting is a row in `docs/workflow/settings.md`.'],
  ['W56', F.REFERENCE, 'after', '- Where the repo takes the `guard` layer, add the hook entries `node .saen/watchman.mjs hooks --print` prints: the command guard, the agent-start guard, the ask guard, the session guard, and the `SubagentStop` and `SessionEnd` entries that run `node .saen/agent-runs.mjs`. The repo\'s committed `.claude/settings.json` is the place for them; `node .saen/release-report.mjs check` also accepts `.claude/settings.local.json` or the user\'s `~/.claude/settings.json`.'],
]
// R57 M6: one final-review set-up in every doc: tier A, Fable with a security lens over the risky files, Opus over the
// rest, every changed line read once; tiers B and C as review-tier.mjs says.
PINS.push(
  ['W57', F.FINISH, 'gate', 'On tier B the final review is one narrow review, on **Sonnet**, of every path `review-tier.mjs --paths` writes, with no disprove pass; on tier C there is none, and the READY checks stand.'],
  // Changed by kit 1.8.1 R11 (the check order): no fix-diff review.
  ['W58', F.FINISH, 'gate', '- The fix pass ends with the checks that step 3 of "The PR\'s checks" asks for.'],
  ['W59', F.WORKFLOW, 'risk', 'the final review its review tier sets (on tier A, every changed line read once);'],
  // Changed by kit 1.8.1 R11 (the check order): no fix-diff review.
  ['W60', F.WORKFLOW, 'stage', 'the final review as the review tier sets it: on tier A, one **Fable** agent with a security lens over the risky files and one **Opus** agent over the rest find, so every changed line is read once, and the disprove stage runs on **Opus** (**Fable** for a High or a file it read); on tier B, one narrow review on **Sonnet**; on tier C, none (§ 3);'],
  ['W61', F.RULES, 'quality', 'Every line of code you write will be read at the epic\'s PR by the review its tier sets (on tier A the final review reads every changed line, on tier B one narrow review reads the paths `review-tier.mjs` lists, on tier C the READY check only),'],
)
/** R57 M6: the set-ups the tier rule replaced, which no kit Markdown may state any more. */
const OLD_REVIEW = ['each a fresh **Fable** agent', 'two fresh **Fable** agents', 'That review is one fresh **Fable** agent', 'the final review of every changed line', 'A is the final review on the strongest model', 'in place of the **Fable** final review']
const IN_REFERENCE = new Set(['W55', 'W56'])

/** The settings rows of kit 1.8.0 (DW-3): the key, then what its row holds (defaults as the epic's BATCHES.md fixes them). */
const ROWS8 = {
  'broker.stacks': ['`min` (0 to 64; 0 when missing', '`max` (`"auto"` when missing', '`idleStopMin` (1 to 1440; 20 when missing', '`lean` (`true` or `false`; `true` when missing', '`SAEN_STACK_LEAN=1`'],
  'broker.idle': ['`reportMin` (1 to 1440; 15 when missing)', '`stopMin` (1 to 1440, above `reportMin`; 30 when missing)', 'rule 6', 'only reported'],
  'broker.maxWall': ['`{}` when missing', '1 to 10080', 'never stopped'],
  'broker.psi': ['`holdAvg10` (above 0 and at most 100; 10 when missing)', '`disturbAvg10` (above 0 and at most 100; 25 when missing)'],
  'broker.commands': ['`[]` when missing', 'at most 64', '`command-guard: run it through the broker: node .saen/broker.mjs run <flags> -- <command>`'],
  'broker.classCpu': ['`final` and `release`', '`"half-3/4"`'],
  'commands.stackUp': ['`{stack}`', '`SAEN_STACK_ID`'],
  'commands.stackDown': ['`{stack}`', '`broker.stacks.idleStopMin`'],
  'commands.stackReset': ['`{stack}`', '`commands.stackDown`'],
  'commands.stackDoctor': ['`node .saen/stack-doctor.mjs --stack <n>`', '`{stack}`'],
  reviewTiers: ['`tierA` (at most 100 path patterns, none when missing', '`rules` (at most 100 path patterns; `["docs/WORKFLOW.md", "docs/workflow/**", "docs/process/**", ".saen/**", "CLAUDE.md", ".claude/agents/**"]` when missing'],
  sizeLimit: ['`lines` (`null` or 1 to 100000; `null` when missing', '`warnAt` (above 0 and at most 1; 0.9 when missing)', '`include` (1 to 100 path patterns; `["**/*.{js,mjs,cjs,ts,tsx,jsx,py}"]` when missing)', '`baseline` (a repo path; `.saen/size-baseline.json` when missing'],
  kitFeedback: ['`off` (when missing', '`draft-only`', '`form`'],
  watchman: ['`enabled` (`true` or `false`; `false` when missing)', '`everyMin` (1 to 1440; 5 when missing', '`fix` (`kit-owned` when missing, `off` or `all`'],
  tokenWeights: ['`{}` when missing', '`weights not set`', '`{ "in", "out", "cacheRead", "cacheWrite" }`'],
  // review follow-up (1.7.0 gap): two keys the skills read that had no row
  'commands.sqlCheck': ['`sl-pr-review`', 'the base branch\'s settings', '`sl-sync-it`', '`SQL Guard: N/A`'],
  'commands.docCurrency': ['`sl-verify-story`', '`SAEN_BASE`', '`sl-sync-it`', '`arch-doc currency: skipped`'],
}
/** The rows the 1.8.0 words change (the reserve cap, the repo id, the group rule), each with a text its row must hold. */
const CHANGED_ROWS = {
  'broker.reserveCpu': 'at most a quarter of the computer\'s CPUs',
  'broker.reserveMemGb': 'at most a quarter of the computer\'s memory',
  'commands.storyDbDown': 'the name of the shared git folder (`git rev-parse --git-common-dir`), or of the folder that holds it when that is named `.git`',
  'commands.testGroup': 'one group for each 4 CPUs of the grant at a time',
  workers: '`SAEN_BROKER=off`',
}
const LAST_ROW = 'tokenWeights'

/** Every command, message and setting the texts name, word for word as the epic's contract fixes it. */
const CONTRACT = [
  'node .saen/watch-agent.mjs <output-file> <done-file> [--stale 15m]',
  '`STALE <file> <m> min`',
  '`DONE <file>`',
  '`INCIDENT <id>`',
  '`Waiting: <lease> for <Done When n>, <progress>, ends ~HH:MM UTC; then <next>`',
  'node .saen/broker.mjs status <lease>',
  'node .saen/review-tier.mjs --base <ref>',
  '`Review tier: <A|B|C> — <reason>`',
  'node .saen/local-gate.mjs pr-check <file> --base <ref>',
  '`command-guard: run it through the broker: node .saen/broker.mjs run <flags> -- <command>`',
  'node .saen/stack-doctor.mjs [--stack <n>]',
  'node .saen/story-ready.mjs --story <story file>',
  '`Sync`',
  '`Changed test`',
  'node .saen/kit-feedback.mjs new <slug>',
  'node .saen/kit-feedback.mjs send',
  'node .saen/watchman.mjs install',
  '`watchman: <n> open; newest <id>: rule <rule>, <level>, open <m> min; see node .saen/watchman.mjs status`',
  'node .saen/watchman.mjs ack <id>',
  'node .saen/watchman.mjs hooks --print',
  '`watchman.fix`',
  'node .saen/require-lease.mjs [--needs <name>[,<name>]]',
  '`sl-builder`',
  '`sl-reviewer`',
  '`sl-walker`',
  '`sl-merger`',
  'node .saen/model-check.mjs --epic <folder>',
  '`SubagentStop`',
  '`SessionEnd`',
  '`broker: stopped \'<what>\' after <m> min idle (rule 6); do not retry, report it`',
  'exits 75',
  '`broker.idle.stopMin`',
  'node .saen/broker.mjs release <id>',
  '`git commit -- <file>`',
  '`toHaveURL`',
  'the session guard holds no stop for it', // kit 1.9.2 (story 113.4, DW-5): was the status ping's hold
  'node .saen/story-ready.mjs open-questions --epic <folder>',
  'node .saen/release-report.mjs check --version <v> --epic <folder>',
]
/** The messages of the scripts that exist in this tree (batches 1 and 2): each is in the script that prints it. */
const SOURCES = [
  [join(SAEN, 'broker.mjs'), 'min idle (rule 6); do not retry, report it'],
  [join(SAEN, 'require-lease.mjs'), '${who}: run it through the broker: node .saen/broker.mjs run ${flagsOf(names)} -- <command>'],
  [join(SAEN, 'require-lease.mjs'), '`run it through the broker: node .saen/broker.mjs run ${flagsOf(entry.names)} -- <command>`'], // the guard's
  [join(SAEN, 'watch-agent.mjs'), 'node .saen/watch-agent.mjs <output-file> <done-file> [--stale 15m]'],
  [join(SAEN, 'stack-doctor.mjs'), 'stack-doctor: commands.stackDoctor failed ('],
  [join(SAEN, 'story-ready.mjs'), 'story-ready: unticked: <ID>'],
  [join(SAEN, 'story-ready.mjs'), 'story-ready: no evidence: <ID>'],
  [join(SAEN, 'story-ready.mjs'), 'story-ready: missing: <path> (<ID>)'],
  [join(SAEN, 'local-gate.mjs'), 'Review tier: ([ABC]) — '],
  [join(SAEN, 'review-tier.mjs'), 'node .saen/review-tier.mjs --base <ref>'],
  [join(SAEN, 'model-check.mjs'), 'node .saen/model-check.mjs --epic <folder>'],
  [join(SAEN, 'kit-feedback.mjs'), 'kit-feedback.mjs new <slug>'],
]
/** Phrases the 1.8.0 words replace; none stays in the kit's Markdown, the reference or the README. */
const OLD = [
  'no re-verification agents, no watch loops',
  'waits for <n> CPUs and <m> GB',
  'waits for <name> (held by',
  'waits for <name> to be quiet (held by',
  'the name of the repo\'s main checkout folder',
  'and the last message to the owner is more than 10 minutes old',
  'without one, side by side when the load per CPU is under',
  'check a silent agent once at 40 minutes',
  ...OLD_REVIEW,
]

// ── the checks, each a function of the texts it reads ──────────────────────────────────────────────────────────────

/** DW-1, DW-2: each text in its file and section, once there, and once in all kit Markdown (reference texts: in docs/reference.md and README.md together). */
function placedProblems(texts, pins = PINS) {
  const problems = []
  const kit = [...texts.entries()].filter(([p]) => p !== F.README && p !== F.REFERENCE).map(([, t]) => joined(t))
  for (const [id, file, where, text] of pins) {
    const total = IN_REFERENCE.has(id) ? count(joined(texts.get(F.REFERENCE)), text) + count(joined(texts.get(F.README)), text) : kit.reduce((n, t) => n + count(t, text), 0)
    const expected = 1
    if (total !== expected) problems.push(`${id}: found ${total} times in ${IN_REFERENCE.has(id) ? 'docs/reference.md and README.md' : "the kit's Markdown"}, expected ${expected}`)
    const [start, end] = S[where]
    if (count(joined(section(texts.get(file), start, end)), text) !== 1) problems.push(`${id}: not once in ${name(file)}, section ${where}`)
  }
  return problems
}

/** DW-1: every command, message and setting the epic's contract fixes is inside a pinned text, a settings row or a script. */
function contractProblems(texts) {
  const problems = []
  const all = [...PINS.map((p) => p[3]), ...Object.values(CHANGED_ROWS), ...Object.values(ROWS8).flat()].join('\n')
  for (const s of CONTRACT) if (!all.includes(s)) problems.push(`the contract string is in no pinned text: ${s}`)
  const kit = [...texts.entries()].filter(([p]) => p !== F.README && p !== F.REFERENCE).map(([, t]) => joined(t)).join('\n')
  for (const s of CONTRACT) if (!kit.includes(s) && !joined(texts.get(F.REFERENCE)).includes(s)) problems.push(`the contract string is not in the kit's Markdown: ${s}`)
  return problems
}

/** DW-3: one row for each 1.8.0 setting, with its defaults, closing with `off until set` or `harmless until set`; the changed rows say what changed. */
function rowProblems(settings, rows8 = ROWS8) {
  const problems = []
  const lines = settings.split('\n')
  const table = lines.filter((l) => l.startsWith('|'))
  const keys = table.slice(2).map((l) => (/^\| `([^`]+)` \|/.exec(l) || [])[1])
  const rowOf = (key) => table.filter((l) => l.startsWith(`| \`${key}\` |`))
  for (const [key, needs] of Object.entries(rows8)) {
    const row = rowOf(key)
    if (row.length !== 1) {
      problems.push(`settings.md: the ${key} row found ${row.length} times, expected once`)
      continue
    }
    for (const need of needs) if (!row[0].includes(need)) problems.push(`settings.md: the ${key} row does not hold ${need}`)
    if (!/(off|harmless) until set \|$/.test(row[0])) problems.push(`settings.md: the ${key} row does not end with "off until set" or "harmless until set"`)
    if (!/^\| `[^`]+` \| optional: /.test(row[0])) problems.push(`settings.md: the ${key} row does not start with "optional:"`)
  }
  for (const [key, need] of Object.entries(CHANGED_ROWS)) {
    const row = rowOf(key)
    if (row.length !== 1 || !row[0].includes(need)) problems.push(`settings.md: the ${key} row does not hold: ${need}`)
  }
  if (keys[keys.length - 1] !== LAST_ROW) problems.push(`settings.md: the ${LAST_ROW} row is not the table's last row`)
  return problems
}

/** DW-5: the lines of the rule files, none over 120 characters (counted as characters); a table row is exempt. */
function longLines(files) {
  const long = []
  for (const [file, text] of files) {
    text.split('\n').forEach((l, i) => {
      if (!l.startsWith('|') && [...l].length > 120) long.push(`${name(file)}:${i + 1} has ${[...l].length}`)
    })
  }
  return long
}
const ruleFiles = (overrides = {}) => new Map(RULE_FILES.map((p) => [p, overrides[p] ?? read(p)]))

/** DW-4 (public text): no old phrase stays. */
function oldProblems(texts) {
  const problems = []
  for (const phrase of OLD) for (const [p, t] of texts) if (joined(t).includes(phrase)) problems.push(`${name(p)}: still holds "${phrase}"`)
  return problems
}

/**
 * The retro template's tables (lessons, stop or simplify, cost): each has an `Answer` column, and the template says the
 * owner writes `approve` or `refuse` there, which `release-report.mjs check` reads (ruling of the epic's lead).
 */
function retroProblems(retro) {
  const problems = []
  const lines = retro.split('\n')
  const heads = lines.filter((l, i) => l.startsWith('|') && /^\|[-| ]+\|$/.test(lines[i + 1] || ''))
  if (heads.length !== 4) problems.push(`the retro template has ${heads.length} tables, expected 4`) // 111.11: two lesson tables
  for (const h of heads) {
    const cells = h.split('|').slice(1, -1).map((c) => c.trim())
    if (cells[cells.length - 1] !== 'Answer') problems.push(`a table of the retro template does not end with an Answer column: ${h.slice(0, 60)}`)
  }
  const rows = lines.filter((l, i) => l.startsWith('|') && !heads.includes(l) && !/^\|[-| ]+\|$/.test(l) && lines.slice(0, i).some((x) => heads.includes(x)))
  for (const r of rows) if (!/\| *\|$/.test(r)) problems.push(`a row of the retro template has no empty Answer cell: ${r.slice(0, 60)}`)
  const text = joined(retro)
  // Changed by kit 1.8.1 R9: the rows do not block the PR; the owner answers them after it.
  if (count(text, 'The rows do not block the PR: they go in the report and the PR, and the owner approves each row after it, writing `approve` or `refuse` in its Answer cell.') !== 1) problems.push('the lesson table: the Answer text is not there exactly once')
  if (count(text, "The owner writes `approve` or `refuse` in each row's Answer cell.") !== 1) problems.push('the cost table: the Answer text is not there exactly once')
  return problems
}

// ── broken copies ────────────────────────────────────────────────────────────────────────────────────────────────────

const rawPattern = (text) => new RegExp(text.split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(?:\\s|\\n>)+'))
function rawOf(file, text) {
  const m = rawPattern(text).exec(read(file))
  if (!m) throw new Error(`${text.slice(0, 40)} not in ${name(file)}`)
  return m[0]
}
const pin = (id) => PINS.find((p) => p[0] === id)

// ── the tests ────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('each 1.8.0 text is in its file and section, once (DW-1, DW-2)', () => {
  const problems = placedProblems(corpus())
  for (const [id, file, where] of PINS) {
    it(`${id} is in ${name(file)}, section ${where}, once`, () => {
      const mine = problems.filter((p) => p.startsWith(`${id}:`))
      expect(mine, mine.join('\n')).toEqual([])
    })
  }

  it('fails on a copy with a text removed, given twice, or moved to another section', () => {
    const [id, file, , text] = pin('W3')
    const raw = rawOf(file, text)
    const body = read(file)
    expect(placedProblems(corpus({ [file]: body.replace(raw, '') })).some((p) => p.startsWith(`${id}:`))).toBe(true)
    expect(placedProblems(corpus({ [file]: body.replace(raw, (m) => `${m}\n\n${m}`) })).some((p) => p.startsWith(`${id}:`))).toBe(true)
    expect(placedProblems(corpus({ [file]: `${body.replace(raw, '')}\n## Somewhere else\n\n${raw}\n` })).some((p) => p.startsWith(`${id}:`))).toBe(true)
  })
})

describe('the commands, messages and settings are the epic\'s contract (DW-1)', () => {
  it('each contract string is in a pinned text and in the kit\'s Markdown', () => {
    const problems = contractProblems(corpus())
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('each message of a script that exists is in the script that prints it', () => {
    for (const [file, text] of SOURCES) expect(read(file), `${name(file)}: ${text}`).toContain(text)
  })

  it('fails on a copy that words a message differently', () => {
    const build = read(F.BUILD)
    const worded = build.replace('do not retry, report it', 'do not retry it')
    expect(worded).not.toBe(build)
    expect(contractProblems(corpus({ [F.BUILD]: worded }))).not.toEqual([])
  })

  it('names no flag, subcommand or class the broker does not have', () => {
    const all = [...corpus().values()].map(joined).join('\n')
    // 1.9.2 (story 113.3, DW-2) adds cancel
    for (const m of all.matchAll(/broker\.mjs ([a-z]+)/g)) expect(['run', 'status', 'release', 'cancel'],`broker.mjs ${m[1]}`).toContain(m[1])
    for (const m of all.matchAll(/watchman\.mjs ([a-z]+)/g)) expect(['install', 'uninstall', 'pass', 'status', 'ack', 'hooks'], `watchman.mjs ${m[1]}`).toContain(m[1])
  })
})

describe('the settings table has one row for each 1.8.0 setting (DW-3)', () => {
  it('holds each row once with its default, closing with "off until set" or "harmless until set", and the changed rows say what changed', () => {
    const problems = rowProblems(read(F.SETTINGS))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy without a row, with a row twice, with a default changed, or with no closing words', () => {
    const settings = read(F.SETTINGS)
    const lines = settings.split('\n')
    const rowLine = (key) => lines.find((l) => l.startsWith(`| \`${key}\` |`))
    expect(rowProblems(settings.replace(`${rowLine('broker.psi')}\n`, ''))).not.toEqual([])
    expect(rowProblems(settings.replace(rowLine('sizeLimit'), `${rowLine('sizeLimit')}\n${rowLine('sizeLimit')}`))).not.toEqual([])
    expect(rowProblems(settings.replace(rowLine('broker.idle'), rowLine('broker.idle').replace('30 when missing', '45 when missing')))).not.toEqual([])
    expect(rowProblems(settings.replace(rowLine('kitFeedback'), rowLine('kitFeedback').replace('off until set', 'on')))).not.toEqual([])
    expect(rowProblems(`${settings.trimEnd()}\n| \`extra\` | a row after the last |\n`)).not.toEqual([])
  })
})

describe('the rule files keep to 120 columns (DW-5)', () => {
  it('no line of WORKFLOW.md, the five stage files, RULES.md or CONSTITUTION-CORE.md is over 120 characters, outside a table', () => {
    const long = longLines(ruleFiles())
    expect(long, long.join('\n')).toEqual([])
  })

  it('fails on a copy with one long line, names where it is, and still passes a long table row', () => {
    for (const file of RULE_FILES) {
      const copy = `${read(file)}\n${'x'.repeat(121)}\n`
      const long = longLines(ruleFiles({ [file]: copy }))
      expect(long, name(file)).toHaveLength(1)
      expect(long[0]).toContain(name(file))
    }
    const edge = ruleFiles({ [F.RULES]: `${read(F.RULES)}\n${'x'.repeat(120)}\n| ${'y'.repeat(300)} |\n` })
    expect(longLines(edge)).toEqual([])
  })

  it('counts characters, not bytes', () => {
    expect(longLines(ruleFiles({ [F.BUG]: `${read(F.BUG)}\n${'é'.repeat(120)}\n` }))).toEqual([])
    expect(longLines(ruleFiles({ [F.BUG]: `${read(F.BUG)}\n${'é'.repeat(121)}\n` }))).toHaveLength(1)
  })
})

describe('the retro template asks the owner for an answer in each table (the lead\'s ruling)', () => {
  it('each of its four tables ends with an Answer column and an empty Answer cell, and the owner is told to write approve or refuse', () => {
    const problems = retroProblems(read(F.RETRO))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with an Answer column removed, a table added, or the text changed', () => {
    const retro = read(F.RETRO)
    expect(retroProblems(retro.replace('| Lesson | Source | Action | Where / why | Answer |', '| Lesson | Source | Action | Where / why |'))).not.toEqual([])
    expect(retroProblems(retro.replace('| Stage | Model | Agents | Tokens | Minutes | Answer |', '| Stage | Model | Agents | Tokens | Minutes | Notes |'))).not.toEqual([])
    expect(retroProblems(`${retro}\n| A | B |\n|---|---|\n| 1 | 2 |\n`)).not.toEqual([])
    expect(retroProblems(retro.replace('writes `approve` or `refuse`', 'writes `yes` or `no`'))).not.toEqual([])
  })
})

describe('the old phrases are gone', () => {
  it('no old phrase is in the kit\'s Markdown, the reference or the README', () => {
    const problems = oldProblems(corpus())
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with an old phrase put back', () => {
    for (const [file, phrase] of [
      [F.WORKFLOW, 'no re-verification agents, no watch loops'],
      [F.FAST, 'waits for <n> CPUs and <m> GB'],
      [F.REFERENCE, 'the name of the repo\'s main checkout folder'],
    ]) expect(oldProblems(corpus({ [file]: `${read(file)}\n${phrase}\n` })), phrase).not.toEqual([])
  })
})
