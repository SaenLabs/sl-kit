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
    const owned = ['dead-lease', 'give-back', 'rule6-stop', 'stack-idle', 'stack-orphaned', 'stack-start']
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
      expect(Object.keys(row).every((key) => ['event', 'script', 'timeout', 'matcher', 'onFailure', 'args', 'layer', 'file'].includes(key))).toBe(true)
    }
    expect(R.HOOK_FILES).toEqual({ repo: '.claude/settings.json', user: '~/.claude/settings.json' })
  })
  it('the agent lock\'s entry is in the list, marked as the user\'s, with the text its header gives', () => {
    // 112.8 DW-6: beside the lock's own row are the three `watch` rows of the judge-file watch
    const rows = R.HOOKS.filter((row) => row.script === 'agent-lock.mjs')
    expect(rows.filter((row) => row.args === 'watch').map((row) => row.event)).toEqual(['PreToolUse', 'PostToolUse', 'PostToolUseFailure'])
    const lock = rows.filter((row) => row.args === undefined)
    expect(lock).toHaveLength(1)
    expect(lock[0]).toMatchObject({ event: 'PreToolUse', matcher: 'Bash|Monitor|Edit|Write|MultiEdit|NotebookEdit', file: 'user' })
    const header = readFileSync(join(KIT, 'guard', '.saen', 'agent-lock.mjs'), 'utf8')
    const shown = /\*   (\{ "matcher"[\s\S]*?\}\] \})/.exec(header)[1].replace(/\n \*\s+/g, ' ')
    expect(R.entryOf(lock[0])).toEqual(JSON.parse(shown))
    expect(R.HOOKS.filter((row) => row.file === 'user').map((row) => row.script)).toEqual(Array(4).fill('agent-lock.mjs'))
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
