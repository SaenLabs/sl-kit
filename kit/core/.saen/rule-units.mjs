#!/usr/bin/env node
// rule-units.mjs: two checks of a story's diff. `units` runs the repo's own rule tests when the story adds something
// those tests read; `no-save` refuses a check that needs a package that npm was told not to save.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it. It starts only git, from a list of arguments and never
// through a shell, and, for `units`, broker.mjs with the repo's own commands.ruleUnits. Importing it runs nothing.
//
//   node .saen/rule-units.mjs units   --epic <epic folder name> --story <id>
//   node .saen/rule-units.mjs no-save --epic <epic folder name> --story <id>
//
// THE DIFF. The story branch is the one local branch that fits approvals.storyBranch (`story/{story}-*` when not set)
// for the story id; with --branch fix/<name> (kit 1.9.2, merge-story.mjs), that branch. It is compared with its merge base with the epic's integration branch (the integrationBranch
// setting at HEAD, else `feature/epic-<folder>`; local or origin's), else with the default branch. A branch that is not found, found twice, or has no merge base:
// exit 1 with the reason, never 0. At most the first 2000 changed paths are read; a longer diff names the rest as not
// read and exits 1.
//
// SETTINGS are read from a commit, never from the work tree or the story's commit: the tip of the first of the
// integration branch and the default branches that is there.
// A story branch that adds nothing over its merge base (already merged, say) is exit 1: nothing was checked.
//
// UNITS. The story adds something the repo's rule tests read when its diff adds:
//   - a check file: a new file under a folder named e2e, checks, test, tests or __tests__, a new *.test.* or
//     *.spec.* file, or a new file whose path the text of commands.checksForChange names;
//   - an env name: a new `process.env.X` or `import.meta.env.X`, or a new `X=` line in a `.env.example`;
//   - a port: a new number after `port` or `PORT` in a config file (a name with `config`, a .json .yml .yaml .toml
//     or .ini file, a compose file or `.env.example`), and in a compose file a `ports:` entry;
//   - an import into scripts/: a new import or require line in a file under scripts/, or one anywhere that names scripts/.
// The rule tests run on the story's own tree: a detached worktree at the story branch's commit (after
// commands.worktreeSetup, when set), removed at the end; one that cannot be made is exit 1, not checked.
// When it finds one it runs commands.ruleUnits through broker.mjs (`run --record rule-units --story <id> --epic <folder>`) and exits
// with its code. With commands.ruleUnits not set it says so and exits 0. With nothing found it says so and exits 0.
//
// NO-SAVE. A check file the story adds or changes (as above) may import or require only Node built-ins, relative paths, packages in the `dependencies`,
// `devDependencies` or `optionalDependencies` of the nearest package.json above the file or of the root one (not peerDependencies: npm ci
// does not install them), the names of the repo's workspace packages, and aliases (the keys of compilerOptions.paths
// in tsconfig.json or jsconfig.json and in the file it `extends` (one level), and of `imports` in the nearest package.json). A script the story adds or changes
// (a path under scripts/) may not run `npm i`, `npm install` or `pnpm add` with `--no-save`. Files are read at the
// story's commit. Exit 1 names the file and line. A package named through a variable, as `import(name)`, is not found.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join, posix } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitEnv, matchesPath, openRepo, readCommitSettings, SAFE_GIT } from './opt-in.mjs'

const NAME = 'rule-units'
const USAGE = 'usage: node .saen/rule-units.mjs units|no-save --epic <epic folder name> --story <id> [--branch fix/<name>]'
const FIX_BRANCH = /^fix\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const MAX_PATHS = 2000
const MAX_BYTES = 256 * 1024 * 1024
const GIT_TIMEOUT_MS = 120_000
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const STORY = /^\d{1,4}\.\d{1,3}[a-z]?$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const CHECK_DIR = /(?:^|\/)(?:e2e|checks|tests?|__tests__)\//
const CHECK_NAME = /\.(?:test|spec)\.[^./]+$/
const COMPOSE_FILE = /(?:^|\/)(?:docker-)?compose[^/]*\.ya?ml$/i
// a `ports:` list item ("5433:5432", 3000), the long form's published/target, or the list on one line
const COMPOSE_PORT = /^\s*-\s*["']?(?:(?:(?:\d{1,3}(?:\.\d{1,3}){3}|\$\{[^}]*\}):)?(?:\d{2,5}(?:-\d{2,5})?|\$\{[^}]*\}):)?\d{2,5}(?:-\d{2,5})?(?:\/(?:tcp|udp))?["']?\s*(?:#.*)?$|^\s*(?:-\s*)?(?:published|target):\s*["']?\d{2,5}|\bports:\s*\[[^\]]*\d{2,5}/
const CONFIG_FILE = /(?:^|\/)(?:[^/]*config[^/]*|[^/]*\.(?:json|ya?ml|toml|ini)|\.env\.example|docker-compose[^/]*|compose[^/]*\.ya?ml)$/i
const ENV_USE = /process\.env\.([A-Za-z_][A-Za-z0-9_]*)|import\.meta\.env\.([A-Za-z_][A-Za-z0-9_]*)/
const ENV_KEY = /^([A-Za-z_][A-Za-z0-9_]*)=/
const PORT = /\bport\b["']?\s*[:=]\s*["']?\d{2,5}/i
const IMPORT_LINE = /^\s*(?:import\b[^'"`]*['"`]([^'"`]+)['"`]|(?:export\b[^'"`]*from\s*)['"`]([^'"`]+)['"`])|\brequire\(\s*['"`]([^'"`]+)['"`]\s*\)|\bimport\(\s*['"`]([^'"`]+)['"`]\s*\)/
const NO_SAVE = /\b(?:npm\s+(?:i|install)|pnpm\s+add)\b.*--no-save\b|--no-save\b.*\b(?:npm\s+(?:i|install)|pnpm\s+add)\b/
const BUILTINS = new Set(builtinModules)

/** What the real run uses; the tests pass their own. */
export const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  git(top, args) {
    const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
      cwd: top,
      env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' }),
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: MAX_BYTES,
      timeout: GIT_TIMEOUT_MS,
    })
    return { status: r.error ? null : r.status, stdout: r.stdout ? r.stdout.toString('utf8') : '', stderr: r.stderr ? r.stderr.toString('utf8') : '' }
  },
  broker: fileURLToPath(new URL('./broker.mjs', import.meta.url)),
  /** Runs node with `args` in `cwd`, output shown; returns the exit code (1 when it was not run or was signalled). */
  run(args, cwd) {
    const r = spawnSync(process.execPath, args, { cwd, stdio: 'inherit' })
    return r.error || r.status === null ? 1 : r.status
  },
  readFile: (path) => readFileSync(path, 'utf8'),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

class Stop extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}
const stop = (message) => new Stop(1, message)
/** A path or text of the repo, made safe to print: no control character. */
const safe = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '?')

/** The text of the git command, or a Stop. */
function gitText(system, top, args, what) {
  const r = system.git(top, args)
  if (r.status !== 0) throw stop(`${what} failed: git could not answer`)
  return String(r.stdout)
}
const commitOf = (system, top, ref) => {
  const r = system.git(top, ['rev-parse', '--verify', '-q', `${ref}^{commit}`])
  const id = String(r.stdout).trim()
  return r.status === 0 && COMMIT.test(id) ? id : null
}

/** The epic's integration branch: the committed setting integrationBranch with {NN} and {slug} filled, else
 * feature/epic-<folder>, as merge-check.mjs reads it. */
function integrationOf(settingsText, epic) {
  let template = null
  try { template = JSON.parse(settingsText ?? '').integrationBranch } catch { /* no settings: the default */ }
  const parts = /^(\d+)-(.+)$/.exec(epic)
  if (typeof template !== 'string' || template === '' || !parts) return `feature/epic-${epic}`
  return template.replaceAll('{NN}', parts[1]).replaceAll('{slug}', parts[2])
}

/** The refs a story starts from that are there, as commits, the epic's integration branch first. */
function startingCommits(system, top, epic) {
  const defaults = ['refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master']
    .map((name) => commitOf(system, top, name)).filter((id) => id !== null)
  // integrationBranch from the default branch's settings, never from the story's
  const shown = defaults.length > 0 ? system.git(top, ['cat-file', 'blob', `${defaults[0]}:.saen/process.json`]) : null
  const branch = integrationOf(shown?.status === 0 ? shown.stdout : null, epic)
  const own = [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`].map((name) => commitOf(system, top, name))
  return [...own.filter((id) => id !== null), ...defaults]
}

/** The story branch's commit and the commit its changes start from. Throws Stop. */
function whereIs(system, top, settings, asked, starts) {
  const pattern = asked.branch ?? settings.approvals.storyBranch.split('{story}').join(asked.story) // 1.9.2: a fix branch
  const listed = gitText(system, top, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], 'listing the branches')
  const branches = listed.split('\n').filter((name) => name !== '' && matchesPath(pattern, name))
  if (branches.length === 0) throw stop(`no local branch fits ${safe(pattern)}, so the story ${asked.story} has no diff to read`)
  if (branches.length > 1) throw stop(`more than one local branch fits ${safe(pattern)}: ${branches.map(safe).join(', ')}`)
  const head = commitOf(system, top, `refs/heads/${branches[0]}`)
  if (head === null) throw stop(`the branch ${safe(branches[0])} is not a commit`)
  for (const base of starts) {
    const merged = system.git(top, ['merge-base', base, head])
    const id = String(merged.stdout).trim()
    if (merged.status === 0 && COMMIT.test(id)) return { head, base: id, branch: branches[0] }
  }
  throw stop(`the branch ${safe(branches[0])} has no merge base with the epic's integration branch or the default branch`)
}

/** { files: [{ status, path }], added: Map path -> [{ line, text }] } of the diff; throws Stop. */
function readDiff(system, top, where) {
  const list = gitText(system, top, ['diff', '--name-status', '-z', '--no-renames', where.base, where.head, '--'], 'reading the changed paths')
  const words = list.split('\0').filter((word) => word !== '')
  const files = []
  for (let i = 0; i + 1 < words.length; i += 2) files.push({ status: words[i], path: words[i + 1] })
  if (files.length > MAX_PATHS) {
    throw stop(`the diff changes ${files.length} paths; only the first ${MAX_PATHS} are read, so ${files.length - MAX_PATHS} were not read`)
  }
  if (files.length === 0) throw stop('the story branch adds nothing over its merge base: not checked')
  const text = gitText(system, top, ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-renames', '--no-ext-diff', '-U0', '--src-prefix=a/', '--dst-prefix=b/', where.base, where.head, '--'], 'reading the diff')
  const added = new Map()
  let path = null
  let line = 0
  let inHunk = false // a file's header rows are never inside a hunk, where `+++ ` is an added line
  for (const row of text.split('\n')) {
    if (row.startsWith('diff --git ')) {
      inHunk = false
      path = null
    } else if (row.startsWith('@@')) {
      inHunk = true
      const m = /\+(\d+)/.exec(row)
      line = m ? Number(m[1]) : 0
    } else if (!inHunk && row.startsWith('+++ ')) {
      // git still quotes a path with a control character, a quote or a backslash
      if (row.startsWith('+++ "')) throw stop(`the diff of ${safe(row.slice(4))} was not read: rename the file`)
      path = row === '+++ /dev/null' ? null : row.slice(6).replace(/\t$/, '') // git ends a path with spaces by a tab
    } else if (inHunk && path !== null && row.startsWith('+')) {
      if (!added.has(path)) added.set(path, [])
      added.get(path).push({ line, text: row.slice(1) })
      line++
    }
  }
  return { files, added }
}

/** commands.<key> at the commit (checksForChange, worktreeSetup: open keys that opt-in.mjs does not read), or null. */
function openCommand(system, top, commit, key) {
  const shown = system.git(top, ['cat-file', 'blob', `${commit}:.saen/process.json`])
  if (shown.status !== 0) return null // no settings file
  const value = JSON.parse(shown.stdout).commands?.[key]
  return typeof value === 'string' ? value : null
}

/** The facts of the run: settings, the diff; throws Stop. */
function prepare(system, asked) {
  const { ok, error, top } = openRepo(system.cwd())
  if (ok !== true || typeof top !== 'string') throw stop(error || 'the repo cannot be read')
  const starts = startingCommits(system, top, asked.epic)
  if (starts.length === 0) throw stop("neither the epic's integration branch nor the default branch is there")
  const read = readCommitSettings(starts[0], top)
  if (!read.ok) throw stop(`the settings are in error: ${read.errors.map(safe).join('; ')}`)
  const where = whereIs(system, top, read.settings, asked, starts)
  const settings = { ...read.settings, commands: { ...read.settings.commands, checksForChange: openCommand(system, top, starts[0], 'checksForChange'),
    worktreeSetup: openCommand(system, top, starts[0], 'worktreeSetup') } }
  return { top, settings, where, diff: readDiff(system, top, where) }
}

/** True when the path is a check file: by its folder or name, or named by the text of commands.checksForChange. */
function isCheckFile(path, settings) {
  if (CHECK_DIR.test(path) || CHECK_NAME.test(path)) return true
  const named = settings.commands.checksForChange
  return typeof named === 'string' && named.split(/[\s'"=:;|&()<>]+/).includes(path)
}

/** What the diff adds that the rule tests read: a list of "a check file x"-style texts. */
export function addedThings({ files, added }, settings) {
  const found = []
  for (const { status, path } of files) {
    if (status === 'A' && isCheckFile(path, settings)) found.push(`a check file ${safe(path)}`)
  }
  for (const [path, lines] of added) {
    const env = new Set()
    for (const { text } of lines) {
      const use = ENV_USE.exec(text)
      if (use) env.add(use[1] ?? use[2])
      if (basename(path) === '.env.example') {
        const key = ENV_KEY.exec(text)
        if (key) env.add(key[1])
      }
    }
    for (const name of env) found.push(`an env name ${safe(name)} in ${safe(path)}`)
    const port = ({ text }) => PORT.test(text) || (COMPOSE_FILE.test(path) && COMPOSE_PORT.test(text))
    if (CONFIG_FILE.test(path) && lines.some(port)) found.push(`a port in ${safe(path)}`)
    const imports = lines.filter(({ text }) => {
      const m = IMPORT_LINE.exec(text)
      const spec = m ? m.slice(1).find((x) => x !== undefined) : undefined
      return spec !== undefined && (path.startsWith('scripts/') || /(?:^|\/)scripts\//.test(spec))
    })
    if (imports.length > 0) found.push(`an import into scripts/ in ${safe(path)}`)
  }
  return found
}

/** `units`: returns the exit code. */
function units(system, asked) {
  const { top, settings, where, diff } = prepare(system, asked)
  const found = addedThings(diff, settings)
  if (found.length === 0) {
    system.out(`${NAME}: nothing added that the rule tests read\n`)
    return 0
  }
  const command = settings.commands.ruleUnits
  if (command === null) {
    system.out(`${NAME}: ${found.join(', ')}; set commands.ruleUnits to run the repo's rule tests\n`)
    return 0
  }
  system.out(`${NAME}: ${found.join(', ')}; running commands.ruleUnits at ${where.head.slice(0, 12)}\n`)
  // on the story's own tree: a detached worktree at its commit, removed at the end
  const folder = mkdtempSync(join(tmpdir(), 'saen-rule-units-'))
  const tree = join(folder, 'tree')
  try {
    if (system.git(top, ['worktree', 'add', '--detach', '--quiet', tree, where.head]).status !== 0) {
      throw stop("the story's worktree could not be made: not checked")
    }
    const setup = settings.commands.worktreeSetup
    if (typeof setup === 'string' && setup.trim() !== '') {
      const ran = spawnSync('/bin/bash', ['-c', setup], { cwd: tree, stdio: 'inherit', env: gitEnv() })
      if (ran.status !== 0) throw stop("commands.worktreeSetup failed in the story's worktree: not checked")
    }
    return system.run([system.broker, 'run', '--record', 'rule-units', '--story', asked.story, '--epic', asked.epic, '--', '/bin/bash', '-c', command], tree)
  } finally {
    system.git(top, ['worktree', 'remove', '--force', tree])
    rmSync(folder, { recursive: true, force: true })
  }
}

/** The command line as { name, epic, story }, or null. */
export function parseArgs(args) {
  const [name, ...rest] = args
  if (name !== 'units' && name !== 'no-save') return null
  if (rest.length !== 4 && rest.length !== 6) return null
  const asked = { name, epic: undefined, story: undefined }
  for (let i = 0; i < rest.length; i += 2) {
    if (rest[i] === '--epic' && asked.epic === undefined && FOLDER.test(rest[i + 1])) asked.epic = rest[i + 1]
    else if (rest[i] === '--story' && asked.story === undefined && STORY.test(rest[i + 1])) asked.story = rest[i + 1]
    else if (rest[i] === '--branch' && asked.branch === undefined && FIX_BRANCH.test(rest[i + 1])) asked.branch = rest[i + 1]
    else return null
  }
  return asked.epic !== undefined && asked.story !== undefined ? asked : null
}

/** Runs the command line `args`; returns the exit code. It never throws. */
export function main(args, system = SYSTEM) {
  const asked = parseArgs(args)
  if (asked === null) {
    system.err(`${NAME}: ${USAGE}\n`)
    return 2
  }
  try {
    return asked.name === 'units' ? units(system, asked) : noSave(system, asked)
  } catch (error) {
    if (error instanceof Stop) {
      system.err(`${NAME}: ${error.message}\n`)
      return error.code
    }
    system.err(`${NAME}: ${safe(error?.message ?? error)}\n`)
    return 1
  }
}

const CODE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/i
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)\u0001(\d+)\u0001/g

/** The module names a source text imports or requires, as [{ name, line }]. Comments and the insides of strings are
 * set aside first, so an import written in a comment or a fixture string is not one. */
function importsOf(text) {
  const literals = []
  const token = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|(?<=(?:^|[(,=:[!&|?{};])[ \t]*)\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])+\/|'(?:\\[\s\S]|[^'\\\n])*'|"(?:\\[\s\S]|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`/gm
  const code = text.replace(token, (found) => {
    const lines = '\n'.repeat(found.split('\n').length - 1)
    if (found[0] === '/') return ` ${lines}`
    literals.push(found.slice(1, -1))
    return `\u0001${literals.length - 1}\u0001${lines}`
  })
  return [...code.matchAll(SPECIFIER)].map((m) => ({ name: literals[Number(m[1])], line: code.slice(0, m.index).split('\n').length }))
}

/** A .json text as a value, comments and trailing commas allowed (tsconfig.json has both), or null. */
function parseLoose(text) {
  const bare = text.replace(/("(?:\\.|[^"\\\n])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, kept) => kept ?? ' ')
    .replace(/("(?:\\.|[^"\\\n])*")|,(?=\s*[}\]])/g, (_, kept) => kept ?? '')
  try {
    return JSON.parse(bare)
  } catch {
    return null
  }
}

/** Reads the files of the story's commit: { has(path), text(path), json(path) }. */
function commitFiles(system, top, head) {
  const all = new Set(gitText(system, top, ['ls-tree', '-r', '-z', '--name-only', head], 'listing the files').split('\0').filter(Boolean))
  const text = (path) => gitText(system, top, ['cat-file', 'blob', `${head}:${path}`], `reading ${safe(path)}`)
  const json = (path) => {
    if (!all.has(path)) return null
    const value = parseLoose(text(path))
    if (value === null || typeof value !== 'object') throw stop(`${safe(path)} is not JSON`)
    return value
  }
  return { all, has: (path) => all.has(path), text, json }
}

/** The names of the repo's workspace packages. */
function workspaceNames(files) {
  const root = files.json('package.json')?.workspaces
  const globs = [...(Array.isArray(root) ? root : (root?.packages ?? []))]
  if (files.has('pnpm-workspace.yaml')) {
    let inList = false
    for (const row of files.text('pnpm-workspace.yaml').split('\n')) {
      if (/^\S/.test(row)) inList = row.startsWith('packages:')
      const item = /^\s*-\s*['"]?([^'"#]+?)['"]?\s*(?:#.*)?$/.exec(row)
      if (inList && item) globs.push(item[1])
    }
  }
  const clean = (glob) => String(glob).replace(/^\.\//, '').replace(/\/$/, '')
  const out = globs.filter((g) => !String(g).startsWith('!')).map(clean)
  const not = globs.filter((g) => String(g).startsWith('!')).map((g) => clean(String(g).slice(1)))
  const names = new Set()
  for (const path of files.all) {
    if (!path.endsWith('/package.json') || path.includes('node_modules/')) continue
    const folder = posix.dirname(path)
    if (!out.some((g) => matchesPath(g, folder)) || not.some((g) => matchesPath(g, folder))) continue
    const name = files.json(path).name
    if (typeof name === 'string') names.add(name)
  }
  return names
}

/** The nearest path `<folder above the file>/<name>` that the commit has, or null. */
function nearest(files, path, name) {
  for (let folder = posix.dirname(path); ; folder = posix.dirname(folder)) {
    const found = folder === '.' ? name : `${folder}/${name}`
    if (files.has(found)) return found
    if (folder === '.') return null
  }
}

/** True when the module name fits an alias key: exact, or the text around its one `*`. */
function aliased(keys, name) {
  return keys.some((key) => {
    const [before, after] = key.split('*')
    return after === undefined ? name === key : name.startsWith(before) && name.endsWith(after)
  })
}

/** The alias keys (compilerOptions.paths) of the config at `path` and of the files it extends, one level. */
function pathAliases(files, path) {
  const config = parseLoose(files.text(path))
  const keys = Object.keys(config?.compilerOptions?.paths ?? {})
  for (const base of [config?.extends ?? []].flat()) {
    if (typeof base !== 'string' || !base.startsWith('.')) continue // a package's config is not in the commit
    const at = posix.join(posix.dirname(path), base)
    const found = [at, `${at}.json`].find((one) => files.has(one))
    if (found !== undefined) keys.push(...Object.keys(parseLoose(files.text(found))?.compilerOptions?.paths ?? {}))
  }
  return keys
}

/** The module names of the check file at `path` that nothing saved provides: ["path:line: ..."]. */
function unsaved(files, path, workspaces) {
  const own = nearest(files, path, 'package.json')
  const manifests = [own === null ? null : files.json(own), files.json('package.json')].filter(Boolean)
  const saved = new Set(manifests.flatMap((m) => Object.keys({ ...m.dependencies, ...m.devDependencies, ...m.optionalDependencies })))
  const keys = Object.keys((own === null ? null : files.json(own).imports) ?? {})
  for (const config of ['tsconfig.json', 'jsconfig.json']) {
    for (const found of new Set([nearest(files, path, config), files.has(config) ? config : null])) {
      if (found !== null) keys.push(...pathAliases(files, found))
    }
  }
  const bad = []
  for (const { name, line } of importsOf(files.text(path))) {
    if (/^[./]/.test(name) || name.includes(':') || name === '' || aliased(keys, name)) continue
    const pkg = name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/')
    if (BUILTINS.has(pkg) || saved.has(pkg) || workspaces.has(pkg)) continue
    bad.push(`${safe(path)}:${line}: the package ${safe(pkg)} is not in the dependencies or devDependencies of package.json (an alias goes in compilerOptions.paths of tsconfig.json)`)
  }
  return bad
}

/** The `--no-save` installs of the script at `path`: ["path:line: ..."]. A line ending in `\` goes on. */
function notSaving(files, path) {
  const bad = []
  let held = ''
  let at = 0
  files.text(path).split('\n').forEach((row, i) => {
    if (held === '') at = i + 1
    if (row.endsWith('\\')) {
      held += `${row.slice(0, -1)} `
      return
    }
    const whole = held + row
    held = ''
    if (/^\s*(?:#|\/\/|\*|\/\*)/.test(whole)) return
    // quotes, commas and brackets go, so the argument list ['install', '--no-save'] reads like a command line
    if (NO_SAVE.test(whole.replace(/['"`,[\]]/g, ' '))) bad.push(`${safe(path)}:${at}: installs a package with --no-save`)
  })
  return bad
}

/** `no-save`: returns the exit code. */
function noSave(system, asked) {
  const { top, settings, where, diff } = prepare(system, asked)
  const files = commitFiles(system, top, where.head)
  const workspaces = workspaceNames(files)
  const bad = []
  for (const { status, path } of diff.files) {
    if (status === 'D' || !files.has(path)) continue
    if (isCheckFile(path, settings) && CODE_FILE.test(path)) bad.push(...unsaved(files, path, workspaces))
    if (path.startsWith('scripts/')) bad.push(...notSaving(files, path))
  }
  if (bad.length === 0) {
    system.out(`${NAME}: no check needs a package that is not saved\n`)
    return 0
  }
  for (const text of bad) system.err(`${NAME}: ${text}\n`)
  return 1
}

function startedFrom() {
  try {
    const arg = process.argv[1]
    return arg !== undefined && realpathSync(arg) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (startedFrom()) process.exitCode = main(process.argv.slice(2))
