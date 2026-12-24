// drive-steps.mjs: what drive.mjs decides with no process and no file: the order of the steps (next), the permissions
// and start line of each session, its handoff, and the judgement's input and answer. The contract:
// docs/workflow/drive.md.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins only; it reads and
// writes nothing and starts nothing. Importing it runs nothing; drive.mjs and the tests import it.
//
// PERMISSIONS. A session may run, with Bash, only: `git status`, `git add`, `git commit`, `git rev-parse HEAD` (the
// return block's COMMIT, 1.9.5), `git merge` (builders), and
// `date -u`, the kit's read-only story scripts, and `node .saen/broker.mjs run --record own-tests --story <its story>
// --class builder --what <its story>-tests -- <runner>` where <runner> is the first plain words of one of the repo's
// own commands (commands.verifyChanged, unitAll, verifyCommit, typecheck: runnersOf), never an interpreter or a
// package manager alone or with a word that runs anything (exec, dlx, x, run-script, publish). `node --check` is not
// allowed (`-r` loads code); a hook skip (`git commit --no-verify`) is refused by the guard layer's command guard, which
// drive.mjs start requires. No git command that reads or writes outside the work tree (log, diff, show, -C, -c,
// config) is allowed; the keeper writes each review's diff to a file. Edit and Write are allowed in the working folder
// only (`./**`), never in `.github/` unless the story's Files names a path there, and never in `.saen/` but for a story
// builder's `.saen/process.json` (115.7); the deny list wins over every allow rule. Reads outside the work tree: only the driver's step folder (and a fix plan's folder) by a Read rule.
// Claude Code matches a Bash rule by the start of each simple command, also inside `&&`, `;` and `|` (its permissions
// docs); a runner rule ends at `--`, so nothing but the named runner follows it.
// Exports: CAPS, DENY, ACTIONS, MIN, STORY, UUID, kindOf, restOf, storyOf, AGENTS, modelOf, runnersOf, allowOf,
// broadRules, sessionArgs, childEnv, promptOf, next, judgeInput, parseAction, idleMinutes, runLines, fixStoryText,
// redOf, isLight, pushProblem, resultOf, answeredBy, ruledBy, LIMITS, capOf, resumeOf, lockAllowed, planPathOf, portOf,
// ceilingsOf, scriptEnvOf, startRefusal, storyFrom, statusLines, unitText, retroLines, dirtyWhy,
// commitBooks, commitPaths, judgeBase.

export const [STORY, UUID, MIN] = [/^\d{1,4}\.\d{1,3}[a-z]?$/, /^[0-9a-f-]{36}$/, 60_000]
export const CAPS = Object.freeze({ tries: 2, rounds: 3, stallMin: 30, waitMin: 5, usd: 300, hours: 24, tickS: 20, judgeMin: 5, limitWaits: 3 })
const bash = (list) => list.split('|').map((c) => `Bash(${c}:*)`)
/** Refused in every session the driver starts (--disallowedTools: a deny rule wins over any allow rule, the account's too). */
export const DENY = Object.freeze([...bash('git push|git -C|git -c|git config|git log|git diff|git show|npm publish|pnpm publish|yarn publish|gh|kill|' +
  'pkill|killall|systemctl|launchctl|sudo|claude|curl|wget|env|eval|xargs|bash -c|sh -c|zsh -c|node -e|node .saen/drive.mjs|node .saen/fail-before.mjs|' +
  'node .saen/review-tier.mjs|git commit --no-verify|git commit -n'), ...['.claude', '~/.claude', '.saen', '.git', '~/.saen-kit', '~/.config', '.github']
  .flatMap((p) => [`Edit(${p}/**)`, `Write(${p}/**)`]), 'Read(**/.env*)', 'WebFetch', 'WebSearch', 'AskUserQuestion', 'Agent', 'Task'])
const GITHUB = ['Edit(.github/**)', 'Write(.github/**)'] // dropped from DENY only for a story whose Files names .github/ (M3)
/** A story builder (build, fix) may change the check settings `.saen/process.json` (story 115.7: the owner's rule R1;
 * every session of the driver runs after Ready), so for it SAEN gives way to SAEN_BUILDER: the kit's scripts, the kit
 * lock, dot files and every folder below `.saen/` stay denied. The agent lock still judges each write, logs the
 * allowed one and refuses the rest. */
const SAEN = ['Edit(.saen/**)', 'Write(.saen/**)']
const SAEN_BUILDER = ['.saen/*.mjs', '.saen/*.js', '.saen/*.cjs', '.saen/*.ts', '.saen/*.sh', '.saen/*.md', '.saen/*.jsonl', '.saen/process-kit.lock.json',
  '.saen/*.mts', '.saen/*.cts', '.saen/*.jsx', '.saen/*.tsx', '.saen/*.py', '.saen/*.yaml', '.saen/*.yml', '.saen/*.toml', '.saen/*.jsonc', '.saen/*.json5',
  '.saen/.*', '.saen/*/**'].flatMap((p) => [`Edit(${p})`, `Write(${p})`]) // another .saen/*.json or a name with no extension: the lock refuses it (S-L4)
const FLAGS = ['-p', '--permission-mode', 'default', '--permission-prompts', 'none', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}']
const [FILES, GIT_WRITE, KIT_READ] = [['Edit(./**)', 'Write(./**)'], bash('git status|git add|git commit|git rev-parse HEAD|date -u'),
  bash('node .saen/builder-return.mjs|node .saen/story-scope.mjs|node .saen/affected-tests.mjs')] // 1.9.5: no story-ready (the driver's READY)
/** A program that runs any code it is given (M1): alone, or with one of SUBS, it is never a runner. */
const [LAUNCHER, SUBS] = [/^(node|nodejs|deno|bunx?|npx|npm|pnpm|pnpx|yarn|python[0-9.]*|py|pipx?|uvx?|poetry|ruby|perl|php|java|go|cargo|dotnet|make)$/,
  /^(exec|dlx|x|run-script|publish|create|init)$/]
const [WRITES, READS] = [['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash'], ['Read', 'Glob', 'Grep']]
/** kind: [--tools, writes files, stage (model-check.mjs), --max-budget-usd]. */
export const AGENTS = Object.freeze({ build: [WRITES, true, 'build', 20], fix: [WRITES, true, 'fix', 10], review: [READS, false, 'other', 5],
  fixer: [WRITES, true, 'fix', 10], finalfix: [WRITES, true, 'fix', 15], security: [READS, false, 'security-review', 25],
  final: [READS, false, 'final-review', 25], retro: [WRITES, true, 'other', 5], judge: [[], false, 'other', 0.5] })
const FIXED = { fixer: 'opus', finalfix: 'opus', security: 'fable', final: 'fable', retro: 'opus', judge: 'opus' }
/** The model of a kind from the story's Model line; Fable only for the final and security review. */
export const modelOf = (kind, story) => FIXED[kind] ?? (kind === 'review' ? (story === 'opus' ? 'sonnet' : 'opus') : story)
export const ACTIONS = Object.freeze(['more-room', 'fewer', 'another-db', 'cancel <lease id>', 'reorder <story id>', 'fixer <batch>.<round>.<fix id>', 'stop-ask'])
const INT = new Set(['merge', 'check', 'mergefix', 'units', 'full', 'retro', 'gate', 'push', 'pr']) // one at a time, in the integration tree
const DROP = /^(CLAUDECODE|CLAUDE_CODE_(SESSION_ID|ENTRYPOINT|SSE_PORT)|CLAUDE_(PROJECT_DIR|ENV_FILE|AGENT_SDK_VERSION)|SAEN_(?!STATE_DIR$).*|NPM_TOKEN|NODE_AUTH_TOKEN|(GH|GITHUB|GH_ENTERPRISE)_TOKEN)$/
export const [kindOf, restOf] = [(id) => id.split(':')[0], (id) => id.slice(id.indexOf(':') + 1)]
export const storyOf = (id) => restOf(id).split('.').slice(0, 2).join('.')

/** The repo's own test runners: the first plain words of commands.verifyChanged, unitAll, verifyCommit and typecheck,
 * each at most 4 words of [A-Za-z0-9._/@:=+-], never a shell's `-c`, an assignment, a program DENY names, or a
 * LAUNCHER alone, with a word of SUBS, or with `run` and no script name (`pnpm -r test`, `node --test`, `python -m x`). */
export function runnersOf(commands = {}) {
  const out = []
  for (const key of ['verifyChanged', 'unitAll', 'verifyCommit', 'typecheck']) {
    const first = String(commands?.[key] ?? '').split(/&&|\|\||;|\||\n/)[0].trim().split(/\s+/)
    const words = []
    for (const w of first) { if (w.startsWith('-') || !/^[A-Za-z0-9._/@:+][A-Za-z0-9._/@:=+-]*$/.test(w) || w.includes('=') || words.length === 4) break; words.push(w) }
    const text = words.join(' ')
    const shell = /^(bash|sh|zsh)$/.test(words[0] ?? '') && !/\.sh$/.test(words[1] ?? '')
    const any = LAUNCHER.test(words[0] ?? '') && (words.length < 2 || SUBS.test(words[1]) || (words[1] === 'run' && words.length < 3))
    if (text && !shell && !any && !DENY.some((d) => d.startsWith('Bash(') && `${text} `.startsWith(`${d.slice(5, -3)} `)) && !out.includes(text)) out.push(text)
  }
  return out
}
/** The allow rules of a session: kind, the story id its records name, the repo's runners, the folders it may read. */
export function allowOf(kind, { story = null, runners = [], reads = [] } = {}) {
  const [, writes] = AGENTS[kind]
  const read = reads.filter((d) => d.startsWith('/')).map((d) => `Read(/${d}/**)`)
  if (!writes) return read
  const tests = story && kind !== 'retro' ? runners.map((r) => `Bash(node .saen/broker.mjs run --record own-tests --story ${story} --class builder --what ${story}-tests -- ${r}:*)`) : []
  return [...FILES, ...GIT_WRITE, ...(kind === 'retro' ? [] : [...bash('git merge'), ...KIT_READ, ...tests]), ...read]
}
/** The allow rules of the account or the repo that widen every session: a whole tool, or a program that runs others. */
export const broadRules = (rules) => rules.filter((r) => typeof r === 'string' && (/^(Bash|Edit|Write|WebFetch)$/.test(r) || /^Bash\((\*|:\*|\*:\*)\)$/.test(r) ||
  /^Bash\((bash|sh|zsh|env|node|npx|npm|pnpm|yarn|bunx?|git|python3?|eval|xargs|sudo|gh)(:\*|\s\*|\*)\)$/.test(r)))
/** The arguments of `claude` for an agent step; the prompt goes on stdin, so no list option can take it. github: the
 * story's Files names a path in .github/, so its Edit and Write are not denied. A story builder (build, fix) gets
 * SAEN_BUILDER in place of SAEN. */
export function sessionArgs(kind, model, session, allow = [], { usd = AGENTS[kind][3], github = false } = {}) {
  const builder = kind === 'build' || kind === 'fix'
  const deny = [...DENY.filter((rule) => !(github && GITHUB.includes(rule)) && !(builder && SAEN.includes(rule))), ...(builder ? SAEN_BUILDER : [])]
  return [...FLAGS, '--model', model, '--session-id', session, '--max-budget-usd', String(usd), '--tools', AGENTS[kind][0].join(','),
    ...(allow.length ? ['--allowedTools', ...allow] : []), '--disallowedTools', ...deny, '--output-format', kind === 'judge' ? 'json' : 'stream-json',
    ...(kind === 'judge' ? [] : ['--verbose'])]
}
/** The parent session's variables, the kit's overrides and the tokens dropped; the driver's marks set. */
export const childEnv = (env, { session, driver, epic, stateDir }) => ({ ...Object.fromEntries(Object.entries(env).filter(([name]) => !DROP.test(name))),
  SAEN_STATE_DIR: stateDir, SAEN_DRIVE_SESSION: session, SAEN_DRIVE_DRIVER: driver, SAEN_DRIVE_EPIC: epic })

/** The handoff of an agent step: fixed words, ids and paths only. s: { epic, branch, base, stories, out(id, ext) }. */
export function promptOf(s, id, step) {
  const [kind, rest, file] = [kindOf(id), restOf(id), s.stories.find((x) => x.id === storyOf(id))?.file]
  const [end, review] = ['\nBash runs only what docs/workflow/drive.md "Tools and allow rules" lists (git status, add, commit and merge, date -u, the ' +
    "kit's story scripts, the test line above), one plain command a call, no shell variables; the compile check is that test run (no node --check). " +
    'A refused command does not end the step: go on with the allowed ones. The driver makes the units record and runs story-ready at READY: ' +
    'run neither yourself.\nEnd your reply with exactly these five lines (the builder return block of docs/workflow/build.md): ' +
    'STATUS: done (when the story is built); COMMIT: <the full id git rev-parse HEAD prints>; FILES: <every path node .saen/story-scope.mjs ' +
    `--story <its file> --base ${s.branch} lists, the companion too, comma-separated>; CHECKS: <record id> own-tests <exit>, joined by "; " ` +
    '(each id a broker run printed); OPEN: none, or one line. Write no other file, no reply file: the driver checks the block.',
    `\nThe diff is in ${s.out(id, 'diff')}. Write nothing. End with one line per finding, each starting with its id (H1, H2 for a High, M1 for a ` +
    'Medium, L1 for a Low), then the last line exactly: FINDINGS: <high> <medium> <low>']
  const fixStory = `as story ${step.fixId} on this branch: the keeper commits its story file (${step.storyFile}) on the integration branch ` +
    `at the merge, so do not write it; record its own tests as story ${step.fixId}.${end}`
  const gate = '(docs/workflow/finish-and-release.md, "Final gate")'
  return `One step of an unattended epic driver (docs/workflow/drive.md); nobody answers questions, so ask none. Do this step only, in ${step.cwd}. ` +
    `Epic: docs/epics/${s.epic}/; read docs/WORKFLOW.md first. Tests run only as: node .saen/broker.mjs run --record own-tests --story <id> --class builder ` +
    `--what <id>-tests -- <one of: ${(s.runners ?? []).join(' | ') || 'none'}> <files>.\nStep: ${id}.\n${{
      build: `Build story ${file} as docs/workflow/build.md "Worker rules" says, with its records.${end}`,
      fix: `Fix story ${file}: what to fix is in ${step.why} (its review's High and Medium findings, or a refusal: merge the integration branch in when it says so); its records again.${end}`,
      review: `Review story ${file} for correctness, security and scope.${review}`,
      fixer: `Fix group ${rest.split('.')[2]} of the fix plan ${step.plan ?? '(none: every failure)'}; the run's output is ${step.why}. Change only the group's files, ${fixStory}`,
      finalfix: rest === 'full' ? `Fix the failures of the full run in ${step.why}, ${fixStory}`
        : `Fix the High and Medium findings in ${s.out('security', 'reply')} and ${s.out('final', 'reply')} and the failures in ${step.why}, ${fixStory}`,
      security: `The security review of the whole epic diff ${s.base}..HEAD ${gate}.${review}`,
      final: `The final review of the whole epic diff ${s.base}..HEAD, every changed line read once; keep only findings you cannot disprove ${gate}.${review}`,
      retro: `Write the retro (docs/epics/_retro-template.md) and _evidence/pr-body.md (docs/epics/_pr-template.md; its tier line from ${s.out('tier')}); commit them ` +
        'with _evidence/drive-log.jsonl and _evidence/agent-runs.jsonl as they are. Bash runs only git status, git add, git commit and date -u, one plain ' +
        `command a call (no &&, no braces, no shell variables): git add docs/epics/${s.epic}/RETRO.md docs/epics/${s.epic}/_evidence/pr-body.md ` +
        `docs/epics/${s.epic}/_evidence/drive-log.jsonl docs/epics/${s.epic}/_evidence/agent-runs.jsonl, then git commit -m "docs(${s.epic}): the retro". ` +
        'A refused command does not end the step: the driver commits these files when they are there. End with STATUS: done.',
    }[kind]}`
}

/** The story file of a fix the keeper commits on the integration branch right before its merge (H1): a fixer's names
 * the red batch check (merge-story.mjs --branch fix/<name>), the final fix's (story/<id>-final) has its batch only. */
export const fixStoryText = ({ fixId, batch, commit, what }) => [`# Story ${fixId}: the fix of ${what} (written by the epic driver)`, '',
  `**Batch**: ${batch}`, '**Model**: opus (a fix the driver started)', '**Screens**: none', ...(commit ? [`**Fixes batch check**: ${commit}`] : []), '',
  '## Goal', `Fix ${what}; what failed is in the handoff the fixer got (docs/workflow/drive.md).`, '', '## Done When',
  '- [ ] The same complete check is green after the merge.', '', '## Files', '- The files of the fix group or the findings.', ''].join('\n')
/** A check, units or full step that ended non-zero is red only when the check ran to its red end (L1): exit 1 and no
 * `refused` or `an error` line of the check script; anything else is a failed try. */
export const redOf = (code, text) => code === 1 && !/^(batch-check|full-check): (refused|an error)\b/m.test(String(text))
/** True when the branch fits a localGate.lightBranches pattern (local-gate.mjs: `*` is any text without /). */
export const isLight = (branch, patterns = []) => patterns.some((p) => new RegExp(`^${p.split('*').map((x) => x.replace(/[.+^${}()|[\]\\?]/g, '\\$&')).join('[^/]*')}$`).test(branch))
/** Why the keeper may not push these changed paths (base..HEAD or after the full run): null, or { end, path }.
 * judged(path): a judgeFiles pattern fits it. M3: a workflow, kit, Claude or judge file is the owner's push, unless
 * allowed(path) (lockAllowed: the lock let it be written after Ready). L3: after the full run only the epic's own
 * folder and docs/releases/ may change. */
export function pushProblem({ epicPaths, laterPaths, epic, judged = () => false, allowed = () => false }) {
  const judge = epicPaths.find((p) => (/^(\.github\/workflows\/|\.saen\/|\.claude\/)/.test(p) || judged(p)) && !allowed(p))
  if (judge) return { end: `report ready: judge files changed (${judge}); the owner pushes`, path: judge }
  const later = laterPaths.find((p) => !p.startsWith(`docs/epics/${epic}/`) && !p.startsWith('docs/releases/'))
  return later === undefined ? null : { end: null, path: later }
}

/** A headless session's output (stream-json): its result's words, cost (null: no result line) and tokens, whether it
 * hit the usage limit (and the reset it names, in ms, 0 when none), a review's High + Medium (null: the last line is
 * no FINDINGS line), and whether it said `STATUS: done`. */
export function resultOf(text) {
  const result = String(text).split('\n').reverse().map((l) => { try { return JSON.parse(l) } catch { return null } }).find((v) => v?.type === 'result') ?? null
  const [said, u] = [String(result?.result ?? ''), result?.usage ?? {}]
  const found = /^FINDINGS: (\d+) (\d+) (\d+)$/.exec((said.trim().split('\n').at(-1) ?? '').trim())
  return { said, usd: result ? Number(result.total_cost_usd) || 0 : null, done: /^STATUS: done\s*$/m.test(said),
    tokens: ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].reduce((n, k) => n + (Number(u[k]) || 0), 0),
    limit: Boolean(result?.is_error && /usage limit|limit reached/i.test(said)), reset: Number(/\|(\d{10})\b/.exec(said)?.[1]) * 1000 || 0,
    findings: found ? Number(found[1]) + Number(found[2]) : null }
}
/** Who answered the entry `id` of an ESCALATIONS.md text: { by: 'owner' } (escalate.mjs answer --owner; M2), { by: 'lead',
 * key, value } (answer --lead with --set, after Ready: the answer line `<date>, the lead: set <key>=<value>: <reason>`,
 * its value of LIMIT_VALUE's shape, and the epic's _evidence/rulings.md text `rulings` holding the line escalate-caps.mjs
 * wrote with it, `- <date> <key> = <value>: ... (by the lead)`: a hand-written answer alone is no ruling), or null. */
export function ruledBy(text, id, rulings = '') {
  const entry = /^E\d+$/.test(id ?? '') ? String(text).split(/^## /m).find((e) => e.startsWith(`${id}: answered\n`)) ?? '' : ''
  if (/^- Answer: \d{4}-\d{2}-\d{2}, the owner: "/m.test(entry)) return { by: 'owner' }
  const [, day, key, value] = /^- Answer: (\d{4}-\d{2}-\d{2}), the lead: set ([A-Za-z]+)=(\S+): /m.exec(entry) ?? []
  if (!LIMITS.includes(key) || !LIMIT_VALUE[key].test(value)) return null
  const logged = String(rulings).split('\n').some((line) => line.startsWith(`- ${day} ${key} = ${value}: `) && line.endsWith(' (by the lead)'))
  return logged ? { by: 'lead', key, value } : null
}
/** True when the entry `id` has the owner's answer. */
export const answeredBy = (text, id) => ruledBy(text, id)?.by === 'owner'
/** The limits the lead may set after Ready (escalate.mjs answer --set <key>=<value>). */
export const LIMITS = Object.freeze(['maxUsd', 'maxHours', 'workers', 'cpu', 'memory'])
/** The value of each limit (escalate-caps.mjs parseSet and ruledBy take only these). */
export const LIMIT_VALUE = Object.freeze({ maxUsd: /^\d{1,6}(\.\d{1,2})?$/, maxHours: /^\d{1,6}(\.\d{1,2})?$/, workers: /^[1-8]$/, cpu: /^[1-9]\d{0,3}$/,
  memory: /^[1-9]\d{0,5}[MG]$/ })
/** The cap a driver end names (`stopped: the budget of $<n> ...`, `stopped: the limit of <n> h ...`): { key, was }, or null. */
export function capOf(end) {
  const m = /^stopped: the (?:budget of \$(\d+(?:\.\d+)?)|limit of (\d+(?:\.\d+)?) h)/.exec(String(end ?? ''))
  return m ? { key: m[1] === undefined ? 'maxHours' : 'maxUsd', was: Number(m[1] ?? m[2]) } : null
}
/** The limits and the clock of a start: a resume after the owner's answer to a cap counts the hours anew; the lead's
 * answer (`ruled`) keeps the clock and the cost, and its key is the new total; each at most the owner's ceiling. */
export function resumeOf({ o, ceiling, old, ruled, now }) {
  const lead = ruled?.by === 'lead' ? ruled : null
  const given = (key) => (lead?.key === key && Number(lead.value) > 0 ? Number(lead.value) : null)
  const kept = (key) => (lead && Number(old?.[key]) > 0 ? Number(old[key]) : null) // L2: a lead answer leaves the other cap as it was
  const limit = (key) => Math.min(ceiling.drive[key], o[key] ?? given(key) ?? kept(key) ?? ceiling.drive[key])
  return { cap: Math.min(8, Math.floor(given('workers') ?? 8)) || 8, maxUsd: limit('maxUsd'), maxHours: limit('maxHours'),
    startedAt: old?.startedAt && (!old.capStop || lead) ? old.startedAt : now }
}
/** True when every path is writable after Ready (facts.writable: judge-writes.mjs WRITABLE, an allow-list) and the
 * lock's record (facts.records: judge-writes.mjs, in the guarded check-records folder) holds a write of it for this
 * epic in one of this repo's work trees (facts.trees). facts: judge-writes.mjs lockFacts. A gate's output ({ text, by }:
 * the text and the command that failed, drive.mjs's step.failed) gives paths only when that command was judge-check.mjs
 * (the gate's last) and its finding line ends the text: the paths it names are the N lines right before that line, N
 * the count the line gives, so no line an earlier command printed counts. */
export function lockAllowed(paths, facts, epic) {
  const { records = [], trees = [], writable = () => false } = facts ?? {}
  const list = Array.isArray(paths) ? paths : judgeListed(paths)
  return list.length > 0 && list.every((p) => writable(p) && records.some((r) => r?.epic === epic && r.path === p && trees.includes(r.repo) && ['lock', 'watch'].includes(r.via)))
}
/** The paths judge-check.mjs listed in a failed gate's output (lockAllowed above), or []. */
function judgeListed(gate) {
  if (!/(^|\/)judge-check\.mjs$/.test(String(gate?.by ?? '')) || typeof gate.text !== 'string') return []
  const lines = gate.text.replace(/\n+$/, '').split('\n')
  const n = Number(/^judge-check: (\d{1,4}) judge files? changed since /.exec(lines.at(-1))?.[1] ?? 0)
  const listed = n > 0 && n < lines.length ? lines.slice(-1 - n, -1) : []
  return listed.every((line) => /^[ADMT] ./.test(line)) ? listed.map((line) => line.slice(2)) : []
}
/** The fix plan a red batch check wrote: the last `fix plan:` line's path, only in a saen-batch- folder of `tmp` (L5). */
export const planPathOf = (text, tmp) => [...String(text).matchAll(/^batch-check: fix plan: [^\n]*: (\/[^\n]*\/saen-batch-[A-Za-z0-9]{6}\/fix-plan\.json)$/gm)]
  .map((m) => m[1]).filter((p) => p.startsWith(`${tmp}/saen-batch-`) && p.slice(tmp.length + 1).split('/').length === 2).at(-1) ?? null
/** {port} of a worktree's setup: 4100 to 4999 (the driver's range since 1.9.2) from the hash `hex`, none twice in one
 * drive (`used`, which it extends; L4). */
export function portOf(hex, used) {
  let n = parseInt(hex.slice(0, 8), 16) % 900
  while (used.includes(4100 + n)) n = (n + 1) % 900
  return used.push(4100 + n), 4100 + n
}
/** The owner's ceilings (M2): drive.maxUsd and drive.maxHours of the default refs' committed settings, the lowest of
 * each (300 and 24 when none sets them), as opt-in.mjs finds the default refs (every origin one that resolves, else
 * local main or master). git(...args) -> { code, text }; read(commit) -> opt-in.mjs readCommitSettings. A branch's own
 * copy never counts. { drive } or { error }. */
export function ceilingsOf(git, read) {
  const head = git('symbolic-ref', '-q', 'refs/remotes/origin/HEAD').text?.trim() ?? ''
  const resolved = (refs) => [...new Set(refs)].map((ref) => git('rev-parse', '--verify', '-q', `${ref}^{commit}`)).filter((r) => r.code === 0).map((r) => r.text.trim())
  const remote = resolved([...(/^refs\/remotes\/origin\/\S+$/.test(head) ? [head] : []), 'refs/remotes/origin/main', 'refs/remotes/origin/master'])
  const drive = { maxUsd: CAPS.usd, maxHours: CAPS.hours }
  for (const commit of remote.length > 0 ? remote : resolved(['refs/heads/main', 'refs/heads/master'])) {
    if (git('cat-file', '-e', `${commit}:.saen/process.json`).code !== 0) continue
    const { ok, errors, settings } = read(commit)
    if (!ok) return { error: errors.join('; ') }
    for (const key of ['maxUsd', 'maxHours']) drive[key] = Math.min(drive[key], settings.drive?.[key] ?? drive[key])
  }
  return { drive }
}
/** A script step's environment: no parent session, override or lease; the publish tokens only for push and pr (L1).
 * No variable marks a driven READY: drive.mjs passes story-ready.mjs `--driven <epic>` on its command line. */
export const scriptEnvOf = (env, stateDir, tokens) => ({ ...Object.fromEntries(Object.entries(env).filter(([n]) => !/^(CLAUDE|SAEN_GUARD|SAEN_LEASE|SAEN_DRIVE|SAEN_READY)/.test(n) &&
  (tokens || !/^(NPM_TOKEN|NODE_AUTH_TOKEN|(GH|GITHUB|GH_ENTERPRISE)_TOKEN)$/.test(n)))), SAEN_STATE_DIR: stateDir })
/** Why `start` refuses, as [line, exit code], or null. ceiling: opt-in.mjs readDefaultDrive; o: the flags; old: the state
 * of a drive before; answered: ruledBy of old.escalation; guard: .saen/command-guard.mjs is there; hooks:
 * hooks.mjs check's { code, text }; runners: runnersOf. M2: the owner's ceilings, and no resume after a cap stop
 * before the owner's answer, or the lead's with that cap's key (the line names the command and `file`, the drive's
 * state); a stop at the owner's ceiling takes no lead answer; L2: the guard layer and its hooks on; M1: a test runner
 * a session may use. */
export function startRefusal({ o, ceiling, old, answered, guard, hooks, runners, file }) {
  if (ceiling.error) return [`the default branch's settings are in error: ${ceiling.error}`, 3]
  const over = [['maxUsd', '--max-usd'], ['maxHours', '--max-hours']].find(([key]) => o[key] > ceiling.drive[key])
  if (over) return [`${over[1]} ${o[over[0]]} is over the owner's ceiling drive.${over[0]} ${ceiling.drive[over[0]]} (the default branch's settings)`, 1]
  const cap = old?.capStop ? capOf(old.end) : null
  if (cap && answered?.by === 'lead' && cap.was >= ceiling.drive[cap.key]) {
    return [`the driver stopped at the owner's ceiling drive.${cap.key} ${ceiling.drive[cap.key]} (${old.end}); nobody answers it: it is on the owner's end list (drive state: ${file})`, 1]
  }
  if (old?.capStop && !(answered?.by === 'owner' || (answered?.by === 'lead' && answered.key === cap?.key))) {
    const how = old.escalation
      ? `it resumes after the owner answers: node .saen/escalate.mjs answer --epic ${old.epic} --id ${old.escalation} --owner "<words>"`
      : 'no escalation was written, so the owner removes the state file'
    return [`the driver stopped at a cap (${old.end}); ${how} (drive state: ${file})`, 1]
  }
  if (!guard) return ['the driver needs the guard layer: only its command guard refuses a session\'s hook skip such as git commit --no-verify', 1]
  if (hooks?.code !== 0) return [`the kit's hooks are not all on (${String(hooks?.text ?? '').trim().split('\n')[0]}); the owner runs node .saen/hooks.mjs add`, 1]
  if (runners.length === 0) return ['no test runner a session may use: commands.unitAll, verifyChanged, verifyCommit and typecheck name none (docs/workflow/drive.md)', 1]
  return null
}
/** One story file of the epic: null for a fix (a Fixes line). github: its Files names .github/ (M3). */
export function storyFrom(name, text, epic) {
  const [, id, slug] = /^STORY-(\d{1,4}\.\d{1,3}[a-z]?)-([A-Za-z0-9._-]+)\.md$/.exec(name) ?? []
  if (!id || /^\*\*Fixes batch check\*\*/m.test(text)) return null
  return { id, slug, file: `docs/epics/${epic}/stories/${name}`, batch: Number(/^\*\*Batch\*\*:\s*(\d+)/m.exec(text)?.[1] ?? 1),
    model: /^\*\*Model\*\*:\s*opus/im.test(text) ? 'opus' : 'sonnet', screens: !/^\*\*Screens\*\*:\s*none\b/im.test(text), // no `none`: screens (doubt walks)
    github: (text.split(/^## Files\b/m)[1] ?? '').split(/^## /m)[0].includes('.github/') }
}

// -- the order, a pure function of the facts
/** f: { stories, merged, steps: { <id>: { state: run|ok|red|fail|want, tries, findings, plan } }, slots, noPush, first, screens }
 * -> { start, stop?, done?, walk? }. */
export function next(f) {
  const S = f.steps
  const st = (id) => S[id]?.state
  const ok = (id) => st(id) === 'ok'
  const open = (id) => st(id) === undefined || st(id) === 'want' || (st(id) === 'fail' && (S[id].tries ?? 1) < CAPS.tries)
  const stuck = Object.keys(S).find((id) => st(id) === 'fail' && (S[id].tries ?? 1) >= CAPS.tries)
  if (stuck) return { start: [], stop: `step ${stuck} failed ${CAPS.tries} times` }
  const [merged, ids] = [new Set(f.merged), Object.keys(S)]
  const [agents, ints, own] = [ids.filter((id) => (st(id) === 'want' || kindOf(id) === 'fix') && open(id) && AGENTS[kindOf(id)] && !INT.has(kindOf(id)) &&
    !(kindOf(id) === 'fix' && merged.has(storyOf(id)))), [], []]
  const want = (id) => { if (open(id) && !agents.includes(id)) (INT.has(kindOf(id)) ? ints : AGENTS[kindOf(id)] ? agents : own).push(id) }
  const batches = [...new Set(f.stories.map((s) => s.batch))].sort((a, b) => a - b)
  const round = (b) => ids.filter((id) => id.startsWith(`check:${b}.`)).length
  const all = (b) => f.stories.filter((s) => s.batch === b).every((s) => merged.has(s.id))
  const green = (b) => all(b) && ok(`check:${b}.${round(b)}`)
  for (const b of batches) { // a red check: its fixers, their merges, the same check
    if (!all(b)) break
    if (green(b)) continue
    const [r, last] = [round(b), `check:${b}.${round(b)}`]
    if (r === 0 || open(last)) { want(r === 0 ? `check:${b}.1` : last); break }
    if (st(last) !== 'red') break
    if (r > CAPS.rounds) return { start: [], stop: `batch ${b} is still red after ${CAPS.rounds} fix rounds` }
    const plan = S[last].plan ?? ['fix-1']
    for (const g of plan) want(ok(`fixer:${b}.${r}.${g}`) ? `mergefix:${b}.${r}.${g}` : `fixer:${b}.${r}.${g}`)
    if (plan.every((g) => ok(`mergefix:${b}.${r}.${g}`))) want(`check:${b}.${r + 1}`)
    break
  }
  for (const s of [...f.stories].sort((a, b) => (b.id === f.first) - (a.id === f.first))) { // any batch builds now; merges keep the batch order
    if (merged.has(s.id) || ids.some((k) => k.startsWith(`fix:${s.id}.`) && !ok(k))) continue // its fix comes first
    const step = ['build', 'review', 'ready'].map((k) => `${k}:${s.id}`).find((k) => !ok(k))
    if (ok(`merge:${s.id}`)) return { start: [], stop: `merge:${s.id} ended 0, but no merge of it is on the branch` }
    if (step || batches.filter((b) => b < s.batch).every(green)) want(step ?? `merge:${s.id}`)
  }
  if (f.stories.length > 0 && batches.every(green)) { // the final gate (1.9.7: the reviews and their fix before the one full run), then the PR
    const fix = st('units:1') === 'red' || (S.security?.findings ?? 0) + (S.final?.findings ?? 0) > 0
    if (['units:2', 'units:3', 'full:2'].some((id) => st(id) === 'red')) return { start: [], stop: 'still red after the final gate\'s one fix round' }
    const phases = [['units:1'], ['failbefore'], ['security', 'final'], ...(fix ? [['finalfix'], ['mergefix:final'], ['units:2']] : []), ['full:1'],
      ...(st('full:1') === 'red' ? [['finalfix:full'], ['mergefix:full'], ['units:3'], ['full:2']] : []), // a red full run: its fix, never a second review
      ['tier'], ['retro'], ...(f.screens ? [] : [['gate'], ...(f.noPush ? [] : [['push'], ['pr']])])]
    const left = phases.map((p) => p.filter((id) => !(ok(id) || (['units:1', 'full:1'].includes(id) && st(id) === 'red')))).find((p) => p.length > 0)
    if (!left) return { start: [], done: true, walk: Boolean(f.screens) }
    left.forEach(want)
  }
  const busy = ids.some((id) => st(id) === 'run' && INT.has(kindOf(id)))
  const first = busy ? [] : ints.slice(0, 1).filter((id) => !AGENTS[kindOf(id)] || f.slots > 0)
  return { start: [...first, ...agents.slice(0, Math.max(0, f.slots - first.filter((id) => AGENTS[kindOf(id)]).length)), ...own] }
}

// -- the judgement
/** The judgement's prompt, from validated ids and numbers only: never a log, an output or a failure text. */
export function judgeInput(f, live) {
  const only = (list, re) => list.map(String).filter((x) => re.test(x))
  const run = only(Object.entries(f.steps).filter(([, s]) => s.state === 'run').map(([id, s]) => `${id} ${Math.round(s.quietMin ?? 0)}`), /^[a-z]+(:[\w.-]+)? \d+$/)
  const red = Object.entries(f.steps).filter(([id, s]) => s.state === 'red' && /^check:\d+\.\d+$/.test(id)).map(([id, s]) => `${id.slice(6)} ${only(s.plan ?? [], /^fix-\d{1,3}$/).join(' ')}`)
  return ['Pick ONE action for a stalled epic driver. Answer with exactly one line, one of:', ...ACTIONS, `running (step, quiet minutes): ${run.join('; ') || 'none'}`,
    `waiting leases (id, minutes): ${only(live.waits ?? [], /^[0-9a-f-]{36} \d+$/).join('; ') || 'none'}`, `red checks (batch.round, fix ids): ${red.join('; ') || 'none'}`,
    `stories not merged: ${only(f.stories.map((s) => s.id).filter((s) => !f.merged.includes(s)), STORY).join(' ') || 'none'}`,
    `idle CPUs: ${Number(live.idle) || 0}; agent slots: ${Number(f.slots) || 0}; cap: ${Number(live.cap) || 0}`].join('\n')
}
export function parseAction(text, f, live) {
  const [verb, arg, extra] = String(text ?? '').trim().split('\n').at(-1).trim().split(/\s+/)
  if (extra !== undefined || !/^(more-room|fewer|another-db|cancel|reorder|fixer|stop-ask)$/.test(verb ?? '')) return null
  const fits = { cancel: () => UUID.test(arg) && (live.waits ?? []).some((w) => w.startsWith(`${arg} `)),
    reorder: () => STORY.test(arg) && f.stories.some((s) => s.id === arg) && !f.merged.includes(arg),
    fixer: () => /^\d+\.\d+\.fix-\d{1,3}$/.test(arg) && (f.steps[`check:${arg.split('.').slice(0, 2).join('.')}`]?.plan ?? []).includes(arg.split('.')[2]) && !f.steps[`fixer:${arg}`] }
  return (fits[verb] ? arg && fits[verb]() : arg === undefined) ? { verb, arg: arg ?? null } : null
}
export function idleMinutes(events) {
  const starts = events.filter((e) => e.type === 'step-start').map((e) => Date.parse(e.time))
  const idle = events.filter((e) => e.type === 'tick' && e.ready > 0 && e.idle >= 1).map((e) => Date.parse(e.time))
  return new Set(idle.filter((t) => !starts.some((s) => s >= t && s < t + CAPS.waitMin * MIN)).map((t) => Math.floor(t / MIN))).size
}
/** The keeper's systemd user unit (`quoted`: watchman-install.mjs's quoting); path: the folders its PATH starts with. */
export const unitText = ({ mark, epic, path, stateDir, tree, quoted }) => [mark, '[Unit]', `Description=saen drive: epic ${epic} (process kit)`, '', '[Service]',
  'Type=simple', 'Restart=on-failure', 'RestartSec=60', `Environment=${quoted(`PATH=${[...new Set([...path, '/usr/local/bin', '/usr/bin', '/bin'])].join(':')}`)}`,
  `Environment=${quoted(`SAEN_STATE_DIR=${stateDir}`)}`, `WorkingDirectory=${tree.replace(/%/g, '%%')}`,
  `ExecStart=/usr/bin/env node ${quoted(`${tree}/.saen/drive.mjs`, true)} keep --epic ${epic}`, '', '[Install]', 'WantedBy=default.target', ''].join('\n')
/** The lines of `drive.mjs status`: open questions first (open: escalate.mjs list --open's lines), then the end or the
 * keeper, the cost, each running step and the counts. */
export function statusLines({ epic, state, open, now, idle }) {
  const [steps, count] = [Object.entries(state.steps), (s) => Object.values(state.steps).filter((x) => x.state === s).length]
  return [...(open ? open.split('\n').map((l) => `open: ${l}`) : []), `drive: epic ${epic}: ${state.end ?? `running (keeper pid ${state.keeper?.pid ?? '?'})`}`,
    `cost: $${(state.usd ?? 0).toFixed(2)} of $${state.maxUsd}; tokens ${steps.reduce((n, [, s]) => n + (s.tokens ?? 0), 0)}`,
    ...steps.filter(([, s]) => s.state === 'run').map(([id, s]) => `run: ${id} ${Math.round((now - s.started) / MIN)} min (${s.model ?? 'script'})`),
    `steps: ${count('ok')} done, ${count('fail')} failed; idle while work was ready: ${idle} min`]
}
/** The token-log lines of the driver's sessions (WORKFLOW.md, "The agent-run log"), which model-check.mjs reads. */
export const runLines = (state) => Object.entries(state.steps).filter(([id, s]) => AGENTS[kindOf(id)] && s.ended).map(([id, s]) => ({
  date: new Date(s.ended).toISOString().slice(0, 10), story: ['build', 'review', 'fix'].includes(kindOf(id)) && /^\d{1,4}\.\d{1,4}$/.test(storyOf(id)) ? storyOf(id) : '-',
  stage: AGENTS[kindOf(id)][2], model: s.model, tokens: s.tokens ?? null, minutes: s.minutes ?? null, kind: 'agent', note: `drive ${id}` }))
/** What the retro adds to the epic's token log (1.9.5): the token hook's line of each session a driver of this epic
 * started (agent-runs.mjs writes them to <state>/drive/session-lines.jsonl, never a worktree), then runLines.
 * read(name): the JSON lines of a file of the state folder; the registry is sessions.mjs DRIVEN. log: the epic's drive
 * log, whose `start` lines name its drivers. */
export function retroLines(state, read, log = []) {
  const drivers = log.filter((e) => e?.type === 'start').map((e) => e.driver)
  const mine = new Set(read('drive/sessions.jsonl').filter((r) => drivers.includes(r?.driver) && UUID.test(r?.session ?? '')).map((r) => r.session))
  return [...read('drive/session-lines.jsonl').filter((l) => mine.has(l?.agentId)), ...runLines(state)]
}
/** The epic's own bookkeeping the escalation script (a stop) and the lead's answer write in the integration worktree,
 * committed there by the driver at the stop and before a keeper uses the tree again, so merge-story finds it clean
 * (1.9.5). Only these two paths, with a pathspec commit, never anything else staged. git(...args): that tree's git,
 * -> { code, text }. -> null (nothing to commit), the paths committed, or why not. */
export const commitBooks = (git, epic) =>
  commitPaths(git, [`docs/epics/${epic}/ESCALATIONS.md`, `docs/epics/${epic}/_evidence/rulings.md`], `docs(${epic}): escalations and rulings of the epic driver`)
/** Commits those of `paths` that git status shows changed or new, in one pathspec commit (never anything else staged).
 * -> null (none changed), the paths committed, or why not (a string). */
export function commitPaths(git, paths, message) {
  const changed = paths.filter((p) => String(git('status', '--porcelain', '--untracked-files=all', '--', p).text ?? '').split('\n').some((l) => l.slice(3) === p)) // not a warning
  if (changed.length === 0) return null
  for (const args of [['add', '--', ...changed], ['commit', '-q', '-m', message, '--', ...changed]]) {
    if (git(...args).code !== 0) return `git ${args[0]} of ${changed.join(', ')} failed`
  }
  return changed
}
/** The base the gate gives judge-check (1.9.5): the merge-base of the epic's recorded base (the integration tip at the
 * first start, after the plan's commits, so not on the default branch) and the default ref as judge-check resolves it
 * (refs/remotes/origin/HEAD, else refs/remotes/origin/main); the recorded base when git cannot say (judge-check then
 * refuses with its own line). git(...args) -> { code, text }. */
export function judgeBase(git, base) {
  const named = String(git('symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD').text ?? '').trim()
  const ref = /^refs\/remotes\/origin\/[A-Za-z0-9._/-]+$/.test(named) && !named.includes('..') ? named : 'refs/remotes/origin/main'
  const found = git('merge-base', base, ref)
  const id = String(found.text ?? '').trim()
  return found.code === 0 && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(id) ? id : base
}
/** Why a story's worktree is not reused (L1): its branch and at most 10 lines of `git status --porcelain`. */
export const dirtyWhy = (path, branch, on, dirty) => [`${path} is not a clean worktree of ${branch}: on ${on || '(none)'}, git status exit ${dirty.code}`,
  ...String(dirty.text ?? '').split('\n').filter(Boolean).slice(0, 10)].join('\n  ')
