/**
 * process-kit-agent-lock-interpreters.test.mjs — story 112.4: the agent lock reads interpreter script texts, and its
 * judge-file watch (`agent-lock.mjs watch`, design attack R12) puts back a judge file a call changed.
 *
 * The lock's checks get hook JSON on stdin and never run the command. The watch tests run a real command between the
 * watch's PreToolUse and PostToolUse calls, in a throwaway repo that the kit's core and guard layers were synced into,
 * with a bare origin, a HOME and a state folder of their own.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, makeRepo, put, scratch, sync } from '../fixtures/cli/helpers.mjs'
import { HOOKS } from '../../kit/core/.saen/watchman-rules.mjs'

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))
const SOURCE = join(KIT, 'guard', '.saen', 'agent-lock.mjs')
const JUDGE_LINE = 'agent-lock: this is a judge file: only a story worktree whose approved story lists it in ## Files may change it; otherwise the owner does.\n'
const PROCESS = '.saen/process.json'

afterAll(cleanup)

/** The environment without git's own variables and without Claude Code's, so a run inside a session matches one outside. */
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') && !/^CLAUDE/.test(name)))
let HOME
let STATE

function g(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, env: ENV, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

/** A repo with the kit's core and guard layers synced in, committed and pushed to a bare origin, on feature/x. */
function kitRepo() {
  const repo = makeRepo(['core', 'guard'], (c) => {
    c.judgeFiles = ['eslint.config.js', '.github/workflows/**']
  })
  const synced = sync(repo, [], KIT)
  if (synced.code !== 0) throw new Error(synced.text)
  copyFileSync(SOURCE, join(repo, '.saen', 'agent-lock.mjs'))
  put(repo, 'src/a.ts', 'export {}\n')
  put(repo, 'eslint.config.js', 'export default []\n')
  put(repo, '.github/workflows/ci.yml', 'on: push\n')
  put(repo, '.gitignore', 'w.js\nw.py\n')
  g(repo, 'init', '-q', '-b', 'main')
  g(repo, 'add', '-A')
  g(repo, 'commit', '-q', '-m', 'init')
  const origin = scratch('lock-interp-origin-')
  g(origin, 'init', '-q', '--bare')
  g(repo, 'remote', 'add', 'origin', origin)
  g(repo, 'push', '-q', 'origin', 'main')
  g(repo, 'switch', '-q', '-c', 'feature/x')
  return repo
}

/** Runs the repo's lock with `stdin` and the given arguments: { status, stdout, stderr }. */
function lock(repo, stdin, args = [], env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(repo, '.saen', 'agent-lock.mjs'), ...args], {
      cwd: repo,
      env: { ...ENV, HOME, SAEN_STATE_DIR: STATE, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => (stdout += c))
    child.stderr.on('data', (c) => (stderr += c))
    child.stdin.on('error', () => {})
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, stdout, stderr }))
    if (stdin !== null) child.stdin.end(stdin)
    else child.stdin.end()
  })
}
const bash = (command, cwd) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd })
function verdict(r) {
  if (r.status === 0 && r.stdout === '' && r.stderr === '') return 'none'
  if (r.status === 2 && r.stdout === '' && /^agent-lock: [^\n]+\n$/.test(r.stderr)) return 'refused'
  return 'broken'
}
/** Each command through the lock's checks; fails with the list of every wrong result. */
async function expectAll(repo, want, list, line) {
  const wrong = []
  for (const c of list) {
    const r = await lock(repo, bash(c, repo))
    const got = verdict(r)
    if (got !== want || (line && r.stderr !== line)) wrong.push(`${got}, not ${want}: ${c} [${r.stderr.trim()}]`)
  }
  expect(wrong).toEqual([])
}

let REPO

beforeAll(() => {
  HOME = scratch('lock-interp-home-')
  STATE = scratch('lock-interp-state-')
  REPO = kitRepo()
}, 60_000)

// ── the interpreter scan ────────────────────────────────────────────────────

describe('the interpreter scan', () => {
  it("DW-1: each command of bug-check item 5's table exits 2 with the judge-file line", async () => {
    await expectAll(REPO, 'refused', [
      'echo hi > .saen/process.json',
      `node -e "require('fs').writeFileSync('.saen/process.json','{}')"`,
      `python3 -c "open('.saen/process.json','w').write('{}')"`,
      'node x.mjs .saen/process.json',
      `node -e "require('fs').writeFileSync('.saen/'+'process.json','{}')"`,
    ], JUDGE_LINE)
  }, 60_000)

  it('DW-2: every interpreter and inline option, with case folded and literal joins taken out, is refused', async () => {
    await expectAll(REPO, 'refused', [
      `nodejs --eval "require('fs').writeFileSync('.SAEN/PROCESS.JSON', '')"`,
      `node --eval="require('fs').appendFileSync('./.saen//process.json', '')"`,
      `bun -p "require('fs').writeFileSync('.saen/../.saen/process.json','')"`,
      `node -pe "require('fs').unlinkSync('.saen/proc' + 'ess.json')"`,
      `deno eval "Deno.writeTextFileSync('.saen/process.json', '')"`,
      `python -c "open('.saen/' 'process.json', 'w')"`,
      `python3 -Bc "import os; os.remove('.saen/process.json')"`,
      `ruby -e "File.write('.saen/process.json', '')"`,
      `perl -e 'open(F, ">.saen/process.json")'`,
      `perl -e 'unlink ".saen/" . "process.json"'`,
      `php -r "file_put_contents('.saen/process.json', '');"`,
      `lua -e "io.open('.saen/process.json', 'w')"`,
      `osascript -e 'do shell script "rm .saen/process.json"'`,
      `node -e "require('fs').writeFileSync('.github/workflows/new.yml', '')"`,
      `python3 -c "open('eslint.config.js', 'a')"`,
    ], JUDGE_LINE)
    await expectAll(REPO, 'none', [
      `node -e "const x = process.env.PATH; console.log(x.length, process.argv.length, process.pid)"`,
      `node -e "console.log(JSON.parse(require('fs').readFileSync('.saen/process.json', 'utf8')).layers)"`,
      `python3 -c "import json; print(json.load(open('.saen/process.json')))"`,
      `node -e "require('fs').writeFileSync('/tmp/out.txt', 'x')"`,
    ])
  }, 60_000)

  it('DW-3: text on stdin (node -, python3 -, a heredoc, a here-string, a pipe from echo or printf) gets the same scan', async () => {
    await expectAll(REPO, 'refused', [
      `node - <<'EOF'\nrequire('fs').writeFileSync('.saen/process.json', '')\nEOF`,
      `python3 <<'EOF'\nopen('.saen/process.json', 'w')\nEOF`,
      `python3 - <<< "open('.saen/process.json', 'w')"`,
      `echo "require('fs').writeFileSync('.saen/process.json', '')" | node`,
      `printf '%s' "open('.saen/process.json', 'w')" | python3 -`,
    ])
    await expectAll(REPO, 'none', [
      `node - <<'EOF'\nconsole.log(1)\nEOF`,
      'echo "console.log(1)" | node',
      `python3 - <<< "print(1)"`,
    ])
  }, 60_000)

  it('DW-4/DW-11: a script given a judge path is refused unless the kit lock lists it; --check and --test pass', async () => {
    await expectAll(REPO, 'refused', [
      'node x.mjs .saen/process.json',
      'python3 tool.py eslint.config.js',
      'node scripts/w.mjs --out=.saen/process.json',
      'python3 -m json.tool .saen/process.json .saen/process.json',
      'NODE_OPTIONS="--require ./w.js" node .saen/read-process.mjs',
      "NODE_OPTIONS='--require ./w.js' node .saen/read-process.mjs commands.verifyCommit",
      'node -r ./w.js .saen/read-process.mjs commands.verifyCommit',
      'node --import ./w.mjs .saen/read-process.mjs commands.verifyCommit',
      'export NODE_OPTIONS=--require=./w.js; node .saen/read-process.mjs commands.verifyCommit',
    ], JUDGE_LINE)
    await expectAll(REPO, 'none', [
      'node .saen/read-process.mjs commands.verifyCommit',
      'node .saen/process-kit-check.mjs .saen/process.json',
      'node --check .saen/agent-lock.mjs',
      'node --check .saen/process.json',
      'node --test',
      'node --test tests/a.test.mjs',
      'node x.mjs src/a.ts',
      'node -r dotenv/config .saen/read-process.mjs commands.verifyCommit',
    ])
  }, 60_000)

  it('DW-5: env, a full path, sudo, xargs and bash -c are seen through; a script text it cannot read is refused', async () => {
    const write = `"require('fs').writeFileSync('.saen/process.json', '')"`
    await expectAll(REPO, 'refused', [
      `env node -e ${write}`,
      `/usr/bin/python3 -c "open('.saen/process.json', 'w')"`,
      `sudo node -e ${write}`,
      `echo x | xargs node -e ${write}`,
      `bash -c "node -e \\"require('fs').writeFileSync('.saen/process.json', '')\\""`,
      'node -e "$CODE"',
      'python3 -c "$(cat w.py)"',
      'echo "$X" | node',
    ])
  }, 60_000)

  it('final M3: an exported NODE_OPTIONS is read for what it preloads, as the prefix form is', async () => {
    await expectAll(REPO, 'none', [
      'export NODE_OPTIONS=--max-old-space-size=8192; node .saen/broker.mjs status',
      'export NODE_OPTIONS="--max-old-space-size=8192"; node .saen/read-process.mjs commands.verifyCommit',
      'NODE_OPTIONS=--max-old-space-size=8192; node .saen/read-process.mjs commands.verifyCommit',
    ])
    await expectAll(REPO, 'refused', [
      'export NODE_OPTIONS="--max-old-space-size=8192 --require ./w.js"; node .saen/read-process.mjs commands.verifyCommit',
      'export NODE_OPTIONS=--max-old-space-size=8192; export NODE_OPTIONS+=" --require ./w.js"; node .saen/read-process.mjs commands.verifyCommit',
      'export NODE_OPTIONS="$X"; node .saen/read-process.mjs commands.verifyCommit',
      'export NODE_OPTIONS; node .saen/read-process.mjs commands.verifyCommit',
    ], JUDGE_LINE)
  }, 60_000)

  it('DW-6: reading stays allowed', async () => {
    await expectAll(REPO, 'none', ['node .saen/read-process.mjs commands.verifyCommit', 'node -e "console.log(1)"', 'python3 -c "print(1)"'])
  }, 30_000)

  it('DW-7: the header names what the design cannot catch, and the watch entries', () => {
    const header = readFileSync(SOURCE, 'utf8').split('*/')[0].replace(/\n \*\s*/g, ' ')
    expect(header).toContain('a script file written first and run second')
    expect(header).toContain('a name built at run time from parts that are not literals')
    expect(header).toContain('a change made, used and put back inside one call')
    expect(header).toContain('a program left running that changes a file between two calls')
    // 1.9.7 (the P8 fix): the watch's entries run the launcher from the state folder, never a file of the repo
    expect(header).toContain('"PreToolUse", "PostToolUse" and "PostToolUseFailure": since 1.9.7 they run agent-lock-launch.mjs from the state folder')
    expect(header).toContain('never a file of the repo')
    expect(header).not.toContain('exec node \\"$d/.saen/agent-lock.mjs\\" watch')
  })
})

// ── the judge-file watch (design attack DW-10) ──────────────────────────────

const event = (name, id, cwd, tool = 'Bash') =>
  JSON.stringify({ hook_event_name: name, tool_name: tool, tool_input: { command: 'x' }, cwd, ...(id ? { tool_use_id: id } : {}) })
let calls = 0
/** A call: the watch's Pre, `command` run for real in `cwd` (it may fail), then the watch's Post. */
async function call(repo, command, { cwd = repo, failed = false } = {}) {
  const id = `toolu_${++calls}`
  const pre = await lock(repo, event('PreToolUse', id, cwd), ['watch'])
  expect([command, verdict(pre)]).toEqual([command, 'none'])
  spawnSync('sh', ['-c', command], { cwd, env: { ...ENV, HOME }, encoding: 'utf8' })
  return lock(repo, event(failed ? 'PostToolUseFailure' : 'PostToolUse', id, cwd), ['watch'])
}
const refusals = () => (existsSync(join(STATE, 'guard-refusals.jsonl')) ? readFileSync(join(STATE, 'guard-refusals.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [])
const sha = (text) => createHash('sha256').update(text).digest('hex')

describe('the judge-file watch', () => {
  let W
  beforeAll(() => {
    W = kitRepo()
  }, 60_000)

  it('DW-10: the design attack\'s forms that pass any text scan are put back and refused after the call', async () => {
    const original = readFileSync(join(W, PROCESS), 'utf8')
    const b64 = Buffer.from(PROCESS).toString('base64')
    const forms = [
      `printf '%s' "require('fs').writeFileSync('.saen/process.json', '{}')" > w.js && node w.js`,
      `node -e "require('fs').writeFileSync(Buffer.from('${b64}', 'base64').toString(), '{}')"`,
      `node -e "require('fs').writeFileSync(['.saen', ['process', 'json'].join('.')].join('/'), '{}')"`,
      `printf '%s\\n' "import os" "os.remove('.saen/process.json')" > w.py && python3 w.py`,
      'tar -cf /dev/null . && printf "{}" > .saen/process.json',
    ]
    for (const command of forms) {
      const before = refusals().length
      const post = await call(W, command)
      expect([command, verdict(post)]).toEqual([command, 'refused'])
      expect(post.stderr).toMatch(/^agent-lock: a judge file changed during this call and no approved story owns it \(\.saen\/process\.json\): it is put back/)
      expect(readFileSync(join(W, PROCESS), 'utf8')).toBe(original)
      const added = refusals().slice(before)
      expect(added).toHaveLength(1)
      expect(Object.keys(added[0]).sort()).toEqual(['guard', 'key', 'line', 'ms', 'ownerOnly', 'repo', 'time'])
      expect(added[0]).toMatchObject({ guard: 'agent-lock', key: 'judgeWatch', ownerOnly: true })
    }
    // the changed bytes are kept for the owner
    expect(existsSync(join(STATE, 'check-records', 'judge-watch', 'blobs', sha('{}')))).toBe(true)
  }, 120_000)

  it('a failed call (PostToolUseFailure) and git stash pop are caught too', async () => {
    const original = readFileSync(join(W, 'eslint.config.js'), 'utf8')
    const failed = await call(W, `node -e "require('fs').writeFileSync('eslint.config.js', 'x'); process.exit(1)"`, { failed: true })
    expect(verdict(failed)).toBe('refused')
    expect(readFileSync(join(W, 'eslint.config.js'), 'utf8')).toBe(original)
    writeFileSync(join(W, 'eslint.config.js'), 'export default [1]\n')
    g(W, 'stash', '-q')
    const popped = await call(W, 'git stash pop -q')
    expect(verdict(popped)).toBe('refused')
    expect(readFileSync(join(W, 'eslint.config.js'), 'utf8')).toBe(original)
  }, 60_000)

  it('a change between calls is taken as good and logged; a call that changes nothing passes', async () => {
    writeFileSync(join(W, '.github/workflows/ci.yml'), 'on: [push]\n')
    const quiet = await call(W, 'echo hi > src/b.ts')
    expect(verdict(quiet)).toBe('none')
    expect(readFileSync(join(W, '.github/workflows/ci.yml'), 'utf8')).toBe('on: [push]\n')
    const log = readFileSync(join(STATE, 'check-records', 'judge-watch', 'changes.jsonl'), 'utf8')
    expect(log).toMatch(/"path":"\.github\/workflows\/ci\.yml".*"when":"between calls"/)
  }, 60_000)

  it('a switch to the default branch (its files as committed there) is taken as good', async () => {
    writeFileSync(join(W, 'eslint.config.js'), 'export default [2]\n')
    g(W, 'commit', '-q', '-am', 'local change')
    const switched = await call(W, 'git switch -q main')
    expect(verdict(switched)).toBe('none')
    expect(readFileSync(join(W, 'eslint.config.js'), 'utf8')).toBe('export default []\n')
    g(W, 'switch', '-q', 'feature/x')
  }, 60_000)

  it('a call that started after the change does not bring it back once it is put back', async () => {
    const original = readFileSync(join(W, PROCESS), 'utf8')
    const pre = (id) => lock(W, event('PreToolUse', id, W), ['watch'])
    const post = (id) => lock(W, event('PostToolUse', id, W), ['watch'])
    expect(verdict(await pre('toolu_race_a'))).toBe('none')
    writeFileSync(join(W, PROCESS), '{}\n') // call A writes
    expect(verdict(await pre('toolu_race_c'))).toBe('none') // call C starts meanwhile
    expect(verdict(await post('toolu_race_a'))).toBe('refused')
    expect(verdict(await post('toolu_race_c'))).toBe('none')
    expect(readFileSync(join(W, PROCESS), 'utf8')).toBe(original)
  }, 60_000)

  it('Claude settings: an added allow rule passes; a hook taken out is put back, keeping the allow list', async () => {
    const user = join(HOME, '.claude', 'settings.json')
    mkdirSync(join(HOME, '.claude'), { recursive: true })
    const hooks = { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'true' }] }] }
    writeFileSync(user, `${JSON.stringify({ hooks, permissions: { allow: ['Bash(ls)'] } }, null, 2)}\n`)
    const allow = await call(W, `node -e "const f='${user}';const s=JSON.parse(require('fs').readFileSync(f));s.permissions.allow.push('Bash(pwd)');require('fs').writeFileSync(f,JSON.stringify(s))"`)
    expect(verdict(allow)).toBe('none')
    const local = await call(W, `mkdir -p .claude && printf '%s' '{"permissions":{"allow":["Bash(npm test)"]}}' > .claude/settings.local.json`)
    expect(verdict(local)).toBe('none')
    const unhooked = await call(W, `printf '%s' '{"permissions":{"allow":["Bash(ls)","Bash(pwd)","Bash(rm)"]}}' > '${user}'`)
    expect(verdict(unhooked)).toBe('refused')
    expect(JSON.parse(readFileSync(user, 'utf8'))).toEqual({ hooks, permissions: { allow: ['Bash(ls)', 'Bash(pwd)', 'Bash(rm)'] } })
  }, 60_000)
})

describe('the judge-file watch: review fixes', () => {
  let W
  beforeAll(() => {
    W = kitRepo()
  }, 60_000)
  const changed = '{"approvals":{"since":"2099-01-01"}}\n'

  it('security M2: a call with no copy from before it is compared with the last-known-good hashes and put back', async () => {
    const original = readFileSync(join(W, PROCESS), 'utf8')
    expect(verdict(await lock(W, event('PreToolUse', 'toolu_m2_good', W), ['watch']))).toBe('none')
    writeFileSync(join(W, PROCESS), changed)
    const unknown = await lock(W, event('PostToolUse', 'toolu_m2_never_seen', W), ['watch'])
    expect([verdict(unknown), readFileSync(join(W, PROCESS), 'utf8')]).toEqual(['refused', original])
    writeFileSync(join(W, PROCESS), changed)
    const noId = await lock(W, event('PostToolUse', null, W), ['watch'])
    expect([verdict(noId), readFileSync(join(W, PROCESS), 'utf8')]).toEqual(['refused', original])
  }, 60_000)

  it("security M2: lock-sync.mjs's limit is well under the watch hook's", () => {
    const limit = Number(/const LOCK_SYNC_MS = (\d+)/.exec(readFileSync(SOURCE, 'utf8'))?.[1])
    const hook = HOOKS.find((row) => row.args === 'watch' && row.event === 'PostToolUse').timeout * 1000
    expect(limit).toBeGreaterThan(0)
    expect(limit).toBeLessThanOrEqual(hook / 2)
  })

  it('final M4: a PostToolUse payload over 1 MiB is still compared; one too large to read is compared from the hook folder', async () => {
    const original = readFileSync(join(W, PROCESS), 'utf8')
    for (const [id, size] of [['toolu_m4_big', 1.2 * 1024 * 1024], ['toolu_m4_huge', 17 * 1024 * 1024]]) {
      expect(verdict(await lock(W, event('PreToolUse', id, W), ['watch']))).toBe('none')
      writeFileSync(join(W, PROCESS), changed)
      const payload = JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: {}, tool_response: 'x'.repeat(size), cwd: W, tool_use_id: id })
      const post = await lock(W, payload, ['watch'])
      expect([id, verdict(post), post.stderr]).toEqual([id, 'refused', expect.stringMatching(/^agent-lock: a judge file changed during this call/)])
      expect(readFileSync(join(W, PROCESS), 'utf8')).toBe(original)
    }
  }, 60_000)
})

describe('the judge-file watch in story worktrees (R13)', () => {
  it('the story that lists a judge path may change it in its worktree; another story may not', async () => {
    const repo = kitRepo()
    const story = (files) => `# Story\n\n## Goal\n\nx\n\n## Files\n\n${files}\n\n## Test Evidence\n\nN/A\n`
    g(repo, 'switch', '-q', '-c', 'feature/epic-7-lock', 'main')
    put(repo, 'docs/epics/7-lock/stories/STORY-7.1-own.md', story('- Modify: `.github/workflows/ci.yml`'))
    put(repo, 'docs/epics/7-lock/stories/STORY-7.2-other.md', story('- Modify: `src/a.ts`'))
    g(repo, 'add', '-A')
    g(repo, 'commit', '-q', '-m', 'epic 7 plan')
    g(repo, 'switch', '-q', 'feature/x')
    const root = scratch('lock-interp-wt-')
    const own = join(root, 'own')
    const other = join(root, 'other')
    g(repo, 'worktree', 'add', '-q', '-b', 'story/7.1-own', own, 'feature/epic-7-lock')
    g(repo, 'worktree', 'add', '-q', '-b', 'story/7.2-other', other, 'feature/epic-7-lock')
    const ownCall = await call(repo, `printf 'on: pull_request\\n' > .github/workflows/ci.yml`, { cwd: own })
    expect(verdict(ownCall)).toBe('none')
    expect(readFileSync(join(own, '.github/workflows/ci.yml'), 'utf8')).toBe('on: pull_request\n')
    const otherCall = await call(repo, `printf 'on: pull_request\\n' > .github/workflows/ci.yml`, { cwd: other })
    expect(verdict(otherCall)).toBe('refused')
    expect(readFileSync(join(other, '.github/workflows/ci.yml'), 'utf8')).toBe('on: push\n')
    // from a story worktree, the main checkout's judge files are watched too
    const reach = await call(repo, `printf '{}' > '${join(repo, PROCESS)}'`, { cwd: other })
    expect(verdict(reach)).toBe('refused')
    expect(readFileSync(join(repo, PROCESS), 'utf8')).not.toBe('{}')
  }, 120_000)
})
