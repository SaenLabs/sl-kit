// drive-steps.mjs: what drive.mjs decides with no process and no file: the order of the steps (next), the permissions
// and start line of each session, its handoff, and the judgement's input and answer. The contract:
// docs/workflow/drive.md.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins only; it reads and
// writes nothing and starts nothing. Importing it runs nothing; drive.mjs and the tests import it.
//
// PERMISSIONS. A session may run, with Bash, only: `git status`, `git add`, `git commit`, `git merge` (builders), and
// `date -u`, `node --check`, the kit's read-only story scripts, and `node .saen/broker.mjs run --record own-tests
// --story <its story> --class builder --what <its story>-tests -- <runner>` where <runner> is the first plain words of
// one of the repo's own commands (commands.verifyChanged, unitAll, verifyCommit, typecheck: runnersOf). No git command
// that reads or writes outside the work tree (log, diff, show, -C, -c, config) is allowed; the keeper writes each
// review's diff to a file. Edit and Write are allowed in the working folder only (`./**`); the deny list wins over every
// allow rule. Reads outside the work tree: only the driver's step folder (and a fix plan's folder) by a Read rule.
// Claude Code matches a Bash rule by the start of each simple command, also inside `&&`, `;` and `|` (its permissions
// docs); a runner rule ends at `--`, so nothing but the named runner follows it.
// Exports: CAPS, DENY, ACTIONS, MIN, STORY, UUID, kindOf, restOf, storyOf, AGENTS, modelOf, runnersOf, allowOf,
// broadRules, sessionArgs, childEnv, promptOf, next, judgeInput, parseAction, idleMinutes, runLines.

export const [STORY, UUID, MIN] = [/^\d{1,4}\.\d{1,3}[a-z]?$/, /^[0-9a-f-]{36}$/, 60_000]
export const CAPS = Object.freeze({ tries: 2, rounds: 3, stallMin: 30, waitMin: 5, usd: 300, hours: 24, tickS: 20, judgeMin: 5, limitWaits: 3 })
const bash = (list) => list.split('|').map((c) => `Bash(${c}:*)`)
/** Refused in every session the driver starts (--disallowedTools: a deny rule wins over any allow rule, the account's too). */
export const DENY = Object.freeze([...bash('git push|git -C|git -c|git config|git log|git diff|git show|npm publish|pnpm publish|yarn publish|gh|kill|' +
  'pkill|killall|systemctl|launchctl|sudo|claude|curl|wget|env|eval|xargs|bash -c|sh -c|zsh -c|node -e|node .saen/drive.mjs|node .saen/fail-before.mjs|' +
  'node .saen/review-tier.mjs'), ...['.claude', '~/.claude', '.saen', '.git', '~/.saen-kit', '~/.config'].flatMap((p) => [`Edit(${p}/**)`, `Write(${p}/**)`]),
'Read(**/.env*)', 'WebFetch', 'WebSearch', 'AskUserQuestion', 'Agent', 'Task'])
const FLAGS = ['-p', '--permission-mode', 'default', '--permission-prompts', 'none', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}']
const [FILES, GIT_WRITE, KIT_READ] = [['Edit(./**)', 'Write(./**)'], bash('git status|git add|git commit|date -u'),
  bash('node --check|node .saen/story-ready.mjs|node .saen/builder-return.mjs|node .saen/story-scope.mjs|node .saen/affected-tests.mjs')]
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
 * each at most 4 words of [A-Za-z0-9._/@:=+-], never a shell's `-c`, an assignment or a program DENY names. */
export function runnersOf(commands = {}) {
  const out = []
  for (const key of ['verifyChanged', 'unitAll', 'verifyCommit', 'typecheck']) {
    const first = String(commands?.[key] ?? '').split(/&&|\|\||;|\||\n/)[0].trim().split(/\s+/)
    const words = []
    for (const w of first) { if (w.startsWith('-') || !/^[A-Za-z0-9._/@:+][A-Za-z0-9._/@:=+-]*$/.test(w) || w.includes('=') || words.length === 4) break; words.push(w) }
    const text = words.join(' ')
    const shell = /^(bash|sh|zsh)$/.test(words[0] ?? '') && !/\.sh$/.test(words[1] ?? '')
    if (text && !shell && !DENY.some((d) => d.startsWith('Bash(') && `${text} `.startsWith(`${d.slice(5, -3)} `)) && !out.includes(text)) out.push(text)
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
/** The arguments of `claude` for an agent step; the prompt goes on stdin, so no list option can take it. */
export function sessionArgs(kind, model, session, allow = [], usd = AGENTS[kind][3]) {
  return [...FLAGS, '--model', model, '--session-id', session, '--max-budget-usd', String(usd), '--tools', AGENTS[kind][0].join(','),
    ...(allow.length ? ['--allowedTools', ...allow] : []), '--disallowedTools', ...DENY, '--output-format', kind === 'judge' ? 'json' : 'stream-json',
    ...(kind === 'judge' ? [] : ['--verbose'])]
}
/** The parent session's variables, the kit's overrides and the tokens dropped; the driver's marks set. */
export const childEnv = (env, { session, driver, epic, stateDir }) => ({ ...Object.fromEntries(Object.entries(env).filter(([name]) => !DROP.test(name))),
  SAEN_STATE_DIR: stateDir, SAEN_DRIVE_SESSION: session, SAEN_DRIVE_DRIVER: driver, SAEN_DRIVE_EPIC: epic })

/** The handoff of an agent step: fixed words, ids and paths only. s: { epic, branch, base, stories, out(id, ext) }. */
export function promptOf(s, id, step) {
  const [kind, rest, file] = [kindOf(id), restOf(id), s.stories.find((x) => x.id === storyOf(id))?.file]
  const [end, review] = ['\nEnd with the builder return block of docs/workflow/build.md (STATUS, COMMIT, FILES, CHECKS, OPEN).',
    `\nThe diff is in ${s.out(id, 'diff')}. Write nothing. End with one line per finding, then the last line exactly: FINDINGS: <high> <medium> <low>`]
  const fixStory = `as the fix story docs/epics/${s.epic}/stories/STORY-${step.fixId}-fix.md with **Fixes batch check**: ${step.commit ?? ''}; record its own tests.${end}`
  const gate = '(docs/workflow/finish-and-release.md, "Final gate")'
  return `One step of an unattended epic driver (docs/workflow/drive.md); nobody answers questions, so ask none. Do this step only, in ${step.cwd}. ` +
    `Epic: docs/epics/${s.epic}/; read docs/WORKFLOW.md first. Tests run only as: node .saen/broker.mjs run --record own-tests --story <id> --class builder ` +
    `--what <id>-tests -- <one of: ${(s.runners ?? []).join(' | ') || 'none'}> <files>.\nStep: ${id}.\n${{
      build: `Build story ${file} as docs/workflow/build.md "Worker rules" says, with its records.${end}`,
      fix: `Fix story ${file}: what to fix is in ${step.why} (its review's High and Medium findings, or a refusal: merge the integration branch in when it says so); its records again.${end}`,
      review: `Review story ${file} for correctness, security and scope.${review}`,
      fixer: `Fix group ${rest.split('.')[2]} of the fix plan ${step.plan ?? '(none: every failure)'}; the run's output is ${step.why}. Change only the group's files, ${fixStory}`,
      finalfix: `Fix the High and Medium findings in ${s.out('security', 'reply')} and ${s.out('final', 'reply')} and the failures in ${step.why}, ${fixStory}`,
      security: `The security review of the whole epic diff ${s.base}..HEAD ${gate}.${review}`,
      final: `The final review of the whole epic diff ${s.base}..HEAD, every changed line read once; keep only findings you cannot disprove ${gate}.${review}`,
      retro: `Write the retro (docs/epics/_retro-template.md) and _evidence/pr-body.md (docs/epics/_pr-template.md; its tier line from ${s.out('tier')}); commit them ` +
        'with _evidence/drive-log.jsonl and _evidence/agent-runs.jsonl as they are. End with STATUS: done.',
    }[kind]}`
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
  if (f.stories.length > 0 && batches.every(green)) { // the final gate, then the PR
    const fix = st('units:1') === 'red' || st('full:1') === 'red' || (S.security?.findings ?? 0) + (S.final?.findings ?? 0) > 0
    if (['units:2', 'full:2'].some((id) => st(id) === 'red')) return { start: [], stop: 'still red after the final gate\'s one fix round' }
    const phases = [['units:1'], ['full:1', 'failbefore'], ['security', 'final'], ...(fix ? [['finalfix'], ['mergefix:final'], ['units:2'], ['full:2']] : []),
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
/** The token-log lines of the driver's sessions (WORKFLOW.md, "The agent-run log"), which model-check.mjs reads. */
export const runLines = (state) => Object.entries(state.steps).filter(([id, s]) => AGENTS[kindOf(id)] && s.ended).map(([id, s]) => ({
  date: new Date(s.ended).toISOString().slice(0, 10), story: ['build', 'review', 'fix'].includes(kindOf(id)) && /^\d{1,4}\.\d{1,4}$/.test(storyOf(id)) ? storyOf(id) : '-',
  stage: AGENTS[kindOf(id)][2], model: s.model, tokens: s.tokens ?? null, minutes: s.minutes ?? null, kind: 'agent', note: `drive ${id}` }))
