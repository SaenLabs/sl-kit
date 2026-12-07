import { expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { processCommand } from '../../../src/commands/process.mjs'
import { exitCodeFor } from '../../../src/lib/errors.mjs'

// Helpers for tests/cli/process-command.test.mjs (first written as story 97.3).
// Every repo is a mkdtempSync folder, and the only kits read are the two small
// fixture kits next to this file (kit-a: four layers; kit-b: raises kitVersion,
// retires one path and renames one by letter case). The real kit/ text is never
// read; only the kit's dependency-free check script is copied into the repos that
// run it, from a copy next to this file (process-kit-check.mjs, the kit's
// core/.saen/process-kit-check.mjs at kit 1.4.0), so these tests do not need kit/.

export const FIX = fileURLToPath(new URL('./', import.meta.url))
export const KIT_A = join(FIX, 'kit-a')
export const KIT_B = join(FIX, 'kit-b')
export const CHECK_MJS = join(FIX, 'process-kit-check.mjs')
export const BIN = fileURLToPath(new URL('../../../bin/saenlabs-kit.mjs', import.meta.url))
export const PKG = fileURLToPath(new URL('../../../', import.meta.url))

/** Runs the command as a user does: `node bin/saenlabs-kit.mjs <argv>` in `cwd`. */
export function runBin(argv, cwd) {
  const r = spawnSync(process.execPath, [BIN, ...argv], { cwd, encoding: 'utf8' })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

export const ALL = ['core', 'checkpoint', 'skills', 'extra']
export const LOCK = '.saen/process-kit.lock.json'
export const PROCESS_JSON = '.saen/process.json'
export const LOWER = '.claude/skills/old-final-pr-check/SKILL.md'
export const UPPER = '.claude/skills/old-final-PR-check/SKILL.md'
export const LEGACY = 'docs/old/deep/LEGACY.md'

// ---- helpers ----------------------------------------------------------------
const made = []
/** Register with `afterEach(cleanup)` in the test file. */
export function cleanup() {
  while (made.length) rmSync(made.pop(), { recursive: true, force: true })
}

export function scratch(prefix = 'saenlabs-kit-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  made.push(dir)
  return dir
}

export function baseConfig(layers) {
  return {
    schemaVersion: 1,
    layers,
    exclude: [{ path: 'docs/not-in-the-kit.md', reason: 'this repo keeps its own' }],
    integrationBranch: 'feature/epic-{NN}-{slug}',
    worktreeRoot: '../fixture-wt',
    commands: {
      verifyCommit: 'run-commit-checks',
      verifyPr: 'run-pr-checks',
      worktreeSetup: 'prepare-worktree {story}',
    },
    productRules: 'CLAUDE.md',
    productConstitution: 'CONSTITUTION.md',
    storyProductSections: 'docs/epics/_story-product-sections.md',
  }
}

export function deleteKey(c, dotted) {
  const parts = dotted.split('.')
  let cur = c
  for (const p of parts.slice(0, -1)) cur = cur[p]
  delete cur[parts[parts.length - 1]]
}

export function makeRepo(layers, patch = () => {}) {
  const repo = scratch()
  mkdirSync(join(repo, '.saen'))
  const c = baseConfig(layers)
  patch(c)
  writeFileSync(join(repo, PROCESS_JSON), `${JSON.stringify(c, null, 2)}\n`)
  return repo
}

export const rewriteConfig = (repo, patch) => {
  const c = JSON.parse(readFileSync(join(repo, PROCESS_JSON), 'utf8'))
  patch(c)
  writeFileSync(join(repo, PROCESS_JSON), `${JSON.stringify(c, null, 2)}\n`)
}

export const put = (repo, rel, text) => {
  mkdirSync(join(repo, rel, '..'), { recursive: true })
  writeFileSync(join(repo, rel), text)
}
export const read = (repo, rel) => readFileSync(join(repo, rel), 'utf8')
export const sha = (b) => createHash('sha256').update(b).digest('hex')

export function run(repo, argv, kitDir = KIT_A, cwd = repo) {
  const lines = []
  let code
  let error
  try {
    code = processCommand(argv, { cwd, kitDir, out: (l) => lines.push(l) })
  } catch (e) {
    error = e
    code = exitCodeFor(e)
  }
  return { code, lines, error, text: [...lines, error?.message ?? ''].join('\n') }
}
export const sync = (repo, extra = [], kitDir = KIT_A) => run(repo, ['sync', ...extra], kitDir)
export const check = (repo, kitDir = KIT_A) => run(repo, ['check'], kitDir)

export const OP_LINE = /^(add|replace|update|remove|rename|overwritten|unlock|lock) /
export const opLines = (lines) => lines.filter((l) => OP_LINE.test(l))

export function walk(dir, base = dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    if (name === '.git') continue
    const abs = join(dir, name)
    if (statSync(abs).isDirectory()) out.push(...walk(abs, base))
    else out.push(relative(base, abs).split('\\').join('/'))
  }
  return out.sort()
}
export function snapshot(repo) {
  const snap = {}
  for (const f of walk(repo)) snap[f] = sha(readFileSync(join(repo, f)))
  return snap
}

export const kitJson = (kitDir) => JSON.parse(readFileSync(join(kitDir, 'kit.json'), 'utf8'))
/** target path -> [layer, bytes] for the named layers of a fixture kit */
export function kitContents(kitDir, layers) {
  const out = new Map()
  const kit = kitJson(kitDir)
  for (const l of layers) for (const p of kit.layers[l].files) out.set(p, readFileSync(join(kitDir, l, p)))
  return out
}

export function copyKit(from, patch) {
  const dir = scratch('saenlabs-kit-kit-')
  cpSync(from, dir, { recursive: true })
  const kit = JSON.parse(readFileSync(join(dir, 'kit.json'), 'utf8'))
  patch(kit)
  writeFileSync(join(dir, 'kit.json'), JSON.stringify(kit, null, 2))
  return dir
}

export function runMjs(repo, cwd = repo) {
  const r = spawnSync(process.execPath, [join(repo, '.saen', 'process-kit-check.mjs')], { cwd, encoding: 'utf8' })
  return { code: r.status, lines: r.stdout.split('\n').filter(Boolean), stderr: r.stderr }
}
export const installMjs = (repo) => copyFileSync(CHECK_MJS, join(repo, '.saen', 'process-kit-check.mjs'))

/** A repo already synced from kit A, with the check script installed beside the lock. */
export function syncedRepo(layers = ['core', 'checkpoint'], patch) {
  const repo = makeRepo(layers, patch)
  expect(sync(repo).code).toBe(0)
  installMjs(repo)
  return repo
}

/** True when `rel` exists with exactly this spelling (by folder listing, so a case-ignoring disk cannot answer for another spelling). */
export function exact(repo, rel) {
  let dir = repo
  for (const part of rel.split('/')) {
    let names
    try {
      names = readdirSync(dir)
    } catch {
      return false
    }
    if (!names.includes(part)) return false
    dir = join(dir, part)
  }
  return true
}

export const noteLines = (lines) => lines.filter((l) => l.startsWith('note: '))
export const refusalLines = (lines) => lines.filter((l) => l.startsWith('refused: '))

/**
 * True when this disk tells `a` from `A` (Linux CI runners; a case-sensitive
 * volume on a Mac). Tests that need that use `it.skipIf(!CASE_SENSITIVE_DISK)`,
 * so the skip shows in the output instead of a silent pass.
 */
export const CASE_SENSITIVE_DISK = (() => {
  const probe = mkdtempSync(join(tmpdir(), 'saenlabs-kit-case-probe-'))
  try {
    mkdirSync(join(probe, 'a'))
    mkdirSync(join(probe, 'A'))
    return readdirSync(probe).length === 2
  } catch {
    return false // EEXIST: the disk ignores letter case
  } finally {
    rmSync(probe, { recursive: true, force: true })
  }
})()

/**
 * True when this disk opens a name under a spelling JavaScript's `toLowerCase`
 * does not match: `ſ` as `s` and `ß` as `ss` (a Mac APFS volume that ignores
 * case). Tests that need that use `it.skipIf(!UNICODE_FOLDING_DISK)`, and the
 * same case on a disk that keeps the spellings apart uses
 * `it.skipIf(UNICODE_FOLDING_DISK)`, so the skip shows in the output.
 */
export const UNICODE_FOLDING_DISK = (() => {
  const probe = mkdtempSync(join(tmpdir(), 'saenlabs-kit-fold-probe-'))
  try {
    mkdirSync(join(probe, 'ſ'))
    writeFileSync(join(probe, 'ß'), '')
    return existsSync(join(probe, 's')) && existsSync(join(probe, 'ss'))
  } catch {
    return false
  } finally {
    rmSync(probe, { recursive: true, force: true })
  }
})()
