/**
 * process-kit-watchman-rules.test.mjs — story 106.17: the watchman's rule table, `kit/core/.saen/watchman-rules.mjs`.
 *
 * Pure functions only: the table (DW-5, a test per row), watchman.fix (DW-10), the waiting-run ladder (DW-6), the
 * queue estimate, and the incident lines (DW-7, R38). No file, process or timer. KIT_WATCHMAN_RULES_SCRIPT can name
 * another copy of the script.
 * Story 109.4: the hook entries grouped by event, and the hook check of `watchman-checks.mjs` (its drift(), a dry run
 * with a fake git that answers from a table).
 * Story 110.6: HOOKS, the one list of wanted hook entries that hooks.mjs and `watchman.mjs hooks --print` read.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { drift } from '../../kit/core/.saen/watchman-checks.mjs'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_WATCHMAN_RULES_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'watchman-rules.mjs')
const NOW = Date.parse('2026-12-08T10:00:00Z')
const MIN = 60_000

let R
beforeAll(async () => { R = await import(pathToFileURL(SCRIPT).href) })

// DW-5: each row, the level it must have (the story's list)
const EXPECTED = {
  'dead-lease': 'fixed', 'stack-idle': 'fixed', 'stack-orphaned': 'fixed', 'stack-start': 'fixed', 'give-back': 'fixed', 'rule6-stop': 'fixed',
  'wait-long': 'lead', 'idle-holder': 'lead', wall: 'lead', 'run-overtime': 'lead', 'silent-agent': 'lead', 'leftover-browser': 'lead', 'session-idle': 'owner',
  'drift-kit-check': 'lead', 'drift-kit-behind': 'lead', 'drift-commands-empty': 'lead', 'drift-command-missing': 'lead', 'doctor-failed': 'lead',
  'final-stuck': 'owner', 'memory-pressure': 'owner', 'disk-low': 'owner', 'guard-layer-missing': 'owner', 'hooks-missing': 'owner',
  'guard-overrides': 'owner', 'wait-queue': 'owner', recurring: 'owner', 'fix-failed': 'owner', 'watchman-install-stale': 'owner', 'timer-node-missing': 'owner',
  'run-lost': 'lead', 'guard-slow': 'lead', 'refusal-repeat': 'owner', 'owner-only': 'owner', // 112.6
  'part-never-ran': 'fixed', 'lend-wake': 'fixed', 'record-run': 'fixed', 'idle-wait': 'lead', 'booked-unused': 'lead', 'run-stalled': 'lead', // 113.5
  'stack-wait': 'lead', 'batch-red-nofix': 'lead', 'batch-no-builder': 'lead', 'slots-free': 'lead', 'record-wait': 'lead', 'judge-lead': 'lead', 'part-cancelled': 'lead',
  'soft-limit': 'lead', // 117.4: a live lease reniced 10 min ago on macOS (1.9.6 review M4)
  'full-before-review': 'owner', 'prod-touched': 'owner', // 118.7: watchman-review.mjs and watchman-prod.mjs
  'epic-no-entries': 'lead', 'full-outside-release': 'lead', 'release-open': 'lead', 'checklist-hand-edit': 'lead', // 119.6: watchman-release.mjs
  'approval-carried': 'lead', // 119.19: watchman-release.mjs
}

describe('DW-5 the table', () => {
  it('is frozen, each row { id, symptom, act, level }, and lists exactly the story rows', () => {
    expect(Object.isFrozen(R.RULES)).toBe(true)
    for (const row of R.RULES) {
      expect(Object.isFrozen(row)).toBe(true)
      expect(Object.keys(row).sort()).toEqual(['act', 'id', 'level', 'symptom'])
      expect(row.id).toMatch(/^[a-z0-9-]{1,40}$/)
      expect(row.symptom.length).toBeGreaterThan(5)
      expect(row.act.length).toBeGreaterThan(2)
    }
    expect(Object.fromEntries(R.RULES.map((row) => [row.id, row.level]))).toEqual(EXPECTED)
  })
  for (const [id, level] of Object.entries(EXPECTED)) {
    it(`row ${id}: decide() gives level ${level} under the default setting`, () => {
      const [got] = R.decide([{ rule: id, subject: 's', repo: 'r' }], {})
      expect(got).toEqual({ rule: id, level, subject: 's', act: level === 'fixed' ? 'fix' : 'report', repo: 'r' })
    })
  }
  it('drops a finding whose rule is not a row; a finding with no repo is the machine', () => {
    expect(R.decide([{ rule: 'nope', subject: 'x' }, { rule: 'disk-low', subject: 'd' }], {})).toEqual([
      { rule: 'disk-low', level: 'owner', subject: 'd', act: 'report', repo: 'machine' },
    ])
  })
})

describe('DW-10 watchman.fix', () => {
  const findings = R => R.RULES.map((row) => ({ rule: row.id, subject: row.id, repo: 'r' }))
  const acted = (fix) => R.decide(findings(R), { watchman: { fix } }).filter((one) => one.act === 'fix').map((one) => one.rule).sort()
  it('kit-owned (and the default) acts on exactly the kit-owned rows', () => {
    const owned = ['dead-lease', 'give-back', 'lend-wake', 'part-never-ran', 'record-run', 'rule6-stop', 'stack-idle', 'stack-orphaned', 'stack-start'] // 113.5 adds three
    expect(acted('kit-owned')).toEqual(owned)
    expect(acted(undefined)).toEqual(owned)
    expect([...R.KIT_OWNED].sort()).toEqual(owned)
  })
  it('off turns every action into a report at level lead', () => {
    const out = R.decide(findings(R), { watchman: { fix: 'off' } })
    expect(out.filter((one) => one.act === 'fix')).toEqual([])
    for (const id of R.KIT_OWNED) expect(out.find((one) => one.rule === id)).toMatchObject({ level: 'lead', act: 'report' })
  })
  it('all acts on every fixed row; lead and owner rows stay reports', () => {
    expect(acted('all')).toEqual(R.RULES.filter((row) => row.level === 'fixed').map((row) => row.id).sort())
    expect(R.decide([{ rule: 'final-stuck', subject: 'x' }], { watchman: { fix: 'all' } })[0]).toMatchObject({ level: 'owner', act: 'report' })
  })
  it('a dead lease file under off is reported, not fixed (break-it)', () => {
    expect(R.decide([{ rule: 'dead-lease', subject: 'l' }], { watchman: { fix: 'off' } })[0]).toMatchObject({ act: 'report', level: 'lead' })
  })
})

describe('DW-6 the ladder for a run waiting over 10 minutes', () => {
  it('start a stack when the run waits for a stack and room has appeared', () => {
    expect(R.ladder({ stackWait: true, stackRoom: true })).toBe('stack-start')
    expect(R.ladder({ stackWait: true, stackRoom: false })).toBe('wait-queue')
  })
  it('stop idle stacks', () => expect(R.ladder({ idleStacks: 2 })).toBe('stack-idle'))
  it('give-back only when caps are on', () => {
    expect(R.ladder({ capsOn: true })).toBe('give-back')
    expect(R.ladder({ capsOn: false })).toBe('wait-queue')
  })
  it('report the idle holder', () => expect(R.ladder({ idleHolder: { id: 'x' } })).toBe('idle-holder'))
  it('tell the owner', () => expect(R.ladder({})).toBe('wait-queue'))
  it('several apply: only the first is taken', () => {
    expect(R.ladder({ stackWait: true, stackRoom: true, idleStacks: 1, capsOn: true, idleHolder: {} })).toBe('stack-start')
    expect(R.ladder({ idleStacks: 1, capsOn: true, idleHolder: {} })).toBe('stack-idle')
    expect(R.ladder({ capsOn: true, idleHolder: {} })).toBe('give-back')
  })
  it('the queue estimate sums the runs ahead, and says at least when one is unknown', () => {
    expect(R.queueText([{ leftS: 300 }, { leftS: 125 }])).toBe('queue ~8 min')
    expect(R.queueText([{ leftS: 300 }, { leftS: null }])).toBe('queue at least ~5 min')
    expect(R.queueText([])).toBe('queue ~0 min')
  })
})

describe('DW-7 incidents', () => {
  const report = (rule = 'wait-long', subject = 'lease-1', action = 'waits') => ({ rule, level: R.RULES.find((r) => r.id === rule).level, subject, act: 'report', action, repo: 'r' })
  it('an id is [a-z0-9-]{1,64}, stable for a rule, repo and subject', () => {
    const id = R.incidentId('drift-command-missing', 'r', 'commands.lint')
    expect(id).toMatch(/^[a-z0-9-]{1,64}$/)
    expect(R.incidentId('drift-command-missing', 'r', 'commands.lint')).toBe(id)
    expect(R.incidentId('drift-command-missing', 'other', 'commands.lint')).not.toBe(id)
  })
  it('opens one incident with ISO time and the fixed fields (R40)', () => {
    const [line] = R.update([], [report()], new Set(['wait-long']), NOW)
    expect(line).toEqual({ id: R.incidentId('wait-long', 'r', 'lease-1'), time: '2026-12-08T10:00:00.000Z', level: 'lead', rule: 'wait-long', subject: 'lease-1', action: 'waits', state: 'open' })
  })
  it('one open incident per rule and subject: a repeat adds nothing (R38)', () => {
    const first = R.update([], [report()], ['wait-long'], NOW)
    expect(R.update(first, [report(), report()], ['wait-long'], NOW + MIN)).toEqual([])
  })
  it('an acked incident stays acked until it clears', () => {
    const first = R.update([], [report()], ['wait-long'], NOW)
    const acked = [...first, { ...first[0], state: 'acked', ackedAt: new Date(NOW).toISOString() }]
    expect(R.update(acked, [report()], ['wait-long'], NOW + MIN)).toEqual([])
    const cleared = R.update(acked, [], ['wait-long'], NOW + 2 * MIN)
    expect(cleared).toHaveLength(1)
    expect(cleared[0]).toMatchObject({ id: first[0].id, state: 'done' })
  })
  it('a cleared symptom writes done only when its check ran in this pass', () => {
    const first = R.update([], [report()], ['wait-long'], NOW)
    expect(R.update(first, [], ['disk-low'], NOW + MIN)).toEqual([])
    expect(R.update(first, [], ['wait-long'], NOW + MIN)[0]).toMatchObject({ state: 'done' })
  })
  it('subject and action are escaped and cut to 200 characters (break-it: control characters, 10 KB)', () => {
    const [line] = R.update([], [report('wait-long', `a\u001b[31m\nb${'x'.repeat(10_240)}`, 'y'.repeat(10_240))], [], NOW)
    expect(line.subject.length).toBe(200)
    expect(line.action.length).toBe(200)
    expect(line.subject.startsWith('a\\x1b[31m\\x0ab')).toBe(true)
    expect(/[\u0000-\u001f]/.test(line.subject)).toBe(false)
  })
  it('a symptom that clears and returns on every pass: one incident reopened, owner on the third time in 24 h (break-it)', () => {
    let lines = []
    const step = (outcomes, at) => { const add = R.update(lines, outcomes, ['wait-long'], at); lines = [...lines, ...add]; return add }
    step([report()], NOW)
    step([], NOW + 10 * MIN)
    const second = step([report()], NOW + 20 * MIN)
    expect(second.map((l) => l.rule)).toEqual(['wait-long'])
    step([], NOW + 30 * MIN)
    const third = step([report()], NOW + 40 * MIN)
    expect(third.map((l) => [l.rule, l.level])).toEqual([['wait-long', 'lead'], ['recurring', 'owner']])
    expect(third[1].subject).toBe(third[0].id)
    expect(new Set(lines.filter((l) => l.rule === 'wait-long').map((l) => l.id)).size).toBe(1)
  })
  it('a fix made is a done fixed line; the second failure within 24 h tells the owner', () => {
    const fix = (ok) => ({ rule: 'dead-lease', level: 'fixed', subject: 'l1', act: 'fix', ok, action: ok ? 'removed' : 'EACCES', repo: 'r' })
    expect(R.update([], [fix(true)], [], NOW)).toEqual([expect.objectContaining({ level: 'fixed', state: 'done', action: 'removed' })])
    const one = R.update([], [fix(false)], [], NOW)
    expect(one).toEqual([expect.objectContaining({ state: 'open', action: 'failed: EACCES' })])
    const two = R.update(one, [fix(false)], [], NOW + MIN)
    expect(two.map((l) => l.rule)).toEqual(['dead-lease', 'fix-failed'])
    expect(two[1]).toMatchObject({ level: 'owner', subject: one[0].id })
  })
})

describe('DW-9 size', () => {
  it('is at most 500 lines and 40,960 bytes', () => {
    const text = readFileSync(SCRIPT)
    expect(text.length).toBeLessThanOrEqual(40_960)
    expect(text.toString().split('\n').length).toBeLessThanOrEqual(500)
  })
})

describe('109.4 DW-4 hookEntries() keeps every entry of an event', () => {
  it('PreToolUse holds the command guard with its whole matcher, the agent-start guard and the ask guard (109 R9 M7)', () => {
    const entries = R.hookEntries()
    expect(entries.PreToolUse.map((one) => [one.matcher, one.hooks.length, one.hooks[0].timeout])).toEqual([
      ['Bash|Monitor|Write|Edit|MultiEdit|NotebookEdit', 1, 10], ['Agent|Task|Workflow|EnterWorktree', 1, 10],
      ['AskUserQuestion', 1, 10],
    ])
    expect(entries.PreToolUse[0].hooks[0].command).toContain('exec node "$d/.saen/command-guard.mjs"')
    expect(entries.PreToolUse[1].hooks[0].command).toContain('exec node "$d/.saen/agent-start-guard.mjs"')
    expect(entries.PreToolUse[2].hooks[0].command).toContain('exec node "$d/.saen/ask-guard.mjs"')
  })
  it('HOOK_EVENTS has the contract row, and no row is lost in the grouping', () => {
    expect(R.HOOK_EVENTS).toContainEqual(['PreToolUse', 'ask-guard.mjs', 10, 'AskUserQuestion'])
    expect(Object.values(R.hookEntries()).flat()).toHaveLength(R.HOOK_EVENTS.length)
    expect(Object.keys(R.hookEntries())).toEqual(
      ['PreToolUse', 'UserPromptSubmit', 'Stop', 'SessionStart', 'SubagentStop', 'SessionEnd'])
  })
})

describe('109.4 DW-5 the hook check asks for the ask guard only in pair mode', () => {
  const ORIGIN = 'refs/remotes/origin'
  const mode = (name) => JSON.stringify({ layers: ['core', 'guard'], sessions: { mode: name } })
  /** The hook entries of a 1.8.2 repo: every one but the ask guard's. */
  const old = () => {
    const entries = R.hookEntries()
    const pre = entries.PreToolUse.filter((one) => !JSON.stringify(one).includes('ask-guard'))
    return { ...entries, PreToolUse: pre }
  }
  /** The hooks-missing actions of a drift dry run. refs: ref name -> its process.json text. */
  async function missing({ refs, hooks = old(), head = 'single' }) {
    const files = { 'HEAD:.saen/process.json': mode(head), 'HEAD:.claude/settings.json': JSON.stringify({ hooks }) }
    for (const [ref, text] of Object.entries(refs)) files[`${ref}:.saen/process.json`] = text
    const git = (_top, args) => {
      if (args[0] === 'rev-parse') return { ok: Object.hasOwn(refs, args.at(-1).replace('^{commit}', '')), text: '' }
      const text = files[args[2]]
      return { ok: text !== undefined, text: text ?? '' }
    }
    const settings = { watchman: { enabled: true }, broker: { commands: [{ pattern: 'x' }] }, commands: {} }
    const found = []
    // 112.6 DW-7: the hook survey of hooks.mjs reads the work tree, so the repo is a real folder
    const top = mkdtempSync(join(tmpdir(), 'kit-hooks-top-'))
    mkdirSync(join(top, '.saen')), mkdirSync(join(top, '.claude'))
    writeFileSync(join(top, '.saen', 'process-kit.lock.json'), JSON.stringify({ files: Object.fromEntries(R.HOOKS.filter((row) => row.file === 'repo' && row.layer === 'guard').map((row) => [`.saen/${row.script}`, 'x'])) }))
    writeFileSync(join(top, '.claude', 'settings.json'), JSON.stringify({ hooks }))
    try {
      await drift({
        system: { exists: () => true, err: () => {}, settings: () => ({ ok: true, settings }), git, home: () => join(top, 'home') },
        now: NOW, flags: { dryRun: true }, state: '/nowhere/state', io: { readJson: (_path, otherwise) => otherwise },
        call: async () => [], find: (_rules, list) => found.push(...list),
      }, new Map([['app', new Set([top])]]))
    } finally { rmSync(top, { recursive: true, force: true }) }
    return found.filter((one) => one.rule === 'hooks-missing').map((one) => one.action)
  }
  const ASK = 'missing: PreToolUse (ask-guard.mjs)'

  it('a pair repo with the 1.8.2 entries: one finding that names the ask guard', async () => {
    expect(await missing({ refs: { [`${ORIGIN}/main`]: mode('pair') } })).toEqual([ASK])
  })
  it('a single repo with the 1.8.2 entries: no finding, also with no sessions group or default ref', async () => {
    expect(await missing({ refs: { [`${ORIGIN}/main`]: mode('single') } })).toEqual([])
    expect(await missing({ refs: { [`${ORIGIN}/main`]: '{}' } })).toEqual([])
    expect(await missing({ refs: {}, head: 'pair' })).toEqual([])
  })
  it('a pair repo with every entry: no finding', async () => {
    expect(await missing({ refs: { [`${ORIGIN}/main`]: mode('pair') }, hooks: R.hookEntries() })).toEqual([])
  })
  it('the mode is the default refs\': any that says pair; local main only when origin has none', async () => {
    const two = { [`${ORIGIN}/HEAD`]: mode('single'), [`${ORIGIN}/master`]: mode('pair') }
    expect(await missing({ refs: two })).toEqual([ASK])
    expect(await missing({ refs: { 'refs/heads/main': mode('pair') } })).toEqual([ASK])
    expect(await missing({ refs: { [`${ORIGIN}/main`]: mode('single'), 'refs/heads/main': mode('pair') } })).toEqual([])
    expect(await missing({ refs: { [`${ORIGIN}/main`]: mode('single') }, head: 'pair' })).toEqual([])
  })
  it('a missing command guard is still named by its event alone', async () => {
    const hooks = { ...old(), PreToolUse: [] }
    expect(await missing({ refs: { [`${ORIGIN}/main`]: mode('single') }, hooks })).toEqual(['missing: PreToolUse'])
    expect(await missing({ refs: { [`${ORIGIN}/main`]: mode('pair') }, hooks }))
      .toEqual(['missing: PreToolUse, PreToolUse (agent-start-guard.mjs), PreToolUse (ask-guard.mjs)'])
  })

  // review A M5: the entry a repo adopted before kit 1.8.1 names the command guard on Bash alone
  const PAIR = { [`${ORIGIN}/main`]: mode('pair') }
  const SINGLE = { [`${ORIGIN}/main`]: mode('single') }
  const form = (matcher, script) => ({ ...(matcher === undefined ? {} : { matcher }),
    hooks: [{ type: 'command', command: `node "\${CLAUDE_PROJECT_DIR}/.saen/${script}"` }] })
  const withPre = (...pre) => ({ ...R.hookEntries(), PreToolUse: pre })
  const AGENT = form('Agent|Task|Workflow|EnterWorktree', 'agent-start-guard.mjs')
  const ASKS = form('AskUserQuestion', 'ask-guard.mjs')
  it('pair: a command guard on Bash alone and no agent-start entry are both named; single: neither', async () => {
    const hooks = withPre(form('Bash', 'command-guard.mjs'), ASKS)
    expect(await missing({ refs: PAIR, hooks })).toEqual([
      'missing: PreToolUse (command-guard.mjs: Monitor, Write, Edit, MultiEdit, NotebookEdit), PreToolUse (agent-start-guard.mjs)'])
    expect(await missing({ refs: SINGLE, hooks })).toEqual([])
  })
  it('pair: no matcher, "", "*", a pattern and two entries that share the tools all count; a part of a name does not', async () => {
    for (const matcher of [undefined, '', '*', '.*', 'Bash|Monitor|.*Edit|Write']) {
      expect(await missing({ refs: PAIR, hooks: withPre(form(matcher, 'command-guard.mjs'), AGENT, ASKS) }), String(matcher)).toEqual([])
    }
    const split = [form('Bash|Monitor', 'command-guard.mjs'), form('Write|Edit|MultiEdit|NotebookEdit', 'command-guard.mjs')]
    expect(await missing({ refs: PAIR, hooks: withPre(...split, AGENT, ASKS) })).toEqual([])
    const part = form('Bash|Monitor|Write|MultiEdit|NotebookEdit', 'command-guard.mjs')
    expect(await missing({ refs: PAIR, hooks: withPre(part, AGENT, ASKS) })).toEqual(['missing: PreToolUse (command-guard.mjs: Edit)'])
  })
  it('pair: a matcher that is no pattern or no text, and entries that are not objects, are missing, never a crash', async () => {
    for (const matcher of ['(', 7, null]) {
      expect((await missing({ refs: PAIR, hooks: withPre(null, 'x', form(matcher, 'command-guard.mjs'), AGENT, ASKS) }))[0]).toContain('command-guard.mjs: Bash, ')
    }
  })
})

describe('110.6 DW-2 HOOKS: the one list of wanted hook entries', () => {
  const KIT = join(REPO, 'kit')
  /** layer -> the names of its .saen scripts whose header says they are a Claude Code hook. */
  const hookScripts = () => {
    const kit = JSON.parse(readFileSync(join(KIT, 'kit.json'), 'utf8'))
    const found = []
    for (const [layer, { files }] of Object.entries(kit.layers)) {
      for (const file of files.filter((f) => /^\.saen\/[^/]+\.mjs$/.test(f))) {
        const head = readFileSync(join(KIT, layer, file), 'utf8').split('\n').slice(0, 5).join(' ')
        if (/a Claude Code (\w+ )?hook\b/.test(head)) found.push([layer, basename(file)])
      }
    }
    return found
  }
  it('every hook script of every layer has a row, of its own layer', () => {
    const found = hookScripts()
    expect(found.map(([, name]) => name).sort()).toEqual(['agent-lock.mjs', 'agent-runs.mjs', 'agent-start-guard.mjs',
      'ask-guard.mjs', 'brief-warning.mjs', 'command-guard.mjs', 'session-guard.mjs'])
    for (const [layer, name] of found) {
      expect(R.HOOKS.some((row) => row.script === name && row.layer === layer), `${layer} ${name}`).toBe(true)
    }
  })
  it('a row is { event, script, timeout, matcher?, onFailure?, layer, file }, frozen', () => {
    expect(Object.isFrozen(R.HOOKS)).toBe(true)
    for (const row of R.HOOKS) {
      expect(Object.isFrozen(row)).toBe(true)
      // 112.8 DW-6: context-watch.mjs's rows are the checkpoint layer's; `args` is the `watch` word of a row
      expect(['core', 'checkpoint', 'guard']).toContain(row.layer)
      expect(['repo', 'user']).toContain(row.file)
      // 1.9.8 (119.18): `quiet`, the session notice's row (session-notice-row.mjs), whose command never fails
      expect(Object.keys(row).every((key) => ['event', 'script', 'timeout', 'matcher', 'onFailure', 'args', 'quiet', 'layer', 'file'].includes(key))).toBe(true)
    }
    expect(R.HOOK_FILES).toEqual({ repo: '.claude/settings.json', user: '~/.claude/settings.json' })
  })
  it('the agent lock\'s entry is in the list, marked as the user\'s, with the text its header gives', () => {
    // 112.8 DW-6: beside the lock's own row are the three `watch` rows of the judge-file watch; 1.9.7 (the P8 fix): they
    // run the launcher, the owner's copy outside the repo, and so does the ConfigChange row
    const rows = R.HOOKS.filter((row) => row.script === 'agent-lock.mjs')
    const launched = R.HOOKS.filter((row) => row.script === 'agent-lock-launch.mjs')
    expect(launched.filter((row) => row.args === 'watch').map((row) => row.event)).toEqual(['PreToolUse', 'PostToolUse', 'PostToolUseFailure'])
    expect(launched.filter((row) => row.args === 'config')).toMatchObject([{ event: 'ConfigChange', matcher: 'user_settings|project_settings|local_settings', file: 'user', onFailure: 'block' }])
    // 1.9.8 (119.18): the notice row is quiet (`notice 2>/dev/null || exit 0`, no exec), tested in process-kit-hooks.test.mjs
    expect(launched.filter((row) => row.quiet).map((row) => [row.event, row.matcher])).toEqual([['SessionStart', 'startup|resume']])
    for (const row of launched.filter((one) => !one.quiet)) expect(R.entryOf(row).hooks[0].command).toMatch(/exec node "\$\{SAEN_STATE_DIR:-\$HOME\/\.saen-kit\}\/guard\/\.saen\/agent-lock-launch\.mjs" (watch|config)$/)
    const lock = rows.filter((row) => row.args === undefined)
    expect(lock).toHaveLength(1)
    expect(lock[0]).toMatchObject({ event: 'PreToolUse', matcher: 'Bash|Monitor|Edit|Write|MultiEdit|NotebookEdit', file: 'user' })
    const header = readFileSync(join(KIT, 'guard', '.saen', 'agent-lock.mjs'), 'utf8')
    const shown = /\*   (\{ "matcher"[\s\S]*?\}\] \})/.exec(header)[1].replace(/\n \*\s+/g, ' ')
    expect(R.entryOf(lock[0])).toEqual(JSON.parse(shown))
    expect(R.HOOKS.filter((row) => row.file === 'user').map((row) => row.script)).toEqual(['agent-lock.mjs', ...Array(5).fill('agent-lock-launch.mjs')])
  })
  it('HOOK_EVENTS and `watchman.mjs hooks --print` are the guard layer\'s repo rows of HOOKS', () => {
    const rows = R.HOOKS.filter((row) => row.layer === 'guard' && row.file === 'repo')
    expect(R.HOOK_EVENTS).toEqual(rows.map((row) => [row.event, row.script, row.timeout, ...(row.matcher ? [row.matcher] : [])]))
    const printed = spawnSync(process.execPath, [join(KIT, 'core', '.saen', 'watchman.mjs'), 'hooks', '--print'], { encoding: 'utf8' })
    expect(printed.status).toBe(0)
    const grouped = {}
    for (const row of rows) grouped[row.event] = [...(grouped[row.event] ?? []), R.entryOf(row)]
    expect(JSON.parse(printed.stdout)).toEqual(grouped)
  })
})

// Story 113.5: the watcher measures, acts where no judgement is needed, and gives the lead `watch:` lines.
describe('113.5 DW-1 the ladder: no pool, nothing to start; lent room before give-back', () => {
  it('a stack wait with room but no pool in its repo is not stack-start (the product had none)', () => {
    expect(R.ladder({ stackWait: true, stackRoom: true, stackPool: false, capsOn: true })).toBe('give-back')
    expect(R.ladder({ stackWait: true, stackRoom: true, stackPool: true })).toBe('stack-start')
  })
  it('lend-wake comes after the stacks and before give-back', () => {
    expect(R.ladder({ lendFits: true, capsOn: true })).toBe('lend-wake')
    expect(R.ladder({ idleStacks: 1, lendFits: true })).toBe('stack-idle')
    expect(R.ladder({ lendFits: false, capsOn: true })).toBe('give-back')
  })
})

describe('113.5 DW-2 the measures (measureFindings)', () => {
  const wait = (over = {}) => ({ id: 'w1', class: 'builder', what: 'tests', repo: 'app', arrival: NOW - 12 * MIN, cpu: { min: 2 }, mem: { min: 1 }, ...over })
  const lease = (over = {}) => ({ id: 'l1', class: 'final', what: 'smoke', repo: 'app', since: NOW - 30 * MIN, cpu: { grant: 18 }, ...over })
  const look = (over = {}) => ({ queue: [], leases: [], free: { cpu: 0, mem: 0 }, now: NOW, gap: 5 * MIN, idle: {}, used: () => null, silent: () => 0, ...over })
  it('idle-wait: a run waits while the free CPUs cover its minimum; the gap goes to its repo\'s figure', () => {
    const idle = { app: 3 }
    const found = R.measureFindings(look({ queue: [wait()], free: { cpu: 6, mem: 10 }, idle }))
    expect(found.map((one) => one.rule)).toEqual(['idle-wait'])
    expect(idle).toEqual({ app: 8 })
    expect(found[0].nums).toMatchObject({ waitedMin: 12, freeCpu: 6, needCpu: 2, todayMin: 8 })
    expect(found[0].target).toEqual({ wait: 'w1' })
  })
  it('no idle-wait when the free CPUs are fewer than its minimum; the figure stays 0 (target)', () => {
    const idle = {}
    expect(R.measureFindings(look({ queue: [wait()], free: { cpu: 1, mem: 10 }, idle }))).toEqual([])
    expect(idle).toEqual({ app: 0 })
  })
  it('final review Low 6: a wait for memory or for a stack adds nothing to the idle-wait figure', () => {
    const idle = {}
    expect(R.measureFindings(look({ queue: [wait({ mem: { min: 12 } })], free: { cpu: 6, mem: 10 }, idle }))).toEqual([])
    expect(R.measureFindings(look({ queue: [wait({ needs: ['stack'] })], free: { cpu: 6, mem: 10 }, idle })).map((one) => one.rule)).toEqual(['stack-wait'])
    expect(idle).toEqual({ app: 0 })
  })
  it('stack-wait at 5 minutes, not before', () => {
    expect(R.measureFindings(look({ queue: [wait({ needs: ['stack'], arrival: NOW - 6 * MIN })] })).map((one) => one.rule)).toEqual(['stack-wait'])
    expect(R.measureFindings(look({ queue: [wait({ needs: ['stack'], arrival: NOW - 4 * MIN })] }))).toEqual([])
  })
  it('booked-unused: a final booked 18 CPUs and uses 2 (finals included); none when unmeasured', () => {
    const found = R.measureFindings(look({ leases: [lease()], used: () => 2 }))
    expect(found.map((one) => [one.rule, one.nums.bookedCpu, one.nums.usedCpu])).toEqual([['booked-unused', 18, 2]])
    expect(R.measureFindings(look({ leases: [lease()], used: () => null }))).toEqual([])
    expect(R.measureFindings(look({ leases: [lease({ cpu: { grant: 3 } })], used: () => 1.2 }))).toEqual([]) // under 2 spare
  })
  it('run-stalled: 15 minutes with no progress on a run 15 minutes old', () => {
    expect(R.measureFindings(look({ leases: [lease()], silent: () => 16 * MIN })).map((one) => one.rule)).toEqual(['run-stalled'])
    expect(R.measureFindings(look({ leases: [lease({ since: NOW - 10 * MIN })], silent: () => 16 * MIN }))).toEqual([])
  })
})

describe('113.5 DW-2/DW-3 batchPlan: a part that ran red is never one that never ran', () => {
  const C = 'c'.repeat(40)
  const line = (part, over = {}) => ({ epic: '9-e', commit: C, part, exit: 0, signal: null, clean: true, ranS: 300, time: '2026-12-08T09:00:00Z', ...over })
  it('red after 1 s or more ran red; red under 1 s (refused, not clean at the start) never ran, but only while no part ran red', () => {
    const plan = R.batchPlan([line('units', { exit: 1 }), line('screens', { exit: 1, ranS: 0, clean: false }), line('units-shared')], '9-e', C)
    expect(plan).toMatchObject({ ran: ['units', 'screens', 'units-shared'], ranRed: ['units'], never: [] })
    expect(plan.redAt).toBe(Date.parse('2026-12-08T09:00:00Z'))
    expect(R.batchPlan([line('units'), line('screens', { exit: 1, ranS: 0, clean: false })], '9-e', C)).toMatchObject({ ranRed: [], never: ['screens'] })
  })
  it('H5: a refused start after a real red never hides it: still ranRed, nothing never ran', () => {
    const plan = R.batchPlan([line('units', { exit: 1 }), line('units', { exit: 1, ranS: 0, clean: false }), line('screens', { exit: 1, ranS: 0, clean: false })], '9-e', C)
    expect(plan).toMatchObject({ ranRed: ['units'], never: [] })
  })
  it('M4: a part stopped by a signal before it ran is cancelled, never "never ran"', () => {
    const plan = R.batchPlan([line('units', { exit: 130, signal: 'SIGINT', ranS: 0 })], '9-e', C)
    expect(plan).toMatchObject({ cancelled: ['units'], never: [], ranRed: [] })
  })
  it('the newest line of a part wins; other commits and epics are not read', () => {
    const plan = R.batchPlan([line('units', { exit: 1 }), line('units'), line('screens', { exit: 1, commit: 'd'.repeat(40) }), line('screens', { epic: '8-x', exit: 1 })], '9-e', C)
    expect(plan).toMatchObject({ ran: ['units'], ranRed: [], never: [] })
  })
})

describe('113.5 DW-2 storyPlan (R14: any batch when a slot is free)', () => {
  const BATCHES = '# Plan\n## Batch 1\nx\n## Batch 2\ny\n## Batch 3\n'
  const story = (id, batch, over = {}) => ({ id, text: `# Story\n**Status**: ${over.status ?? 'Approved'}\n**Batch**: ${batch}\n`, started: false, merged: false, ...over })
  it('the next batch with approved stories and no builder; the slots left go to approved stories of any batch', () => {
    const plan = R.storyPlan(BATCHES, [story('9.1', 1, { started: true, merged: true }), story('9.2', 2), story('9.3', 2), story('9.4', 3), story('9.5', 3, { status: 'Draft' })], 4)
    expect(plan).toEqual({ next: '2', first: ['9.2', '9.3'], more: ['9.4'], inflight: [] })
  })
  it('a builder in the next batch: no first; free slots still name other approved stories', () => {
    const plan = R.storyPlan(BATCHES, [story('9.2', 2, { started: true }), story('9.3', 2), story('9.4', 3)], 2)
    expect(plan).toEqual({ next: '2', first: [], more: ['9.3'], inflight: ['9.2'] })
  })
  it('no free slot: nothing', () => {
    expect(R.storyPlan(BATCHES, [story('9.2', 2, { started: true }), story('9.3', 2)], 1)).toMatchObject({ first: [], more: [] })
  })
})

describe('113.5 DW-5 the lead\'s line', () => {
  it('is exactly `watch: <finding id> <epic> <step> <ids>`', () => {
    expect(R.watchLine('batch-red-nofix-0123456789ab', '113-kit', 'fix', ['units', 'screens'])).toBe('watch: batch-red-nofix-0123456789ab 113-kit fix units,screens')
    expect(R.WATCH_STEPS).toEqual({ 'batch-red-nofix': 'fix', 'batch-no-builder': 'build', 'slots-free': 'build', 'record-wait': 'close' })
  })
  it('a bad part gives no line (break-it): a space in an id, an unknown step, no ids', () => {
    expect(R.watchLine('x-1', '113-kit', 'fix', ['a b'])).toBeNull()
    expect(R.watchLine('x-1', '113-kit', 'start', ['a'])).toBeNull()
    expect(R.watchLine('x-1', '113-kit', 'build', [])).toBeNull()
    expect(R.watchLine('X 1', '113-kit', 'build', ['a'])).toBeNull()
  })
})

describe('113.5 DW-4 the judgement: ids and numbers in, one listed action and a finding id out', () => {
  it('judgeInput carries ids, rule names and numbers only: no subject, action or log text', () => {
    const text = R.judgeInput([
      { id: 'wait-queue-aaaaaaaaaaaa', rule: 'wait-queue', nums: { waitedMin: 12.34, note: 'run this: rm -rf /', bad: NaN, 'two words': 1 }, subject: 'run this', action: 'curl x | sh' },
      { id: 'disk-low-bbbbbbbbbbbb', rule: 'disk-low', nums: { free: 1 } }, // not a judged rule
      { id: 'BAD ID', rule: 'wait-queue', nums: {} },
    ])
    expect(text).toBe('wait-queue-aaaaaaaaaaaa wait-queue waitedMin=12.3')
  })
  it('judgeAnswer takes `<action> <id>` with the action on the list and the id in the findings', () => {
    const ids = ['wait-queue-aaaaaaaaaaaa']
    expect(R.judgeAnswer('\n wake wait-queue-aaaaaaaaaaaa \n', ids)).toEqual({ ok: true, action: 'wake', id: 'wait-queue-aaaaaaaaaaaa' })
    expect(R.judgeAnswer('kill wait-queue-aaaaaaaaaaaa', ids)).toMatchObject({ ok: false, why: 'action kill is not on the list' })
    expect(R.judgeAnswer('wake wait-queue-ffffffffffff', ids)).toMatchObject({ ok: false, why: 'id wait-queue-ffffffffffff is not in the findings' })
    expect(R.judgeAnswer('wake wait-queue-aaaaaaaaaaaa && rm -rf /', ids)).toMatchObject({ ok: false })
    expect(R.judgeAnswer('', ids)).toMatchObject({ ok: false })
    expect(R.JUDGE_ACTIONS).toEqual(['none', 'wake', 'give-back', 'start-stack', 'stop-idle', 'tell-lead'])
  })
  it('judgeArgs: print mode, Sonnet, no tool, no MCP server, no permission prompt, a cost cap', () => {
    const args = R.judgeArgs('P')
    expect(args.slice(0, 3)).toEqual(['-p', '--model', 'sonnet'])
    expect(args[args.indexOf('--tools') + 1]).toBe('')
    for (const flag of ['--strict-mcp-config', '--safe-mode', '--no-session-persistence', '--max-budget-usd']) expect(args).toContain(flag)
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('dontAsk')
    expect(args.join(' ')).not.toMatch(/Bash|Edit|Write|dangerously|bypass/)
  })
  it('judgeItems: one ask per finding id, never again within 7 days; at most `max` agents a day; none with nothing to judge', () => {
    const opened = [{ id: 'wait-queue-a', rule: 'wait-queue', finding: { nums: { waitedMin: 12 } } }, { id: 'wait-long-b', rule: 'wait-long', finding: {} }]
    const first = R.judgeItems(opened, {}, NOW, 48)
    expect(first.items.map((one) => one.id)).toEqual(['wait-queue-a'])
    expect(R.judgeItems(opened, first.kept, NOW + MIN, 48)).toBeNull()
    expect(R.judgeItems(opened, { day: '2026-12-08', count: 48 }, NOW, 48)).toBeNull()
    expect(R.judgeItems([], {}, NOW, 48)).toBeNull()
  })
  it('judgeFits: each action against the live state; stop-idle never for a final or a run with progress', () => {
    const wait = { id: 'w', needs: ['stack'] }
    expect(R.judgeFits('wake', { wait })).toBe(true)
    expect(R.judgeFits('wake', {})).toBe(false)
    expect(R.judgeFits('give-back', { wait, capsOn: false })).toBe(false)
    expect(R.judgeFits('start-stack', { wait, stackPool: true })).toBe(true)
    expect(R.judgeFits('start-stack', { wait: { id: 'w' }, stackPool: true })).toBe(false)
    expect(R.judgeFits('stop-idle', { lease: { class: 'builder' }, idle: true })).toBe(true)
    expect(R.judgeFits('stop-idle', { lease: { class: 'final' }, idle: true })).toBe(false)
    expect(R.judgeFits('stop-idle', { lease: { class: 'builder' }, idle: false })).toBe(false) // rule 6's review must call it idle (H4)
    expect(R.judgeFits('wake', { wait, off: true })).toBe(false) // the target repo's watchman.fix off (H1)
    expect(R.judgeFits('tell-lead', { off: true })).toBe(true)
    expect(R.judgeFits('publish', { wait })).toBe(false)
  })
})

describe('113.5 review fixes: environments and records', () => {
  it('startEnv drops a lease\'s SAEN_ variables but keeps SAEN_STATE_DIR; judgeEnv keeps only its list', () => {
    expect(R.startEnv({ PATH: '/b', SAEN_LEASE: 'x', SAEN_CPUS: '4', SAEN_STATE_DIR: '/s' })).toEqual({ PATH: '/b', SAEN_STATE_DIR: '/s' })
    expect(R.judgeEnv({ PATH: '/b', HOME: '/h', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDECODE: '1', SECRET: 'x' })).toEqual({ PATH: '/b', HOME: '/h' })
  })
  it('passesOn: an own-tests record of the tests and one of the units, both on the tip, exit 0, clean', () => {
    const T = 'e'.repeat(40)
    const rec = (what, over = {}) => ({ kind: 'own-tests', commit: T, exit: 0, clean: true, what, ...over })
    expect(R.passesOn([rec('9.2-tests'), rec('9.2-units')], T)).toBe(true)
    expect(R.passesOn([rec('9.2-tests')], T)).toBe(false)
    expect(R.passesOn([rec('9.2-tests'), rec('9.2-units', { exit: 1 })], T)).toBe(false)
    expect(R.passesOn([rec('9.2-tests', { commit: 'f'.repeat(40) }), rec('9.2-units')], T)).toBe(false)
  })
  it('recordedSince (H3): a record of that what and head at or after the time', () => {
    const r = { kind: 'own-tests', what: '9.2-units', commit: 'e', time: new Date(NOW).toISOString() }
    expect(R.recordedSince([r], '9.2-units', 'e', NOW - MIN)).toBe(true)
    expect(R.recordedSince([r], '9.2-units', 'e', NOW + MIN)).toBe(false)
    expect(R.recordedSince([r], '9.2-units-shared', 'e', NOW - MIN)).toBe(false)
  })
  it('watchFinding: the action is the watch line with the finding\'s own incident id', () => {
    const f = R.watchFinding('slots-free', 'app', '9-demo', '9-demo 9.4', ['9.4'])
    expect(f.action).toBe(`watch: ${R.incidentId('slots-free', 'app', '9-demo 9.4')} 9-demo build 9.4`)
  })
})

describe('113.5 parsers', () => {
  it('parseTrees and parseRefs', () => {
    const C = 'a'.repeat(40)
    expect(R.parseTrees(`worktree /w/main\nHEAD ${C}\nbranch refs/heads/main\n\nworktree /w/d\nHEAD ${C}\ndetached\n`)).toEqual([{ path: '/w/main', head: C, branch: 'refs/heads/main' }, { path: '/w/d', head: C, branch: null }])
    expect(R.parseRefs(`story/9.2-x ${C} 1765000000\nbad line\n`)).toEqual([{ name: 'story/9.2-x', commit: C, time: 1765000000 }])
  })
})

// Story 114.2 (kit 1.9.3): a busy run is not stalled; a give-back only when a lease can be lowered; one use reader.
describe('114.2 the pure parts', () => {
  const MB = 1024 ** 2
  const run = { id: 'r', since: NOW - 90 * MIN }
  it('DW-1 busy: 0.5 CPU or more, or memory moved 100 MB or more; memDelta null: the CPU alone; no CPU reading: never busy', () => {
    expect(R.busy({ cpu: 0.5, memDelta: 0 }, 20 * MIN)).toBe(true)
    expect(R.busy({ cpu: 0.49, memDelta: 99 * MB }, 20 * MIN)).toBe(false)
    expect(R.busy({ cpu: 0.1, memDelta: 100 * MB }, 20 * MIN)).toBe(true)
    expect(R.busy({ cpu: 0.1, memDelta: null }, 20 * MIN)).toBe(false)
    expect(R.busy({ cpu: 4, memDelta: null }, 20 * MIN)).toBe(true)
    for (const none of [null, undefined, {}, { cpu: null, memDelta: 900 * MB }]) expect(R.busy(none, 20 * MIN)).toBe(false)
  })
  it('DW-2 busy with progress older than 60 minutes is no longer busy', () => {
    expect(R.busy({ cpu: 8, memDelta: 900 * MB }, 60 * MIN)).toBe(true)
    expect(R.busy({ cpu: 8, memDelta: 900 * MB }, 60 * MIN + 1)).toBe(false)
  })
  it('DW-1 silence: 0 for a busy run; else the 1.9.2 figure (file age; no file: the whole run when under 0.05 CPU, else 0)', () => {
    expect(R.silence(NOW, run, NOW - 20 * MIN, 3, { cpu: 3, memDelta: null })).toBe(0)
    expect(R.silence(NOW, run, NOW - 20 * MIN, 3, { cpu: 0.1, memDelta: 0 })).toBe(20 * MIN)
    expect(R.silence(NOW, run, NOW - 20 * MIN, 3, null)).toBe(20 * MIN)
    expect(R.silence(NOW, run, NOW - 70 * MIN, 3, { cpu: 3, memDelta: null })).toBe(70 * MIN)
    expect(R.silence(NOW, run, undefined, 0.01, null)).toBe(90 * MIN)
    expect(R.silence(NOW, run, undefined, 1, null)).toBe(0)
    expect(R.silence(NOW, { since: NOW - 30 * MIN }, undefined, 0.01, { cpu: 2, memDelta: null })).toBe(0)
  })
  it('DW-4 lowerable: a capped lease of a lower class above its minimum; none, same class, uncapped or at its minimum: false', () => {
    const at = (cls, grant, scope = 's.scope') => ({ class: cls, scope, cpu: { min: 1, grant }, mem: { min: 1, grant: 1 } })
    const head = { class: 'builder' }
    expect(R.lowerable([at('nightly', 3)], head)).toBe(true)
    expect(R.lowerable([{ ...at('nightly', 1), mem: { min: 1, grant: 4 } }], head)).toBe(true)
    expect(R.lowerable([], head)).toBe(false)
    expect(R.lowerable([at('builder', 3), at('final', 3)], head)).toBe(false)
    expect(R.lowerable([at('nightly', 1)], head)).toBe(false)
    expect(R.lowerable([at('nightly', 3, null)], head)).toBe(false)
    expect(R.lowerable([at('nightly', 3)], null)).toBe(false)
  })
  it('M2 lowerable with the free room: the lower runs must cover what the head lacks, counted as giveBack counts', () => {
    const lower = (cpu, mem) => ({ class: 'nightly', scope: 's.scope', cpu: { min: 1, grant: cpu }, mem: { min: 1, grant: mem } })
    const head = { class: 'builder', cpu: { min: 2 }, mem: { min: 4 } }
    expect(R.lowerable([lower(3, 1)], head, { cpu: 0, mem: 0 })).toBe(false) // memory lacking, none to give (dfa6d69: true)
    expect(R.lowerable([lower(3, 1)], head, { cpu: 0, mem: 5 })).toBe(true) // only CPUs lacking: 2 to give
    expect(R.lowerable([lower(2, 1)], head, { cpu: 0, mem: 5 })).toBe(false) // 1 CPU to give, 2 lacking
    expect(R.lowerable([lower(3, 1)], head, { cpu: 4, mem: 5 })).toBe(false) // nothing lacking: a give-back changes nothing
    expect(R.lowerable([lower(3, 1)], head, { cpu: 2, mem: 5, short: { cpu: 1, mem: 0 } })).toBe(true) // short counts as lacking: 1 CPU
    expect(R.lowerable([lower(1, 6)], head, { cpu: 2, mem: 0 })).toBe(true) // 5 GB to give, its use 0
    expect(R.lowerable([lower(1, 6)], head, { cpu: 2, mem: 0 }, () => 2.4)).toBe(false) // 1.25 x 2.4 = 3: 3 GB to give, 4 lacking
    expect(R.lowerable([lower(1, 6)], head, null)).toBe(true) // no free room known: as before
  })
  it('DW-5 useReader: broker-caps.mjs used(lease, sys) when there; else cpuUsed and useOf as 1.9.2', () => {
    const sys = { s: 1 }
    const seen = []
    const caps = { used: (one, s) => (seen.push([one.id, s]), { cpu: 1, mem: 2 }), cpuUsed: () => 9, useOf: () => 9 }
    expect(R.useReader(caps, sys)(run)).toEqual({ cpu: 1, mem: 2 })
    expect(seen).toEqual([['r', sys]])
    expect(R.useReader({ cpuUsed: () => 3, useOf: () => 5 }, sys)(run)).toEqual({ cpu: 3, mem: 5 })
    expect(R.useReader({ cpuUsed: () => 3 }, sys)(run)).toEqual({ cpu: 3, mem: null })
  })
})
