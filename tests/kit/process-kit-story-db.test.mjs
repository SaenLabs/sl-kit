/**
 * process-kit-story-db.test.mjs — story 104.5: the settings group `broker`, the hooks `commands.storyDbUp` and
 * `commands.storyDbDown`, `run-ledger.mjs db-up`, and what `finish` adds: the down hook and the containers labelled
 * `saen.story=<story>`.
 *
 * Every run of a script here is a real node process in a temporary git repo, with its own state folder
 * (SAEN_STATE_DIR), its own HOME and a PATH that holds only `git` and, when a test wants one, a stand-in `docker`
 * that writes down each argument it gets and answers from the test's script. Nothing here reads or writes the
 * real state folder, and no real container is listed or removed. The hooks are the repo's own text, run by
 * /bin/bash -c as the kit runs every `commands.*`: they only write files in the test's repo.
 *
 * Story 104.8 (DW-3) runs `main` in this process with a test system: its hooks and docker are fakes that write down
 * each call, and its `waitQuiet` is a fake the test ends, so a quiet run of docker can be live or not.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { readCommitSettings, readWorkTreeSettings } from '../../kit/core/.saen/opt-in.mjs'

const REPO = join(__dirname, '..', '..')
const SAEN = join(REPO, 'kit', 'core', '.saen')
const RUN_LEDGER = join(SAEN, 'run-ledger.mjs')
const OPT_IN = join(SAEN, 'opt-in.mjs')
const STORY = '104.5'
const BROKER_DEFAULTS = { reserveCpu: 4, reserveMemGb: 8, caps: 'auto' }
/** The broker values that kit 1.8.0 adds (story 106.5), as the reader returns them when none is set. */
const BROKER_18_DEFAULTS = {
  stacks: { min: 0, max: 'auto', idleStopMin: 20, lean: true },
  idle: { reportMin: 15, stopMin: 30 },
  maxWall: {},
  psi: { holdAvg10: 10, disturbAvg10: 25 },
  commands: [],
  classCpu: { final: 'half-3/4', release: 'half-3/4' },
  stackHoldMinutes: 30,
}
/** The lines of `show` up to and including broker.caps, the last broker line of 1.7.0: the 1.8.0 lines follow it (story 106.5). */
const upToCaps = (stdout) => {
  const lines = stdout.trimEnd().split('\n')
  return lines.slice(0, lines.findIndex((line) => line.startsWith('broker.caps:')) + 1)
}

const made = []
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-story-db-')))
  made.push(dir)
  return dir
}

/** A program's full path: the PATH of a lab holds git alone, so a hook names any other program in full. */
const which = (name) => spawnSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim()
const GIT = which('git')

/** A git repo whose `.saen/process.json` holds `settings`, a state folder, a home and a bin folder with git only. */
function lab(settings = {}) {
  const dir = temp()
  const git = (...args) => spawnSync(GIT, args, { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir } })
  expect(git('-c', 'init.defaultBranch=main', 'init', '-q').status).toBe(0)
  mkdirSync(join(dir, '.saen'))
  writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify(settings))
  const outside = temp()
  const bin = join(outside, 'bin')
  mkdirSync(bin)
  symlinkSync(GIT, join(bin, 'git'))
  const commit = () => {
    git('add', '-A')
    expect(git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'settings').status).toBe(0)
    return git('rev-parse', 'HEAD').stdout.trim()
  }
  return { dir, bin, state: join(outside, 'state'), home: outside, dockerLog: join(outside, 'docker.log'), commit }
}

/** A stand-in docker: it writes each argument in [ ] on one line, then runs `body` (bash) with the arguments. */
function docker(l, body) {
  const path = join(l.bin, 'docker')
  writeFileSync(path, `#!/bin/bash\n{ for a in "$@"; do printf '[%s]' "$a"; done; echo; } >> "$DOCKER_LOG"\n${body}\n`)
  chmodSync(path, 0o755)
}

/** Runs a kit script with node in the lab's repo: { status, stdout, stderr }. */
function node(l, script, args, timeout = 60_000) {
  const env = { PATH: l.bin, HOME: l.home, SAEN_STATE_DIR: l.state, DOCKER_LOG: l.dockerLog }
  const r = spawnSync(process.execPath, [script, ...args], { cwd: l.dir, env, encoding: 'utf8', timeout })
  expect(r.stderr, 'no crash').not.toMatch(/\n\s+at .+:\d+:\d+\)?\n/)
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}
const ledger = (l, args) => node(l, RUN_LEDGER, args)
/** The stdout of a run, without the line that names the state folder. */
const said = (r) => r.stdout.replace(/^state folder: .+\n/, '').replace(/ \(state folder overridden\)$/m, '')
const file = (l, name) => (existsSync(join(l.dir, name)) ? readFileSync(join(l.dir, name), 'utf8') : null)
const dockerCalls = (l) => (existsSync(l.dockerLog) ? readFileSync(l.dockerLog, 'utf8').trimEnd().split('\n') : [])

const ON = { optIn: { runLedger: true } }
const hooks = (up, down) => ({ ...ON, commands: { ...(up !== undefined && { storyDbUp: up }), ...(down !== undefined && { storyDbDown: down }) } })
const UP = `printf 'up %s %s\\n' {story} {port} >> hooks.txt`
const DOWN = `printf 'down %s %s\\n' {story} {port} >> hooks.txt`
const NO_DOCKER_CALLS = 'exit 0' // a stand-in that lists nothing
/** The line finish prints when docker answers: the two labels a container must carry to be removed (R7). */
const labels = (l, repoId = basename(l.dir)) => `containers: label saen.repo=${repoId} and saen.story=${STORY}\n`

// ── DW-1 and DW-4: the broker group ──────────────────────────────────────────

describe('story 104.5, DW-1 and DW-4: the broker group', () => {
  it('missing: the reader returns the defaults, and show prints them right after the workers lines', () => {
    const l = lab({})
    expect(readWorkTreeSettings(l.dir)).toMatchObject({ ok: true, errors: [], settings: { broker: BROKER_DEFAULTS } })
    const shown = node(l, OPT_IN, ['show'])
    expect(shown).toMatchObject({ status: 0, stderr: '' })
    expect(upToCaps(shown.stdout).slice(-5)).toEqual(['workers.max: 4', 'workers.maxLoad: 0.5', 'broker.reserveCpu: 4', 'broker.reserveMemGb: 8', 'broker.caps: auto'])
  })

  it('set: each value is read, on disk and from a commit, and show prints it', () => {
    const broker = { reserveCpu: 0, reserveMemGb: 2.5, caps: 'off' }
    const l = lab({ broker })
    const commit = l.commit()
    expect(readWorkTreeSettings(l.dir).settings.broker).toEqual({ ...broker, ...BROKER_18_DEFAULTS })
    expect(readCommitSettings(commit, l.dir)).toMatchObject({ ok: true, settings: { broker } })
    for (const args of [[], ['--commit', commit]]) {
      const shown = node(l, OPT_IN, ['show', ...args])
      expect(shown).toMatchObject({ status: 0, stderr: '' })
      expect(upToCaps(shown.stdout).slice(-3)).toEqual(['broker.reserveCpu: 0', 'broker.reserveMemGb: 2.5', 'broker.caps: off'])
    }
  })

  it('the check does not depend on this computer: values beyond its CPUs and memory are good (R6)', () => {
    for (const broker of [
      { reserveCpu: 4096, reserveMemGb: 1_000_000, caps: 'auto' },
      { reserveCpu: 0, reserveMemGb: 0, caps: 'off' },
      { reserveCpu: 2, reserveMemGb: 0.25, caps: 'auto' },
    ]) {
      expect(readWorkTreeSettings(lab({ broker }).dir), JSON.stringify(broker)).toMatchObject({ ok: true, settings: { broker } })
    }
  })

  it('opt-in.mjs reads neither the CPUs nor the memory of this computer (R6)', () => {
    const code = readFileSync(OPT_IN, 'utf8').split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n') // not its comments
    expect(code).not.toMatch(/availableParallelism|totalmem|freemem|node:os|os\.cpus/)
  })

  it.each([
    ...[-1, 1.5, '4', null, true, [4]].map((v) => [`reserveCpu ${JSON.stringify(v)}`, { reserveCpu: v }, 'broker.reserveCpu']),
    ...[-1, -0.5, '8', null, false, {}].map((v) => [`reserveMemGb ${JSON.stringify(v)}`, { reserveMemGb: v }, 'broker.reserveMemGb']),
    ...['on', 'AUTO', 'Off', '', true, null].map((v) => [`caps ${JSON.stringify(v)}`, { caps: v }, 'broker.caps']),
    ['an unknown key', { reserveCPU: 2 }, 'broker.reserveCPU'],
  ])('%s is an error: show names it and exits 1, a script that reads settings exits 3', (_, broker, key) => {
    const l = lab({ ...ON, broker })
    const reading = readWorkTreeSettings(l.dir)
    expect(reading.ok).toBe(false)
    expect(reading.errors.join('\n')).toContain(`${key}: `)
    expect(reading.settings.broker).toEqual({ ...BROKER_DEFAULTS, ...BROKER_18_DEFAULTS })
    const shown = node(l, OPT_IN, ['show'])
    expect(shown.status).toBe(1)
    expect(shown.stderr).toContain(`opt-in: ${key}: `)
    expect(upToCaps(shown.stdout).slice(-3)).toEqual(['broker.reserveCpu: 4', 'broker.reserveMemGb: 8', 'broker.caps: auto'])
    const finish = ledger(l, ['finish', '--story', STORY])
    expect(finish.status).toBe(3)
    expect(finish.stderr).toContain('the settings are in error, so nothing was done')
  })

  it('broker is a list: an error', () => {
    expect(readWorkTreeSettings(lab({ broker: [4] }).dir).errors).toEqual(['broker: must be an object, found a list'])
  })

  it('a key nearly one of the group at the top level is an error', () => {
    expect(readWorkTreeSettings(lab({ reserveCpu: 2 }).dir).errors[0]).toMatch(/^reserveCpu: unknown key; the top-level keys are .*broker/)
  })
})

// ── DW-2: the hooks in the settings ──────────────────────────────────────────

describe('story 104.5, DW-2: commands.storyDbUp and commands.storyDbDown in the settings', () => {
  it('missing: null; set: the text as the file has it, {story} and {port} allowed', () => {
    expect(readWorkTreeSettings(lab({}).dir).settings.commands).toMatchObject({ storyDbUp: null, storyDbDown: null })
    const reading = readWorkTreeSettings(lab(hooks(UP, DOWN)).dir)
    expect(reading).toMatchObject({ ok: true, settings: { commands: { storyDbUp: UP, storyDbDown: DOWN } } })
  })

  it.each([
    ['blank', ' '], ['empty', ''], ['a number', 7], ['null', null], ['a list', ['a']], ['a line break', 'a\nb'],
    ['too long', 'x'.repeat(4001)],
  ])('%s is an error', (_, value) => {
    for (const key of ['storyDbUp', 'storyDbDown']) {
      const reading = readWorkTreeSettings(lab({ commands: { [key]: value } }).dir)
      expect(reading.ok).toBe(false)
      expect(reading.errors[0]).toMatch(new RegExp(`^commands\\.${key}: must be text of 1 to 4000 characters`))
    }
  })

  it('a key nearly one of them is an error; any other command is still not checked', () => {
    for (const key of ['story-db-up', 'StoryDbDowns', 'storyDBUp']) {
      expect(readWorkTreeSettings(lab({ commands: { [key]: 'x' } }).dir).errors[0], key).toMatch(new RegExp(`^commands\\.${key}: unknown key, nearly`))
    }
    expect(readWorkTreeSettings(lab({ commands: { storyDbReset: '', verifyPr: '' } }).dir).ok).toBe(true)
  })

  it('a hook given twice is an error', () => {
    const l = lab({})
    writeFileSync(join(l.dir, '.saen', 'process.json'), '{"commands":{"storyDbUp":"a","storyDbUp":"b"}}')
    expect(readWorkTreeSettings(l.dir).errors).toEqual(['commands.storyDbUp: the key is there twice'])
  })
})

// ── DW-2: db-up and the down hook at finish ──────────────────────────────────

describe('story 104.5, DW-2: run-ledger.mjs db-up and finish', () => {
  it('db-up runs the up hook once with {story} and {port}; a second call says it is up; finish runs the down hook', () => {
    const l = lab(hooks(UP, DOWN))
    docker(l, NO_DOCKER_CALLS)
    const up = ledger(l, ['db-up', '--story', STORY, '--port', '5544'])
    expect([up.status, said(up), up.stderr]).toEqual([0, `database for story ${STORY}: up\n`, ''])
    expect(file(l, 'hooks.txt')).toBe(`up ${STORY} 5544\n`)
    const again = ledger(l, ['db-up', '--story', STORY, '--port', '5544'])
    expect([again.status, said(again)]).toEqual([0, `database for story ${STORY}: up already\n`])
    expect(file(l, 'hooks.txt'), 'not run again').toBe(`up ${STORY} 5544\n`)

    const done = ledger(l, ['finish', '--story', STORY])
    expect([done.status, said(done), done.stderr]).toEqual([0, `database for story ${STORY}: dropped\n${labels(l)}0 left running\n`, ''])
    expect(file(l, 'hooks.txt')).toBe(`up ${STORY} 5544\ndown ${STORY} 5544\n`)
    const recorded = readFileSync(join(l.state, 'story-db.jsonl'), 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line))
    expect(recorded).toHaveLength(3)
    expect(recorded[0]).toMatchObject({ story: STORY, port: 5544 })
    expect(recorded.slice(1)).toEqual([{ up: recorded[0].id, ok: true }, { closed: recorded[0].id }])

    const second = ledger(l, ['finish', '--story', STORY])
    expect([second.status, said(second)]).toEqual([0, `${labels(l)}0 left running\n`])
    expect(file(l, 'hooks.txt'), 'the down hook ran once').toBe(`up ${STORY} 5544\ndown ${STORY} 5544\n`)
  })

  it('after a finish, db-up runs the up hook again', () => {
    const l = lab(hooks(UP, DOWN))
    docker(l, NO_DOCKER_CALLS)
    expect(ledger(l, ['db-up', '--story', STORY, '--port', '1']).status).toBe(0)
    expect(ledger(l, ['finish', '--story', STORY]).status).toBe(0)
    expect(ledger(l, ['db-up', '--story', STORY, '--port', '2']).status).toBe(0)
    expect(file(l, 'hooks.txt')).toBe(`up ${STORY} 1\ndown ${STORY} 1\nup ${STORY} 2\n`)
  })

  it('a failing down hook keeps the story from "0 left running", and the next finish tries it again', () => {
    const l = lab(hooks('true', 'echo down >> hooks.txt; exit 4'))
    docker(l, NO_DOCKER_CALLS)
    expect(ledger(l, ['db-up', '--story', STORY]).status).toBe(0)
    const done = ledger(l, ['finish', '--story', STORY])
    expect(done.status).toBe(1)
    expect(said(done)).toBe(`database for story ${STORY}: skipped: commands.storyDbDown failed (exit 4)\n${labels(l)}not done: see the errors above; left running: 1\n`)
    expect(ledger(l, ['finish', '--story', STORY]).status).toBe(1)
    expect(file(l, 'hooks.txt')).toBe('down\ndown\n')
  })

  it('no storyDbDown at finish: the database counts as left running', () => {
    const l = lab(hooks('true'))
    docker(l, NO_DOCKER_CALLS)
    expect(ledger(l, ['db-up', '--story', STORY]).status).toBe(0)
    const done = ledger(l, ['finish', '--story', STORY])
    expect([done.status, said(done)]).toEqual([1, `database for story ${STORY}: skipped: commands.storyDbDown is not set\n${labels(l)}not done: see the errors above; left running: 1\n`])
  })

  it('a failing up hook exits 1, and finish still runs the down hook', () => {
    const l = lab(hooks('echo half > half.txt; exit 7', `${which('rm')} half.txt`))
    docker(l, NO_DOCKER_CALLS)
    const up = ledger(l, ['db-up', '--story', STORY])
    expect(up.status).toBe(1)
    expect(up.stderr).toContain(`run-ledger: commands.storyDbUp failed (exit 7); finish --story ${STORY} runs commands.storyDbDown`)
    const again = ledger(l, ['db-up', '--story', STORY])
    expect(again.status).toBe(1)
    expect(again.stderr).toContain(`the last commands.storyDbUp for story ${STORY} did not end well, or still runs: run finish first`)
    expect(file(l, 'half.txt')).toBe('half\n')
    const done = ledger(l, ['finish', '--story', STORY])
    expect([done.status, said(done)]).toEqual([0, `database for story ${STORY}: dropped\n${labels(l)}0 left running\n`])
    expect(file(l, 'half.txt')).toBeNull()
  })

  it('db-up with no storyDbUp set, or with optIn.runLedger off, does nothing and exits 3', () => {
    const none = ledger(lab(ON), ['db-up', '--story', STORY])
    expect([none.status, none.stderr]).toEqual([3, 'run-ledger: commands.storyDbUp is not set, so nothing was done\n'])
    const off = lab({ commands: { storyDbUp: 'echo x > ran.txt' } })
    expect(ledger(off, ['db-up', '--story', STORY]).status).toBe(3)
    expect(file(off, 'ran.txt')).toBeNull()
  })

  it('a hook with {port} and no --port: exit 2, nothing runs', () => {
    const l = lab(hooks(UP, DOWN))
    const up = ledger(l, ['db-up', '--story', STORY])
    expect([up.status, up.stderr]).toEqual([2, 'run-ledger: commands.storyDbUp holds {port}: give --port\n'])
    expect(file(l, 'hooks.txt')).toBeNull()
    expect(existsSync(join(l.state, 'story-db.jsonl'))).toBe(false)
  })

  it('break-it: a hook with shell metacharacters runs as the settings write it, through /bin/bash -c', () => {
    const text = `echo "a;b|c" > meta.txt; echo $((2+3)) >> meta.txt && printf '%s\\n' '{story}' "$(echo sub)" >> meta.txt # tail`
    const l = lab(hooks(text, 'true'))
    expect(ledger(l, ['db-up', '--story', STORY]).status).toBe(0)
    expect(file(l, 'meta.txt')).toBe(`a;b|c\n5\n${STORY}\nsub\n`)
  })

  it('break-it: the only shell in run-ledger.mjs is the one every kit runner of commands.* uses', () => {
    const code = readFileSync(RUN_LEDGER, 'utf8')
    expect(code.match(/'\/bin\/bash'/g)).toEqual(["'/bin/bash'"])
    expect(code).toContain("spawnSync('/bin/bash', ['-c', command], {")
    expect(readFileSync(join(SAEN, 'local-gate.mjs'), 'utf8')).toContain("spawnSync('/bin/bash', ['-c', command], {")
    expect(code).not.toMatch(/shell: true|(?<![.\w])(?:exec|execSync|execFile|execFileSync|fork)\(/)
  })

  it.each([['../x'], ['a b'], ['x/../y'], [''], ['-1']])('break-it: the story %j is refused with exit 2', (story) => {
    const l = lab(hooks('echo x > ran.txt', 'echo x > ran.txt'))
    for (const command of ['db-up', 'finish']) {
      const r = ledger(l, [command, '--story', story])
      expect(r.status, command).toBe(2)
      expect(r.stderr).toContain('run-ledger: the arguments are missing, unknown or badly shaped')
    }
    expect(file(l, 'ran.txt')).toBeNull()
  })

  it('db-up takes only --story and one --port', () => {
    const l = lab(hooks('true', 'true'))
    for (const args of [[], ['--story', STORY, '--kind', 'db'], ['--story', STORY, '--port', '1', '--port', '2'], ['--story', STORY, '--port', '0'], ['--story', STORY, '--', 'x']]) {
      expect(ledger(l, ['db-up', ...args]).status, args.join(' ')).toBe(2)
    }
  })
})

// ── DW-3: containers labelled with the story ─────────────────────────────────

describe('story 104.5, DW-3: finish removes the containers labelled saen.story', () => {
  const list = (l, repoId = basename(l.dir)) =>
    `[ps][-a][--no-trunc][--filter][label=saen.story=${STORY}][--filter][label=saen.repo=${repoId}][--format][{{.ID}} {{.Names}}]`
  const ID_A = 'a'.repeat(64)
  const ID_B = `${'b'.repeat(63)}c`

  it('lists them with a label filter and removes each, by id, with no shell', () => {
    const l = lab(ON)
    docker(l, `[ "$1" = ps ] && printf '%s db-104\\n%s cache\\n' ${ID_A} ${ID_B}; exit 0`)
    const done = ledger(l, ['finish', '--story', STORY])
    expect([done.status, done.stderr]).toEqual([0, ''])
    expect(said(done)).toBe(`${labels(l)}container ${ID_A.slice(0, 12)} db-104: removed\ncontainer ${ID_B.slice(0, 12)} cache: removed\n0 left running\n`)
    expect(dockerCalls(l)).toEqual([list(l), `[rm][-f][${ID_A}]`, `[rm][-f][${ID_B}]`])
  })

  it('a container that cannot be removed keeps the story from "0 left running"', () => {
    const l = lab(ON)
    docker(l, `[ "$1" = ps ] && printf '%s db-104\\n' ${ID_A}; [ "$1" = rm ] && exit 1; exit 0`)
    const done = ledger(l, ['finish', '--story', STORY])
    expect([done.status, said(done)]).toEqual([1, `${labels(l)}container ${ID_A.slice(0, 12)} db-104: skipped: docker rm failed\nnot done: see the errors above; left running: 1\n`])
  })

  it('a line that is not an id and a name is never handed to docker rm', () => {
    const l = lab(ON)
    docker(l, `[ "$1" = ps ] && printf -- '-rf x\\n../x y\\n'; exit 0`)
    const done = ledger(l, ['finish', '--story', STORY])
    expect(done.status).toBe(1)
    expect(said(done)).toBe(`${labels(l)}containers: docker gave a line that is not a container, so none was removed\nnot done: see the errors above; left running: 0\n`)
    expect(dockerCalls(l)).toEqual([list(l)])
  })

  it('docker missing: finish says so and does not fail', () => {
    const l = lab(ON)
    const done = ledger(l, ['finish', '--story', STORY])
    expect([done.status, said(done), done.stderr]).toEqual([0, 'containers: docker not available\n0 left running\n', ''])
  })

  it('break-it: the daemon down: finish says docker is not available and does not fail', () => {
    const l = lab(ON)
    docker(l, "echo 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock.' >&2; exit 1")
    const done = ledger(l, ['finish', '--story', STORY])
    expect([done.status, said(done)]).toEqual([0, 'containers: docker not available (docker ps ended with exit 1)\n0 left running\n'])
  })

  it('break-it: a docker that never answers is given up after 10 seconds', () => {
    const l = lab(ON)
    docker(l, `exec ${which('sleep')} 120`)
    const begin = performance.now()
    const done = ledger(l, ['finish', '--story', STORY])
    expect(performance.now() - begin).toBeLessThan(40_000)
    expect([done.status, said(done)]).toEqual([0, 'containers: docker not available (no answer in 10 s)\n0 left running\n'])
  }, 60_000)

  it('the database is dropped before the containers are removed', () => {
    const l = lab(hooks('true', 'echo down >> "$DOCKER_LOG"'))
    docker(l, NO_DOCKER_CALLS)
    expect(ledger(l, ['db-up', '--story', STORY]).status).toBe(0)
    expect(ledger(l, ['finish', '--story', STORY]).status).toBe(0)
    expect(dockerCalls(l)).toEqual(['down', list(l)])
  })

  /**
   * A stand-in docker that keeps containers as `id|name|label,label` lines in the file `containers` beside it and
   * lists, as docker does, those that carry every label named by a --filter label=… (R7).
   */
  function labelledDocker(l, rows) {
    writeFileSync(join(l.bin, 'containers'), rows.map((row) => `${row.join('|')}\n`).join(''))
    docker(l, [
      'if [ "$1" = ps ]; then',
      '  want=(); while [ $# -gt 0 ]; do [ "$1" = --filter ] && want+=("${2#label=}"); shift; done',
      '  while IFS="|" read -r id name have; do',
      '    ok=1; for w in "${want[@]}"; do case ",$have," in *",$w,"*) ;; *) ok=0 ;; esac; done',
      '    [ $ok = 1 ] && printf "%s %s\\n" "$id" "$name"',
      '  done < "${0%/*}/containers"',
      'fi',
      'exit 0',
    ].join('\n'))
  }

  it('R7: only a container with both labels, this repo and this story, is removed', () => {
    const l = lab(ON)
    const repo = `saen.repo=${basename(l.dir)}`
    labelledDocker(l, [
      [ID_A, 'both', `saen.story=${STORY},${repo}`],
      [ID_B, 'story-only', `saen.story=${STORY}`],
      ['c'.repeat(64), 'other-repo', `saen.story=${STORY},saen.repo=another`],
      ['d'.repeat(64), 'repo-only', repo],
    ])
    const done = ledger(l, ['finish', '--story', STORY])
    expect([done.status, said(done)]).toEqual([0, `${labels(l)}container ${ID_A.slice(0, 12)} both: removed\n0 left running\n`])
    expect(dockerCalls(l)).toEqual([list(l), `[rm][-f][${ID_A}]`])
  })

  it('R7: the repo id is the top folder\'s name, with any character outside A-Z a-z 0-9 . _ - made a -', () => {
    const l = lab(ON)
    const odd = join(l.dir, '..', `my repo;$(x)é.v2_a-b`)
    rmSync(odd, { recursive: true, force: true })
    spawnSync('/bin/mv', [l.dir, odd])
    const moved = { ...l, dir: odd }
    made.push(odd)
    docker(moved, NO_DOCKER_CALLS)
    const done = ledger(moved, ['finish', '--story', STORY])
    expect([done.status, said(done)]).toEqual([0, `${labels(moved, 'my-repo---x--.v2_a-b')}0 left running\n`])
    expect(dockerCalls(moved)).toEqual([list(moved, 'my-repo---x--.v2_a-b')])
  })

  it('F10: from a linked worktree, the repo id is the main checkout\'s folder name (the shared git folder\'s parent)', () => {
    const l = lab(ON)
    l.commit()
    const wt = join(temp(), 'wt-1.1')
    expect(spawnSync(GIT, ['worktree', 'add', '-q', '-b', 'wt', wt], { cwd: l.dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: l.dir } }).status).toBe(0)
    const linked = { ...l, dir: wt }
    docker(linked, NO_DOCKER_CALLS)
    const done = ledger(linked, ['finish', '--story', STORY])
    expect([done.status, said(done)]).toEqual([0, `${labels(l)}0 left running\n`])
    expect(dockerCalls(linked)).toEqual([list(l)])
  })

  it('N3: in a worktree of a bare repo, the id is the bare repo\'s own folder name (two bare repos in one folder differ)', () => {
    const l = lab(ON)
    l.commit()
    const home = temp()
    const run = (cwd, ...args) => spawnSync(GIT, args, { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: l.home } })
    for (const name of ['proj.git', 'other.git']) {
      expect(run(home, 'clone', '-q', '--bare', l.dir, name).status).toBe(0)
      const wt = join(home, `wt-${name}`)
      expect(run(join(home, name), 'worktree', 'add', '-q', wt, 'main').status).toBe(0)
      const linked = { ...l, dir: wt }
      docker(linked, NO_DOCKER_CALLS)
      rmSync(l.dockerLog, { force: true })
      const done = ledger(linked, ['finish', '--story', STORY])
      expect([done.status, said(done)]).toEqual([0, `${labels(linked, name)}0 left running\n`])
      expect(dockerCalls(linked)).toEqual([list(linked, name)])
    }
  })

  it('N3: in a submodule, the id is the submodule\'s name (the folder under .git/modules), not the super repo\'s', () => {
    const l = lab(ON)
    l.commit()
    const sup = join(temp(), 'super')
    mkdirSync(sup)
    const run = (...args) => spawnSync(GIT, args, { cwd: sup, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: l.home } })
    expect(run('-c', 'init.defaultBranch=main', 'init', '-q').status).toBe(0)
    expect(run('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', l.dir, 'dep_1').status).toBe(0)
    const sub = { ...l, dir: join(sup, 'dep_1') }
    docker(sub, NO_DOCKER_CALLS)
    const done = ledger(sub, ['finish', '--story', STORY])
    expect([done.status, said(done)]).toEqual([0, `${labels(sub, 'dep_1')}0 left running\n`])
    expect(dockerCalls(sub)).toEqual([list(sub, 'dep_1')])
  })

  it('R7: from a subfolder of the repo, the id is still the top folder\'s name', () => {
    const l = lab(ON)
    mkdirSync(join(l.dir, 'sub'))
    docker(l, NO_DOCKER_CALLS)
    const env = { PATH: l.bin, HOME: l.home, SAEN_STATE_DIR: l.state, DOCKER_LOG: l.dockerLog }
    const r = spawnSync(process.execPath, [RUN_LEDGER, 'finish', '--story', STORY], { cwd: join(l.dir, 'sub'), env, encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(0)
    expect(dockerCalls(l)).toEqual([list(l)])
  })
})

// ── story 104.8, DW-3: the container steps wait for docker to be quiet ─────

describe('story 104.8, DW-3: db-up, the down hook and the container removal wait for waitQuiet(docker)', () => {
  const ID_A = 'a'.repeat(64)
  const WAITING = 'run-ledger: waiting for docker to be quiet\n'
  let api
  beforeAll(async () => {
    api = await import(pathToFileURL(RUN_LEDGER).href)
  })

  /** A test system for main: fakes write each call into `calls`; `quiet` is a promise the test ends (null: none live). */
  function world(l, { containers = '', quiet = null, lease } = {}) {
    const w = { calls: [], stdout: '', stderr: '', release: null }
    const gate = quiet === 'live' ? new Promise((done) => (w.release = done)) : quiet
    w.system = {
      ...api.SYSTEM,
      cwd: () => l.dir,
      stateDir: () => l.state,
      lease: () => lease,
      out: (text) => void (w.stdout += text),
      err: (text) => void (w.stderr += text),
      hook: (command) => (w.calls.push(`hook ${command}`), { code: 0, signal: null, error: null }),
      docker: (args) => (w.calls.push(`docker ${args[0]}`), args[0] === 'ps' ? { status: 0, text: containers } : { status: 0, text: '' }),
      waitQuiet: (name) => (w.calls.push(`waitQuiet ${name}`), gate ?? Promise.resolve()),
    }
    return w
  }
  const settle = () => new Promise((done) => setTimeout(done, 600)) // past the 200 ms in which a wait is not said

  it('db-up waits for a live quiet run before the up hook, saying so once', async () => {
    const l = lab(hooks('up', 'down'))
    const w = world(l, { quiet: 'live' })
    const running = api.main(['db-up', '--story', STORY], w.system)
    await settle()
    expect(w.calls).toEqual(['waitQuiet docker'])
    expect(w.stderr).toBe(WAITING)
    w.release()
    expect(await running).toBe(0)
    expect(w.calls).toEqual(['waitQuiet docker', 'hook up'])
    expect(w.stderr).toBe(WAITING)
  })

  it('finish waits once, before the down hook; the containers after it do not wait again', async () => {
    const l = lab(hooks('up', 'down'))
    expect(await api.main(['db-up', '--story', STORY], world(l).system)).toBe(0)
    const w = world(l, { quiet: 'live', containers: `${ID_A} db-104\n` })
    const running = api.main(['finish', '--story', STORY], w.system)
    await settle()
    expect(w.calls).toEqual(['waitQuiet docker'])
    w.release()
    expect(await running).toBe(0)
    expect(w.calls).toEqual(['waitQuiet docker', 'hook down', 'docker ps', 'docker rm'])
    expect(w.stderr).toBe(WAITING)
  })

  it('finish with containers and no database waits after listing them and before removing them', async () => {
    const l = lab(ON)
    const w = world(l, { quiet: 'live', containers: `${ID_A} db-104\n` })
    const running = api.main(['finish', '--story', STORY], w.system)
    await settle()
    expect(w.calls).toEqual(['docker ps', 'waitQuiet docker'])
    w.release()
    expect(await running).toBe(0)
    expect(w.calls).toEqual(['docker ps', 'waitQuiet docker', 'docker rm'])
    expect(w.stderr).toBe(WAITING)
  })

  it('no quiet run live: nothing waits and nothing is said', async () => {
    const l = lab(hooks('up', 'down'))
    const up = world(l)
    expect(await api.main(['db-up', '--story', STORY], up.system)).toBe(0)
    const w = world(l, { containers: `${ID_A} db-104\n` })
    expect(await api.main(['finish', '--story', STORY], w.system)).toBe(0)
    expect([up.stderr, w.stderr]).toEqual(['', ''])
    expect(w.calls).toEqual(['waitQuiet docker', 'hook down', 'docker ps', 'docker rm'])
  })

  it('a finish with no database and no container never asks', async () => {
    const l = lab(ON)
    const w = world(l, { quiet: 'live' })
    expect(await api.main(['finish', '--story', STORY], w.system)).toBe(0)
    expect(w.calls).toEqual(['docker ps'])
    expect(w.stderr).toBe('')
  })

  it('inside a quiet run of docker itself (its SAEN_LEASE), the steps never wait for it', async () => {
    const l = lab(hooks('up', 'down'))
    const id = randomUUID()
    const state = api.openState(world(l).system)
    expect(api.saveOnce(state, `leases/${id}.json`, JSON.stringify({ id, class: 'final', quiet: ['docker'] }))).toBe(true)
    const w = world(l, { quiet: 'live', lease: id })
    expect(await api.main(['db-up', '--story', STORY], w.system)).toBe(0)
    expect(w.calls).toEqual(['hook up'])
    const other = randomUUID() // a lease that is not quiet: it waits
    expect(api.saveOnce(state, `leases/${other}.json`, JSON.stringify({ id: other, class: 'builder', quiet: [] }))).toBe(true)
    const v = world(l, { quiet: Promise.resolve(), lease: other })
    expect(await api.main(['finish', '--story', STORY], v.system)).toBe(0)
    expect(v.calls[0]).toBe('waitQuiet docker')
  })

  it('break-it: a waitQuiet that fails is said, and the step goes on', async () => {
    const l = lab(hooks('up', 'down'))
    const w = world(l, { quiet: Promise.reject(new Error('lease folder unreadable')) })
    expect(await api.main(['db-up', '--story', STORY], w.system)).toBe(0)
    expect(w.calls).toEqual(['waitQuiet docker', 'hook up'])
    expect(w.stderr).toBe('run-ledger: cannot tell whether docker is quiet (lease folder unreadable); going on\n')
  })

  it('SYSTEM.waitQuiet: without broker-names.mjs beside run-ledger.mjs no wait; with it, its waitQuiet(name)', async () => {
    const dir = temp()
    for (const name of ['run-ledger.mjs', 'opt-in.mjs']) copyFileSync(join(SAEN, name), join(dir, name))
    const alone = await import(pathToFileURL(join(dir, 'run-ledger.mjs')).href)
    await expect(alone.SYSTEM.waitQuiet('docker')).resolves.toBeUndefined()
    const other = temp()
    for (const name of ['run-ledger.mjs', 'opt-in.mjs']) copyFileSync(join(SAEN, name), join(other, name))
    writeFileSync(join(other, 'broker-names.mjs'), 'export const asked = []\nexport async function waitQuiet(name) { asked.push(name) }\n')
    const paired = await import(pathToFileURL(join(other, 'run-ledger.mjs')).href)
    await paired.SYSTEM.waitQuiet('docker')
    expect((await import(pathToFileURL(join(other, 'broker-names.mjs')).href)).asked).toEqual(['docker'])
    const broken = temp() // a broker-names.mjs that is there but cannot load is an error, never "no wait"
    for (const name of ['run-ledger.mjs', 'opt-in.mjs']) copyFileSync(join(SAEN, name), join(broken, name))
    writeFileSync(join(broken, 'broker-names.mjs'), 'import "./missing-104-8.mjs"\nexport async function waitQuiet() {}\n')
    const half = await import(pathToFileURL(join(broken, 'run-ledger.mjs')).href)
    await expect(half.SYSTEM.waitQuiet('docker')).rejects.toThrow(/missing-104-8\.mjs/)
  })
})

// ── story 104.8, ruling R16: the real broker-names.mjs beside run-ledger.mjs run as a program ─────────────────
// run-ledger.mjs, run as main, is still in its top-level await when it calls waitQuiet; broker-names.mjs once
// imported ./run-ledger.mjs again for its ledger, which waited for itself: the promise never settled and node ended
// with exit 13. These run both real scripts in their own processes (no fake waitQuiet), and a real broker.mjs run.

describe('story 104.8, R16: db-up with the real broker-names.mjs and a real quiet run of the broker', () => {
  const BROKER = join(SAEN, 'broker.mjs')
  const BROKER_SETTINGS = { broker: { reserveCpu: 0, reserveMemGb: 0, caps: 'off' }, workers: { max: 4, maxLoad: 1 } }
  const AFTER = `if [ -f ended.txt ]; then printf 'up after\\n' >> hooks.txt; else printf 'up before\\n' >> hooks.txt; fi`

  it('no quiet run live: db-up says no wait line, runs the hook and exits 0', () => {
    const l = lab(hooks(UP, DOWN))
    const r = ledger(l, ['db-up', '--story', STORY, '--port', '5544'])
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(said(r)).toBe(`database for story ${STORY}: up\n`)
    expect(file(l, 'hooks.txt')).toBe(`up ${STORY} 5544\n`)
  })

  it('a live `broker.mjs run --quiet docker`: db-up says the wait line, waits, then runs the hook after it ends', async () => {
    const l = lab({ ...hooks(AFTER, DOWN), ...BROKER_SETTINGS })
    l.commit() // the broker reads its settings at HEAD
    const { spawn } = await import('node:child_process')
    const env = { PATH: l.bin, HOME: l.home, SAEN_STATE_DIR: l.state, DOCKER_LOG: l.dockerLog }
    const quiet = spawn(process.execPath, [BROKER, 'run', '--class', 'final', '--cpu', '1', '--mem', '1G', '--quiet', 'docker',
      '--what', 'quiet-104-8', '--', which('bash'), '-c', `${which('sleep')} 3; : > ended.txt`], { cwd: l.dir, env, stdio: ['ignore', 'ignore', 'pipe'] })
    let brokerErr = ''
    quiet.stderr.on('data', (chunk) => (brokerErr += chunk))
    const ended = new Promise((done) => quiet.on('exit', (code) => done(code)))
    try {
      const leaseDir = join(l.state, 'leases')
      const deadline = Date.now() + 30_000
      const quietLive = () => existsSync(leaseDir) && readdirSync(leaseDir).some((name) => name.endsWith('.json')
        && /"quiet":\["docker"\]/.test(readFileSync(join(leaseDir, name), 'utf8')))
      while (!quietLive()) {
        if (Date.now() > deadline || quiet.exitCode !== null) throw new Error(`the quiet run did not start: ${brokerErr}`)
        await new Promise((done) => setTimeout(done, 20))
      }
      const asked = performance.now()
      const r = await new Promise((done) => {
        const up = spawn(process.execPath, [RUN_LEDGER, 'db-up', '--story', STORY], { cwd: l.dir, env, stdio: ['ignore', 'pipe', 'pipe'] })
        let stdout = ''
        let stderr = ''
        up.stdout.on('data', (chunk) => (stdout += chunk))
        up.stderr.on('data', (chunk) => (stderr += chunk))
        up.on('exit', (status) => done({ status, stdout, stderr }))
      })
      expect(r.stderr).toBe('run-ledger: waiting for docker to be quiet\n')
      expect(r.status).toBe(0)
      expect(said(r)).toBe(`database for story ${STORY}: up\n`)
      expect(file(l, 'hooks.txt')).toBe('up after\n')
      expect(performance.now() - asked).toBeGreaterThan(1_000)
      expect(await ended).toBe(0)
    } finally {
      if (quiet.exitCode === null) quiet.kill('SIGKILL')
    }
  }, 60_000)
})
