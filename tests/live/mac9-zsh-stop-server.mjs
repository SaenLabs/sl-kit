/**
 * mac9-zsh-stop-server.mjs — Mac proof row m9, R15 part `mac` of kit 1.9.8 (story 119.19; rulings R31 and R34; DW-0 in
 * the epic's _evidence/dw0-119.19-mac.md). It asserts on kit code only.
 *
 *   1. Under the Mac's own `zsh -c`, in a scene repo on an epic branch that changed no test file: `fail-before.mjs run
 *      --epic 12-x -- node --test '{file}'` ends `fail-before: ran no file: <why>`.
 *   2. DW-0's recorded fault: `fail-before.mjs run --epic 12-x -- node --test {file} > <log> 2>&1` under `zsh -c` (zsh
 *      takes `{file}>` as a named-descriptor redirection, so no `{file}` word reaches fail-before): refused, naming
 *      `'{file}'` and zsh.
 *   3. A scene server in the scene repo; the state's repos list names a test's temp repo that is gone and one left
 *      behind whose settings cannot be read; `stop-server.mjs <port>` under `zsh -c` stops it (lsof finds it).
 *   4. THE CARRIED PART, across two machines. The scene builds the approvals repo of row 40 (row40-two-machines.mjs)
 *      with the same texts and the same fixed commit dates, so its plan hash is the same on the Mac, and commits CARRIED
 *      below: the two lines row 40's home A wrote on the Linux devbox (2026-12-25). The scene's home holds no log of
 *      that session, so `approvals.mjs check` refuses (`not accepted here`). The scene prints `OWNER: ` lines (prove.mjs
 *      shows them on the screen): the one-line accept command, to run in a Mac terminal OUTSIDE Claude and answer `yes`.
 *      It looks for the accept lines in the scene's state folder every 2 s for up to 10 minutes; then the check passes
 *      and says `carried from another machine` for both records. No accept within 10 minutes: NOT MEASURED (SKIP),
 *      never a PASS.
 * HOW LONG CARRIED STAYS GOOD: the check puts no clock limit on a carried line. It holds while the fixture bytes, the
 * fixed dates and the kit's planHash and line shape stay as they are (records dated 2026-12-08, answers at 10:01 and
 * 10:03 Z, the epic folder's first commit 2026-12-05, `approvals.since` 2026-12-01). If the kit's plan hash changes,
 * the check says `for another plan`: run row 40 again and paste its two carried lines here.
 * PASS: parts 1 to 4. 1.9.7 (FAIL, no wait for the owner): no approvals-carry.mjs, so check says the session was `not
 * found`; no `ran no file` line; the zsh argv refused with no word of the cause; stop-server stops nothing.
 * Off macOS: `RESULT: SKIP not a Mac`. Floors: none. Everything is in temp folders; the server is stopped at cleanup.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { macOnly } from './mac-measure.mjs'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { git, MIN, runScene, say, sleep, temp } from './scene.mjs'

// the two lines row 40's home A wrote on the Linux devbox (2026-12-25); the Ready line names that machine's attack
const CARRIED = [
  '{"v":1,"time":"2026-12-25T05:32:28.068Z","epic":"12-demo","record":"Plan approved","session":"dddddddd-0000-4000-8000-000000000001","offset":0,"at":"2026-12-08T10:01:00.000Z","quote":"approve the demo plan","sha256":"cebb6d0a3f18d8049dceab010fc17a2d8d0b65fd88a0512432d50080e02ce8d6","plan":"20c8ba61843c5b98ff000865e23bcc4430c9dc349c80acfe44876a198f76c96a","prev":"0000000000000000000000000000000000000000000000000000000000000000"}',
  '{"v":1,"time":"2026-12-25T05:32:28.068Z","epic":"12-demo","record":"Ready to implement","session":"dddddddd-0000-4000-8000-000000000001","offset":141,"at":"2026-12-08T10:03:00.000Z","quote":"ready to implement it now","sha256":"a046571f044c606ec711e934c29853422877e7d82af1490a38a31e1b558740fa","plan":"20c8ba61843c5b98ff000865e23bcc4430c9dc349c80acfe44876a198f76c96a","attack":"r3aad47f8b210","prev":"6ad1bce921ccdd31ef4223483030a8a2832d8838dba3ec62c9f3d232b979c5d3"}',
]
const WAIT_MS = 10 * MIN

// ── the approvals repo: the same bytes as row40-two-machines.mjs ─────────────
const S1 = 'dddddddd-0000-4000-8000-000000000001'
const FOLDER = '12-demo'
const EPIC = `docs/epics/${FOLDER}`
const CARRIED_PATH = `${EPIC}/_evidence/approvals-carried.jsonl`
const [PLAN, READY] = ['approve the demo plan', 'ready to implement it now']
const TASKS = ['- **T1** the first (~30 min). Files: `src/a.mjs`. Meets: DW-1.', '- **T2** the second (~30 min). Files: `src/b.mjs`. Meets: DW-2.']
const story = (id) => [`# Story ${id}: a`, '', '**Model**: sonnet', '**Risk**: none', '', '## Goal', '', 'Build it.', '', '## Screens and flow', '', 'No UI', '',
  '## Tasks', '', ...TASKS, '', '## Done When', '', '- [ ] **DW-1** one thing works (test: `tests/a.test.mjs`)', '- [ ] **DW-2** two things work (test: `tests/b.test.mjs`)', '',
  '## Break-it list', '', '- [ ] **B-1** a bad input: refused.', '- [ ] **B-2** an empty input: refused.', '', '## Files', '', '- Create: `src/a.mjs`', '- Modify: `src/b.mjs`', ''].join('\n')
const BATCHES = ['# Epic 12: batches', '', '## Contracts fixed by this plan', '', '| Contract | Value | Written by |', '|---|---|---|', '| The reader | `read(top)` | 12.1 |', '',
  '## Limits shared across stories', '', '| Limit | Value | Test |', '|---|---|---|', '| A limit | 10 min | `tests/a.test.mjs` |', '', '## Lead rulings', '', '- **R1**: the first ruling.', ''].join('\n')
const README = ['# Epic 12', '', '## Approvals', '', `- **Plan approved**: 2026-12-08, the owner: "${PLAN}" (session ${S1})`, '- **UI approved**: not needed: no screens',
  `- **Ready to implement**: 2026-12-08, the owner: "${READY}" (session ${S1})`, ''].join('\n')

const put = (top, rel, text) => (mkdirSync(dirname(join(top, rel)), { recursive: true }), writeFileSync(join(top, rel), text))
const gitAt = (top, env, date, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: top, encoding: 'utf8', env: { ...env, ...(date ? { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } : {}) } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
const commitAt = (top, env, date, files, message) => { for (const [rel, text] of Object.entries(files)) put(top, rel, text); gitAt(top, env, null, 'add', '-A'); gitAt(top, env, date, 'commit', '-q', '-m', message) }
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

const both = (r) => `${r.stdout ?? ''}${r.stderr ?? ''}`
const first = (r) => String(both(r)).trim().split('\n')[0].slice(0, 240)
const last = (text, n = 1) => String(text).trim().split('\n').filter(Boolean).slice(-n).join(' | ').slice(0, 300)
const q = (word) => `'${String(word).replace(/'/g, "'\\''")}'`
const ZSH = ['/bin/zsh', '/usr/bin/zsh'].find((path) => existsSync(path)) ?? 'zsh'

if (macOnly()) {
  await runScene('m9: zsh -c and fail-before, stop-server through lsof, a carried approval accepted on the Mac', 20 * MIN, async (ctx) => {
    const s = ctx.scene({ schemaVersion: 1, layers: ['core'] })
    fixtureEnv(s.env)
    const has = (script) => existsSync(join(ctx.kit, script))
    const zsh = (line, cwd = s.dir) => { const r = spawnSync(ZSH, ['-c', line], { cwd, env: s.env, encoding: 'utf8', timeout: 5 * MIN }); say(`zsh -c ${JSON.stringify(line)}: exit ${r.status}\n${both(r).trim()}`); return r }
    const kit = (script) => q(join(ctx.kit, script))
    const parts = {}
    const note = (name, ok, text) => { parts[name] = { ok, text }; say(`part ${name}: ${ok ? 'as it should be' : 'NOT as it should be'}: ${text}`) }
    say(`${ZSH}: ${spawnSync(ZSH, ['--version'], { encoding: 'utf8' }).stdout?.trim()}; lsof: ${spawnSync('lsof', ['-v'], { encoding: 'utf8' }).stderr?.split('\n').find((l) => /revision/i.test(l))?.trim() ?? 'not read'}`)

    // 1 and 2. fail-before under zsh -c
    git(s, 'checkout', '-q', '-b', 'feature/epic-12-x')
    put(s.dir, 'docs/epics/12-x/README.md', '# Epic 12: no test file\n')
    git(s, 'add', '-A'), git(s, 'commit', '-qm', 'the epic changes no test file')
    const none = zsh(`node ${kit('fail-before.mjs')} run --epic 12-x -- node --test '{file}'`)
    const noneLine = /^fail-before: ran no file: .+$/m.exec(both(none))?.[0]
    note('ran no file', noneLine !== undefined, `exit ${none.status}, ${noneLine ? `'${noneLine}'` : `no 'ran no file' line; it ends '${last(both(none))}'`}`)
    const log = join(temp('kit-live-log-'), 'fb.log')
    const mangled = zsh(`node ${kit('fail-before.mjs')} run --epic 12-x -- node --test {file} > ${q(log)} 2>&1`)
    const logText = existsSync(log) ? readFileSync(log, 'utf8') : '(no log)'
    const named = both(mangled).includes("'{file}'") && /zsh/.test(both(mangled))
    note('zsh {file}', mangled.status !== 0 && named, `exit ${mangled.status} '${first(mangled)}' (the log ${logText === '' ? 'empty: zsh took {file}> as its redirection' : JSON.stringify(logText.slice(0, 80))}); ${named ? "names '{file}' and zsh" : "names neither '{file}' quoted nor zsh"}`)

    // 3. stop-server through lsof, with a gone and a left-over temp repo in the repos list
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
    s.stops.push(async () => { try { process.kill(-server.pid, 'SIGTERM') } catch { /* ended */ } await Promise.race([exited, sleep(5000)]) })
    let port = null
    server.stdout.on('data', (chunk) => (port ??= Number(String(chunk).trim())))
    for (let i = 0; i < 50 && port === null; i++) await sleep(100)
    const alive = () => { try { return process.kill(server.pid, 0) } catch { return false } }
    const listed = spawnSync('lsof', [`-tiTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout.trim()
    const stop = zsh(`node ${kit('stop-server.mjs')} ${port}`)
    for (let i = 0; i < 30 && alive(); i++) await sleep(100)
    note('stop-server', stop.status === 0 && !alive(), `lsof found pid ${listed || 'none'} (the server ${server.pid}); exit ${stop.status} '${last(both(stop), 2)}'; the server ${alive() ? 'still runs' : 'ended'}`)

    // 4. the carried part: the Linux machine's lines, committed; the owner accepts here, outside Claude
    const top = approvalsRepo(s.env)
    put(top, CARRIED_PATH, `${CARRIED.join('\n')}\n`)
    commitAt(top, s.env, '2026-12-08T10:20:00Z', {}, 'the carried approvals, written on the Linux machine')
    const check = (label) => { const r = spawnSync(process.execPath, [join(ctx.kit, 'approvals.mjs'), 'check', EPIC], { cwd: top, env: s.env, encoding: 'utf8', timeout: 120_000 }); say(`check ${label}: exit ${r.status}: ${both(r).trim()}`); return r }
    const before = check('before accept')
    const stored = () => { const d = join(s.state, 'check-records', 'approvals-carried'); return existsSync(d) ? readdirSync(d).flatMap((n) => readFileSync(join(d, n), 'utf8').split('\n').filter(Boolean)) : [] }
    let carried = { ok: false, skip: null, text: '' }
    if (!has('approvals-carry.mjs')) {
      carried = { ok: false, skip: null, text: `1.9.7 has no approvals-carry.mjs; check exit ${before.status} '${first(before)}'` }
    } else if (!(before.status === 1 && /not accepted here/.test(both(before)))) {
      carried = { ok: false, skip: null, text: `before accept the check did not ask for an accept: exit ${before.status} '${first(before)}'${/for another plan/.test(both(before)) ? ' (the plan hash differs: run row 40 again and paste its lines into CARRIED)' : ''}` }
    } else {
      const command = `cd ${q(top)} && env -u CLAUDECODE -u CLAUDE_CODE_SESSION_ID HOME=${q(s.env.HOME)} SAEN_STATE_DIR=${q(s.env.SAEN_STATE_DIR)} SAEN_ROW25_HOME=${q(s.env.SAEN_ROW25_HOME)} NODE_OPTIONS=${q(s.env.NODE_OPTIONS)} ${q(process.execPath)} ${kit('approvals-carry.mjs')} accept --epic ${FOLDER}`
      process.stdout.write(`OWNER: m9 waits up to 10 minutes for you. In a Mac terminal OUTSIDE Claude, paste this one line, check the two approvals it lists, and type yes:\n`)
      process.stdout.write(`OWNER: ${command}\n`)
      const end = Date.now() + WAIT_MS
      for (let said = Date.now(); stored().length < CARRIED.length && Date.now() < end; await sleep(2000)) {
        if (Date.now() - said >= MIN) { said = Date.now(); say(`waiting for the owner's accept: ${((end - Date.now()) / MIN).toFixed(1)} min left`) }
      }
      if (stored().length < CARRIED.length) carried = { ok: false, skip: 'the carried part is NOT MEASURED: no accept line within 10 minutes', text: '' }
      else {
        const after = check('after accept')
        const lines = (after.stderr ?? '').split('\n').filter((l) => /^approvals: .+: carried from another machine \(/.test(l))
        carried = { ok: after.status === 0 && lines.length === 2, skip: null, text: `before accept exit ${before.status} '${first(before)}'; ${stored().length} accept lines; after exit ${after.status}, ${lines.length} carried lines ('${lines[0] ?? first(after)}')` }
      }
    }
    if (carried.skip === null) note('carried', carried.ok, carried.text)
    else say(carried.skip)

    process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME])}\n`)
    const figures = Object.entries(parts).map(([name, p]) => `${name}: ${p.ok ? 'ok' : 'NOT'} (${p.text})`).join('; ')
    const failed = Object.values(parts).some((p) => !p.ok)
    if (!failed && carried.skip !== null) return { skip: `${carried.skip}; ${figures}` }
    return { pass: !failed, figures: ctx.side === 'base' ? `1.9.7: ${figures}` : figures }
  })
}
