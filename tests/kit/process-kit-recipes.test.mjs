/**
 * process-kit-recipes.test.mjs — story 106.8: the recipes in `kit/core/docs/workflow/recipes/` (a story database on
 * Supabase, a Playwright progress reporter, the port check, the lease check) and the example reporter.
 *
 * A recipe is an example a repo copies, so each value it quotes is tested as a repo would use it: every JSON block is
 * written to a temporary repo's `.saen/process.json` and `node .saen/opt-in.mjs check` reads it; the two database
 * hooks run through the real `run-ledger.mjs db-up` and `finish` with a stand-in `psql` that writes down its
 * arguments; the template script runs with the same stand-in; the port check runs with a stand-in `docker` that runs
 * the container's script on this computer, against a port that listens and a port that does not; the reporter is
 * driven with plain objects (the Playwright API is never loaded) and a fake system. No container, database or browser
 * is started, and nothing reads or writes the real state folder.
 *
 * The private names are checked by `scripts/check-public-safe.mjs` with the names file, not here; this test runs the
 * public rules of that script over the recipes.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { checkFiles } from '../../scripts/check-public-safe.mjs'

const REPO = join(__dirname, '..', '..')
const RECIPES = join(REPO, 'kit', 'core', 'docs', 'workflow', 'recipes')
const SAEN = join(REPO, 'kit', 'core', '.saen')
const OPT_IN = join(SAEN, 'opt-in.mjs')
const RUN_LEDGER = join(SAEN, 'run-ledger.mjs')
// kit 1.9.2 (story 113.7, DW-6): the stack pool handover note, moved here so settings.md keeps to its stage-file cap
const FILES = ['story-database-supabase.md', 'playwright-progress.md', 'progress-reporter.mjs', 'stack-port-check.md', 'stack-pool.md', 'review-order.md']
const MARKDOWN = FILES.filter((name) => name.endsWith('.md'))
const BLOCKED = (port) => `port ${port}: a container cannot reach it on the host (a firewall may drop container traffic)`

const made = []
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-recipes-')))
  made.push(dir)
  return dir
}
const read = (name) => (existsSync(join(RECIPES, name)) ? readFileSync(join(RECIPES, name), 'utf8') : '')
const which = (name) => spawnSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim()
const GIT = which('git')

/** The code blocks of one language in a Markdown text, each as its text. */
const blocks = (md, lang) => [...md.matchAll(new RegExp('```' + lang + '\\n([\\s\\S]*?)```', 'g'))].map((m) => m[1])
/** The text of the section that starts at the `## ` heading `title`, up to the next `## ` heading. */
const section = (md, title) => {
  const from = md.indexOf(`\n## ${title}\n`)
  if (from === -1) return ''
  const next = md.indexOf('\n## ', from + 4)
  return md.slice(from, next === -1 ? undefined : next)
}
/** The settings object of each JSON block of a text. */
const settingsOf = (md) => blocks(md, 'json').map((text) => JSON.parse(text))
/** A temporary git repo whose `.saen/process.json` holds `settings`. */
function repo(settings) {
  const dir = temp()
  expect(spawnSync(GIT, ['-c', 'init.defaultBranch=main', 'init', '-q'], { cwd: dir }).status).toBe(0)
  mkdirSync(join(dir, '.saen'))
  writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify(settings))
  return dir
}
/** What `node .saen/opt-in.mjs check` says about `settings`: { status, stdout, stderr }. */
function check(settings) {
  const dir = repo(settings)
  const r = spawnSync(process.execPath, [OPT_IN, 'check'], { cwd: dir, env: { PATH: dirname(GIT), HOME: dir }, encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}
const GOOD = { status: 0, stdout: 'ok: the settings are good\n', stderr: '' }
/** A folder holding stand-in programs: each name to its bash body; the arguments are written in [ ] to $LOG. */
function bin(programs) {
  const dir = join(temp(), 'bin')
  mkdirSync(dir)
  symlinkSync(GIT, join(dir, 'git'))
  for (const [name, body] of Object.entries(programs)) {
    writeFileSync(join(dir, name), `#!/bin/bash\n{ for a in "$@"; do printf '[%s]' "$a"; done; echo; } >> "$LOG"\n${body}\n`)
    chmodSync(join(dir, name), 0o755)
  }
  return dir
}
const lines = (path) => (existsSync(path) ? readFileSync(path, 'utf8').trimEnd().split('\n') : [])

describe('DW-4: the recipes are six files within the limits, with no product name', () => {
  it('the folder holds the six files, each at most 350 lines, 30,720 bytes and 120 characters a line', () => {
    expect(readdirSync(RECIPES).sort()).toEqual([...FILES].sort())
    for (const name of FILES) {
      const text = read(name)
      expect(text.split('\n').length - 1, `${name} lines`).toBeLessThanOrEqual(350)
      expect(Buffer.byteLength(text), `${name} bytes`).toBeLessThanOrEqual(30720)
      const long = text.split('\n').flatMap((line, i) => (line.length > 120 ? [`${name}:${i + 1} is ${line.length} characters`] : []))
      expect(long).toEqual([])
    }
  })

  it('the public rules of check-public-safe.mjs find nothing in the recipes', () => {
    const files = FILES.map((name) => ({ path: `recipes/${name}`, content: Buffer.from(read(name)) }))
    expect(files.every((file) => file.content.length > 0)).toBe(true)
    expect(checkFiles(files)).toEqual([])
  })

  it('every JSON value a recipe quotes passes opt-in.mjs check as written', () => {
    for (const name of MARKDOWN) {
      const found = blocks(read(name), 'json')
      if (name !== 'playwright-progress.md' && name !== 'review-order.md') expect(found.length, `${name} quotes a value`).toBeGreaterThan(0)
      for (const text of found) expect(check(JSON.parse(text)), `${name}: ${text.slice(0, 60)}`).toEqual(GOOD)
    }
  })
})

describe('DW-1: the story database recipe', () => {
  const md = read('story-database-supabase.md')
  const hooks = settingsOf(md).find((s) => s.commands?.storyDbUp)?.commands ?? {}

  it('storyDbUp copies a template inside the stack and storyDbDown drops with FORCE, each with {story} and {port} only', () => {
    expect(hooks.storyDbUp).toContain('CREATE DATABASE "story_{story}" TEMPLATE story_base')
    expect(hooks.storyDbDown).toContain('DROP DATABASE IF EXISTS "story_{story}" WITH (FORCE)')
    for (const text of [hooks.storyDbUp, hooks.storyDbDown]) {
      expect(text).toContain('{port}')
      expect([...text.matchAll(/\{[A-Za-z_]+\}/g)].map((m) => m[0]).sort()).toEqual(['{port}', '{story}'])
    }
  })

  it('db-up and finish run the hooks: the story database is created from the template and dropped, as bash runs them', () => {
    const dir = repo({ optIn: { runLedger: true }, commands: hooks })
    const log = join(temp(), 'psql.log')
    const env = { PATH: bin({ psql: 'exit 0' }), HOME: dir, SAEN_STATE_DIR: join(temp(), 'state'), LOG: log }
    const ledger = (...args) => spawnSync(process.execPath, [RUN_LEDGER, ...args], { cwd: dir, env, encoding: 'utf8' })
    const up = ledger('db-up', '--story', '106.8', '--port', '54322')
    expect(up.stdout, up.stderr).toContain('database for story 106.8: up')
    expect(lines(log)).toEqual(['[postgres://postgres:postgres@127.0.0.1:54322][-c][CREATE DATABASE "story_106.8" TEMPLATE story_base]'])
    const down = ledger('finish', '--story', '106.8')
    expect(down.stdout, down.stderr).toContain('database for story 106.8: dropped')
    expect(lines(log)[1]).toBe('[postgres://postgres:postgres@127.0.0.1:54322][-c][DROP DATABASE IF EXISTS "story_106.8" WITH (FORCE)]')
  })

  it('says the template is made once per stack, shows the script, and says the recipe is optional', () => {
    expect(md).toMatch(/optional/i)
    expect(md).toMatch(/once per stack/i)
    expect(md).toContain('story_base')
    expect(md).toContain('ALLOW_CONNECTIONS')
  })

  const script = blocks(md, 'bash').find((text) => text.startsWith('#!/bin/bash\n')) ?? ''
  /** Runs the template script with a stand-in psql that writes its arguments and its input down. */
  function makeTemplate(args, failOnInput = false) {
    const dir = temp()
    writeFileSync(join(dir, 'story-base.sh'), script)
    const log = join(dir, 'psql.log')
    const input = join(dir, 'psql.input')
    const body = 'in=$(cat); printf "%s\\n" "$in" >> "$INPUT"; if [ -n "$in" ] && [ "$FAIL_ON_INPUT" = true ]; then exit 1; fi'
    const env = { PATH: `${bin({ psql: body })}:/usr/bin:/bin`, LOG: log, INPUT: input, FAIL_ON_INPUT: String(failOnInput) }
    const r = spawnSync('/bin/bash', [join(dir, 'story-base.sh'), ...args], { cwd: dir, encoding: 'utf8', env })
    return { r, calls: lines(log), input: existsSync(input) ? readFileSync(input, 'utf8') : '' }
  }

  it('the template script is valid bash and takes one port', () => {
    expect(script.startsWith('#!/bin/bash\n')).toBe(true)
    expect(spawnSync('/bin/bash', ['-n'], { input: script, encoding: 'utf8' })).toMatchObject({ status: 0, stderr: '' })
    expect(makeTemplate([]).r.status).not.toBe(0)
  })

  it('the template script ends the connections to the main database, copies it, locks the copy, and always opens the main database again', () => {
    const { r, calls, input } = makeTemplate(['54322'])
    expect(r.status, r.stderr).toBe(0)
    expect(calls[0]).toMatch(/^\[-h\]\[127\.0\.0\.1\]\[-p\]\[54322\]\[-U\]\[supabase_admin\]\[-d\]\[template1\]/)
    const order = ['ALLOW_CONNECTIONS false', 'pg_terminate_backend', 'DROP DATABASE IF EXISTS "story_base" WITH (FORCE)', 'CREATE DATABASE "story_base" TEMPLATE "postgres"', 'IS_TEMPLATE true ALLOW_CONNECTIONS false']
    const at = order.map((part) => input.indexOf(part))
    expect(at, `${order.join(' < ')} in the SQL`).toEqual([...at].sort((a, b) => a - b))
    expect(at.every((n) => n >= 0)).toBe(true)
    expect(calls.at(-1)).toContain('ALTER DATABASE "postgres" WITH ALLOW_CONNECTIONS true')
    const failed = makeTemplate(['54322'], true)
    expect(failed.r.status).not.toBe(0)
    expect(failed.calls.at(-1)).toContain('ALTER DATABASE "postgres" WITH ALLOW_CONNECTIONS true')
  })
})

/** The reporter module, loaded from the recipe folder ({} while the file is missing, so each test fails by itself). */
const reporterModule = await import(pathToFileURL(join(RECIPES, 'progress-reporter.mjs')).href).catch(() => ({}))
const Reporter = reporterModule.default
const suiteOf = (n) => ({ allTests: () => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, retries: 0, expectedStatus: 'passed' })) })
const ended = (id, status, extra = {}) => [{ id, retries: 0, expectedStatus: 'passed', ...extra.test }, { status, retry: 0, ...extra.result }]
/** A fake system: a clock the test moves, the calls written down, and what write or rename throws. */
function fake(env = { SAEN_PROGRESS_FILE: '/state/progress/lease-1.txt' }) {
  const s = { time: 10_000, calls: [], said: [], fail: null, env }
  s.system = {
    env: () => s.env,
    now: () => s.time,
    write: (path, text) => { s.calls.push(['write', path, text]); if (s.fail === 'write') throw new Error('disk full') },
    rename: (from, to) => { s.calls.push(['rename', from, to]); if (s.fail === 'rename') throw new Error('no folder') },
    remove: (path) => s.calls.push(['remove', path]),
    err: (text) => s.said.push(text),
  }
  return s
}
const lastLine = (s) => s.calls.filter((c) => c[0] === 'write').at(-1)?.[2]

describe('DW-2: progress-reporter.mjs', () => {
  it('is a class that imports nothing from Playwright: only node: modules, and it prints no output of its own', () => {
    expect(typeof Reporter).toBe('function')
    const specifiers = [...read('progress-reporter.mjs').matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1])
    expect(specifiers.every((name) => name.startsWith('node:'))).toBe(true)
    expect(new Reporter({}, fake().system).printsToStdio()).toBe(false)
  })

  it('writes `<done> of <total> tests, <failed> failed` at onBegin, onTestEnd and onEnd, whole: a draft, then a rename', () => {
    const s = fake()
    const reporter = new Reporter({}, s.system)
    reporter.onBegin({}, suiteOf(3))
    expect(s.calls).toEqual([['write', expect.stringMatching(/^\/state\/progress\/lease-1\.txt\..+/), '0 of 3 tests, 0 failed\n'], ['rename', s.calls[0][1], '/state/progress/lease-1.txt']])
    expect(s.calls[0][1]).not.toBe('/state/progress/lease-1.txt')
    s.time += 1000
    reporter.onTestEnd(...ended('t0', 'passed'))
    expect(lastLine(s)).toBe('1 of 3 tests, 0 failed\n')
    s.time += 1000
    reporter.onTestEnd(...ended('t1', 'failed'))
    expect(lastLine(s)).toBe('2 of 3 tests, 1 failed\n')
    reporter.onEnd({ status: 'failed' })
    expect(lastLine(s)).toBe('2 of 3 tests, 1 failed\n')
    expect(s.said).toEqual([])
  })

  it('onTestEnd writes at most once a second; onEnd always writes the whole count', () => {
    const s = fake()
    const reporter = new Reporter({}, s.system)
    reporter.onBegin({}, suiteOf(5))
    s.time += 400
    reporter.onTestEnd(...ended('t0', 'passed'))
    s.time += 400
    reporter.onTestEnd(...ended('t1', 'passed'))
    expect(s.calls.filter((c) => c[0] === 'write')).toHaveLength(1) // only onBegin's
    s.time += 200
    reporter.onTestEnd(...ended('t2', 'passed'))
    expect(lastLine(s)).toBe('3 of 5 tests, 0 failed\n')
    reporter.onTestEnd(...ended('t3', 'passed'))
    expect(s.calls.filter((c) => c[0] === 'write')).toHaveLength(2)
    reporter.onEnd({ status: 'passed' })
    expect(lastLine(s)).toBe('4 of 5 tests, 0 failed\n')
  })

  it('a test counts once, when its last attempt ends: a retried failure is not done, a skip and an expected failure are not failed', () => {
    const s = fake()
    const reporter = new Reporter({}, s.system)
    reporter.onBegin({}, suiteOf(4))
    const flaky = { retries: 2 }
    reporter.onTestEnd(...ended('t0', 'failed', { test: flaky, result: { retry: 0 } }))
    reporter.onTestEnd(...ended('t0', 'passed', { test: flaky, result: { retry: 1 } }))
    reporter.onTestEnd(...ended('t1', 'skipped'))
    reporter.onTestEnd(...ended('t2', 'failed', { test: { expectedStatus: 'failed' } }))
    reporter.onTestEnd(...ended('t3', 'timedOut', { test: flaky, result: { retry: 2 } }))
    reporter.onEnd({ status: 'failed' })
    expect(lastLine(s)).toBe('4 of 4 tests, 1 failed\n')
    const again = fake()
    const second = new Reporter({}, again.system)
    second.onBegin({}, suiteOf(1))
    again.time += 1000
    second.onTestEnd(...ended('t0', 'failed', { test: flaky, result: { retry: 0 } }))
    expect(lastLine(again)).toBe('0 of 1 tests, 0 failed\n')
  })

  it('without SAEN_PROGRESS_FILE it writes nothing and says nothing', () => {
    for (const env of [{}, { SAEN_PROGRESS_FILE: '' }]) {
      const s = fake(env)
      const reporter = new Reporter({}, s.system)
      reporter.onBegin({}, suiteOf(2))
      s.time += 2000
      reporter.onTestEnd(...ended('t0', 'passed'))
      reporter.onEnd({ status: 'passed' })
      expect(s.calls).toEqual([])
      expect(s.said).toEqual([])
    }
  })

  it('a write error prints one stderr line, once, never throws, and takes the draft away', () => {
    for (const fail of ['write', 'rename']) {
      const s = fake()
      s.fail = fail
      const reporter = new Reporter({}, s.system)
      expect(() => {
        reporter.onBegin({}, suiteOf(2))
        s.time += 2000
        reporter.onTestEnd(...ended('t0', 'passed'))
        reporter.onEnd({ status: 'passed' })
      }).not.toThrow()
      expect(s.said, fail).toHaveLength(1)
      expect(s.said[0]).toMatch(/^progress-reporter: [^\n]+\n$/)
      expect(s.calls.some((c) => c[0] === 'remove')).toBe(true)
    }
  })

  it('with the real file system the file holds exactly one whole line and no draft stays; a missing folder says one line', () => {
    const dir = temp()
    const file = join(dir, 'lease-9.txt')
    const reporter = new Reporter({}, { ...reporterModule.SYSTEM, env: () => ({ SAEN_PROGRESS_FILE: file }) })
    reporter.onBegin({}, suiteOf(2))
    reporter.onTestEnd(...ended('t0', 'passed'))
    reporter.onEnd({ status: 'passed' })
    expect(readFileSync(file, 'utf8')).toBe('1 of 2 tests, 0 failed\n')
    expect(readdirSync(dir)).toEqual(['lease-9.txt'])
    const said = []
    const nope = join(dir, 'nope', 'x.txt')
    const missing = new Reporter({}, { ...reporterModule.SYSTEM, env: () => ({ SAEN_PROGRESS_FILE: nope }), err: (t) => said.push(t) })
    missing.onBegin({}, suiteOf(1))
    missing.onEnd({ status: 'passed' })
    expect(said).toHaveLength(1)
  })
})

describe('DW-3 and DW-6: playwright-progress.md', () => {
  const md = read('playwright-progress.md')
  const config = blocks(md, 'js').find((text) => text.includes('defineConfig')) ?? ''
  const setup = blocks(md, 'js').find((text) => text.includes('require-lease')) ?? ''

  it('shows the one reporter line and a workers value that reads SAEN_CPUS, and says the reporter is an example', () => {
    expect(config).toMatch(/^\s*reporter: \[.*progress-reporter\.mjs.*\],?$/m)
    expect(md).toMatch(/example/i)
    const value = /^\s*workers: (.+),$/m.exec(config)?.[1]
    expect(value).toContain('SAEN_CPUS')
    const workers = (SAEN_CPUS) => new Function('process', `return ${value}`)({ env: SAEN_CPUS === undefined ? {} : { SAEN_CPUS } })
    expect([workers('3'), workers(undefined), workers('x'), workers('0')]).toEqual([3, undefined, undefined, undefined])
  })

  it('every JavaScript block is valid', () => {
    const found = blocks(md, 'js')
    expect(found.length).toBeGreaterThanOrEqual(2)
    found.forEach((text, i) => {
      const file = join(temp(), `block-${i}.mjs`)
      writeFileSync(file, text)
      expect(spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })).toMatchObject({ status: 0, stderr: '' })
    })
  })

  it('the global setup calls node .saen/require-lease.mjs first: a refusal stops the run, a pass lets it go on', () => {
    expect(setup).toContain('.saen/require-lease.mjs')
    const first = setup.split('\n').find((line) => /\w\(/.test(line) && !/^\s*(export|import|\/\/)/.test(line))
    expect(first).toContain('require-lease.mjs')
    for (const [code, status] of [[0, 0], [2, 1]]) {
      const dir = temp()
      mkdirSync(join(dir, '.saen'))
      writeFileSync(join(dir, '.saen', 'require-lease.mjs'), `process.stderr.write('require-lease: stand-in\\n'); process.exit(${code})\n`)
      writeFileSync(join(dir, 'global-setup.mjs'), setup)
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', "const m = await import('./global-setup.mjs'); await m.default()"], { cwd: dir, encoding: 'utf8' })
      expect(r.status, r.stderr).toBe(status)
      expect(r.stderr).toContain('require-lease: stand-in')
    }
  })
})

describe('DW-5: stack-port-check.md', () => {
  const md = read('stack-port-check.md')
  const value = settingsOf(md).find((s) => s.commands?.stackDoctor)?.commands.stackDoctor ?? ''
  const script = blocks(md, 'bash').find((text) => text.startsWith('#!/bin/bash\n')) ?? ''
  const ports = script.match(/\$\(\(\d+ \+ stack\)\)/g) ?? []

  it('the value runs a script of one docker run --rm of a pinned image, with the host name, a 3 s timeout and the blocked-port line', () => {
    expect(value).toBe('bash scripts/stack-port-check.sh {stack}')
    expect(script.match(/docker run --rm/g)).toHaveLength(1)
    expect(script).toContain('--add-host=host.docker.internal:host-gateway')
    expect(script).toMatch(/\btimeout 3\b/)
    expect(script).toContain(BLOCKED('$p'))
    expect(script).toContain("image='IMAGE:TAG@sha256:DIGEST'")
    expect(ports.length).toBeGreaterThanOrEqual(2)
    expect(spawnSync('/bin/bash', ['-n'], { input: script, encoding: 'utf8' })).toMatchObject({ status: 0, stderr: '' })
    expect(md).toMatch(/fill in/i)
    expect(md).toMatch(/optional/i)
    expect(md).toMatch(/host networking/i)
    expect(md).toMatch(/named network/i)
    expect(md).toMatch(/docker bridge/i)
  })

  it.skipIf(which('timeout') === '')('tries each named port: a port that listens passes, one that refuses prints its line and the hook fails', async () => {
    const server = createServer().listen(0, '127.0.0.1')
    await new Promise((resolve) => server.once('listening', resolve))
    const open = server.address().port
    const probe = createServer().listen(0, '127.0.0.1')
    await new Promise((resolve) => probe.once('listening', resolve))
    const shut = probe.address().port
    await new Promise((resolve) => probe.close(resolve))
    // the container's script, run here: the host name becomes this computer
    const dockerBody = 'while [ "$1" != bash ]; do shift; done; shift; name=host.docker.internal; script="${2//$name/127.0.0.1}"; exec bash -c "$script" "${@:3}"'
    const log = join(temp(), 'docker.log')
    /** The value as the doctor runs it for stack 2, in a repo that holds the script with `numbers` for the ports. */
    const run = (numbers) => {
      const dir = temp()
      mkdirSync(join(dir, 'scripts'))
      let at = 0
      writeFileSync(join(dir, 'scripts', 'stack-port-check.sh'), script.replace(/\$\(\(\d+ \+ stack\)\)/g, () => String(numbers[at++])))
      const env = { PATH: `${bin({ docker: dockerBody })}:/usr/bin:/bin`, LOG: log, SAEN_STACK_ID: '2' }
      return spawnSync('/bin/bash', ['-c', value.replaceAll('{stack}', '2')], { cwd: dir, encoding: 'utf8', env })
    }
    expect(run(ports.map(() => open))).toMatchObject({ status: 0, stdout: '', stderr: '' })
    const both = run([open, ...ports.slice(1).map(() => shut)])
    expect(both.status).toBe(1)
    expect(both.stdout.trimEnd().split('\n')).toEqual(ports.slice(1).map(() => BLOCKED(shut)))
    await new Promise((resolve) => server.close(resolve))
    const calls = readFileSync(log, 'utf8').match(/^\[run\].*/gm) // one docker run for each of the two runs
    expect(calls).toHaveLength(2)
    expect(calls[0]).toBe('[run][--rm][--add-host=host.docker.internal:host-gateway][IMAGE:TAG@sha256:DIGEST][bash][-c][')
  })
})

describe('DW-6: the pool stacks section of story-database-supabase.md', () => {
  const md = read('story-database-supabase.md')
  const pool = section(md, 'Pool stacks')
  const values = settingsOf(pool).flatMap((s) => (s.commands?.stackUp ? [s.commands.stackUp] : []))

  it('shows the lease check as the first command of stackUp, and the labels rule 6 counts', () => {
    expect(values.length).toBeGreaterThanOrEqual(1)
    expect(values[0]).toMatch(/^node \.saen\/require-lease\.mjs && \S/)
    expect(pool).toContain('--label saen.stack=$SAEN_STACK_ID')
    expect(pool).toContain('--label saen.lease=$SAEN_LEASE')
    expect(pool).toContain('rule 6')
  })

  /** Runs a stackUp value for stack 3 in a folder whose require-lease.mjs exits `code`; what ran is written to marker.txt. */
  function stackUp(text, code, env = {}) {
    const dir = temp()
    mkdirSync(join(dir, '.saen'))
    mkdirSync(join(dir, 'scripts'))
    writeFileSync(join(dir, '.saen', 'require-lease.mjs'), `import { appendFileSync } from 'node:fs'\nappendFileSync('marker.txt', 'lease-check\\n')\nprocess.exit(${code})\n`)
    writeFileSync(join(dir, 'scripts', 'stack-up.sh'), '#!/bin/bash\necho "up $*" >> marker.txt\n')
    chmodSync(join(dir, 'scripts', 'stack-up.sh'), 0o755)
    const r = spawnSync('/bin/bash', ['-c', text.replaceAll('{stack}', '3')], { cwd: dir, encoding: 'utf8', env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, ...env } })
    return { status: r.status, ran: lines(join(dir, 'marker.txt')) }
  }

  it('a refused lease check stops stackUp before anything starts; a passed one lets it go on', () => {
    expect(stackUp(values[0], 2)).toEqual({ status: 2, ran: ['lease-check'] })
    expect(stackUp(values[0], 0)).toEqual({ status: 0, ran: ['lease-check', 'up 3'] })
  })

  it('holds one stackUp value that always checks the lease: the broker sets SAEN_LEASE on a stack it starts ahead of a run (R49)', () => {
    expect(values).toHaveLength(1)
    expect(pool).toContain('the lease of the waiting run when it starts a stack ahead of one')
    expect(stackUp(values[0], 2, { SAEN_STACK_ID: '3' })).toEqual({ status: 2, ran: ['lease-check'] })
    expect(stackUp(values[0], 2, { SAEN_STACK_ID: '3', SAEN_LEASE: 'lease-1' })).toEqual({ status: 2, ran: ['lease-check'] })
    expect(stackUp(values[0], 2)).toEqual({ status: 2, ran: ['lease-check'] })
    expect(stackUp(values[0], 0, { SAEN_STACK_ID: '3', SAEN_LEASE: 'lease-1' })).toEqual({ status: 0, ran: ['lease-check', 'up 3'] })
    expect(stackUp(values[0], 0)).toEqual({ status: 0, ran: ['lease-check', 'up 3'] })
  })
})
