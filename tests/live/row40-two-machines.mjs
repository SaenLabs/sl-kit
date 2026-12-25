/**
 * row40-two-machines.mjs — proof row 40, R15 of kit 1.9.8 (story 119.19; rulings R31 and R34): an owner approval made
 * on one machine counts on another once the owner accepts it there; fail-before says when it ran no file and names the
 * zsh fault; stop-server is not stopped by a test's gone repo folder; the guard takes the lsof kill form.
 *
 *   1. The approvals repo (fixed texts and commit dates, so its plan hash is the same wherever it is rebuilt; m9 builds
 *      the same one): a kit lock at 1.9.8 on main (the epic is under the 1.9.8 rules), epic 12-demo with its records
 *      (session S1), two stories and BATCHES.md. Machine A: a fixture home whose session log holds S1's Plan and Ready
 *      answers, its own state folder, and a done design attack of the plan (review-record.mjs, R31). Machine B: another
 *      fixture home with no log and its own state folder.
 *   2. On A `approvals-carry.mjs write --epic 12-demo` writes the carried lines (the Ready line with `attack:` and the
 *      plan hash); they are committed.
 *   3. On B `approvals.mjs check` refuses; `accept` under a pseudo-terminal (`script -qec`, `yes` typed) with
 *      CLAUDECODE=1 is refused; with CLAUDECODE and CLAUDE_CODE_SESSION_ID unset it accepts; the check then passes and
 *      says `carried from another machine`. The Plan line's quote edited and committed: the check refuses.
 *   4. fail-before in an epic that changed no test file: `fail-before: ran no file: ...`. Then the Epic 24 command under
 *      `zsh -fc` with an unquoted `{file}` before `>` (R34: zsh eats the word): refused naming `'{file}'` and zsh.
 *   5. A scene server in the scene's repo; the state's repos list names a test's temp repo that is gone and one left
 *      behind whose settings cannot be read; `stop-server.mjs <port>` stops the server (one note line: 2 left out).
 *   6. The guard hook (core and guard layers in one .saen folder) is given `kill $(lsof -tiTCP:<port> -sTCP:LISTEN)`.
 * PASS: every part. 1.9.7 (FAIL): no approvals-carry.mjs, and home B's check refuses (`the owner's words were not
 * checked (session <S1>: not found)`: the log is on the other machine and nothing can carry it); fail-before
 * prints no `ran no file` line and refuses the zsh argv with no word of the cause; stop-server ends `cannot be read:
 * nothing stopped` and the server lives; the guard refuses the kill form.
 * Floors: none (no broker run). Everything is in temp folders; every program ends by itself, the server at cleanup.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, copyFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { rootOf } from './epic-repo.mjs'
import { git, MIN, runScene, say, sleep, temp } from './scene.mjs'

// ── the approvals repo: the same bytes in m9 (mac9-zsh-stop-server.mjs) ───────
const S1 = 'dddddddd-0000-4000-8000-000000000001'
const FOLDER = '12-demo'
const EPIC = `docs/epics/${FOLDER}`
const CARRIED = `${EPIC}/_evidence/approvals-carried.jsonl`
const [PLAN, READY] = ['approve the demo plan', 'ready to implement it now']
const at = (m) => `2026-12-08T10:${String(m).padStart(2, '0')}:00.000Z`
const TASKS = ['- **T1** the first (~30 min). Files: `src/a.mjs`. Meets: DW-1.', '- **T2** the second (~30 min). Files: `src/b.mjs`. Meets: DW-2.']
const story = (id) => [`# Story ${id}: a`, '', '**Model**: sonnet', '**Risk**: none', '', '## Goal', '', 'Build it.', '', '## Screens and flow', '', 'No UI', '',
  '## Tasks', '', ...TASKS, '', '## Done When', '', '- [ ] **DW-1** one thing works (test: `tests/a.test.mjs`)', '- [ ] **DW-2** two things work (test: `tests/b.test.mjs`)', '',
  '## Break-it list', '', '- [ ] **B-1** a bad input: refused.', '- [ ] **B-2** an empty input: refused.', '', '## Files', '', '- Create: `src/a.mjs`', '- Modify: `src/b.mjs`', ''].join('\n')
const BATCHES = ['# Epic 12: batches', '', '## Contracts fixed by this plan', '', '| Contract | Value | Written by |', '|---|---|---|', '| The reader | `read(top)` | 12.1 |', '',
  '## Limits shared across stories', '', '| Limit | Value | Test |', '|---|---|---|', '| A limit | 10 min | `tests/a.test.mjs` |', '', '## Lead rulings', '', '- **R1**: the first ruling.', ''].join('\n')
const README = ['# Epic 12', '', '## Approvals', '', `- **Plan approved**: 2026-12-08, the owner: "${PLAN}" (session ${S1})`, '- **UI approved**: not needed: no screens',
  `- **Ready to implement**: 2026-12-08, the owner: "${READY}" (session ${S1})`, ''].join('\n')
const typed = (text, m) => ({ type: 'user', origin: { kind: 'human' }, timestamp: at(m), message: { role: 'user', content: text } })

const put = (top, rel, text) => (mkdirSync(dirname(join(top, rel)), { recursive: true }), writeFileSync(join(top, rel), text))
const gitAt = (top, env, date, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: top, encoding: 'utf8', env: { ...env, ...(date ? { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } : {}) } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
const commitAt = (top, env, date, files, message) => { for (const [rel, text] of Object.entries(files)) put(top, rel, text); gitAt(top, env, null, 'add', '-A'); gitAt(top, env, date, 'commit', '-q', '-m', message) }
/** The approvals repo at <temp>/repo, main at the fixed epic commit. */
function approvalsRepo(env) {
  const top = join(temp('kit-live-carry-'), 'repo')
  mkdirSync(top)
  gitAt(top, env, null, 'init', '-q', '-b', 'main')
  commitAt(top, env, '2026-12-04T12:00:00Z', { '.saen/process.json': JSON.stringify({ approvals: { since: '2026-12-01' } }),
    '.saen/process-kit.lock.json': JSON.stringify({ schemaVersion: 1, kitVersion: '1.9.8', layers: ['core'], files: {} }) }, 'the kit lock at 1.9.8')
  commitAt(top, env, '2026-12-05T12:00:00Z', { [`${EPIC}/README.md`]: README, [`${EPIC}/BATCHES.md`]: BATCHES, [`${EPIC}/stories/STORY-12.1-a.md`]: story('12.1'),
    [`${EPIC}/stories/STORY-12.2-a.md`]: story('12.2') }, 'epic 12 and its records')
  return top
}
// ───────────────────────────────────────────────────────────────────────────

const json = (text) => { try { return JSON.parse(text) } catch { return null } }
const both = (r) => `${r.stdout ?? ''}${r.stderr ?? ''}`
const last = (text, n = 1) => String(text).trim().split('\n').filter(Boolean).slice(-n).join(' | ').slice(0, 300)
const q = (word) => `'${String(word).replace(/'/g, "'\\''")}'`

await runScene('row 40: two machines and shells (carried approvals, fail-before ran no file and zsh, stop-server temp repos, the kill form)', 10 * MIN, async (ctx) => {
  const s = ctx.scene({ schemaVersion: 1, layers: ['core'] })
  fixtureEnv(s.env) // home A
  const [homeB, stateB] = [temp('kit-live-home-'), temp('kit-live-state-')]
  const envB = fixtureEnv({ ...s.env, HOME: homeB, SAEN_STATE_DIR: stateB })
  const node = (env, cwd, script, args, ms = 120_000) => spawnSync(process.execPath, [join(ctx.kit, script), ...args], { cwd, env, encoding: 'utf8', timeout: ms })
  const has = (script) => existsSync(join(ctx.kit, script))
  const parts = {}
  const note = (name, ok, text) => { parts[name] = { ok, text }; say(`part ${name}: ${ok ? 'as it should be' : 'NOT as it should be'}: ${text}`) }

  // 1. the approvals repo, machine A's log and its design attack
  const top = approvalsRepo(s.env)
  const folder = join(s.env.HOME, '.claude', 'projects', top.replace(/[^A-Za-z0-9]/g, '-'))
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  writeFileSync(join(folder, `${S1}.jsonl`), [typed(PLAN, 1), typed(READY, 3)].map((l) => `${JSON.stringify(l)}\n`).join(''), { mode: 0o600 })
  let attack = null
  if (has('review-record.mjs')) {
    const head = gitAt(top, s.env, null, 'rev-parse', 'HEAD')
    const started = node(s.env, top, 'review-record.mjs', ['start', '--kind', 'design-attack', '--epic', FOLDER, '--commit', head])
    attack = last(started.stdout)
    const done = node(s.env, top, 'review-record.mjs', ['done', '--id', attack, '--findings', 'none'])
    say(`home A: design attack ${attack}: start exit ${started.status}, done exit ${done.status} ${last(both(done))}`)
  }
  const checkA = node(s.env, top, 'approvals.mjs', ['check', EPIC])
  say(`home A: approvals.mjs check exit ${checkA.status}: ${both(checkA).trim()}`)

  // 2. write on A, committed
  let lines = []
  if (has('approvals-carry.mjs')) {
    const w = node(s.env, top, 'approvals-carry.mjs', ['write', '--epic', FOLDER])
    say(`home A: approvals-carry.mjs write exit ${w.status}:\n${both(w).trim()}`)
    const stuck = w.status === 13 && /unsettled top-level await/.test(both(w)) // the import cycle: approvals-carry.mjs -> approvals.mjs -> approvals-carry.mjs
    if (existsSync(join(top, CARRIED))) {
      commitAt(top, s.env, '2026-12-08T10:20:00Z', {}, 'the carried approvals')
      lines = readFileSync(join(top, CARRIED), 'utf8').split('\n').filter(Boolean)
      say(`the carried lines as committed (m9 embeds these):\n${lines.join('\n')}`)
    }
    const ready = json(lines.find((l) => l.includes('"Ready to implement"')) ?? '')
    if (stuck) say('KIT FAULT: approvals-carry.mjs write, started as a program, waits on its own import (exit 13): nothing written')
    note('write', w.status === 0 && lines.length === 2 && ready?.attack === attack && /^[0-9a-f]{64}$/.test(ready?.plan ?? ''), `write exit ${w.status}${stuck ? ' (unsettled top-level await: the import cycle)' : ''}, ${lines.length} lines, Ready attack ${ready?.attack ?? 'none'}, plan ${String(ready?.plan).slice(0, 12)}`)
  } else note('write', false, '1.9.7 has no approvals-carry.mjs: an approval cannot be carried to another machine')

  // 3. on B: refused; accept in a pseudo-terminal (CLAUDECODE=1 refused, then accepted), passes, then an edited quote
  const checkB = (label) => { const r = node(envB, top, 'approvals.mjs', ['check', EPIC]); say(`home B: check ${label}: exit ${r.status}: ${both(r).trim()}`); return r }
  const before = checkB('before accept')
  const accept = (extra) => {
    const command = `${q(process.execPath)} ${q(join(ctx.kit, 'approvals-carry.mjs'))} accept --epic ${FOLDER}`
    const r = spawnSync('script', ['-qec', command, '/dev/null'], { cwd: top, env: { ...envB, ...extra }, input: 'yes\n', encoding: 'utf8', timeout: 60_000 })
    say(`home B: accept under script ${JSON.stringify(extra)}: exit ${r.status}: ${both(r).trim()}`)
    return r
  }
  const stored = () => { const d = join(stateB, 'check-records', 'approvals-carried'); return existsSync(d) ? readdirSync(d).flatMap((n) => readFileSync(join(d, n), 'utf8').split('\n').filter(Boolean)) : [] }
  const none197 = { status: null, stdout: '1.9.7 has no approvals-carry.mjs: no accept to run', stderr: '' }
  const inClaude = has('approvals-carry.mjs') ? accept({ CLAUDECODE: '1' }) : none197
  const refusedInClaude = inClaude.status === 1 && /not a Claude Code session/.test(both(inClaude)) && stored().length === 0
  const owner = has('approvals-carry.mjs') ? accept({}) : none197
  const after = checkB('after accept')
  const carried = (after.stderr ?? '').split('\n').filter((l) => /^approvals: .+: carried from another machine \(/.test(l))
  let edited = { status: null, stdout: '', stderr: '' }
  if (lines.length > 0) {
    put(top, CARRIED, `${lines.map((l, i) => (i === 0 ? l.replace(PLAN, 'approve the other plan') : l)).join('\n')}\n`)
    commitAt(top, s.env, '2026-12-08T10:30:00Z', {}, 'a hand edit of a carried quote')
    edited = checkB('after the quote was edited')
  }
  const first = (r) => String(both(r)).trim().split('\n')[0].slice(0, 240)
  const beforeText = first(before)
  note('carried', before.status === 1 && /not accepted here/.test(both(before)) && refusedInClaude && owner.status === 0 && stored().length === 2 && after.status === 0 && carried.length === 2 && edited.status === 1 && /broken chain/.test(both(edited)),
    `before accept exit ${before.status} '${beforeText}'; accept with CLAUDECODE=1 exit ${inClaude.status} '${last(both(inClaude))}'; owner's accept exit ${owner.status} '${last(both(owner))}', ${stored().length} accept lines; after exit ${after.status}, ${carried.length} carried lines ('${carried[0] ?? ''}'); quote edited: exit ${edited.status} '${first(edited)}'`)

  // 4. fail-before: an epic that changed no test file; then the Epic 24 command under zsh -fc
  git(s, 'checkout', '-q', '-b', 'feature/epic-12-x')
  put(s.dir, 'docs/epics/12-x/README.md', '# Epic 12: no test file\n')
  git(s, 'add', '-A'), git(s, 'commit', '-qm', 'the epic changes no test file')
  const none = node(s.env, s.dir, 'fail-before.mjs', ['run', '--epic', '12-x', '--', 'node', '--test', '{file}'], 5 * MIN)
  const noneLine = /^fail-before: ran no file: .+$/m.exec(both(none))?.[0]
  note('ran no file', noneLine !== undefined, `exit ${none.status}, ${noneLine ? `'${noneLine}'` : `no 'ran no file' line; it ends '${last(both(none))}'`}`)
  const log = join(temp('kit-live-log-'), 'fb.log')
  const zshCommand = `node ${q(join(ctx.kit, 'fail-before.mjs'))} run --epic 12-x -- node --test {file} > ${q(log)} 2>&1`
  const zsh = spawnSync('zsh', ['-fc', zshCommand], { cwd: s.dir, env: s.env, encoding: 'utf8', timeout: 5 * MIN })
  const logText = existsSync(log) ? readFileSync(log, 'utf8') : '(no log)'
  say(`zsh -fc ${JSON.stringify(zshCommand)}: exit ${zsh.status}\n${both(zsh).trim()}\nthe log: ${JSON.stringify(logText)}`)
  const named = both(zsh).includes("'{file}'") && /zsh/.test(both(zsh))
  note('zsh {file}', zsh.status !== 0 && named, `exit ${zsh.status} '${first(zsh)}' (the log ${logText === '' ? 'empty: zsh took {file}> as its redirection' : JSON.stringify(logText.slice(0, 80))}); ${named ? "names '{file}' and zsh" : "names neither '{file}' quoted nor zsh"}`)

  // 5. stop-server: the scene's own server; the repos list names a test's temp repo that is gone and one left over whose
  // settings cannot be read (its committed .saen/process.json is not JSON: 1.9.7 refuses only a folder that is there)
  const gone = temp('kit-live-gone-')
  rmSync(gone, { recursive: true, force: true })
  const left = temp('kit-live-left-')
  gitAt(left, s.env, null, 'init', '-q', '-b', 'main')
  commitAt(left, s.env, null, { '.saen/process.json': '{ not json\n' }, 'a test repo left behind')
  mkdirSync(join(s.state, 'watchman'), { recursive: true, mode: 0o700 })
  writeFileSync(join(s.state, 'watchman', 'repos.json'), JSON.stringify({ 'gone-repo': [gone], 'left-repo': [left] }), { mode: 0o600 })
  const server = spawn(process.execPath, ['-e', "const s=require('http').createServer((q,r)=>r.end('ok'));s.listen(0,'127.0.0.1',()=>console.log(s.address().port))"],
    { cwd: s.dir, env: s.env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
  s.groups.add(server.pid)
  const exited = new Promise((done) => server.on('exit', done))
  s.stops.push(async () => { try { process.kill(-server.pid, 'SIGTERM') } catch { /* ended */ } await Promise.race([exited, sleep(5000)]) }) // reaped before the leftovers look
  let port = null
  server.stdout.on('data', (chunk) => (port ??= Number(String(chunk).trim())))
  for (let i = 0; i < 50 && port === null; i++) await sleep(100)
  const alive = () => { try { return process.kill(server.pid, 0) } catch { return false } }
  const stop = node(s.env, s.dir, 'stop-server.mjs', [String(port)])
  for (let i = 0; i < 30 && alive(); i++) await sleep(100)
  say(`stop-server.mjs ${port}: exit ${stop.status}: ${both(stop).trim()}; the server ${alive() ? 'still runs' : 'ended'}`)
  note('stop-server', stop.status === 0 && !alive(), `exit ${stop.status} '${last(both(stop), 2)}'; the server ${alive() ? 'still runs' : 'ended'}`)

  // 6. the guard: core and guard layers in one .saen folder
  const lab = temp('kit-live-guard-')
  mkdirSync(join(lab, '.saen'))
  for (const layer of ['core', 'guard']) {
    const from = join(rootOf(ctx), 'kit', layer, '.saen')
    for (const name of readdirSync(from).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(from, name), join(lab, '.saen', name))
  }
  writeFileSync(join(lab, '.saen', 'process.json'), JSON.stringify({ schemaVersion: 1, layers: ['core', 'guard'] }))
  const hook = (command) => {
    const r = spawnSync(process.execPath, [join(lab, '.saen', 'command-guard.mjs')], { cwd: lab, env: s.env, encoding: 'utf8', timeout: 60_000,
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }) })
    say(`guard: ${JSON.stringify(command)}: exit ${r.status} ${(r.stderr ?? '').trim()}`)
    return r
  }
  const form = hook(`kill $(lsof -tiTCP:${port ?? 4321} -sTCP:LISTEN)`)
  const loose = hook(`kill $(lsof -ti:${port ?? 4321})`)
  note('kill form', form.status === 0 && (form.stderr ?? '') === '' && loose.status === 2, `the -sTCP:LISTEN form exit ${form.status}${form.stderr ? ` '${last(form.stderr)}'` : ''}; -ti:<port> exit ${loose.status}`)

  process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME, homeB])}\n`)
  const failed = Object.entries(parts).filter(([, p]) => !p.ok)
  const figures = Object.entries(parts).map(([name, p]) => `${name}: ${p.ok ? 'ok' : 'NOT'} (${p.text})`).join('; ')
  return { pass: failed.length === 0, figures: ctx.side === 'base' ? `1.9.7: ${figures}` : figures }
})
