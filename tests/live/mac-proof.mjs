#!/usr/bin/env node
/**
 * mac-proof.mjs — the one script a Mac session runs for the kit's Mac proof rows (prove.mjs m1 to m9). Kit 1.9.6 made
 * m1 to m5; kit 1.9.8 (Epic 119) adds m6 to m9, the `mac` parts of R11, R12, R14 and R15, and they are the default list
 * (m1 to m5 run only when named: they make 1.9.6's claims, which 1.9.7 already meets). It needs node 22 or later, git,
 * and (for M5 only) claude on PATH; it installs nothing outside a temporary clone.
 *
 *   node mac-proof.mjs [--branch <branch or tag>] [--repo <url>] [--out <folder>] [--rows <m1,m2,...>] [--no-m5]
 *                      [--no-units] [--diagnose <repo folder>] [--push-to <owner/repo>] [--no-push] [--keep] [--help]
 *
 *   1. Checks: macOS, node >= 22, git, claude (only when m5 is among the rows). With --diagnose <repo folder> (a repo
 *      of the owner's on this Mac): that repo's `node .saen/process-kit-check.mjs` and `node .saen/hooks.mjs check`,
 *      run read-only (working folder the repo, a list of arguments, 60 s each), their whole output written to a local
 *      file `<state dir>/mac-proof/diagnose-<UTC stamp>.txt` (mode 0600; the state dir is SAEN_STATE_DIR, else
 *      ~/.saen-kit), outside <out>: never in the log tarball and never pushed. The logs get one line only:
 *      `diagnose: <n> self-check lines, <m> hook lines missing, <k> unreadable repos in the watchman's list; full output
 *      in <file name>`, <k> the folders of `<state dir>/watchman/repos.json` whose `.saen/process.json` cannot be read
 *      (Mac feedback A.7: the Mac's failing self-check and missing hooks are seen by the owner, and the names step does
 *      not refuse the tarball for a home path in that output).
 *   2. Clones --repo (default REPO_URL) at --branch (default BRANCH; a branch or a tag, as `git clone --branch` takes
 *      either) into a new temporary folder, and extracts the BASE_TAG tree beside it (`git archive` piped into `tar -x`)
 *      as the base side.
 *   3. `npm ci --ignore-scripts` in the clone: the macOS-only unit tests run with vitest, a devDependency.
 *   4. The macOS-only unit tests (not with --no-units): the files of tests/kit whose names MAC_UNITS matches.
 *   5. `node tests/live/prove.mjs --rows <rows> --mac-full --out <out>` (head; --rows, default m6 to m9, --no-m5 takes
 *      m5 out), then the rows of the list but m5 with `--base <the base tree>` (m5 makes no claim on the base; no base
 *      run when none is left). Not wrapped in a broker lease: M2 measures the busy cores of the whole Mac, and the
 *      scenes use temporary state folders of their own.
 *   6. SCRUB: in every text file of <out>, the home folder, the temporary folder, the user name and the host name become
 *      <HOME>, <TMP>, <USER> and <HOST>.
 *   7. NAMES: leaks() over <out> (a home path, the user or host name, an e-mail address, a secret: a real token shape,
 *      or a long high-entropy string that is none of the script's own names, see secretLike()), then the
 *      clone's scripts/check-public-safe.mjs over a fresh git repo that holds only <out> (its index). Either one finding:
 *      no tarball, no push, exit 1.
 *   8. A tarball <out>.tgz beside <out>, its path printed. Only with --push-to <owner/repo>: `gh repo view` must say the
 *      target is PRIVATE (else one line, no push); then the fresh repo (no history, no code: the log folder and the
 *      tarball only) is committed and pushed as `proof/kit-<KIT>-mac-<UTC stamp>`. gh missing or not signed in, or a
 *      failed push: one line, the tarball stays; not an error of the run.
 *   9. One screen: each row's head and base result, the units, the tarball, the pushed branch, the commit run and the
 *      tarball's sha256 (the release's proof table names both).
 *
 * Every program runs from a list of arguments, never a shell. Exit: 0 when the units pass, every head row PASS and every
 * base row FAIL; 1 otherwise; 2 bad arguments or a missing tool.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, hostname, tmpdir, userInfo } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const REPO_URL = 'https://github.com/SaenLabs/sl-kit.git'
export const KIT = '1.9.8'
export const BRANCH = 'feature/epic-119-kit-1.9.8'
export const BASE_TAG = 'v1.9.7'
export const MAC_UNITS = /^process-kit-[a-z0-9-]*(mac|launchd|soft)[a-z0-9-]*\.test\.mjs$/
/** Every Mac row; ids stay one digit (prove.mjs rowIds reads `m\d`), so m9 is the last one. */
export const MAC_ROWS = Object.freeze(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9'])
/** The rows of a run with no --rows: kit 1.9.8's own (m1 to m5 only when named). */
export const DEFAULT_ROWS = Object.freeze(['m6', 'm7', 'm8', 'm9'])
const TARGET = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/
const USAGE = 'usage: node tests/live/mac-proof.mjs [--branch <branch or tag>] [--repo <url>] [--out <folder>] [--rows <m1,m2,...>] [--no-m5] [--no-units] [--diagnose <repo folder>] [--push-to <owner/repo>] [--no-push] [--keep] [--help]'

/** The UTC stamp of a date: 20261218T101500Z. */
export const stamp = (date = new Date()) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')

/** The command line: { repo, branch, out, m5, rows, units, diagnose, pushTo, keep, help }; throws on a bad one. `rows`
 * is the list of Mac rows to run (default m6 to m9; --no-m5 takes m5 out of any list); `diagnose` a repo folder or null. */
export function argsOf(argv, now = new Date()) {
  const asked = { repo: REPO_URL, branch: BRANCH, out: resolve(`mac-proof-logs-${stamp(now)}`), m5: true, rows: [...DEFAULT_ROWS], units: true, diagnose: null, pushTo: null, keep: false, help: false }
  for (let at = 0; at < argv.length; at += 1) {
    const [option, value] = [argv[at], argv[at + 1]]
    const flag = { '--no-m5': ['m5', false], '--no-units': ['units', false], '--no-push': ['pushTo', null], '--keep': ['keep', true], '--help': ['help', true], '-h': ['help', true] }[option]
    if (flag) { asked[flag[0]] = flag[1]; continue }
    if (value === undefined || value.startsWith('--')) throw new Error(`${option} needs a value`)
    at += 1
    if (option === '--repo' && /^(https:\/\/|git@|\/)\S+$/.test(value)) asked.repo = value
    else if (option === '--branch' && /^[A-Za-z0-9._/-]{1,200}$/.test(value) && !value.includes('..') && !value.startsWith('-')) asked.branch = value
    else if (option === '--out') asked.out = resolve(value)
    else if (option === '--push-to' && TARGET.test(value)) asked.pushTo = value
    else if (option === '--diagnose') asked.diagnose = resolve(value)
    else if (option === '--rows' && value.split(',').every((id) => MAC_ROWS.includes(id))) asked.rows = MAC_ROWS.filter((id) => value.split(',').includes(id))
    else throw new Error(`unknown or bad option ${option}`)
  }
  if (argv.includes('--no-push')) asked.pushTo = null
  if (!asked.m5) asked.rows = asked.rows.filter((id) => id !== 'm5')
  asked.m5 = asked.rows.includes('m5')
  if (asked.rows.length === 0) throw new Error('no row left to run')
  return asked
}
/** The rows of a list that make a claim on the base (m1 to m4; m5 makes none). */
export const baseRowsOf = (rows) => rows.filter((id) => id !== 'm5')

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const word = (name, flags = 'g') => new RegExp(`(?<![A-Za-z0-9])${escape(name)}(?![A-Za-z0-9])`, flags)
/** Who to hide: { homes, tmps, user, hosts } of this machine. */
export function whoHere() {
  const real = (path) => { try { return realpathSync(path) } catch { return path } }
  const strip = (path) => path.replace(/\/+$/, '')
  const host = hostname()
  return { homes: [...new Set([homedir(), userInfo().homedir, real(homedir())].map(strip))], tmps: [...new Set([real(tmpdir()), tmpdir()].map(strip))],
    user: userInfo().username, hosts: [...new Set([host, host.split('.')[0]])].filter(Boolean) }
}
/** The value of a JSON "signature" field (an opaque model-side value), also inside an escaped JSON string. */
const SIGNATURE = /(\\*"signature\\*"\s*:\s*\\*")[^"\\]{20,}(?=\\*")/g
/** The macOS temporary folder with '/' and '_' turned into '-', as in a project folder name (-private-var-folders-x8-<id>-T). */
const DASHED_TMP = /-(?:private-)?var-folders-[A-Za-z0-9]{2}-[A-Za-z0-9-]+?-T(?![A-Za-z0-9])/g
const dashed = (path) => path.replace(/[^A-Za-z0-9]/g, '-')
/** The text with signature values, the homes, the temporary folders (also in their dashed form), the user name and the
 * host names replaced (longest first). */
export function scrub(text, who) {
  let out = String(text).replace(SIGNATURE, '$1<SIGNATURE>')
  const paths = [...who.homes.map((one) => [one, '<HOME>']), ...who.tmps.map((one) => [one, '<TMP>'])].filter(([one]) => one.length > 1).sort((a, b) => b[0].length - a[0].length)
  for (const [path, mark] of paths) out = out.split(path).join(mark)
  const dashes = paths.map(([path, mark]) => [dashed(path), mark]).filter(([one]) => one.length >= 3).sort((a, b) => b[0].length - a[0].length)
  for (const [path, mark] of dashes) out = out.replace(word(path), mark)
  out = out.replace(DASHED_TMP, '<TMP>')
  for (const host of [...who.hosts].sort((a, b) => b.length - a.length)) if (host.length >= 3) out = out.replace(word(host, 'gi'), '<HOST>')
  if (who.user.length >= 3) out = out.replace(word(who.user), '<USER>')
  return out
}
const SAFE_MAIL = /@(?:[a-z0-9-]+\.)*example\.(?:invalid|com|org|net)$|^git@github\.com$|^no-?reply@/i
/** Real token shapes: a known prefix with its usual length, a private key block, a JWT, a bearer header, an assignment.
 * A prefix counts after any character that is not a letter or digit, so a key inside a path or after `_` still flags. */
const NOT_AFTER = '(?<![A-Za-z0-9])'
export const TOKEN_SHAPES = Object.freeze([
  RegExp(`${NOT_AFTER}gh[pousr]_[A-Za-z0-9]{36,}`), RegExp(`${NOT_AFTER}github_pat_[A-Za-z0-9_]{22,}`), RegExp(`${NOT_AFTER}sk-(?:ant-)?[A-Za-z0-9_-]{20,}`),
  RegExp(`${NOT_AFTER}xox[abprs]-[A-Za-z0-9-]{10,}`), RegExp(`${NOT_AFTER}(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])`), /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  RegExp(`${NOT_AFTER}npm_[A-Za-z0-9]{36,}`), RegExp(`${NOT_AFTER}AIza[A-Za-z0-9_-]{35}`),
  RegExp(`${NOT_AFTER}eyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}`), RegExp(`${NOT_AFTER}Authorization:\\s*Bearer\\s+[A-Za-z0-9._~+/=-]{20,}`, 'i'),
  RegExp(`${NOT_AFTER}(?:token|password|secret)["']?\\s*[=:]\\s*["']?[A-Za-z0-9._~+/=-]{12,}`, 'i'),
])
/** The script's own names and what is not a secret, taken out of a line before the entropy test: the log folder, the
 * temporary names, the proof branch, git hashes (40 hex) and sha256 (64 hex), UUIDs, API ids
 * with a known non-secret prefix (a message, tool use, request, server or run id), stamps such as 20261218T202928Z,
 * no-reply e-mail addresses and <PLACEHOLDER> marks. Never a real token shape: those are tested first, on the raw line. */
const OWN_NAMES = Object.freeze([
  /mac-proof-logs-\d{8}T\d{6}Z/g, /\bkit-(?:live|mac-proof)(?:-[a-z]+)*-[A-Za-z0-9]{6}(?![A-Za-z0-9])/g, /proof\/kit-\d+\.\d+\.\d+-mac-\d{8}T\d{6}Z/g,
  /(?<![A-Za-z0-9])(?:[0-9a-f]{64}|[0-9a-f]{40})(?![A-Za-z0-9])/gi,
  /(?<![A-Za-z0-9])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![A-Za-z0-9])/gi,
  /(?<![A-Za-z0-9_-])(?:(?:toolu|msg|req|srv|tool_use|run)_|chatcmpl-)[A-Za-z0-9]{10,40}(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9])\d{8}T\d{6,9}Z(?![A-Za-z0-9])/g, /(?<![A-Za-z0-9._%+-])no-?reply@[A-Za-z0-9.-]+/gi, /<[A-Z][A-Z0-9_]*>/g,
])
/** One part of an identifier: a number, an upper-case word, or lower-case and capitalised words with at most a short
 * number between them (cacheCreationEphemeral5mInputTokens). A random string almost never splits this way. */
const PART = /^(?:\d+|[A-Z]+|(?:[a-z]+|[A-Z][a-z]+)(?:[A-Z][a-z]+|\d{1,2}[a-z]?(?![a-z]))*)$/
/** A camelCase, snake_case or kebab-case identifier whose parts are words (no mixed digit blob such as 9oOoSF). */
const identifier = (one) => one.split(/[_-]/).filter(Boolean).every((part) => PART.test(part))
/** A path: split on '/' with at least one segment that is a word or an identifier of 3+ characters (docs, 12-live). */
const pathLike = (one) => one.includes('/') && one.split('/').some((seg) => seg.length >= 3 && /[A-Za-z]/.test(seg) && identifier(seg))
/** Shannon entropy of a string, in bits per character. */
export function entropy(text) {
  const counts = new Map()
  for (const ch of text) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let bits = 0
  for (const n of counts.values()) bits -= (n / text.length) * Math.log2(n / text.length)
  return bits
}
/** Whether a line looks like it holds a secret: a real token shape, or (the script's own names taken out) a string of
 * 32+ characters of [A-Za-z0-9+/_-] with entropy of at least 4.0 bits per character that mixes upper case, lower case
 * and digits, or holds 32+ letters and digits with no separator. Entropy alone is not enough: a lower-case path such as
 * tests/kit/process-kit-broker-mac-busy has 4.5 bits per character (the first real Mac run). An identifier is not a
 * candidate, and a path is tested one segment at a time (the second real Mac run: message and tool-use ids, UUIDs,
 * long relative paths and cacheCreationInputTokens-style names). */
export function secretLike(line) {
  if (TOKEN_SHAPES.some((shape) => shape.test(line))) return true
  const rest = OWN_NAMES.reduce((text, name) => text.replace(name, ' '), String(line))
  const mixed = (one) => (/[A-Z]/.test(one) && /[a-z]/.test(one) && /\d/.test(one)) || (one.match(/[A-Za-z0-9]{32,}/g) ?? []).some((run) => /[A-Za-z]/.test(run) && /\d/.test(run))
  const looks = (one) => one.length >= 32 && !identifier(one) && entropy(one) >= 4.0 && mixed(one)
  return (rest.match(/[A-Za-z0-9+/_-]{32,}/g) ?? []).some((one) => (pathLike(one) ? one.split('/').some(looks) : looks(one)))
}
/** What must not leave the Mac, found in scrubbed text: [{ line, rule }] (never the text itself). */
export function leaks(text, who) {
  const found = []
  String(text).split('\n').forEach((line, at) => {
    const hit = (rule) => found.push({ line: at + 1, rule })
    if (who.homes.some((home) => home.length > 1 && line.includes(home)) || /(?<![A-Za-z0-9._~<-])\/(?:home|Users)\/(?!Shared\b)[A-Za-z0-9_][A-Za-z0-9._-]*/.test(line)) hit('home-path')
    if (who.user.length >= 3 && word(who.user, '').test(line)) hit('user-name')
    if (who.hosts.some((host) => host.length >= 3 && word(host, 'i').test(line))) hit('host-name')
    if ((line.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g) ?? []).some((mail) => !SAFE_MAIL.test(mail))) hit('e-mail')
    if (secretLike(line)) hit('token-like')
  })
  return found
}
/** Every file under `dir` (relative paths). */
const filesOf = (dir) => readdirSync(dir, { recursive: true }).map(String).filter((name) => statSync(join(dir, name)).isFile()).sort()
const isText = (bytes) => !bytes.subarray(0, 8000).includes(0)
/** Scrubs every text file of `dir` in place; -> the number of files changed. */
export function scrubFolder(dir, who) {
  let changed = 0
  for (const name of filesOf(dir)) {
    const bytes = readFileSync(join(dir, name))
    if (!isText(bytes)) continue
    const after = scrub(bytes.toString('utf8'), who)
    if (after !== bytes.toString('utf8')) writeFileSync(join(dir, name), after), (changed += 1)
  }
  return changed
}
/** leaks() over every file of `dir` (a binary file by its path only): ['<file>:<line>: <rule>']. */
export const leaksOfFolder = (dir, who) => filesOf(dir).flatMap((name) => {
  const bytes = readFileSync(join(dir, name))
  return [...leaks(name, who).map((one) => `${name}:0: ${one.rule} (in the file name)`), ...(isText(bytes) ? leaks(bytes.toString('utf8'), who).map((one) => `${name}:${one.line}: ${one.rule}`) : [])]
})
/** The macOS-only unit test files among `names`, sorted. */
export const macUnits = (names) => names.filter((name) => MAC_UNITS.test(name)).sort()

/** A program to its end: { status, out, err, missing }. */
export function runSync(file, args, { cwd, env } = {}) {
  const ran = spawnSync(file, args, { cwd, env, encoding: 'utf8', timeout: 10 * 60_000, maxBuffer: 64 * 1024 * 1024 })
  return { status: ran.status, out: ran.stdout ?? '', err: ran.stderr ?? '', missing: ran.error?.code === 'ENOENT' }
}
/** The kit's state folder on this machine: SAEN_STATE_DIR when it is an absolute path, else <home>/.saen-kit. */
export const stateDirOf = (env = process.env, home = homedir()) => (typeof env.SAEN_STATE_DIR === 'string' && env.SAEN_STATE_DIR.startsWith('/') ? env.SAEN_STATE_DIR : join(home, '.saen-kit'))
/** The folders of the watchman's repos list (`<state>/watchman/repos.json`, name -> [folders]) whose .saen/process.json
 * cannot be read: { listed, unreadable } (both 0 when there is no list). */
export function unreadableRepos(stateDir) {
  let list
  try { list = JSON.parse(readFileSync(join(stateDir, 'watchman', 'repos.json'), 'utf8')) } catch { return { listed: 0, unreadable: 0 } }
  const folders = [...new Set(Object.values(list ?? {}).flat().filter((one) => typeof one === 'string'))]
  const unreadable = folders.filter((folder) => { try { readFileSync(join(folder, '.saen', 'process.json')); return false } catch { return true } })
  return { listed: folders.length, unreadable: unreadable.length }
}
/** The lines of hooks.mjs check that report a missing entry: its `hooks: <n> missing` total, else its `missing` lines. */
const hookMissing = (text) => Number(/^hooks: (\d+) missing/m.exec(text)?.[1] ?? String(text).split('\n').filter((line) => /^hooks: missing /.test(line)).length)
/**
 * --diagnose: the repo's self-check and hooks check, read-only (working folder the repo, a list of arguments), their
 * whole output in `<stateDir>/mac-proof/diagnose-<stamp>.txt` (mode 0600), which must lie outside `out`. ->
 * { line, file }: `line` is the one line the logs get (the file's name only, never its folder); throws when the file
 * would lie inside `out`.
 */
export function diagnose(repo, { stateDir = stateDirOf(), out, run = runSync, now = new Date() } = {}) {
  const folder = join(stateDir, 'mac-proof')
  const file = join(folder, `diagnose-${stamp(now)}.txt`)
  if (out && (file === out || file.startsWith(`${resolve(out)}/`))) throw new Error('the diagnose file would lie inside the log folder')
  const self = run(process.execPath, ['.saen/process-kit-check.mjs'], { cwd: repo })
  const hooks = run(process.execPath, ['.saen/hooks.mjs', 'check'], { cwd: repo })
  const selfText = `${self.out}${self.err}`
  const hooksText = `${hooks.out}${hooks.err}`
  const repos = unreadableRepos(stateDir)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  writeFileSync(file, [`# mac-proof --diagnose, ${now.toISOString()}`, `# repo: ${repo}`, '', `## node .saen/process-kit-check.mjs (exit ${self.status})`, selfText.trimEnd(),
    '', `## node .saen/hooks.mjs check (exit ${hooks.status})`, hooksText.trimEnd(), '', `## the watchman's repos list: ${repos.listed} folders, ${repos.unreadable} whose .saen/process.json cannot be read`, ''].join('\n'), { mode: 0o600 })
  chmodSync(file, 0o600)
  const lines = selfText.split('\n').filter((line) => line.trim() !== '').length
  return { file, line: `diagnose: ${lines} self-check lines, ${hookMissing(hooksText)} hook lines missing, ${repos.unreadable} unreadable repos in the watchman's list; full output in ${basename(file)}` }
}
/** Whether `target` (owner/repo) is a PRIVATE repository, by `gh repo view`: { ok, why }. */
export function privateTarget(target, run = runSync) {
  if (!TARGET.test(String(target ?? ''))) return { ok: false, why: `--push-to ${target} is not owner/repo` }
  const ran = run('gh', ['repo', 'view', target, '--json', 'visibility', '--jq', '.visibility'])
  if (ran.missing) return { ok: false, why: 'gh is not installed: nothing pushed' }
  if (ran.status !== 0) return { ok: false, why: /auth login|not logged|authenticat/i.test(`${ran.err}${ran.out}`) ? 'gh is not signed in (gh auth login): nothing pushed' : `gh repo view ${target} failed (exit ${ran.status}): nothing pushed` }
  const seen = ran.out.trim().toUpperCase()
  return seen === 'PRIVATE' ? { ok: true, why: `${target} is private` } : { ok: false, why: `refused: ${target} is ${seen || 'of unknown visibility'}, not PRIVATE: nothing pushed` }
}
/** A fresh git repo at `dir` holding only a copy of the log folder `logs` (staged); then `check` (the names check of the
 * clone, run in `dir`): { ok, said }. */
export function stageProof({ logs, dir, run = runSync, check }) {
  mkdirSync(dir, { recursive: true })
  cpSync(logs, join(dir, basename(logs)), { recursive: true })
  for (const args of [['init', '-q', '-b', 'proof'], ['add', '-A']]) {
    const ran = run('git', ['-C', dir, ...args])
    if (ran.status !== 0) return { ok: false, said: `git ${args[0]} failed: ${ran.err.trim()}` }
  }
  const ran = check ? check(dir) : { status: 0, out: '', err: '' }
  return { ok: ran.status === 0, said: `${ran.out}${ran.err}`.trim() }
}
/** The tarball into the staged repo, a commit, and a push of HEAD to <target> as `branch`, once the target is PRIVATE:
 * { pushed, why }. */
export function pushProof({ dir, tarball, target, branch, run = runSync }) {
  const privacy = privateTarget(target, run)
  if (!privacy.ok) return { pushed: false, why: privacy.why }
  copyFileSync(tarball, join(dir, basename(tarball)))
  const steps = [['add', '-A'], ['-c', 'user.name=mac-proof', '-c', 'user.email=mac-proof@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', `proof: kit ${KIT} on macOS, ${branch.split('-').at(-1)}`],
    ['push', `https://github.com/${target}.git`, `HEAD:refs/heads/${branch}`]]
  for (const args of steps) {
    const ran = run('git', ['-C', dir, ...args])
    if (ran.status !== 0) return { pushed: false, why: `git ${args.includes('push') ? 'push' : args.includes('commit') ? 'commit' : 'add'} failed (exit ${ran.status}): ${ran.err.trim().split('\n').at(-1) ?? ''}; the tarball stays` }
  }
  return { pushed: true, why: `pushed ${branch} to ${target}` }
}
/** `ROW <id>: <word> <figures>` lines of prove.mjs: Map id -> { word, figures }. */
export function rowsSaid(text) {
  const rows = new Map()
  for (const m of String(text ?? '').matchAll(/^ROW (\w+): (PASS|FAIL|NOT MEASURED) ?(.*)$/gm)) rows.set(m[1], { word: m[2], figures: m[3].replace(/ \(log: .*\)$/, '') })
  return rows
}
/** The one-screen summary lines. */
export function summaryLines({ rows, head, base, units, tarball, pushed }) {
  const cut = (text) => (text.length > 70 ? `${text.slice(0, 67)}...` : text)
  return ['', `== kit ${KIT} Mac proof ==`, 'row  head             base', ...rows.map((id) => {
    const [h, b] = [head.get(id), base.get(id)]
    return `${id.padEnd(4)} ${(h?.word ?? 'not run').padEnd(16)} ${b?.word ?? (id === 'm5' ? 'no claim' : 'not run')}${h && h.word !== 'PASS' ? `  head: ${cut(h.figures)}` : ''}`
  }), `macOS unit tests: ${units}`, `tarball: ${tarball ?? 'not written'}`, `push: ${pushed}`]
}

// -- the run

const log = { path: null }
const say = (text) => { process.stdout.write(`${text}\n`); if (log.path) appendFileSync(log.path, `${text}\n`) }
/** A long program, its output shown and kept: -> { status, out }. */
function stream(file, args, { cwd, env } = {}) {
  say(`$ ${[file, ...args].join(' ')}${cwd ? `   (in ${cwd})` : ''}`)
  return new Promise((done) => {
    const child = spawn(file, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    const keep = (chunk) => { out += chunk; process.stdout.write(chunk); if (log.path) appendFileSync(log.path, chunk) }
    child.stdout.on('data', keep), child.stderr.on('data', keep)
    const pass = (name) => child.kill(name)
    for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(name, pass) // prove.mjs passes it to its scenes, which clean up
    child.on('error', (error) => (out += `${error.message}\n`))
    child.on('close', (code) => { for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.off(name, pass); done({ status: code, out }) })
  })
}
function step(title) { say(`\n== ${title} ==`) }
const fail = (text, code = 2) => (say(`mac-proof: ${text}`), code)

async function main(argv) {
  let asked
  try { asked = argsOf(argv) } catch (error) { process.stderr.write(`mac-proof: ${error.message}\n${USAGE}\n`); return 2 }
  if (asked.help) { process.stdout.write(`${USAGE}\n\nSee the top of tests/live/mac-proof.mjs for each step.\n`); return 0 }
  step('1. checks')
  if (process.platform !== 'darwin') return fail(`this is ${process.platform}, not macOS: the Mac rows run on a Mac only`)
  if (Number(process.versions.node.split('.')[0]) < 22) return fail(`node ${process.version}: 22 or later is needed`)
  const gitV = runSync('git', ['--version'])
  if (gitV.status !== 0) return fail('git is not on PATH')
  const claude = asked.m5 ? runSync('claude', ['--version']) : null
  if (asked.m5 && claude.status !== 0) return fail('claude is not on PATH (M5 runs real Claude sessions); run with --no-m5 to leave M5 out')
  if (existsSync(asked.out)) return fail(`${asked.out} is there already; name a new --out`)
  mkdirSync(asked.out, { recursive: true })
  log.path = join(asked.out, 'mac-proof.log')
  say(`macOS ${runSync('/usr/bin/sw_vers', ['-productVersion']).out.trim()}, node ${process.version}, ${gitV.out.trim()}${claude ? `, claude ${claude.out.trim()}` : ', M5 left out'}`)
  say(`repo ${asked.repo}, branch ${asked.branch}, base ${BASE_TAG}, logs in ${asked.out}`)
  if (asked.diagnose !== null) {
    if (!existsSync(join(asked.diagnose, '.saen', 'process-kit-check.mjs'))) say(`diagnose: ${basename(asked.diagnose)} has no .saen/process-kit-check.mjs: not run`)
    else {
      const got = diagnose(asked.diagnose, { out: asked.out })
      say(got.line) // the one line the logs get
      process.stdout.write(`the diagnose output (this Mac only; not in the logs, never pushed): ${got.file}\n`)
    }
  }

  step('2. clone and the base tree')
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'kit-mac-proof-')))
  const [clone, baseRoot] = [join(top, 'sl-kit'), join(top, 'base')]
  try {
    if ((await stream('git', ['clone', '--quiet', '--branch', asked.branch, asked.repo, clone])).status !== 0) return fail('the clone failed', 1)
    await stream('git', ['-C', clone, 'fetch', '--quiet', 'origin', `refs/tags/${BASE_TAG}:refs/tags/${BASE_TAG}`])
    const head = runSync('git', ['-C', clone, 'rev-parse', 'HEAD']).out.trim()
    const archived = await new Promise((done) => {
      const archive = spawn('git', ['-C', clone, 'archive', '--format=tar', '--prefix=base/', BASE_TAG], { stdio: ['ignore', 'pipe', 'inherit'] })
      const tar = spawn('tar', ['-x', '-C', top], { stdio: ['pipe', 'inherit', 'inherit'] })
      archive.stdout.pipe(tar.stdin)
      let codes = 0
      const end = () => { codes += 1; if (codes === 2) done(archive.exitCode === 0 && tar.exitCode === 0) }
      archive.on('close', end), tar.on('close', end)
    })
    if (!archived || !existsSync(join(baseRoot, 'kit', 'core', '.saen', 'broker.mjs'))) return fail(`the ${BASE_TAG} tree could not be extracted`, 1)
    say(`head ${head} (${asked.branch}); base ${BASE_TAG} in ${baseRoot}`)

    step('3. npm ci --ignore-scripts (vitest, for the macOS-only unit tests)')
    if ((await stream('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: clone })).status !== 0) return fail('npm ci failed', 1)

    step('4. the macOS-only unit tests')
    const files = macUnits(readdirSync(join(clone, 'tests', 'kit'))).map((name) => join('tests', 'kit', name))
    say(asked.units ? `files: ${files.join(', ') || 'NONE FOUND'}` : 'left out (--no-units)')
    const units = !asked.units ? { status: 0 } : files.length === 0 ? { status: 1 } : await stream(join(clone, 'node_modules', '.bin', 'vitest'), ['run', ...files], { cwd: clone })
    const unitsSaid = !asked.units ? 'not run (--no-units)' : files.length === 0 ? 'no macOS unit test file found: FAIL' : `${files.length} files: ${units.status === 0 ? 'PASS' : `FAIL (exit ${units.status})`}`

    step('5. the Mac rows, head then base')
    const rows = asked.rows
    const prove = join(clone, 'tests', 'live', 'prove.mjs')
    const headRun = await stream(process.execPath, [prove, '--rows', rows.join(','), '--mac-full', '--out', asked.out], { cwd: clone })
    const baseRows = baseRowsOf(rows) // m5 makes no claim on the base
    const baseRun = baseRows.length === 0 ? { status: 0, out: '' } : await stream(process.execPath, [prove, '--rows', baseRows.join(','), '--mac-full', '--base', baseRoot, '--out', asked.out], { cwd: clone })
    const [headRows, baseRowsSaid] = [rowsSaid(headRun.out), rowsSaid(baseRun.out)]
    writeFileSync(join(asked.out, 'README.md'), [`# kit ${KIT} Mac proof, ${stamp()}`, '', `Head ${head} (${asked.branch}); base ${BASE_TAG}.`, '', '## Commands', '',
      `- node tests/live/prove.mjs --rows ${rows.join(',')} --mac-full --out <out>`, `- node tests/live/prove.mjs --rows ${baseRows.join(',')} --mac-full --base <the ${BASE_TAG} tree> --out <out>`,
      `- vitest run ${files.join(' ')}`, '', '## Results', '', `- macOS unit tests: ${unitsSaid}`,
      ...rows.map((id) => `- ${id}: head ${headRows.get(id)?.word ?? 'not run'} ${headRows.get(id)?.figures ?? ''}; base ${baseRowsSaid.get(id)?.word ?? (id === 'm5' ? 'no claim' : 'not run')} ${baseRowsSaid.get(id)?.figures ?? ''}`), ''].join('\n'))

    step('6. scrub')
    const who = whoHere()
    say(`scrubbed ${scrubFolder(asked.out, who)} files (home, temporary folder, user and host names)`)
    log.path = null // the log is scrubbed and checked from here on; the rest goes to the terminal only

    step('7. names')
    const found = leaksOfFolder(asked.out, who)
    if (found.length > 0) return fail(`the scrubbed logs still hold something that must not leave this Mac; no tarball, no push:\n${found.join('\n')}\nthe folder: ${asked.out}`, 1)
    const proof = join(top, 'proof')
    const staged = stageProof({ logs: asked.out, dir: proof, check: (dir) => runSync(process.execPath, [join(clone, 'scripts', 'check-public-safe.mjs')], { cwd: dir }) })
    say(staged.said || '(the public-safe check said nothing)')
    if (!staged.ok) return fail(`the public-safe check of the logs failed; no tarball, no push; the folder: ${asked.out}`, 1)

    step('8. the tarball, and the push when asked')
    const tarball = `${asked.out}.tgz`
    const tarred = runSync('tar', ['-czf', tarball, '-C', dirname(asked.out), basename(asked.out)])
    const sha = tarred.status === 0 ? createHash('sha256').update(readFileSync(tarball)).digest('hex') : null
    say(tarred.status === 0 ? `tarball: ${tarball}\ntarball sha256: ${sha}` : `tar failed: ${tarred.err.trim()}`)
    const branch = `proof/kit-${KIT}-mac-${stamp()}`
    const pushed = asked.pushTo === null ? 'not asked (--push-to <owner/repo> pushes to a PRIVATE repository you name)'
      : tarred.status !== 0 ? 'no tarball: nothing pushed' : pushProof({ dir: proof, tarball, target: asked.pushTo, branch }).why
    say(pushed)

    const lines = summaryLines({ rows, head: headRows, base: baseRowsSaid, units: unitsSaid, tarball: tarred.status === 0 ? tarball : null, pushed })
    lines.push(`commit run: ${head} (${asked.branch}); tarball sha256: ${sha ?? 'none'}`)
    lines.push('', 'The real watcher is NOT installed by this proof (M1 used a test label and removed it);',
      'run `node .saen/watchman.mjs install` in a repo to install it for real. A launchd-started node may not read repos',
      'under ~/Documents, ~/Desktop or ~/Downloads (macOS privacy): keep repos elsewhere or give node that access.')
    for (const line of lines) say(line)
    const headOk = headRun.status === 0 && rows.every((id) => headRows.get(id)?.word === 'PASS')
    const baseOk = baseRun.status === 0 && baseRows.every((id) => baseRowsSaid.get(id)?.word === 'FAIL')
    return units.status === 0 && headOk && baseOk ? 0 : 1
  } finally {
    if (asked.keep) say(`kept: ${top}`)
    else rmSync(top, { recursive: true, force: true })
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2))
