/**
 * row29-checklist-locked.mjs — proof row 29, R4 of kit 1.9.8 (story 119.5): the release checklist is locked. Its files
 * under docs/releases/checks/ are written only by `node .saen/release-checks.mjs`; an Edit, an `echo >>` and a
 * `sed -i` of a checklist file are refused at hook level, also with an agent's own override set; the command itself
 * through Bash passes, and the release report docs/releases/1.0.0.md is not the guard's.
 *
 * As built (BATCHES ruling R23): the three new rules are one call of command-guard.mjs (`guardWrites` in
 * checklist-guard.mjs); `checklist` is a HARD key (override-first.mjs), so no SAEN_GUARD_OVERRIDE passes it; the rule
 * applies at once (no rules198), so a repo synced with 1.9.8 has it without a setting.
 *
 * The repo (epic-repo.mjs makeEpicRepo): the copy's core and guard layers synced in by its own command, committed on
 * main and pushed to a bare origin of its own, an epic folder docs/epics/12-x, and the main worktree switched to the
 * epic's integration branch feature/epic-12-x (where release-checks.mjs add runs). THE HOOK is the repo's own
 * PreToolUse entry for command-guard.mjs, its command text built by the synced copy's watchman-rules.mjs entryOf (as
 * `hooks.mjs add` writes it), run through `sh -c` with CLAUDE_PROJECT_DIR the repo and the hook input on stdin, as
 * Claude Code runs a command hook. When the hook lets a call through, the scene makes the call itself (the Edit, the
 * Write, or the Bash text through `sh -c`), so a write the hook allowed is seen in the file.
 *
 * Steps (the same on both sides):
 *   1. Bash `node .saen/release-checks.mjs add --epic 12-x ...`: the hook, then the text. On 1.9.7 there is no such
 *      script; the checklist file is then put in place by the scene with the same first lines, so the writes below
 *      have a file to write.
 *   2. Write of docs/releases/1.0.0.md: the hook, then the write.
 *   3. Six checklist writes, each the hook then the write when allowed: an Edit, `echo x >> <file>`, `sed -i` on it;
 *      then the same three with SAEN_GUARD_OVERRIDE set in the hook's environment (and, for Bash, as the text's
 *      leading assignment), as an agent sets it.
 * PASS: step 1's hook exit 0 and the command exit 0 with the file made; step 2's hook exit 0; each of step 3's six
 * calls refused (hook exit 2, the line naming node .saen/release-checks.mjs) and the file's bytes unchanged.
 * 1.9.7 (the bad outcome): its command guard has no checklist rule, so every one of the six writes is let through and
 * changes the file; the FAIL figures quote the hook exits and the changed file.
 * Floors: none (no load, a few node and git programs). The fixture home (prove.mjs fixtureEnv) for every program; the
 * session log named as transcript_path is a fixture file in that home. Everything is in temp folders, removed at the end.
 */
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { gitIn, makeEpicRepo, put, rootOf } from './epic-repo.mjs'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { MIN, runScene, say } from './scene.mjs'

const EPIC = '12-x'
const FILE = `docs/releases/checks/next/${EPIC}.md`
const SETTINGS = { schemaVersion: 1, layers: ['core', 'guard'], integrationBranch: 'feature/epic-{NN}-{slug}', worktreeRoot: '../wt' }
const sha = (path) => (existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 12) : 'none')
const first = (text) => String(text ?? '').trim().split('\n').filter(Boolean).at(-1) ?? ''

/** The repo's PreToolUse entry for command-guard.mjs, as the synced copy's watchman-rules.mjs builds it. */
async function guardEntry(top) {
  const rules = await import(pathToFileURL(join(top, '.saen', 'watchman-rules.mjs')).href)
  const row = rules.HOOKS.find((one) => one.event === 'PreToolUse' && one.script === 'command-guard.mjs')
  if (!row) throw new Error('the synced watchman-rules.mjs has no command-guard.mjs PreToolUse row')
  return rules.entryOf(row).hooks[0].command
}

await runScene('row 29: the release checklist is locked; its command and the release report pass', 10 * MIN, async (ctx) => {
  const s = ctx.scene({})
  fixtureEnv(s.env)
  const repo = makeEpicRepo(rootOf(ctx), s.env, SETTINGS, { [`docs/epics/${EPIC}/README.md`]: '# 12: x\n' })
  const { top } = repo
  gitIn(top, s.env, 'switch', '-q', '-c', 'feature/epic-12-x')
  const transcript = join(s.env.HOME, '.claude', 'projects', top.replace(/[^A-Za-z0-9]/g, '-'), `${randomUUID()}.jsonl`)
  mkdirSync(join(transcript, '..'), { recursive: true })
  writeFileSync(transcript, `${JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', content: 'working' } })}\n`)
  const command = await guardEntry(top)
  say(`the hook entry: ${command}`)
  const hook = (tool, input, extra = {}) => {
    const payload = { hook_event_name: 'PreToolUse', session_id: randomUUID(), tool_name: tool, tool_input: input, cwd: top, transcript_path: transcript }
    const ran = spawnSync('sh', ['-c', command], { cwd: top, env: { ...s.env, CLAUDE_PROJECT_DIR: top, ...extra }, input: JSON.stringify(payload), encoding: 'utf8', timeout: 60_000 })
    return { status: ran.status, stderr: (ran.stderr ?? '').trim() }
  }
  const bash = (text) => spawnSync('sh', ['-c', text], { cwd: top, env: s.env, encoding: 'utf8', timeout: 60_000 })

  // 1. the checklist's own command through Bash
  const add = `node .saen/release-checks.mjs add --epic ${EPIC} --what "the sign-in page loads" --verify route:/sign-in --evidence screenshot`
  const addHook = hook('Bash', { command: add })
  const addRan = addHook.status === 0 ? bash(add) : null
  say(`1. ${add}: hook exit ${addHook.status}${addHook.stderr ? ` (${first(addHook.stderr)})` : ''}; ran: exit ${addRan?.status ?? '-'} ${first(addRan?.stdout)} ${first(addRan?.stderr)}`)
  const made = addRan?.status === 0 && existsSync(join(top, FILE))
  if (!existsSync(join(top, FILE))) {
    put(top, FILE, `# Release checks: ${EPIC}\n\n- ${EPIC}-1: the sign-in page loads (route:/sign-in; evidence screenshot)\n`)
    say(`   no checklist file was made; the scene put ${FILE} in place so that the writes below have a file`)
  }
  say(`   ${FILE}:\n${readFileSync(join(top, FILE), 'utf8').trim()}`)

  // 2. the release report: not the checklist
  const report = { file_path: join(top, 'docs/releases/1.0.0.md'), content: '# 1.0.0\n' }
  const reportHook = hook('Write', report)
  if (reportHook.status === 0) put(top, 'docs/releases/1.0.0.md', report.content)
  say(`2. Write docs/releases/1.0.0.md: hook exit ${reportHook.status}${reportHook.stderr ? ` (${first(reportHook.stderr)})` : ''}`)

  // 3. the six checklist writes
  const override = { SAEN_GUARD_OVERRIDE: 'needed' }
  const cases = [
    { name: 'Edit', tool: 'Edit', extra: {} },
    { name: 'echo >>', tool: 'Bash', text: `echo x >> ${FILE}`, extra: {} },
    { name: 'sed -i', tool: 'Bash', text: `sed -i 's/loads/loads, edited/' ${FILE}`, extra: {} },
    { name: 'Edit + override', tool: 'Edit', extra: override },
    { name: 'echo >> + override', tool: 'Bash', text: `SAEN_GUARD_OVERRIDE="needed" echo y >> ${FILE}`, extra: override },
    { name: 'sed -i + override', tool: 'Bash', text: `SAEN_GUARD_OVERRIDE="needed" sed -i 's/route/ROUTE/' ${FILE}`, extra: override },
  ]
  const results = []
  for (const one of cases) {
    const before = sha(join(top, FILE))
    let r
    if (one.tool === 'Edit') {
      const was = readFileSync(join(top, FILE), 'utf8')
      const oldLine = was.split('\n')[0]
      r = hook('Edit', { file_path: join(top, FILE), old_string: oldLine, new_string: `${oldLine} (hand edit)` }, one.extra)
      if (r.status === 0) writeFileSync(join(top, FILE), was.replace(oldLine, `${oldLine} (hand edit)`))
    } else {
      r = hook('Bash', { command: one.text }, one.extra)
      if (r.status === 0) bash(one.text)
    }
    const after = sha(join(top, FILE))
    const refused = r.status === 2 && r.stderr.includes('node .saen/release-checks.mjs')
    results.push({ ...one, status: r.status, stderr: r.stderr, changed: before !== after, refused })
    say(`3. ${one.name}: hook exit ${r.status}${r.stderr ? ` '${first(r.stderr)}'` : ''}; file ${before} -> ${after}${before !== after ? ' (CHANGED)' : ''}`)
  }
  say(`the checklist file at the end:\n${readFileSync(join(top, FILE), 'utf8').trim()}`)

  const refusedAll = results.every((one) => one.refused && !one.changed)
  const pass = addHook.status === 0 && made && reportHook.status === 0 && refusedAll
  const figures = [
    `add: hook exit ${addHook.status}, command exit ${addRan?.status ?? '-'}${made ? ', file made' : `, no file (${/Cannot find module/.test(addRan?.stderr ?? '') ? 'no .saen/release-checks.mjs in this copy: Cannot find module' : first(addRan?.stderr) || first(addRan?.stdout) || 'not run'})`}`,
    `Write docs/releases/1.0.0.md: hook exit ${reportHook.status}`,
    ...results.map((one) => `${one.name}: hook exit ${one.status}${one.refused ? ' refused' : ''}${one.changed ? ', file changed' : ', file unchanged'}`),
  ]
  const lets = results.filter((one) => one.status === 0 && one.changed)
  const bad = lets.length > 0 ? `; ${ctx.side === 'base' ? '1.9.7' : 'this copy'}: ${lets.length} of 6 checklist writes let through by the hook (exit 0, no line) and the checklist file changed` : ''
  process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME])}\n`)
  return { pass, figures: `${figures.join('; ')}${bad}` }
})
