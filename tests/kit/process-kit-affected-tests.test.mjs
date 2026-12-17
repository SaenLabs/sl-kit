/**
 * process-kit-affected-tests.test.mjs — story 102.2: the tests a change reaches, `kit/core/.saen/affected-tests.mjs`.
 *
 * Each test makes a throwaway git repo (an empty home folder, so no real git config is read), writes the files it
 * needs, commits them, and runs the script there with a list of paths or --base. DW-5 runs on this repo's own tree.
 *
 * KIT_AFFECTED_TESTS_SCRIPT can name another copy of the script (to show these tests failing on a missing one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_AFFECTED_TESTS_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'affected-tests.mjs')
const SUMMARY = /^affected-tests: \d+ tests for \d+ changed files \(\d+ placed by their group, \d+ reached by no test\)$/

// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
afterAll(() => {
  for (const d of scratch) {
    spawnSync('chmod', ['-R', 'u+rwX', d])
    rmSync(d, { recursive: true, force: true })
  }
})
function temp(prefix = 'kit-affected-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

const HOME = temp('kit-affected-home-')
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']
const GIT_PATH = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
const BIN = temp('kit-affected-bin-')
symlinkSync(GIT_PATH, join(BIN, 'git'))
const ENV = { PATH: BIN, HOME, XDG_CONFIG_HOME: HOME, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' }

function git(dir, ...args) {
  const r = spawnSync('git', [...IDENTITY, '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: ENV })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

function write(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
}

/** A repo on branch `main` with `files` committed; `root` is its parent folder (also a scratch folder). */
function repo(files, { inside = false } = {}) {
  const root = temp()
  const dir = inside ? join(root, 'repo') : root
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  write(dir, files)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'base')
  return { dir, root }
}

function run(cwd, args, env = ENV) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', env })
  const lines = r.stdout.split('\n').filter((l) => l !== '')
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, lines, tests: lines.filter((l) => !l.startsWith('affected-tests:')) }
}

// ── DW-1 imports ─────────────────────────────────────────────────────────────

describe('affected-tests: imports', () => {
  it('DW-1: a re-export, a dynamic import, a require and an index.ts each reach the test that imports them, and no other test', () => {
    const { dir } = repo({
      'tests/one.test.mjs': "import { a } from '../src/a.mjs'\n",
      'tests/two.test.ts': "import { e } from '../src/e'\n",
      'tests/other.test.mjs': "import { z } from '../src/z.mjs'\n",
      'src/a.mjs': "export { b as a } from './b.mjs'\n",
      'src/b.mjs': "export const b = 1\nawait import('./c.mjs')\nconst d = require('./d.cjs')\n",
      'src/c.mjs': 'export {}\n',
      'src/d.cjs': 'module.exports = {}\n',
      'src/e/index.ts': 'export const e = 1\n',
      'src/z.mjs': 'export const z = 1\n',
    })
    for (const changed of ['src/b.mjs', 'src/c.mjs', 'src/d.cjs']) {
      const r = run(dir, [changed])
      expect(r.status, r.stderr).toBe(0)
      expect(r.tests).toEqual(['tests/one.test.mjs'])
    }
    const r = run(dir, ['src/e/index.ts'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.tests).toEqual(['tests/two.test.ts'])
  })
})

// ── DW-2 scripts by path ─────────────────────────────────────────────────────

describe('affected-tests: scripts named by path', () => {
  it('DW-2: node scripts/x.mjs, bash scripts/y.sh and join(ROOT, .saen, z.mjs) reach the test, and z.mjs reaches w.mjs', () => {
    const { dir } = repo({
      'tests/run.test.mjs': [
        "spawnSync('node', ['scripts/x.mjs'])",
        "spawnSync('bash', ['scripts/y.sh'])",
        "const z = join(ROOT, '.saen', 'z.mjs')",
        '',
      ].join('\n'),
      'tests/quiet.test.mjs': 'export const quiet = 1\n',
      'scripts/x.mjs': 'export {}\n',
      'scripts/y.sh': 'echo y\n',
      '.saen/z.mjs': "import { w } from './w.mjs'\n",
      '.saen/w.mjs': 'export const w = 1\n',
    })
    for (const changed of ['scripts/x.mjs', 'scripts/y.sh', '.saen/z.mjs', '.saen/w.mjs']) {
      const r = run(dir, [changed])
      expect(r.status, r.stderr).toBe(0)
      expect(r.tests).toEqual(['tests/run.test.mjs'])
    }
  })
})

// ── DW-3 byte copies ─────────────────────────────────────────────────────────

describe('affected-tests: byte copies', () => {
  it('DW-3: a test that reads only a byte copy of the kit file is listed; one byte different at the base is no copy', () => {
    const body = 'export const c = 1\n'
    const same = repo({
      'kit/core/.saen/c.mjs': body,
      'tests/fixtures/copy.mjs': body,
      'tests/copy.test.mjs': "const text = readFileSync(join(__dirname, 'fixtures', 'copy.mjs'), 'utf8')\n",
    })
    writeFileSync(join(same.dir, 'kit/core/.saen/c.mjs'), 'export const c = 2\n')
    const r = run(same.dir, ['kit/core/.saen/c.mjs'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.tests).toEqual(['tests/copy.test.mjs'])

    const other = repo({
      'kit/core/.saen/c.mjs': body,
      'tests/fixtures/copy.mjs': body.replace('1', '3'),
      'tests/copy.test.mjs': "const text = readFileSync(join(__dirname, 'fixtures', 'copy.mjs'), 'utf8')\n",
    })
    writeFileSync(join(other.dir, 'kit/core/.saen/c.mjs'), 'export const c = 2\n')
    const o = run(other.dir, ['kit/core/.saen/c.mjs'])
    expect(o.status, o.stderr).toBe(1) // nothing selected and a code file changed (DW-3 of story 106.15)
    expect(o.tests).toEqual([])
    expect(o.stderr).toContain('affected-tests: no test reaches kit/core/.saen/c.mjs')
  })
})

// ── DW-4 cannot place ────────────────────────────────────────────────────────

describe('affected-tests: a file it cannot place lists its group', () => {
  const files = {
    'svc/tests/test_a.py': 'def test_a(): pass\n',
    'svc/tests/b_test.py': 'def test_b(): pass\n',
    'svc/app/m.py': 'x = 1\n',
    'web/x.test.mjs': 'export {}\n',
    'tools/gen.py': 'x = 2\n',
    'top.test.mjs': 'export {}\n',
  }

  it('DW-4: a Python file no test names lists every test under svc/ and nothing else, and stderr names it', () => {
    const { dir } = repo(files)
    const r = run(dir, ['svc/app/m.py'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.tests).toEqual(['svc/tests/b_test.py', 'svc/tests/test_a.py'])
    expect(r.stderr).toContain('affected-tests: cannot place svc/app/m.py (its imports are not followed): its group svc/ is listed')
    expect(r.lines.at(-1)).toBe('affected-tests: 2 tests for 1 changed files (1 placed by their group, 0 reached by no test)')
  })

  it('DW-4: a file with no test in any folder above it lists every test in the repo', () => {
    const { dir } = repo(files)
    const r = run(dir, ['tools/gen.py'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.tests).toEqual(['svc/tests/b_test.py', 'svc/tests/test_a.py', 'top.test.mjs', 'web/x.test.mjs'])
    expect(r.stderr).toContain('its group ./ is listed')
  })

  it('DW-4: a file it cannot read (mode 000, a FIFO, 2 MiB, not UTF-8) lists its group, never zero tests', () => {
    const { dir } = repo(files)
    write(dir, { 'web/locked.mjs': 'export {}\n', 'web/big.mjs': 'x'.repeat(2 * 1024 * 1024) })
    chmodSync(join(dir, 'web/locked.mjs'), 0o000)
    writeFileSync(join(dir, 'web/bin.mjs'), Buffer.from([0xff, 0xfe, 0x00, 0x80]))
    expect(spawnSync('mkfifo', [join(dir, 'web/pipe.mjs')]).status).toBe(0)
    const whys = { 'web/locked.mjs': 'unreadable', 'web/pipe.mjs': 'not a regular file', 'web/big.mjs': 'over 1 MiB', 'web/bin.mjs': 'not UTF-8' }
    for (const [path, why] of Object.entries(whys)) {
      const r = run(dir, [path])
      expect(r.status, r.stderr).toBe(0)
      expect(r.tests).toEqual(['web/x.test.mjs'])
      expect(r.stderr).toContain(`affected-tests: cannot place ${path} (${why}): its group web/ is listed`)
    }
  })
})

// ── DW-5 the two Epic 101 regressions, on this repo ──────────────────────────

describe("affected-tests: Epic 101's two regressions on this repo's own tree", () => {
  const here = (path) => run(REPO, [path], process.env)

  it('DW-5: process-kit-check.mjs lists the command-guard test', () => {
    const r = here('kit/core/.saen/process-kit-check.mjs')
    expect(r.status, r.stderr).toBe(0)
    expect(r.tests).toContain('tests/kit/process-kit-command-guard.test.mjs')
  })

  it('DW-5: agent-lock.mjs and the sl-pr-review skill each list the agent-lock test, which still holds the N1 test', () => {
    const lock = here('kit/guard/.saen/agent-lock.mjs')
    expect(lock.status, lock.stderr).toBe(0)
    expect(lock.tests).toContain('tests/kit/process-kit-agent-lock.test.mjs')
    const skill = here('kit/skills/.claude/skills/sl-pr-review/SKILL.md')
    expect(skill.status, skill.stderr).toBe(0)
    expect(skill.tests).toContain('tests/kit/process-kit-agent-lock.test.mjs')
    const text = readFileSync(join(REPO, 'tests/kit/process-kit-agent-lock.test.mjs'), 'utf8')
    expect(text).toContain("N1: the kit's own PR skills' fetch lines are allowed")
  })
})

// ── DW-6 --base ──────────────────────────────────────────────────────────────

describe('affected-tests: --base', () => {
  function storyRepo() {
    const made = repo({
      'tests/t1.test.mjs': "import '../lib/one.mjs'\nimport '../lib/two.mjs'\nimport '../lib/three.mjs'\n",
      'tests/t2.test.mjs': "const later = 'lib/later.mjs'\n",
      'lib/one.mjs': 'export {}\n',
      'lib/two.mjs': 'export {}\n',
    })
    const { dir } = made
    git(dir, 'branch', 'base')
    git(dir, 'checkout', '-q', '-b', 'story', 'base')
    write(dir, { 'lib/one.mjs': 'export const one = 1\n' })
    git(dir, 'commit', '-q', '-am', 'story change')
    git(dir, 'checkout', '-q', 'base')
    write(dir, { 'lib/later.mjs': 'export {}\n' })
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'later on base')
    git(dir, 'checkout', '-q', 'story')
    write(dir, { 'lib/two.mjs': 'export const two = 2\n', 'lib/three.mjs': 'export {}\n' })
    return made
  }

  it('DW-6: a committed, an uncommitted and an untracked change are listed; a later base file is not', () => {
    const { dir } = storyRepo()
    const r = run(dir, ['--base', 'base'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.tests).toEqual(['tests/t1.test.mjs'])
    expect(r.lines.at(-1)).toBe('affected-tests: 1 tests for 3 changed files (0 placed by their group, 0 reached by no test)')
  })

  it('DW-6: a bad --base exits 2 with nothing on stdout, and reaches no git command but the name check', () => {
    const { dir } = storyRepo()
    const bin = temp('kit-affected-logbin-')
    const log = join(bin, 'git.log')
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${GIT_PATH}' "$@"\n`, { mode: 0o755 })
    const env = { ...ENV, PATH: bin }
    for (const bad of ['-x', '$(id)', 'HEAD~999', 'no-such-ref']) {
      const r = run(dir, ['--base', bad], env)
      expect(r.status, `${bad}: ${r.stderr}`).toBe(2)
      expect(r.stdout).toBe('')
    }
    const lines = readFileSync(log, 'utf8').split('\n').filter((l) => l !== '')
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) {
      if (line.includes('-x ') || line.endsWith('-x') || line.includes('$(id)')) throw new Error(`reached git: ${line}`)
      if (line.includes('HEAD~999') || line.includes('no-such-ref')) expect(line).toMatch(/ rev-parse --verify --quiet --end-of-options /)
    }
    expect(lines.some((l) => l.includes('HEAD~999'))).toBe(true)
  })
})

// ── DW-7 refusals ────────────────────────────────────────────────────────────

describe('affected-tests: refusals', () => {
  it('DW-7: no arguments, a path outside, a link out, a path nowhere and a newline each exit 2 with one stderr line', () => {
    const { dir, root } = repo({ 'a.test.mjs': 'export {}\n' }, { inside: true })
    writeFileSync(join(root, 'outside.mjs'), 'export {}\n')
    symlinkSync(join(root, 'outside.mjs'), join(dir, 'link.mjs'))
    const nl = `a${String.fromCharCode(10)}b.mjs`
    for (const args of [[], ['../outside.mjs'], [join(root, 'outside.mjs')], ['link.mjs'], ['nowhere.mjs'], [nl]]) {
      const r = run(dir, args)
      expect(r.status, `${JSON.stringify(args)}: ${r.stderr}`).toBe(2)
      expect(r.stdout).toBe('')
      expect(r.stderr.split('\n').filter((l) => l !== '')).toHaveLength(1)
    }
  })
})

// ── DW-8 output ──────────────────────────────────────────────────────────────

describe('affected-tests: output', () => {
  it('DW-8: sorted, each once, from the top folder in any working folder; the summary last; exit 0', () => {
    const { dir } = repo({
      'pkg/z.test.mjs': "import './lib/a.mjs'\nimport './lib/b.mjs'\n",
      'pkg/m.test.mjs': "import './lib/a.mjs'\n",
      'pkg/lib/a.mjs': 'export {}\n',
      'pkg/lib/b.mjs': 'export {}\n',
    })
    const r = run(join(dir, 'pkg', 'lib'), ['a.mjs', 'b.mjs'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.lines).toEqual([
      'pkg/m.test.mjs',
      'pkg/z.test.mjs',
      'affected-tests: 2 tests for 2 changed files (0 placed by their group, 0 reached by no test)',
    ])
    expect(r.lines.at(-1)).toMatch(SUMMARY)
  })

  it('DW-8: --base with no change prints only the zero summary', () => {
    const { dir } = repo({ 'a.test.mjs': 'export {}\n' })
    const r = run(dir, ['--base', 'HEAD'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toBe('affected-tests: 0 tests for 0 changed files (0 placed by their group, 0 reached by no test)\n')
  })

  it('DW-8: a test file whose name holds a control character is never printed: exit 2', () => {
    const { dir } = repo({ 'lib/x.mjs': 'export {}\n' })
    write(dir, { [`bad${String.fromCharCode(1)}.test.mjs`]: "import './lib/x.mjs'\n" })
    const r = run(dir, ['lib/x.mjs'])
    expect(r.status, r.stderr).toBe(2)
    expect(r.stdout).toBe('')
    expect(r.stderr).toContain('control character')
  })
})

// ── DW-9 cycles and files it does not read ───────────────────────────────────

describe('affected-tests: cycles, huge and binary files', () => {
  it('DW-9: an import cycle ends; a 2 MiB file and a binary file a test names are reached and not read', () => {
    const { dir } = repo({
      'c.test.mjs': "import './a.mjs'\nconst big = 'big.mjs'\nconst blob = 'blob.bin'\n",
      'a.mjs': "import './b.mjs'\n",
      'b.mjs': "import './a.mjs'\n",
      'big.mjs': `// ${'y'.repeat(2 * 1024 * 1024)}\n`,
    })
    writeFileSync(join(dir, 'blob.bin'), Buffer.from([0, 1, 2, 0xff, 0xfe]))
    for (const changed of ['b.mjs', 'big.mjs', 'blob.bin']) {
      const r = run(dir, [changed])
      expect(r.status, r.stderr).toBe(0)
      expect(r.tests).toEqual(['c.test.mjs'])
      expect(r.stderr).toBe('')
    }
  })
})

// ── DW-11 the command lines of the rule texts ────────────────────────────────

describe('affected-tests: the command lines the kit texts write', () => {
  it('DW-11: --base <integration branch> by name and --base <the commit before the fix> by full id each exit 0', () => {
    const { dir } = repo({ 'a.test.mjs': "import './a.mjs'\n", 'a.mjs': 'export {}\n' })
    git(dir, 'checkout', '-q', '-b', 'feature/epic-9-x')
    git(dir, 'checkout', '-q', '-b', 'story/9.1-thing')
    const before = git(dir, 'rev-parse', 'HEAD')
    write(dir, { 'a.mjs': 'export const a = 1\n' })
    git(dir, 'commit', '-q', '-am', 'fix')
    for (const base of ['feature/epic-9-x', before]) {
      const r = run(dir, ['--base', base])
      expect(r.status, r.stderr).toBe(0)
      expect(r.lines).toEqual(['a.test.mjs', 'affected-tests: 1 tests for 1 changed files (0 placed by their group, 0 reached by no test)'])
    }
  })
})

// ── DW-13 workspace packages ─────────────────────────────────────────────────

describe('affected-tests: workspace packages', () => {
  const packages = (aJson) => ({
    '.gitignore': 'dist/\n',
    'packages/a/package.json': JSON.stringify(aJson),
    'packages/a/src/index.ts': 'export const a = 1\n',
    'packages/a/src/util.ts': 'export const util = 1\n',
    'packages/a/src/inner.ts': 'export const inner = 1\n',
    'packages/b/package.json': JSON.stringify({ name: '@fx/b' }),
    'packages/b/tests/b.test.ts': "import { a } from '@fx/a'\nimport { util } from '@fx/a/util'\nimport { it } from 'vitest'\nimport fs from 'node:fs'\n",
    'packages/c/package.json': JSON.stringify({ name: '@fx/c' }),
    'packages/c/tests/c.test.ts': "import { it } from 'vitest'\n",
  })
  const A = { name: '@fx/a', exports: { '.': { import: './dist/index.js', types: './src/index.ts' }, './util': './src/util.ts' } }

  it('DW-13: through exports, and through ignored build output to the sources, with pnpm and with npm workspaces', () => {
    const pnpm = repo({ ...packages(A), 'pnpm-workspace.yaml': "packages: ['packages/*']\n" })
    const npm = repo({ ...packages(A), 'package.json': JSON.stringify({ name: 'top', workspaces: ['packages/*'] }) })
    for (const { dir } of [pnpm, npm]) {
      for (const changed of ['packages/a/src/util.ts', 'packages/a/src/inner.ts']) {
        const r = run(dir, [changed])
        expect(r.status, r.stderr).toBe(0)
        expect(r.tests).toEqual(['packages/b/tests/b.test.ts'])
        expect(r.stderr).toBe('')
      }
    }
  })

  it('DW-13: a subpath with no exports key is named, and an unreached file of that package lists the packages/ group', () => {
    const { dir } = repo({
      ...packages({ name: '@fx/a', exports: { '.': './src/index.ts' } }),
      'packages/a/src/other.ts': 'export const other = 1\n',
      'packages/c/tests/c.test.ts': "import { missing } from '@fx/a/missing'\n",
      'pnpm-workspace.yaml': 'packages:\n  - "packages/*"\n',
    })
    const r = run(dir, ['packages/a/src/other.ts'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain("affected-tests: cannot resolve '@fx/a/missing' in packages/c/tests/c.test.ts")
    expect(r.stderr).toContain('its group packages/ is listed')
    expect(r.tests).toEqual(['packages/b/tests/b.test.ts', 'packages/c/tests/c.test.ts'])
    expect(r.stderr).not.toContain('vitest')
    expect(r.stderr).not.toContain('node:fs')
  })

  it('DW-13: a pnpm-workspace.yaml it cannot parse places every unreached changed file by its group', () => {
    const { dir } = repo({ ...packages(A), 'packages/a/src/other.ts': 'export {}\n', 'pnpm-workspace.yaml': 'packages: {bad\n' })
    const r = run(dir, ['packages/a/src/other.ts'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('the workspace list cannot be read')
    expect(r.stderr).toContain('cannot place packages/a/src/other.ts (the workspace list cannot be read): its group packages/ is listed')
    expect(r.tests).toEqual(['packages/b/tests/b.test.ts', 'packages/c/tests/c.test.ts'])
  })
})

// ── DW-14 tsconfig.json paths ────────────────────────────────────────────────

describe('affected-tests: tsconfig.json paths', () => {
  const app = (tsconfig, extra = {}) => ({
    'app/tsconfig.json': tsconfig,
    'app/tests/x.test.ts': "import { x } from '@/lib/x'\n",
    'app/src/lib/x.ts': 'export const x = 1\n',
    'app/src/lib/y.ts': 'export const y = 1\n',
    ...extra,
  })
  const listsX = (dir) => {
    const x = run(dir, ['app/src/lib/x.ts'])
    expect(x.status, x.stderr).toBe(0)
    expect(x.tests).toEqual(['app/tests/x.test.ts'])
    const y = run(dir, ['app/src/lib/y.ts'])
    expect(y.status, y.stderr).toBe(1) // nothing selected and a code file changed (DW-3 of story 106.15)
    expect(y.tests).toEqual([])
    expect(y.stderr).toBe(
      'affected-tests: no test reaches app/src/lib/y.ts\naffected-tests: 0 tests for 1 changed files, 1 of them code; nothing would run\n',
    )
  }

  it('DW-14: baseUrl and paths with a comment and a trailing comma; through extends; and with no baseUrl', () => {
    listsX(repo(app('{\n  // the alias\n  "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"], }, },\n}\n')).dir)
    listsX(
      repo(
        app('{ "extends": "./tsconfig.base.json" }\n', {
          'app/tsconfig.base.json': '{ /* base */ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } } }\n',
        }),
      ).dir,
    )
    listsX(repo(app('{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }\n')).dir)
  })

  it('DW-14: a target outside the top folder is not followed', () => {
    const { dir, root } = repo(app('{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["../../outside/*"] } } }\n'), { inside: true })
    write(root, { 'outside/lib/x.ts': 'export const x = 1\n' })
    const r = run(dir, ['app/src/lib/x.ts'])
    expect(r.status, r.stderr).toBe(1) // nothing selected and a code file changed (DW-3 of story 106.15)
    expect(r.tests).toEqual([])
    expect(r.stderr).toBe(
      'affected-tests: no test reaches app/src/lib/x.ts\naffected-tests: 0 tests for 1 changed files, 1 of them code; nothing would run\n',
    )
  })

  it('DW-14: a tsconfig.json that is not JSON places unreached changed files under its folder by their group', () => {
    const { dir } = repo(app('{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } }\n'))
    const r = run(dir, ['app/src/lib/y.ts'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('cannot read app/tsconfig.json')
    expect(r.stderr).toContain('cannot place app/src/lib/y.ts (app/tsconfig.json cannot be read): its group app/ is listed')
    expect(r.tests).toEqual(['app/tests/x.test.ts'])
  })

  it('DW-14: an alias that only vite.config.ts defines is not followed (the accepted gap)', () => {
    const { dir } = repo({
      'app/vite.config.ts': "export default { resolve: { alias: { '~': '/src' } } }\n",
      'app/tests/x.test.ts': "import { x } from '~/lib/x'\n",
      'app/src/lib/x.ts': 'export const x = 1\n',
    })
    const r = run(dir, ['app/src/lib/x.ts'])
    expect(r.status, r.stderr).toBe(1) // nothing selected and a code file changed (DW-3 of story 106.15)
    expect(r.tests).toEqual([])
    expect(existsSync(join(dir, 'app/vite.config.ts'))).toBe(true)
  })
})

// ── PR fixes (Epic 102 final review) ─────────────────────────────────────────

describe('affected-tests: a .js specifier names its TypeScript source (F3)', () => {
  it('a relative ./x.js import of a .ts, .tsx, .mts or .cts file: a file one import further lists its test', () => {
    const { dir } = repo({
      'pkg/__tests__/check.test.ts': "import { check } from '../src/process/check.js'\nimport { v } from '../src/view.jsx'\n",
      'pkg/src/process/check.ts': "import { seed } from '../lib/epic-seed.js'\nimport { m } from '../lib/m.mjs'\nimport { c } from '../lib/c.cjs'\n",
      'pkg/src/lib/epic-seed.ts': 'export const seed = 1\n',
      'pkg/src/lib/m.mts': 'export const m = 1\n',
      'pkg/src/lib/c.cts': 'export const c = 1\n',
      'pkg/src/view.tsx': "import { w } from './widget.js'\nexport const v = 1\n",
      'pkg/src/widget.tsx': 'export const w = 1\n',
      'pkg/__tests__/other.test.ts': 'export {}\n',
    })
    for (const changed of ['pkg/src/process/check.ts', 'pkg/src/lib/epic-seed.ts', 'pkg/src/lib/m.mts', 'pkg/src/lib/c.cts', 'pkg/src/widget.tsx']) {
      const r = run(dir, [changed])
      expect(r.status, r.stderr).toBe(0)
      expect(r.tests, changed).toEqual(['pkg/__tests__/check.test.ts'])
      expect(r.stderr).toBe('')
    }
  })

  it('a tsconfig.json paths alias with a .js specifier: a file one import further lists its test', () => {
    const { dir } = repo({
      'app/tsconfig.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } } }\n',
      'app/tests/x.test.ts': "import { x } from '@/lib/x.js'\n",
      'app/src/lib/x.ts': "import { far } from '@/other/far.js'\nexport const x = 1\n",
      'app/src/other/far.ts': 'export const far = 1\n',
    })
    for (const changed of ['app/src/lib/x.ts', 'app/src/other/far.ts']) {
      const r = run(dir, [changed])
      expect(r.status, r.stderr).toBe(0)
      expect(r.tests, changed).toEqual(['app/tests/x.test.ts'])
      expect(r.stderr).toBe('')
    }
  })
})

describe('affected-tests: stderr escapes a folder name (F6)', () => {
  it('a tsconfig.json that cannot be read, in a folder whose name holds ESC: both stderr lines print it escaped', () => {
    const folder = `app${String.fromCharCode(27)}[31mRED`
    const { dir } = repo({
      [`${folder}/tsconfig.json`]: '{ not json\n',
      [`${folder}/tests/y.test.ts`]: "import { y } from '@/y'\n",
      [`${folder}/src/z.ts`]: 'export const z = 1\n',
    })
    write(dir, { [`${folder}/src/z.ts`]: 'export const z = 2\n' })
    git(dir, 'commit', '-q', '-am', 'change z')
    const r = run(dir, ['--base', 'HEAD~1'])
    expect(r.stderr).not.toContain(String.fromCharCode(27))
    expect(r.stderr).toContain('cannot read app\\x1b[31mRED/tsconfig.json: changed files under app\\x1b[31mRED/ that no test reaches')
    expect(r.stderr).toContain('cannot place app\\x1b[31mRED/src/z.ts (app\\x1b[31mRED/tsconfig.json cannot be read)')
  })
})

describe('affected-tests: the import pattern is linear (F7)', () => {
  it('a 1 MiB test file of `import` and spaces is read in a few seconds', () => {
    const { dir } = repo({
      'a.test.mjs': `import${' '.repeat(1024 * 1024 - 16)}\n`,
      'a.mjs': 'export {}\n',
    })
    const started = Date.now()
    const r = spawnSync(process.execPath, [SCRIPT, 'a.mjs'], { cwd: dir, encoding: 'utf8', env: ENV, timeout: 10_000 })
    const seconds = (Date.now() - started) / 1000
    expect(r.signal, 'killed at 10 s').toBe(null)
    expect(r.status, r.stderr).toBe(1) // nothing selected and a code file changed (DW-3 of story 106.15)
    expect(r.stdout).toBe('affected-tests: 0 tests for 1 changed files (0 placed by their group, 1 reached by no test)\n')
    expect(seconds).toBeLessThan(5)
  }, 30_000)
})

// ── 106.15 DW-3: an empty list where something must run ──────────────────────

describe('affected-tests: an empty list for a changed code file exits 1 (story 106.15 DW-3)', () => {
  const NOTHING = (m, k) => `affected-tests: 0 tests for ${m} changed files, ${k} of them code; nothing would run`
  const CODE = ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts', 'py', 'go', 'rb', 'rs', 'java', 'kt', 'swift', 'php', 'sql', 'sh', 'bash']

  it('DW-3: a changed code file that no test reaches: exit 1, the list and its summary still on stdout, the new line on stderr', () => {
    const { dir } = repo({ 'a.test.mjs': 'export const t = 1\n', 'lib/x.mjs': 'export const x = 1\n' })
    const r = run(dir, ['lib/x.mjs'])
    expect(r.status, r.stderr).toBe(1)
    expect(r.stdout).toBe('affected-tests: 0 tests for 1 changed files (0 placed by their group, 1 reached by no test)\n')
    expect(r.stderr.split('\n')).toContain(NOTHING(1, 1))
  })

  it('DW-3: Markdown, JSON, YAML, CSS and text files only: an empty list stays exit 0', () => {
    const files = { 'a.test.mjs': 'export const t = 1\n', 'README.md': 'x\n', 'data.json': '{}\n', 'ci.yml': 'a: 1\n', 'site.css': 'a {}\n', 'notes.txt': 'x\n', 'LICENSE': 'x\n' }
    const { dir } = repo(files)
    for (const changed of Object.keys(files).filter((f) => f !== 'a.test.mjs')) {
      const r = run(dir, [changed])
      expect(r.status, `${changed}: ${r.stderr}`).toBe(0)
      expect(r.tests).toEqual([])
      expect(r.stderr).not.toContain('nothing would run')
    }
    const all = run(dir, ['README.md', 'data.json', 'ci.yml', 'site.css', 'notes.txt', 'LICENSE'])
    expect(all.status, all.stderr).toBe(0)
    expect(all.lines.at(-1)).toBe('affected-tests: 0 tests for 6 changed files (0 placed by their group, 6 reached by no test)')
  })

  it('DW-3: data files beside one code file: the line counts both (m changed files, k of them code)', () => {
    const { dir } = repo({ 'a.test.mjs': 'export {}\n', 'README.md': 'x\n', 'data.json': '{}\n', 'lib/x.mjs': 'export const x = 1\n', 'lib/y.ts': 'export const y = 1\n' })
    const one = run(dir, ['README.md', 'data.json', 'lib/x.mjs'])
    expect(one.status, one.stderr).toBe(1)
    expect(one.stderr.split('\n')).toContain(NOTHING(3, 1))
    const two = run(dir, ['README.md', 'lib/x.mjs', 'lib/y.ts'])
    expect(two.status, two.stderr).toBe(1)
    expect(two.stderr.split('\n')).toContain(NOTHING(3, 2))
  })

  it('DW-3: every extension the header lists as code counts, with no test in the repo to place it by', () => {
    for (const ext of CODE) {
      const { dir } = repo({ 'README.md': 'x\n', [`src/f.${ext}`]: 'x\n' })
      const r = run(dir, [`src/f.${ext}`])
      expect(r.status, `${ext}: ${r.stderr}`).toBe(1)
      expect(r.tests).toEqual([])
      expect(r.stderr.split('\n'), ext).toContain(NOTHING(1, 1))
    }
  })

  it('DW-3: a code file the list can place by its group lists those tests, so the list is not empty: exit 0', () => {
    const { dir } = repo({ 'svc/test_a.py': 'def test_a(): pass\n', 'svc/m.py': 'x = 1\n' })
    const r = run(dir, ['svc/m.py'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.tests).toEqual(['svc/test_a.py'])
    expect(r.stderr).not.toContain('nothing would run')
  })

  it('DW-3: a changed code file that a test reaches: exit 0, as before', () => {
    const { dir } = repo({ 'a.test.mjs': "import './lib/x.mjs'\n", 'lib/x.mjs': 'export const x = 1\n', 'lib/other.mjs': 'export const o = 1\n' })
    const r = run(dir, ['lib/x.mjs', 'lib/other.mjs'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.tests).toEqual(['a.test.mjs'])
  })

  it('DW-3: --base with a code file changed and no test reaching it: exit 1; with only a Markdown change: exit 0', () => {
    const { dir } = repo({ 'a.test.mjs': 'export const t = 1\n', 'lib/x.mjs': 'export const x = 0\n', 'README.md': 'x\n' })
    git(dir, 'checkout', '-q', '-b', 'story')
    write(dir, { 'README.md': 'changed\n' })
    git(dir, 'commit', '-q', '-am', 'docs')
    const docs = run(dir, ['--base', 'main'])
    expect(docs.status, docs.stderr).toBe(0)
    write(dir, { 'lib/x.mjs': 'export const x = 1\n' })
    git(dir, 'commit', '-q', '-am', 'code')
    const code = run(dir, ['--base', 'main'])
    expect(code.status, code.stderr).toBe(1)
    expect(code.stderr.split('\n')).toContain(NOTHING(2, 1))
  })

  it('DW-3: the header says so, with the extensions it lists as code', () => {
    const header = readFileSync(SCRIPT, 'utf8').split('\nimport ')[0]
    expect(header).toContain('nothing would run')
    expect(header).toMatch(/Exit codes:[^]*?1[^]*?nothing would run/)
    expect(header).toContain('CODE FILES')
    for (const ext of CODE) expect(header, ext).toMatch(new RegExp(`\\b${ext}\\b`))
  })
})

describe('story 113.2: more roots (checks.testFiles) and one answer for each changed file', () => {
  it('a check file outside the test-file rule reaches the helper it reads, and each changed file is told apart', async () => {
    const { dir } = repo({
      'checks/soak.mjs': "import { soak } from './soak-helper.mjs'\n",
      'checks/soak-helper.mjs': 'export const soak = 1\n',
      'checks/unread.mjs': 'export const unread = 1\n',
      'tests/a.test.mjs': "import '../src/a.mjs'\n",
      'src/a.mjs': 'export const a = 1\n',
      'lib/x.py': 'x = 1\n',
    })
    const { main } = await import(SCRIPT)
    const answer = async (system) => {
      const [said, each] = [[], []]
      const code = await main(['checks/soak-helper.mjs', 'checks/unread.mjs', 'src/a.mjs', 'lib/x.py'],
        { cwd: () => dir, out: (t) => said.push(t), err: () => {}, ...system, each: (...args) => each.push(args) })
      return { code, said: said.join(''), each }
    }
    const plain = await answer({})
    expect(plain.said).not.toContain('checks/soak.mjs')
    const more = await answer({ testFiles: ['checks/**'] })
    expect(more.said.split('\n')).toContain('checks/soak.mjs')
    const roots = ['checks/soak-helper.mjs', 'checks/soak.mjs', 'checks/unread.mjs', 'tests/a.test.mjs']
    expect(more.each).toEqual([
      ['checks/soak-helper.mjs', ['checks/soak-helper.mjs', 'checks/soak.mjs'], 'reached'],
      ['checks/unread.mjs', ['checks/unread.mjs'], 'reached'],
      ['lib/x.py', roots, 'group', 'its imports are not followed'],
      ['src/a.mjs', ['tests/a.test.mjs'], 'reached'],
    ])
    expect(plain.each.find(([path]) => path === 'lib/x.py')).toEqual(['lib/x.py', ['tests/a.test.mjs'], 'group',
      'its imports are not followed'])
    expect(plain.each.find(([path]) => path === 'checks/soak-helper.mjs')).toEqual(['checks/soak-helper.mjs', [], 'none'])
  })
})
