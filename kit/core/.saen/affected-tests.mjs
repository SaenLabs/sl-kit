#!/usr/bin/env node
// affected-tests.mjs: lists every test of every file that imports, runs or copies a file that changed, so a builder
// or a fixer runs those tests besides its own (docs/WORKFLOW.md § 2 and § 3).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and git only. It writes nothing anywhere and reads no setting.
//
//   node .saen/affected-tests.mjs [--base <commit>] [<path> ...]
//
// Exit codes: 0 the list was printed (also when it is empty, if no changed file is a code file); 1 git could not list
// the files or the diff (nothing on stdout), or the list is empty although a changed file is a code file (the empty
// list and its summary are printed; stderr adds `affected-tests: 0 tests for <m> changed files, <k> of them code;
// nothing would run`); 2 bad arguments, neither paths nor --base, a path outside the repo (after following links), a
// path that is neither on disk nor known to git, a bad --base, a path with a control character, a test path that
// cannot be printed on one line, or the script was not started from its file but as a folder, through stdin or with -e.
//
// CODE FILES. A changed file is a code file when its extension (letter case ignored) is one of js mjs cjs jsx ts tsx
// mts cts py go rb rs java kt swift php sql sh bash; a deleted one counts. Markdown, JSON, YAML, CSS, text and any
// other data file is not code: an empty list for those alone stays exit 0.
//
// WHICH REPO. opt-in.mjs's openRepo chooses it from the working folder; git runs in its top folder with SAFE_GIT,
// gitEnv, GIT_ALLOW_PROTOCOL=none and no shell (spawnSync with an argument list).
//
// THE CHANGED FILES. Each <path> (relative to the working folder; a folder stands for the known files under it) and,
// with --base, every path of `git diff --name-only --no-renames <merge base of --base and HEAD>` against the work
// tree, plus the untracked files that are not ignored. Counting from the merge base keeps out what other stories
// merged into the base since. --base must pass opt-in.mjs's isCommitName and hold only letters, digits and
// . _ / ~ ^ -; it is turned into a full id before any other git command sees it. A deleted path counts: its tests
// are found by what still names it.
//
// THE FILES IT KNOWS: tracked plus untracked-not-ignored files. A TEST FILE is `*.test.<ext>` or `*.spec.<ext>`
// (ext: js mjs cjs jsx ts tsx mts cts), `test_*.py` or `*_test.py`.
//
// THE EDGES, read forward from every test file, each file read once (so a cycle ends); a file over 1 MiB, not a
// regular file, or not UTF-8 is reached but not read:
//   - imports, in js mjs cjs jsx ts tsx mts cts files: `import … from`, `export … from`, `import '…'`, `import('…')`
//     and `require('…')` with a string literal. A relative one (`./`, `../`) resolves as the file itself, then with
//     each of those extensions, then `<rel>/index.<ext>`; last, as TypeScript does, a path ending `.js`, `.jsx`, `.mjs`
//     or `.cjs` that is no known file resolves to its source with `.ts` then `.tsx`, `.tsx`, `.mts` or `.cts`.
//   - workspace packages, for a bare name: the folders that pnpm-workspace.yaml's `packages:` (read without a YAML
//     library: a plain list, block or `[...]`) or else the top package.json's `workspaces` (a list, or
//     `{ "packages": [...] }`) match, with `*`, `**` and `!` exclusions; each folder's package.json `name` maps the
//     name to it. The import resolves through `exports` (a string, `"."` and subpath keys with `*`, every
//     condition's target, nested ones included), else `main`, `module` and `types`, else `src/index.<ext>` and
//     `index.<ext>`. A target that is not a known file (built output, which git ignores) resolves to every known file
//     under the package's folder. Only known package.json files under the top folder are read.
//   - tsconfig.json `paths`, for a bare name that is no workspace package: the nearest known tsconfig.json above the
//     importing file (comments and trailing commas allowed; `extends` to a relative known file followed, at most 8
//     deep) gives `baseUrl` and `paths`; a pattern with one `*` or none matches; each target, with the `*` text put
//     in and joined to `baseUrl` (to the folder of the file that sets `paths` when `baseUrl` is missing), resolves as
//     a relative import does. A target outside the top folder is not followed. Any other bare name (a dependency,
//     `node:` modules) is outside the repo and ignored.
//   - paths named in the text, in those files and in sh, bash and py files: every run of `A-Z a-z 0-9 _ . / @ + -`
//     that ends in a file extension, with leading `./`, `../` and `/` parts dropped, fits each known file whose path
//     it is or whose path ends in `/` and it. Other files (Markdown, JSON, YAML, data) are reached but not read.
//   - byte copies: files with the same git blob id at the base (--base's merge base, else HEAD) as a changed file.
//
// AFFECTED: every test file that reaches a changed file or one of its copies, and every changed test file.
// A changed file no test reaches is PLACED BY ITS GROUP (the test files under the nearest folder above it that holds
// any; the whole repo's when none does) when it is a code file whose imports are not followed (py go rb rs java kt
// swift php sql sh bash), cannot be read, is deleted, sits under the folder of an import that cannot be resolved or
// of a tsconfig.json that cannot be read, or when the workspace list cannot be read. stderr names it:
// `affected-tests: cannot place <path> (<why>): its group <folder>/ is listed`. Any other changed file no test
// reaches: `affected-tests: no test reaches <path>`, and it adds nothing.
//
// OUTPUT (stdout): the affected test paths from the top folder, sorted, each once, one per line; then
// `affected-tests: <n> tests for <m> changed files (<g> placed by their group, <z> reached by no test)`. A test path
// holding a control or bidi character is refused (exit 2), never printed. stderr text is printed with such
// characters escaped.
//
// WHAT IT DOES NOT COVER. Aliases a bundler alone defines (Vite or webpack `resolve.alias`, Next.js settings outside
// tsconfig.json) are bare names that are no workspace package and fit no `paths` pattern: not followed (an accepted
// gap). A path built at run time from pieces (`'x-' + name + '.mjs'`) or an import from a variable is not followed;
// a file read through a folder listing (readdirSync) is reached only when some reached file names it. A path named
// only in a comment still counts, and a common name (`SKILL.md`, `index.ts`) fits every file so named: the list errs
// on the side of more tests. The release's full run catches what these shapes hide.
//
// Importing this file runs nothing. It exports main and SYSTEM; a caller passes its own system to main, which may add
// testFiles (checks.testFiles patterns: more test files) and each(path, tests, how) (per changed file; how: reached,
// group or none).
import { spawnSync } from 'node:child_process'
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitEnv, isCommitName, matchesPath, openRepo, SAFE_GIT } from './opt-in.mjs'

const NAME = 'affected-tests'
const USAGE = 'usage: node .saen/affected-tests.mjs [--base <commit>] [<path> ...]'
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const COMMIT_NAME = /^[A-Za-z0-9][A-Za-z0-9._/~^-]{0,255}$/
// a control character, or one that changes how text is shown
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u // eslint-disable-line no-control-regex
const HIDDEN_ALL = new RegExp(HIDDEN.source, 'gu')
const MAX_READ = 1024 * 1024
const MAX_GIT_BYTES = 256 * 1024 * 1024
const GIT_TIMEOUT_MS = 120_000
const MAX_EXTENDS = 8
const JS = ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts']
const NAMES_ONLY = ['sh', 'bash', 'py']
// The TypeScript source an emitted-file specifier names when the emitted file is not there (`./x.js` is `./x.ts`).
const TS_SOURCE = { js: ['ts', 'tsx'], jsx: ['tsx'], mjs: ['mts'], cjs: ['cts'] }
const NOT_FOLLOWED = new Set(['py', 'go', 'rb', 'rs', 'java', 'kt', 'swift', 'php', 'sql', 'sh', 'bash'])
// CODE FILES in the header: the extensions above, followed or not
const CODE = new Set([...JS, ...NOT_FOLLOWED])
const TEST_FILE = new RegExp(`(?:^|/)(?:[^/]+\\.(?:test|spec)\\.(?:${JS.join('|')})|test_[^/]*\\.py|[^/]+_test\\.py)$`)
// import … from '…', export … from '…', import '…', import('…'), require('…')
const IMPORT = /\b(?:from|import|require)\s*(?:\(\s*)?(['"`])([^'"`\n]{1,1024})\1/g
const NAME_RUN = /[A-Za-z0-9_./@+-]+/g

// ── the system ───────────────────────────────────────────────────────────────

/** Everything this script asks of the system besides git and reading files. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

// ── small helpers ────────────────────────────────────────────────────────────

class BadArguments extends Error {}
class GitFailed extends Error {}

const ext = (path) => {
  const m = /\.([A-Za-z0-9]+)$/.exec(basename(path))
  return m ? m[1].toLowerCase() : ''
}
const isTest = (path) => TEST_FILE.test(path)
const under = (path, folder) => folder === '' || path.startsWith(`${folder}/`)

/** Text safe to print on one line: a backslash twice, a control or hidden character as \xNN or \uNNNN. */
function escapeText(text) {
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(HIDDEN_ALL, (c) => {
      const code = c.charCodeAt(0)
      return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
    })
}

/** A path from the top folder, normalized, or null when it leaves the top folder. */
function inTop(path) {
  const n = posix.normalize(path)
  if (n === '.' || n === './') return ''
  if (n === '..' || n.startsWith('../') || n.startsWith('/')) return null
  return n.replace(/\/$/, '')
}

/** Runs git in `top` with SAFE_GIT, gitEnv, no replace refs and no protocol; never a shell. */
function git(top, args) {
  const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: MAX_GIT_BYTES,
  })
  return { ok: !ran.error && ran.status === 0, stdout: ran.stdout ?? Buffer.alloc(0) }
}

/** The NUL-separated paths git printed. */
const zList = (bytes) => bytes.toString('utf8').split('\0').filter((p) => p !== '')

function gitList(top, args, what) {
  const ran = git(top, args)
  if (!ran.ok) throw new GitFailed(`git could not list ${what}`)
  return zList(ran.stdout)
}

// ── the arguments ────────────────────────────────────────────────────────────

function parse(argv) {
  let base = null
  const paths = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (typeof arg !== 'string' || arg === '') throw new BadArguments('an argument is empty')
    if (HIDDEN.test(arg)) throw new BadArguments('an argument holds a control character')
    if (arg === '--base') {
      if (base !== null || i + 1 >= argv.length) throw new BadArguments('--base is given twice or has no value')
      base = argv[(i += 1)]
      if (!isCommitName(base) || !COMMIT_NAME.test(base)) throw new BadArguments('--base is not a commit name')
    } else if (arg.startsWith('-')) {
      throw new BadArguments(`unknown option ${escapeText(arg)}`)
    } else {
      paths.push(arg)
    }
  }
  if (base === null && paths.length === 0) throw new BadArguments('give --base or at least one path')
  return { base, paths }
}

/** The full id that a checked name gives, peeled to a commit; not a commit here: BadArguments. */
function commitId(top, name) {
  const ran = git(top, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`])
  const id = ran.ok ? ran.stdout.toString('latin1').trim() : ''
  if (!COMMIT.test(id)) throw new BadArguments(`--base ${escapeText(name)} is not a commit in this repo`)
  return id
}

/** A path argument as a path from the top folder; refused when it leaves the repo or is nowhere. */
function argPath(top, cwd, arg, known) {
  const full = resolve(cwd, arg)
  let parent
  try {
    parent = realpathSync(dirname(full))
  } catch {
    parent = null
  }
  const lexical = parent === null ? null : relative(top, join(parent, basename(full))).split(sep).join('/')
  const rel = lexical === null ? null : inTop(lexical)
  if (rel === null || isAbsolute(lexical ?? '')) throw new BadArguments(`${escapeText(arg)} is outside the repo`)
  let stat = null
  try {
    stat = lstatSync(join(top, rel))
  } catch {
    stat = null
  }
  if (stat !== null) {
    const real = realpathSync(join(top, rel))
    const back = relative(top, real).split(sep).join('/')
    if (inTop(back) === null || isAbsolute(back)) throw new BadArguments(`${escapeText(arg)} leads outside the repo`)
    if (stat.isDirectory()) return [...known].filter((p) => under(p, rel))
    return [rel]
  }
  if (known.has(rel)) return [rel]
  throw new BadArguments(`${escapeText(arg)} is neither on disk nor known to git`)
}

// ── reading files ────────────────────────────────────────────────────────────

const decoder = new TextDecoder('utf-8', { fatal: true })

/** { text } or { why }: a regular file under the top folder, at most 1 MiB, UTF-8. A FIFO is never opened. */
function readText(top, rel) {
  const full = join(top, rel)
  let fd
  try {
    let stat
    try {
      stat = lstatSync(full)
    } catch (error) {
      return { why: error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 'deleted' : 'unreadable' }
    }
    if (!stat.isFile()) return { why: 'not a regular file' }
    if (stat.size > MAX_READ) return { why: 'over 1 MiB' }
    const back = relative(top, realpathSync(dirname(full))).split(sep).join('/')
    if (inTop(back) === null || isAbsolute(back)) return { why: 'outside the repo' }
    fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const opened = fstatSync(fd)
    if (!opened.isFile()) return { why: 'not a regular file' }
    if (opened.size > MAX_READ) return { why: 'over 1 MiB' }
    try {
      return { text: decoder.decode(readFileSync(fd)) }
    } catch {
      return { why: 'not UTF-8' }
    }
  } catch {
    return { why: 'unreadable' }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** JSON with `//` and `/* *\/` comments and trailing commas, read without a library; throws when it is not. */
function parseJsonc(text) {
  let out = ''
  let i = 0
  let inString = false
  while (i < text.length) {
    const c = text[i]
    if (inString) {
      out += c
      if (c === '\\') {
        out += text[i + 1] ?? ''
        i += 2
        continue
      }
      if (c === '"') inString = false
      i += 1
    } else if (c === '"') {
      inString = true
      out += c
      i += 1
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      if (end < 0) throw new Error('an unclosed comment')
      i = end + 2
    } else if (c === ',') {
      let j = i + 1
      while (j < text.length && /\s/.test(text[j])) j += 1
      if (text[j] !== '}' && text[j] !== ']') out += c
      i += 1
    } else {
      out += c
      i += 1
    }
  }
  return JSON.parse(out)
}

// ── the workspace packages ───────────────────────────────────────────────────

/** The folder patterns of pnpm-workspace.yaml's `packages:`; throws when it cannot be parsed. */
function pnpmPatterns(text) {
  const lines = text.split(/\r?\n/)
  const unquote = (v) => {
    const t = v.trim()
    if (/^'[^']*'$/.test(t) || /^"[^"]*"$/.test(t)) return t.slice(1, -1)
    if (t === '' || /['"[\]{},]/.test(t)) throw new Error(`a pattern it cannot read: ${t}`)
    return t
  }
  const noComment = (line) => line.replace(/\s+#.*$/, '').replace(/^#.*$/, '')
  const at = lines.findIndex((line) => /^packages\s*:/.test(line))
  if (at < 0) return []
  const rest = noComment(lines[at].replace(/^packages\s*:/, '')).trim()
  if (rest.startsWith('[')) {
    let flow = rest
    for (let k = at + 1; !flow.includes(']') && k < lines.length; k += 1) flow += ` ${noComment(lines[k]).trim()}`
    const m = /^\[(.*)\]$/.exec(flow.trim())
    if (!m) throw new Error('packages: is not a closed list')
    return m[1].trim() === '' ? [] : m[1].split(',').map(unquote)
  }
  if (rest !== '') throw new Error('packages: is not a list')
  const patterns = []
  for (let k = at + 1; k < lines.length; k += 1) {
    const line = noComment(lines[k])
    if (line.trim() === '') continue
    if (!/^\s/.test(line)) break
    const item = /^\s+-\s+(.*)$/.exec(line)
    if (!item) throw new Error('packages: holds a line that is not a list item')
    patterns.push(unquote(item[1]))
  }
  return patterns
}

/** A folder pattern (`*`, `**`) as a regular expression over a folder path from the top. */
function folderPattern(pattern) {
  const p = pattern.replace(/^\.\//, '').replace(/\/+$/, '')
  let source = ''
  for (let i = 0; i < p.length; i += 1) {
    if (p.startsWith('**/', i)) {
      source += '(?:.*/)?'
      i += 2
    } else if (p.startsWith('**', i)) {
      source += '.*'
      i += 1
    } else if (p[i] === '*') source += '[^/]*'
    else source += p[i].replace(/[.+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${source}$`)
}

/** { packages: Map<name, { dir, json }>, error } from the known files. */
function readWorkspaces(top, known) {
  const packages = new Map()
  let patterns = null
  try {
    if (known.has('pnpm-workspace.yaml')) {
      const read = readText(top, 'pnpm-workspace.yaml')
      if (read.why) throw new Error(`pnpm-workspace.yaml cannot be read (${read.why})`)
      try {
        patterns = pnpmPatterns(read.text)
      } catch (error) {
        throw new Error(`pnpm-workspace.yaml cannot be parsed: ${error.message}`)
      }
    } else if (known.has('package.json')) {
      const read = readText(top, 'package.json')
      if (read.why) throw new Error(`package.json cannot be read (${read.why})`)
      let json
      try {
        json = JSON.parse(read.text)
      } catch {
        throw new Error('package.json is not JSON')
      }
      const w = json?.workspaces
      const list = Array.isArray(w) ? w : Array.isArray(w?.packages) ? w.packages : w === undefined ? [] : null
      if (list === null || !list.every((p) => typeof p === 'string')) throw new Error('package.json workspaces is not a list')
      patterns = list
    }
    if (!patterns || patterns.length === 0) return { packages, error: null }
    const include = patterns.filter((p) => !p.startsWith('!')).map(folderPattern)
    const exclude = patterns.filter((p) => p.startsWith('!')).map((p) => folderPattern(p.slice(1)))
    for (const file of known) {
      if (basename(file) !== 'package.json' || file === 'package.json') continue
      const dir = dirname(file)
      if (!include.some((re) => re.test(dir)) || exclude.some((re) => re.test(dir))) continue
      const read = readText(top, file)
      if (read.why === 'deleted') continue
      if (read.why) throw new Error(`${file} cannot be read (${read.why})`)
      let json
      try {
        json = JSON.parse(read.text)
      } catch {
        throw new Error(`${file} is not JSON`)
      }
      if (json && typeof json.name === 'string' && json.name !== '') packages.set(json.name, { dir, json })
    }
    return { packages, error: null }
  } catch (error) {
    return { packages: new Map(), error: error.message }
  }
}

/** Every string target of an `exports` value, nested conditions and lists included. */
function targetsOf(value, out = []) {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const v of value) targetsOf(v, out)
  else if (value !== null && typeof value === 'object') for (const v of Object.values(value)) targetsOf(v, out)
  return out
}

/** The targets `exports` gives for a subpath key (`.` or `./x`), or null when it has no key for it. */
function exportTargets(exp, key) {
  let map = exp
  if (typeof exp === 'string' || Array.isArray(exp) || exp === null || typeof exp !== 'object') map = { '.': exp }
  else if (!Object.keys(exp).every((k) => k.startsWith('.'))) map = { '.': exp }
  if (Object.hasOwn(map, key)) return targetsOf(map[key])
  const out = []
  for (const [k, v] of Object.entries(map)) {
    const star = k.indexOf('*')
    if (star < 0 || k.indexOf('*', star + 1) >= 0) continue
    const [pre, post] = [k.slice(0, star), k.slice(star + 1)]
    if (key.length < pre.length + post.length || !key.startsWith(pre) || !key.endsWith(post)) continue
    const middle = key.slice(pre.length, key.length - post.length)
    out.push(...targetsOf(v).map((t) => t.split('*').join(middle)))
  }
  return out.length > 0 ? out : null
}

// ── the graph ────────────────────────────────────────────────────────────────

class Graph {
  constructor(top, known, workspaces, err) {
    this.top = top
    this.known = known
    this.workspaces = workspaces
    this.err = err
    this.suffix = new Map()
    for (const file of known) {
      const parts = file.split('/')
      for (let i = 0; i < parts.length; i += 1) {
        const key = parts.slice(i).join('/')
        if (!this.suffix.has(key)) this.suffix.set(key, [])
        this.suffix.get(key).push(file)
      }
    }
    this.suspect = [] // { folder, why }
    this.told = new Set()
    this.tsconfigs = new Map()
    this.packageFiles = new Map()
  }

  tell(line) {
    if (this.told.has(line)) return
    this.told.add(line)
    this.err(`${NAME}: ${line}\n`)
  }

  /**
   * The first known file a relative path gives: itself, then with each extension, then <rel>/index.<ext>; last, as
   * TypeScript does, a `.js`, `.jsx`, `.mjs` or `.cjs` path that is no known file names its `.ts`/`.tsx`, `.tsx`,
   * `.mts` or `.cts` source.
   */
  resolveRel(rel) {
    if (rel === null) return null
    for (const c of [rel, ...JS.map((e) => `${rel}.${e}`), ...JS.map((e) => `${rel}/index.${e}`)]) {
      if (this.known.has(c)) return c
    }
    const m = /\.(js|jsx|mjs|cjs)$/.exec(rel)
    if (m === null) return null
    const stem = rel.slice(0, -m[0].length)
    for (const e of TS_SOURCE[m[1]]) {
      if (this.known.has(`${stem}.${e}`)) return `${stem}.${e}`
    }
    return null
  }

  cannotResolve(spec, file, folder, why) {
    this.tell(`cannot resolve '${escapeText(spec)}' in ${escapeText(file)}`)
    this.suspect.push({ folder, why })
  }

  filesUnder(dir) {
    if (!this.packageFiles.has(dir)) this.packageFiles.set(dir, [...this.known].filter((p) => under(p, dir)))
    return this.packageFiles.get(dir)
  }

  /** The files a workspace import reaches, or null when it names no workspace package. */
  workspaceEdges(spec, file) {
    const parts = spec.split('/')
    const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
    const pkg = this.workspaces.get(name)
    if (!pkg) return null
    const sub = spec.slice(name.length).replace(/^\//, '')
    const { dir, json } = pkg
    let targets
    if (json.exports !== undefined) {
      targets = exportTargets(json.exports, sub === '' ? '.' : `./${sub}`)
      if (targets === null) {
        this.cannotResolve(spec, file, dir, `an import of its package cannot be resolved`)
        return []
      }
    } else if (sub !== '') {
      const found = this.resolveRel(inTop(posix.join(dir, sub)))
      if (found === null) {
        this.cannotResolve(spec, file, dir, `an import of its package cannot be resolved`)
        return []
      }
      return [found]
    } else {
      targets = ['main', 'module', 'types'].map((k) => json[k]).filter((t) => typeof t === 'string')
      if (targets.length === 0) {
        const found = [...JS.map((e) => `src/index.${e}`), ...JS.map((e) => `index.${e}`)].find((c) => this.known.has(posix.join(dir, c)))
        return found ? [posix.join(dir, found)] : this.filesUnder(dir)
      }
    }
    const out = []
    for (const target of targets) {
      const rel = inTop(posix.join(dir, target))
      if (rel === null) continue
      if (this.known.has(rel)) out.push(rel)
      else out.push(...this.filesUnder(dir))
    }
    return out
  }

  /** { baseDir, paths } of a tsconfig.json, `extends` followed; null when it cannot be read (named once). */
  tsconfig(file) {
    if (this.tsconfigs.has(file)) return this.tsconfigs.get(file)
    let result = null
    try {
      const chain = []
      let at = file
      while (at !== null) {
        if (chain.includes(at)) throw new Error('an extends loop')
        if (chain.length > MAX_EXTENDS) throw new Error(`extends deeper than ${MAX_EXTENDS}`)
        const read = readText(this.top, at)
        if (read.why) throw new Error(read.why)
        const json = parseJsonc(read.text)
        chain.push(at)
        const options = json?.compilerOptions ?? {}
        result = result ?? { baseUrl: undefined, paths: undefined, pathsDir: null, baseDir: null }
        if (result.baseUrl === undefined && typeof options.baseUrl === 'string') {
          result.baseUrl = options.baseUrl
          result.baseDir = inTop(posix.join(dirname(at), options.baseUrl))
        }
        if (result.paths === undefined && options.paths && typeof options.paths === 'object') {
          result.paths = options.paths
          result.pathsDir = dirname(at) === '.' ? '' : dirname(at)
        }
        at = null
        if (typeof json?.extends === 'string' && /^\.\.?\//.test(json.extends)) {
          const next = inTop(posix.join(dirname(chain[chain.length - 1]), json.extends))
          if (next !== null) at = this.known.has(next) ? next : this.known.has(`${next}.json`) ? `${next}.json` : null
        }
      }
      result = { baseDir: result.baseUrl !== undefined ? result.baseDir : result.pathsDir, paths: result.paths ?? {} }
    } catch {
      result = null
      const folder = dirname(file) === '.' ? '' : dirname(file)
      this.tell(`cannot read ${escapeText(file)}: changed files under ${escapeText(folder || '.')}/ that no test reaches are placed by their group`)
      this.suspect.push({ folder, why: `${escapeText(file)} cannot be read` })
    }
    this.tsconfigs.set(file, result)
    return result
  }

  /** The files a tsconfig.json `paths` import reaches; [] when no pattern fits or no target is a known file. */
  pathsEdges(spec, file) {
    let dir = dirname(file)
    let found = null
    for (;;) {
      const candidate = dir === '.' ? 'tsconfig.json' : `${dir}/tsconfig.json`
      if (this.known.has(candidate)) {
        found = candidate
        break
      }
      if (dir === '.') break
      dir = dirname(dir)
    }
    if (found === null) return []
    const config = this.tsconfig(found)
    if (config === null || config.baseDir === null) return []
    const out = []
    for (const [pattern, targets] of Object.entries(config.paths)) {
      const star = pattern.indexOf('*')
      if (star >= 0 && pattern.indexOf('*', star + 1) >= 0) continue
      let middle = ''
      if (star < 0) {
        if (pattern !== spec) continue
      } else {
        const [pre, post] = [pattern.slice(0, star), pattern.slice(star + 1)]
        if (spec.length < pre.length + post.length || !spec.startsWith(pre) || !spec.endsWith(post)) continue
        middle = spec.slice(pre.length, spec.length - post.length)
      }
      for (const target of Array.isArray(targets) ? targets : []) {
        if (typeof target !== 'string') continue
        const rel = this.resolveRel(inTop(posix.join(config.baseDir, target.split('*').join(middle))))
        if (rel !== null) out.push(rel)
      }
    }
    return out
  }

  /** Every known file that file `file` reaches in one step. */
  edges(file) {
    const kind = ext(file)
    const isJs = JS.includes(kind)
    if (!isJs && !NAMES_ONLY.includes(kind)) return []
    const read = readText(this.top, file)
    if (read.why) return []
    const text = read.text
    const out = new Set()
    if (isJs) {
      for (const m of text.matchAll(IMPORT)) {
        const spec = m[2]
        if (spec.includes('${')) continue
        if (spec.startsWith('./') || spec.startsWith('../') || spec === '.' || spec === '..') {
          const rel = inTop(posix.join(dirname(file), spec))
          if (rel === null) continue
          const found = this.resolveRel(rel)
          if (found !== null) out.add(found)
          else this.cannotResolve(spec, file, dirname(rel) === '.' ? '' : dirname(rel), 'an import of its folder cannot be resolved')
        } else if (/^[A-Za-z0-9@_]/.test(spec) && !spec.startsWith('node:') && !/\s/.test(spec)) {
          const ws = this.workspaceEdges(spec, file)
          for (const f of ws ?? this.pathsEdges(spec, file)) out.add(f)
        }
      }
    }
    for (const m of text.matchAll(NAME_RUN)) {
      const name = m[0].replace(/\.+$/, '').replace(/^(?:\.\.?\/|\/)+/, '')
      if (!/\.[A-Za-z0-9]+$/.test(name)) continue
      for (const f of this.suffix.get(name) ?? []) out.add(f)
    }
    out.delete(file)
    return [...out]
  }
}

// ── the run ──────────────────────────────────────────────────────────────────

/** The nearest folder above `path` that holds any test file, and those tests ('' is the top folder). */
function group(path, tests) {
  let dir = dirname(path) === '.' ? '' : dirname(path)
  for (;;) {
    const found = tests.filter((t) => under(t, dir))
    if (found.length > 0 || dir === '') return { folder: dir, tests: found }
    dir = dirname(dir) === '.' ? '' : dirname(dir)
  }
}

function run(system, asked) {
  const err = (text) => system.err(text)
  const opened = openRepo(system.cwd())
  if (opened.ok !== true || typeof opened.top !== 'string') throw new GitFailed(opened.error || 'the repo cannot be read')
  const top = opened.top
  const known = new Set(gitList(top, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], 'the files'))

  // the changed files
  const changed = new Set()
  let baseCommit = 'HEAD'
  if (asked.base !== null) {
    const id = commitId(top, asked.base)
    const mb = git(top, ['merge-base', id, 'HEAD'])
    const mergeBase = mb.ok ? mb.stdout.toString('latin1').trim() : ''
    if (!COMMIT.test(mergeBase)) throw new GitFailed('git found no merge base of --base and HEAD')
    baseCommit = mergeBase
    for (const p of gitList(top, ['diff', '--name-only', '--no-renames', '-z', mergeBase, '--'], 'the diff')) changed.add(p)
    for (const p of gitList(top, ['ls-files', '-z', '--others', '--exclude-standard'], 'the untracked files')) changed.add(p)
  }
  for (const arg of asked.paths) for (const p of argPath(top, system.cwd(), arg, known)) changed.add(p)
  for (const p of changed) known.add(p) // a deleted or ignored changed file can still be named

  // byte copies at the base
  const targets = new Map([...changed].map((c) => [c, new Set([c])]))
  const tree = git(top, ['ls-tree', '-r', '-z', '--full-tree', baseCommit])
  if (!tree.ok && asked.base !== null) throw new GitFailed('git could not list the base')
  if (tree.ok) {
    const byBlob = new Map()
    const blobOf = new Map()
    for (const entry of zList(tree.stdout)) {
      const m = /^\d+ blob ([0-9a-f]+)\t(.*)$/s.exec(entry)
      if (!m) continue
      blobOf.set(m[2], m[1])
      if (!byBlob.has(m[1])) byBlob.set(m[1], [])
      byBlob.get(m[1]).push(m[2])
    }
    for (const c of changed) for (const copy of byBlob.get(blobOf.get(c)) ?? []) targets.get(c).add(copy)
  }

  // the graph, forward from every test file
  const ws = readWorkspaces(top, known)
  if (ws.error) err(`${NAME}: the workspace list cannot be read (${escapeText(ws.error)}): changed files no test reaches are placed by their group\n`)
  const graph = new Graph(top, known, ws.packages, err)
  const isRoot = (path) => isTest(path) || (system.testFiles ?? []).some((pattern) => matchesPath(pattern, path))
  const each = system.each ?? (() => {})
  const tests = [...known].filter(isRoot).sort()
  const into = new Map() // file -> the files that reach it in one step
  const seen = new Set(tests)
  const queue = [...tests]
  while (queue.length > 0) {
    const file = queue.pop()
    for (const next of graph.edges(file)) {
      if (!into.has(next)) into.set(next, new Set())
      into.get(next).add(file)
      if (!seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
    }
  }

  // which tests reach each changed file or its copies
  const affected = new Set()
  let placed = 0
  let unreached = 0
  for (const c of [...changed].sort()) {
    if (isRoot(c) && existsSync(join(top, c))) affected.add(c)
    const reach = new Set()
    const back = [...targets.get(c)].filter((t) => seen.has(t))
    const visited = new Set(back)
    while (back.length > 0) {
      const f = back.pop()
      if (isRoot(f)) reach.add(f)
      for (const from of into.get(f) ?? []) {
        if (!visited.has(from)) {
          visited.add(from)
          back.push(from)
        }
      }
    }
    const live = [...reach].filter((t) => known.has(t) && existsSync(join(top, t))).sort()
    for (const t of live) affected.add(t)
    if (reach.size > 0 || isRoot(c)) { each(c, live, 'reached'); continue }
    let why = null
    if (ws.error) why = 'the workspace list cannot be read'
    else why = graph.suspect.find((s) => under(c, s.folder))?.why ?? null
    if (why === null && NOT_FOLLOWED.has(ext(c))) why = 'its imports are not followed'
    if (why === null) why = readText(top, c).why ?? null
    if (why === null) {
      unreached += 1
      err(`${NAME}: no test reaches ${escapeText(c)}\n`)
      each(c, [], 'none')
      continue
    }
    placed += 1
    const g = group(c, tests)
    for (const t of g.tests) if (existsSync(join(top, t))) affected.add(t)
    each(c, g.tests.filter((t) => existsSync(join(top, t))), 'group', why)
    err(`${NAME}: cannot place ${escapeText(c)} (${why}): its group ${escapeText(g.folder || '.')}/ is listed\n`)
  }

  const list = [...affected].sort()
  const bad = list.find((p) => HIDDEN.test(p))
  if (bad !== undefined) throw new BadArguments(`a test path holds a control character, so it cannot be listed: ${escapeText(bad)}`)
  system.out(list.map((p) => `${p}\n`).join(''))
  system.out(`${NAME}: ${list.length} tests for ${changed.size} changed files (${placed} placed by their group, ${unreached} reached by no test)\n`)
  const code = [...changed].filter((c) => CODE.has(ext(c))).length
  if (list.length === 0 && code > 0) {
    err(`${NAME}: 0 tests for ${changed.size} changed files, ${code} of them code; nothing would run\n`)
    return 1
  }
  return 0
}

// ── the command line ─────────────────────────────────────────────────────────

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(argv, system = SYSTEM) {
  try {
    return run(system, parse(argv))
  } catch (error) {
    if (error instanceof BadArguments) {
      system.err(`${NAME}: ${error.message}\n`)
      return 2
    }
    if (error instanceof GitFailed) {
      system.err(`${NAME}: ${escapeText(error.message)}\n`)
      return 1
    }
    system.err(`${NAME}: an error: ${escapeText(error instanceof Error ? error.message : String(error))}\n`)
    return 1
  }
}

/**
 * How node started this script: 'file' from its file, also through a symbolic link; 'text' when node was given
 * its text, through stdin or with -e; 'search' when node had to look for it (`node <folder>`, or `node x` for
 * x.js); null when it was not started but imported. (As in local-gate.mjs.)
 */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    if (/^\[eval\d+\]$/.test(basename(own))) return 'text'
    const [, arg] = process.argv
    if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return null
    const script = realpathSync(own)
    if (existsSync(arg) && realpathSync(arg) === script) return 'file'
    if (!isAbsolute(arg)) return null
    return realpathSync(createRequire(own).resolve(arg)) === script ? 'search' : null
  } catch {
    return null
  }
}

const started = startedFrom()
if (started === 'file') {
  process.exitCode = await main(process.argv.slice(2))
} else if (started !== null) {
  process.stderr.write(`${NAME}: start this script from its file, by its full name, not from a folder, through stdin or with -e\n${USAGE}\n`)
  process.exitCode = 2
}
