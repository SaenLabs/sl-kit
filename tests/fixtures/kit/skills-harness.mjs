/**
 * skills-harness.ts — the shared helpers of the process-kit skills tests (story 97.15, DW-9).
 *
 * `process-kit-skills.test.mjs` (shape and Step 0), `process-kit-skills-pr.test.mjs` (the `PR#<n>`
 * blocks, run) and `process-kit-skills-pr-text.test.mjs` (the PR text pins and the DW-10 matcher)
 * share these: reading a skill's fenced blocks, fixture repos, `run`, the fake `gh` and `git`.
 *
 * Every block runs with a `gh` stub first on PATH that fails loudly (exit 97), so a block that calls
 * `gh` when the test did not expect it fails instead of reading a made-up answer. A test that needs
 * `gh` opts in: `FAKE_BASE` makes the stub answer `baseRefName` (printed with `printf '%s'`, so a
 * hostile value reaches the block byte for byte), and `fakeGhEnv` puts the fuller fake first.
 *
 * Each test file calls `afterAll(cleanScratch)`; fixtures live in temporary folders only.
 */
import { expect } from 'vitest'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  copyFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname, delimiter } from 'node:path'
import { fileURLToPath } from 'node:url'

export const KIT = fileURLToPath(new URL('../../../kit/', import.meta.url))
export const READER = join(KIT, 'core', '.saen', 'read-process.mjs')
export const STORY_TEMPLATE = join(KIT, 'core', 'docs', 'epics', '_story-template.md')

/** The seven skills, by layer, spelled as contract C1 spells them. */
export const SKILLS = {
  'sl-epic-new': 'skills',
  'sl-epic-review': 'skills',
  'sl-final-PR-check': 'skills',
  'sl-next': 'skills',
  'sl-pr-review': 'skills',
  'sl-verify-story': 'skills',
  'sl-sync-it': 'checkpoint',
}
export const NAMES = Object.keys(SKILLS)
export const skillPath = (name) => join(KIT, SKILLS[name], '.claude', 'skills', name, 'SKILL.md')
export const skillText = (name) => readFileSync(skillPath(name), 'utf8')

export const MARKER = 'STEP0_RAN_TO_THE_END'
const scratch = []
export function cleanScratch() {
  for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true })
}
/** A temporary folder, removed by cleanScratch. */
export function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix))
  scratch.push(d)
  return d
}
/**
 * Batch 4 fix pass, T1: a check that a value is never printed. It looks at `output` with every temporary
 * folder of this run (each also by its real path: macOS's tmpdir is /var → /private/var) replaced by
 * `<TMP>`, because a folder's random name can hold the value (`kit-skills-x…` holds `-x`, about one run in
 * 62). The value itself, anywhere else in the output, still fails the check.
 */
export function expectNotPrinted(output, value, at) {
  expect(withoutRunPaths(output), `${at}: the value is printed`).not.toContain(value)
}
/** `text` with every temporary folder of this run, and its real path, replaced by `<TMP>` (longest first). */
export function withoutRunPaths(text) {
  const paths = new Set()
  for (const p of scratch) {
    paths.add(p)
    try {
      paths.add(realpathSync(p))
    } catch {
      // removed already: only its own spelling can be in the output
    }
  }
  let out = text
  for (const p of [...paths].sort((a, b) => b.length - a.length)) out = out.split(p).join('<TMP>')
  return out
}

/** A path removed by cleanScratch (a marker file next to a fixture). */
export function trackScratch(path) {
  scratch.push(path)
}

// ── reading fenced blocks ────────────────────────────────────────────────────


/** Every fenced `bash` block of a markdown file, indented fences included (a block inside a list item). */
export function bashBlocks(md) {
  const lines = md.split('\n')
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const open = /^(\s*)```bash\s*$/.exec(lines[i])
    if (!open) continue
    const indent = open[1].length
    const body = []
    let j = i + 1
    while (j < lines.length && !/^\s*```\s*$/.test(lines[j])) {
      body.push(lines[j].slice(Math.min(indent, lines[j].length - lines[j].trimStart().length)))
      j++
    }
    out.push({ start: i, end: j, body: body.join('\n') })
    i = j
  }
  return out
}

/** "Step 0": the first fenced bash block after the `Step 0.` heading. */
export function stepZero(name) {
  const md = skillText(name)
  const heading = md.split('\n').findIndex((l) => /^#{2,3} Step 0\./.test(l))
  expect(heading, `${name}: no "Step 0." heading`).toBeGreaterThanOrEqual(0)
  const block = bashBlocks(md).find((b) => b.start > heading)
  expect(block, `${name}: no bash block after its Step 0 heading`).toBeDefined()
  return block.body
}

/** The first fenced bash block of a skill that contains `needle`. */
export function firstBlockWith(name, needle) {
  const block = bashBlocks(skillText(name)).find((b) => b.body.includes(needle))
  expect(block, `${name}: no bash block contains ${needle}`).toBeDefined()
  return block.body
}

// ── the shell, and the fake gh and git ──────────────────────────────────────

/** The shell the blocks run under: bash, or the shell SAEN_SKILLS_SHELL names (one run under zsh). */
export const DEFAULT_SHELL = globalThis.process.env.SAEN_SKILLS_SHELL || 'bash'
/** True when `shell` is on PATH (zsh is not on every CI image). */
export const hasShell = (shell) => spawnSync(shell, ['-c', 'exit 0']).status === 0

let ghStub
/** A folder holding the default `gh` stub: it fails loudly, except `baseRefName` when FAKE_BASE is set. */
function ghStubBin() {
  if (ghStub) return ghStub
  ghStub = tempDir('kit-gh-stub-')
  writeFileSync(
    join(ghStub, 'gh'),
    [
      '#!/usr/bin/env bash',
      '[ -z "${GH_LOG:-}" ] || echo "gh $*" >> "$GH_LOG"',
      'case "$*" in',
      '  *baseRefName*) if [ -n "${FAKE_BASE+x}" ]; then printf \'%s\' "$FAKE_BASE"; exit 0; fi ;;',
      'esac',
      'echo "gh stub: this test gave no answer for a gh call (set FAKE_BASE, or use fakeGhEnv)" >&2',
      'exit 97',
      '',
    ].join('\n'),
    { mode: 0o755 },
  )
  return ghStub
}

const basePath = () => dirname(globalThis.process.execPath) + delimiter + (globalThis.process.env.PATH ?? '')

export function run(repo, script, env = {}, shell = DEFAULT_SHELL) {
  const r = spawnSync(shell, ['-c', script], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...globalThis.process.env, PATH: ghStubBin() + delimiter + basePath(), ...env },
  })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

/**
 * A fake `gh` on PATH: a branch of this repo by its OWNER, whose headRefOid is $FAKE_HEAD_OID and whose
 * baseRefName is $FAKE_BASE. Each call is appended to $GH_LOG, so a test can see whether a block called
 * gh at all. Any other query fails loudly.
 */
export function fakeGhEnv(extra = {}) {
  const bin = tempDir('kit-gh-')
  writeFileSync(
    join(bin, 'gh'),
    [
      '#!/usr/bin/env bash',
      '[ -z "${GH_LOG:-}" ] || echo "gh $*" >> "$GH_LOG"',
      'case "$*" in',
      '  *headRefOid*) echo "$FAKE_HEAD_OID" ;;',
      '  *baseRefName*) [ -n "${FAKE_BASE+x}" ] || { echo "fake gh: FAKE_BASE is not set" >&2; exit 97; }; printf \'%s\' "$FAKE_BASE" ;;',
      '  *isCrossRepository*) echo false ;;',
      '  *author_association*) echo OWNER ;;',
      '  *author.login*) echo owner ;;',
      '  *) echo "fake gh: no answer for this query" >&2; exit 97 ;;',
      'esac',
      '',
    ].join('\n'),
    { mode: 0o755 },
  )
  return { PATH: bin + delimiter + basePath(), ...extra }
}

const REAL_GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
/**
 * A fake `git` first on PATH that appends each call's arguments to `log`, then runs the real git; the
 * default gh stub stays behind it. `extra` may put another gh first.
 */
export function fakeGitEnv(log, extra = {}) {
  const bin = tempDir('kit-git-')
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$GIT_LOG"\nexec '${REAL_GIT}' "$@"\n`, { mode: 0o755 })
  const rest = extra.PATH ?? ghStubBin() + delimiter + basePath()
  return { ...extra, PATH: bin + delimiter + rest, GIT_LOG: log }
}

// ── fixture repos ────────────────────────────────────────────────────────────

export const BASE_PROCESS = {
  schemaVersion: 1,
  integrationBranch: 'feature/epic-{NN}-{slug}',
  worktreeRoot: '../fixture-wt',
  commands: { verifyCommit: 'echo VERIFY_COMMIT_RAN', verifyPr: 'echo VERIFY_PR_RAN' },
  productRules: 'CLAUDE.md',
}

/** A git repo holding the kit's reader and, unless `process` is null, a `.saen/process.json`. */
export function makeRepo(process) {
  const repo = tempDir('kit-skills-')
  const git = spawnSync('git', ['init', '-q'], { cwd: repo, encoding: 'utf8' })
  expect(git.status, git.stderr).toBe(0)
  mkdirSync(join(repo, '.saen'))
  copyFileSync(READER, join(repo, '.saen', 'read-process.mjs'))
  if (process) writeFileSync(join(repo, '.saen', 'process.json'), JSON.stringify(process, null, 2) + '\n')
  return repo
}

/** Step 0 of a skill, then a marker that prints only if the block ran to its last line. */
export const runStepZero = (repo, name) => run(repo, `${stepZero(name)}\necho ${MARKER}\n`)

/** Commit the repo's files, so a ref (the "base branch") holds them. */
export function commitAll(repo) {
  for (const args of [['add', '-A'], ['-c', 'user.email=kit@test', '-c', 'user.name=kit', 'commit', '-qm', 'base']]) {
    const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(0)
  }
  return repo
}

/** The skills whose full-check block runs commands.verifyPr. */
export const FULL_CHECK_SKILLS = ['sl-pr-review', 'sl-final-PR-check', 'sl-epic-review']
/** The skills that check out a PR and run its full check (PR mode). */
export const PR_SKILLS = ['sl-pr-review', 'sl-epic-review']

/**
 * Whether a skill says to run its full-check block in the same call as Step 0: read from the prose
 * between the block before it and the block itself, so the test runs what the skill tells its reader.
 */
export function fullCheckRunsWithStepZero(name) {
  const md = skillText(name)
  const blocks = bashBlocks(md)
  const i = blocks.findIndex((b) => b.body.includes('commands.verifyPr'))
  expect(i, `${name}: no bash block contains commands.verifyPr`).toBeGreaterThanOrEqual(0)
  const from = i > 0 ? blocks[i - 1].end + 1 : 0
  const prose = md.split('\n').slice(from, blocks[i].start).join(' ').replace(/\s+/g, ' ')
  return /in the same call as Step 0/.test(prose)
}
/** The full-check block, with Step 0 pasted above it only when the skill says to run them together. */
export const fullCheck = (name) =>
  `${fullCheckRunsWithStepZero(name) ? `${stepZero(name)}\n` : ''}${firstBlockWith(name, 'commands.verifyPr')}\n`

export const GIT_OFF = ['-c', 'core.hooksPath=/dev/null', '-c', 'user.email=kit@test', '-c', 'user.name=kit']
export function git(repo, args) {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' })
  expect(r.status, `git ${args.join(' ')}: ${r.stderr}`).toBe(0)
  return r.stdout.trim()
}

/** A file of a fixture commit: its text, or a symbolic link to `link`. */
/**
 * A repo on branch `main` at the base commit, with the PR's commit at refs/pull/1/head on top of it
 * and origin set to the repo itself, as the PR checkout block expects. Every git command of the set-up
 * runs with hooks off; `hooksPath` (a folder in the tree) is set before the commits.
 */
export function makePrRepo(base, pr, hooksPath) {
  const repo = tempDir('kit-pr-')
  const write = (files) => {
    for (const [path, content] of Object.entries(files)) {
      const at = join(repo, path)
      mkdirSync(dirname(at), { recursive: true })
      rmSync(at, { force: true })
      if (typeof content === 'string') writeFileSync(at, content, { mode: path.includes('.husky/') ? 0o755 : 0o644 })
      else symlinkSync(content.link, at)
    }
  }
  git(repo, ['init', '-q', '-b', 'main'])
  if (hooksPath) git(repo, ['config', 'core.hooksPath', hooksPath])
  write(base)
  git(repo, [...GIT_OFF, 'add', '-A'])
  git(repo, [...GIT_OFF, 'commit', '-q', '--allow-empty', '-m', 'base'])
  const baseOid = git(repo, ['rev-parse', 'HEAD'])
  write(pr)
  git(repo, [...GIT_OFF, 'add', '-A'])
  git(repo, [...GIT_OFF, 'commit', '-qm', 'the PR'])
  const head = git(repo, ['rev-parse', 'HEAD'])
  git(repo, [...GIT_OFF, 'update-ref', 'refs/pull/1/head', head])
  // the base as the base block leaves it, fetched: BASE_REF=origin/main (story 97.15, DW-3)
  git(repo, [...GIT_OFF, 'update-ref', 'refs/remotes/origin/main', baseOid])
  git(repo, [...GIT_OFF, 'reset', '-q', '--hard', baseOid])
  git(repo, ['remote', 'add', 'origin', repo])
  return { repo, base: baseOid, head }
}

/**
 * Point `refs/remotes/origin/<branch>` at `oid` and return `origin/<branch>`: the only shape of BASE_REF
 * the PR blocks accept (story 97.15, DW-3), as the base block prints it after its fetch.
 */
export function originAt(repo, oid, branch = 'main') {
  git(repo, [...GIT_OFF, 'update-ref', `refs/remotes/origin/${branch}`, oid])
  return `origin/${branch}`
}

/** A folder outside every fixture repo, for marker files and outside targets. */
export function outsideDir() {
  return tempDir('kit-outside-')
}
export const readOr = (path) => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

/** Check out the PR head of a makePrRepo repo with the skill's own checkout block. */
export function checkOutPr(name, fx) {
  const r = run(fx.repo, firstBlockWith(name, 'headRefOid'), fakeGhEnv({ PR: '1', FAKE_HEAD_OID: fx.head }))
  expect(r.status, `${name}: checkout: ${r.stdout}${r.stderr}`).toBe(0)
  expect(git(fx.repo, ['rev-parse', 'HEAD']), name).toBe(fx.head)
}

export const readsProductJson = (name) => /\.saen\/product\.json|read-config\.mjs/.test(stepZero(name))

// ── the PR-mode fixtures shared by the run tests (97.14) ──────────────────────

/** In-tree hooks that write a marker outside the repo: what a PR could add to its own tree. */
export const liveHooks = (marker) =>
  Object.fromEntries(
    ['post-checkout', 'post-index-change', 'reference-transaction'].map((h) => [`frontend/.husky/${h}`, `#!/bin/sh\necho ${h} >> '${marker}'\n`]),
  )
export const BASE_SETTINGS = (verifyCommit = 'echo VERIFY_COMMIT_RAN', verifyPr = 'echo BASE_COMMAND_RAN') => ({
  '.saen/read-process.mjs': readFileSync(READER, 'utf8'),
  '.saen/process.json':
    JSON.stringify(
      { ...BASE_PROCESS, commands: { ...BASE_PROCESS.commands, verifyCommit, verifyPr }, layers: ['core', 'checkpoint', 'skills'] },
      null,
      2,
    ) + '\n',
})
export const prSettings = (commands, extra = {}) =>
  JSON.stringify({ ...BASE_PROCESS, commands: { ...BASE_PROCESS.commands, ...commands }, layers: ['core', 'checkpoint', 'skills'], ...extra }, null, 2) + '\n'
/** control bytes and the marks that reorder text; a line feed is checked line by line instead */
export const RAW = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
/** The `:?` message of every block that takes BASE_REF (story 97.15, DW-3(c)). */
export const COPY_BASE_REF = 'set BASE_REF by copying the BASE_REF= line the base block printed'
/** The shells the DW-3 and DW-5 matrices run under; zsh where it is installed. */
export const SHELLS = ['bash', 'zsh']
/** A needle that finds the base block of both PR skills. */
export const BASE_BLOCK = 'fetch origin "$BASE"'

/** File names holding `$(…)`, a backtick or a quote (ruling 16a). */
export const SHELL_NAMES = ['$(touch pwned).md', '`touch pwned`.md', "a'; touch pwned; '.md", '"; touch pwned; ".md']

/**
 * The Hard rule of both PR skills (ruling 17): no PR text in a shell, and the one exception named. Story
 * 97.15 DW-3(d) names what the blocks take and that the base name is read by the block.
 */
export const prHardRule = (name) =>
  'No text from the PR (a file name, a path, an identifier from its diff, its head branch name, its title) is ' +
  'put into a shell command, by the coordinator or by an agent it starts; names are searched with the Grep tool. ' +
  'The blocks take the PR number, `BASE_REF`, `STORY_ID` and `PORT`, and check each before any git or gh command ' +
  'uses it; the base branch name is read by the block itself, from `gh`, and checked. The one exception: a step ' +
  `that runs the PR's own code after the trust check (${name === 'sl-pr-review' ? 'Phase 2 steps 3 and 4' : 'the full check, B3'}).`

