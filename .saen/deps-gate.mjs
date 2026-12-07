#!/usr/bin/env node
// deps-gate.mjs: a pull request that adds a package fails unless the owner approved that package's name on main
// first, so a made-up or look-alike name cannot get in unnoticed.
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins and git only
// (through opt-in.mjs's openRepo, SAFE_GIT and gitEnv); no network; it changes nothing.
//   node .saen/deps-gate.mjs --base <commit>     <commit>: a commit id, or a branch or ref name (main, origin/main),
//                                                normally main's tip; turned into a full commit id once, here
// Exit codes: 0 passed, or the switch is off; 1 a finding, one line each on stdout starting `deps-gate: `; 2 bad
// arguments (no --base, a name that starts with - or holds a character other than letters, digits and . _ / ~ ^ -,
// an unknown option, a name that is not a commit in the repo or names more than one thing, or a commit with no
// common commit with HEAD); 3 settings not good: the settings at <commit> in error, or the approved file they name
// missing at <commit>, a link, not UTF-8 or not of the shape below (or git cannot read the repo).
// THE SWITCH optIn.depsGate is read from <commit>'s settings (opt-in.mjs readCommitSettings), so a pull request
// cannot turn the gate off. Off: one line, exit 0. THE FILES: every tracked package.json, pnpm-lock.yaml,
// package-lock.json, pnpm-workspace.yaml, .npmrc, requirements*.txt and pyproject.toml at any depth (and a file a
// requirements file names with -r or -c), read with git at the merge base of <commit> and HEAD, and at HEAD's
// commit, never the work tree. A link, a file over 16 MiB, one not UTF-8, or a shape this script cannot parse is a
// finding, never "nothing new". Each dependency added or given a new version prints one line,
// `<ecosystem> <name> <old> -> <new> <file>` (npm or pypi; `-` for none; a lockfile gives the installed version),
// control characters and direction marks escaped. Read as dependencies too: package.json overrides, pnpm.overrides,
// resolutions and pnpm.packageExtensions; pnpm-workspace.yaml overrides, catalog, catalogs and packageExtensions;
// pyproject.toml tool.uv override-, constraint- and build-constraint-dependencies and tool.pdm.dev-dependencies.
// A NEW NAME is one HEAD has in any of those files (per ecosystem) that the merge base has in none, so a moved
// manifest brings none; or one the merge base has but <commit> itself no longer has, when HEAD holds it in a file
// whose merge-base copy does not (main removed it, and the branch brings it back). A new direct dependency fails
// unless the approved file lists it; a new name only a lockfile's package list has (a transitive package) is listed
// with a count, not gated. THE APPROVED FILE is deps.approvedFile, read from <commit> itself, so a pull request
// cannot approve its own package. Strict JSON of at most 1 MiB:
// { "npm": [names], "pypi": [names], "exact": ["<name>@<spec>"], "registries": [hosts] }, each key optional, no
// other. npm names match exactly (a scope is part of the name); pypi names after PEP 503 normalisation (lower case,
// runs of - _ . as one -), and exact holds them normalised. NOT FROM THE REGISTRY: an alias (npm:<other>@...) is
// gated as <other>. A git, URL or tarball spec, file:, link:, `name @ url`, -e, a Poetry or uv source table
// ({ git = ... }) and a lockfile resolution with a tarball, repo or directory, when added or changed, fail unless exact
// lists `<name>@<spec>` (a lockfile entry: its manifest spec or its resolution). A package-lock.json entry is from the
// registry only when its version is a plain version and its `resolved` is an https URL, with no login in it, on
// registry.npmjs.org at /<name>/-/<short name>-<version>.tgz, or on a host (host or host:port, lower case) that
// registries in the approved file lists, at any path; an entry with no `resolved` only when it is inBundle. Any other
// entry is a resolution not from the registry, named by its `resolved` (or its version when there is none).
// workspace: (uv: { workspace = true }) passes only for a name a package.json (pyproject.toml) in HEAD's tree
// carries; an npm workspace package named with a plain range is a name like any other. A new --index-url,
// --extra-index-url, --find-links or --trusted-host line fails, as does a new -r or -c naming a file outside the repo
// or not in the commit, a new registry= or @scope:registry= line in .npmrc (its key quoted or not), and a new
// registry, registries or @scope:registry setting in pnpm-workspace.yaml. A PYPROJECT TABLE that says where a
// package comes from or overrides it fails when added or changed (its whole value compared), unless exact lists
// `<table>@<its value as JSON>` (the finding prints it): tool.uv index, index-url, extra-index-url, find-links,
// no-index, index-strategy and pip; tool.poetry.source; tool.pdm.source and tool.pdm.resolution; and in any other
// tool.* table, any key, at any depth, named dependencies, requires, index, indexes, index-url, override(s) or
// constraint(s), or ending in -<one of those> or _<one of those> (not source: coverage and hatch use it for code). A direct dependency a pnpm
// importer, or a package-lock.json root or workspace entry, gains that the importer's package.json does not declare
// fails. Accepted: an approved package that later turns malicious, and a new transitive one, are not caught here.
// ADVICE (the kit writes no repo setting; research-quality-practice-2026-12-04.md § 1.6, read 2026-12-04): pnpm
// minimumReleaseAge (minutes a version must be out before pnpm installs it, default 1440; covers transitive ones);
// pnpm trustPolicy (no-downgrade refuses a version with weaker trust evidence than an earlier one; off by default);
// pnpm blockExoticSubdeps (refuses git and tarball specs in transitive dependencies; default true); Dependabot
// cooldown (default-days before a version update; 3 days for version updates when not set).
import { spawnSync } from 'node:child_process'
import { posix } from 'node:path'
import process from 'node:process'
import { SAFE_GIT, gitEnv, isCommitName, openRepo, readCommitSettings } from './opt-in.mjs'
const USAGE = 'usage: node .saen/deps-gate.mjs --base <commit>'
const [MAX_BYTES, MAX_APPROVED, SHOWN] = [16 * 1024 * 1024, 1024 * 1024, 20]
const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
const GATED_OPTIONS = ['-i', '--index-url', '--extra-index-url', '-f', '--find-links', '--trusted-host']
const NPM_REGISTRY = 'registry.npmjs.org'
// pyproject.toml tables that say where a package is fetched from or override what is installed (security M6)
const UV_TABLES = ['index', 'index-url', 'extra-index-url', 'find-links', 'no-index', 'index-strategy', 'pip']
const TOOL_KEY = /(?:^|[-_])(?:dependencies|requires|index|indexes|index-url|overrides?|constraints?)$/i
const OTHER_OPTIONS = ['--no-index', '--pre', '--prefer-binary', '--only-binary', '--no-binary', '--require-hashes', '--use-feature', '--no-deps', '--upgrade-strategy', '--config-settings']
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g
const hex = (c, n) => c.charCodeAt(0).toString(16).padStart(n, '0')
const esc = (text) => String(text).replace(HIDDEN, (c) => (c.charCodeAt(0) <= 0xff ? `\\x${hex(c, 2)}` : `\\u${hex(c, 4)}`))
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const pep503 = (name) => name.toLowerCase().replace(/[-_.]+/g, '-')
const byKey = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)
const raise = (error) => { throw error }
class Finding extends Error {} // a file cannot be read or understood: a finding
class Stop extends Error { constructor(message, code) { super(message), (this.code = code) } } // the run stops: exit 2 or 3
function git(top, args, maxBuffer = MAX_BYTES + 1) {
  const env = gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' })
  const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], { cwd: top, env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer, timeout: 120_000 })
  if (r.error) throw new Stop(`cannot run git: ${r.error.message}`, 3)
  return { ok: r.status === 0, out: r.stdout, err: String(r.stderr) }
}
/** Every file of commit `id` (or only `paths`), read with -z: a Map from path to { mode, object, size }. */
function listTree(top, id, ...paths) {
  const r = git(top, ['ls-tree', '-r', '-z', '-l', '--full-tree', id, '--', ...paths], 512 * 1024 * 1024)
  if (!r.ok) throw new Stop(`git cannot list the files of ${id}`, 3)
  const files = new Map()
  for (const entry of r.out.toString('utf8').split('\0')) {
    const m = /^(\d{6}) \w+ ([0-9a-f]{40,64}) +(\S+)\t(.*)$/s.exec(entry)
    if (m) files.set(m[4], { mode: m[1], object: m[2], size: Number(m[3]) })
  }
  return files
}
/** The text of a regular file of at most `max` bytes; a Finding otherwise. */
function readText(top, entry, max = MAX_BYTES) {
  if (entry.mode === '120000') throw new Finding('is a symbolic link')
  if (entry.mode !== '100644' && entry.mode !== '100755') throw new Finding('is not a regular file')
  if (!(entry.size <= max)) throw new Finding(`is larger than ${max} bytes`)
  const r = git(top, ['cat-file', 'blob', entry.object])
  if (!r.ok) throw new Stop(`git cannot read the object ${entry.object}`, 3)
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(r.out) } catch { throw new Finding('is not UTF-8') }
}

// ── YAML: the block and flow subset pnpm writes; anything else is a Finding, never a guess ──
function yaml(src) {
  const rows = []
  src.split('\n').forEach((raw, n) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    const [indent, body] = [/^ */.exec(line)[0].length, line.slice(/^ */.exec(line)[0].length)]
    if (body.startsWith('#')) return
    if (/^(?:[\t%&*!|>]|---|\.\.\.)/.test(body)) throw new Finding(`is not YAML this script reads (line ${n + 1})`)
    if (body.trim() !== '') rows.push({ indent, body, n: n + 1 })
  })
  let p = 0
  const fail = (what) => raise(new Finding(`is not YAML this script reads (${what}, line ${rows[Math.min(p, rows.length - 1)]?.n ?? 1})`))
  const quoted = (s, i) => {
    for (let j = i + 1, out = ''; j < s.length; j++) {
      if (s[i] === "'" && s[j] === "'" && s[j + 1] === "'") (out += "'"), j++
      else if (s[i] === "'" && s[j] === "'") return [out, j + 1]
      else if (s[j] === '"') { try { return [JSON.parse(s.slice(i, j + 1)), j + 1] } catch { fail('an escape') } }
      else if (s[i] === '"' && s[j] === '\\') j++
      else out += s[j]
    }
    fail('a quoted text with no end')
  }
  const spaces = (s, i) => (s[i] === ' ' ? spaces(s, i + 1) : i)
  const scalar = (s, i, inFlow) => {
    const c = s[(i = spaces(s, i))]
    if (c === '"' || c === "'") return quoted(s, i)
    if (c === '{' || c === '[') {
      const [close, out] = c === '{' ? ['}', Object.create(null)] : [']', []]
      for (i = spaces(s, i + 1); s[i] !== close; i = spaces(s, i)) {
        let k, v
        if (c === '[') ([v, i] = scalar(s, i, true)), out.push(v)
        else {
          ;[k, i] = scalar(s, i, true)
          if (typeof k !== 'string' || s[i] !== ':' || has(out, k)) fail('a flow map')
          ;([v, i] = scalar(s, i + 1, true)), (out[k] = v)
        }
        if (s[(i = spaces(s, i))] === ',') i++
        else if (s[i] !== close) fail('a flow collection')
      }
      return [out, i + 1]
    }
    if (c === undefined || /[&*!|>%@`#,\]}]/.test(c) || /^[-?:](?: |$)/.test(s.slice(i, i + 2))) fail('a value')
    const stop = (inFlow ? /[,[\]{}]|:(?=[ ,\]}]|$)| #/ : /:(?= |$)| #/).exec(s.slice(i))
    const end = stop ? i + stop.index : s.length
    return [s.slice(i, end).trimEnd(), end]
  }
  const whole = (s, [v, i] = scalar(s, 0, false)) => (/^(?:\s+#.*)?\s*$/s.test(s.slice(i)) ? v : fail('more after a value'))
  const isItem = (body) => body === '-' || body.startsWith('- ')
  const node = (indent) => {
    const seq = isItem(rows[p].body)
    const out = seq ? [] : Object.create(null)
    for (; p < rows.length && rows[p].indent === indent; ) {
      const { body } = rows[p]
      if (isItem(body) !== seq) { if (seq) break; fail('a list mixed with a map') }
      p++
      if (seq) { out.push(whole(body.slice(2))); continue }
      const isQuoted = body[0] === '"' || body[0] === "'"
      const at = isQuoted ? quoted(body, 0)[1] : body.search(/:(?= |$)/)
      const key = isQuoted ? quoted(body, 0)[0] : at > 0 ? body.slice(0, at) : ''
      if (!isQuoted && (!key || /^[-?:,[\]{}#&*!|>'"%@`]|\s$| #/.test(key))) fail('a key')
      if (body[at] !== ':' || has(out, key)) fail('a key, or a key given twice')
      const [rest, next] = [body.slice(at + 1).replace(/^\s+#.*$/s, '').trim(), rows[p]]
      if (rest !== '') out[key] = whole(rest)
      else if (next && (next.indent > indent || (next.indent === indent && isItem(next.body)))) out[key] = node(next.indent)
      else out[key] = null
    }
    return p < rows.length && rows[p].indent > indent ? fail('an indent') : out
  }
  if (rows.length === 0 || rows[0].indent !== 0) fail('the first line')
  const doc = node(0)
  return p < rows.length ? fail('an indent') : doc
}

// ── TOML: enough of TOML 1.0 for pyproject.toml; anything else is a Finding ──
function toml(src) {
  let [i, current] = [0, Object.create(null)]
  const root = current
  const fail = (what) => raise(new Finding(`is not TOML this script reads (${what}, line ${src.slice(0, i).split('\n').length})`))
  const sp = () => { while (src[i] === ' ' || src[i] === '\t') i++ }
  const comment = () => { if ((sp(), src[i] === '#')) while (i < src.length && src[i] !== '\n') i++ }
  const blank = () => { for (comment(); src[i] === '\n' || src.startsWith('\r\n', i); comment()) i += src[i] === '\n' ? 1 : 2 }
  const ESC = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', e: '\x1b', '"': '"', '\\': '\\' }
  const str = () => {
    const q = src[i]
    const multi = src.startsWith(q.repeat(3), i)
    i += multi ? 3 : 1
    if (multi) i += src.startsWith('\n', i) ? 1 : src.startsWith('\r\n', i) ? 2 : 0
    for (let out = ''; ; ) {
      if (i >= src.length || (!multi && src[i] === '\n')) fail('a text with no end')
      if (multi ? src.startsWith(q.repeat(3), i) : src[i] === q) return (i += multi ? 3 : 1), out
      if (q === "'" || src[i] !== '\\') { out += src[i++]; continue }
      const [e, n] = [src[i + 1], src[i + 1] === 'u' ? 4 : src[i + 1] === 'U' ? 8 : 0]
      const digits = src.slice(i + 2, i + 2 + n)
      const code = n && digits.length === n && /^[0-9a-fA-F]+$/.test(digits) ? parseInt(digits, 16) : -1
      if (has(ESC, e)) (out += ESC[e]), (i += 2)
      else if (code >= 0 && code <= 0x10ffff) (out += String.fromCodePoint(code)), (i += 2 + n)
      else if (multi && /[ \t\r\n]/.test(e)) for (i++; /[ \t\r\n]/.test(src[i]); ) i++
      else fail('an escape')
    }
  }
  const token = (re, what) => ((re.lastIndex = i), re.exec(src) ? src.slice(i, (i = re.lastIndex)) : fail(what))
  const key = () => {
    for (const parts = []; ; i++) {
      sp(), parts.push(src[i] === '"' || src[i] === "'" ? str() : token(/[A-Za-z0-9_-]+/y, 'a key')), sp()
      if (src[i] !== '.') return parts
    }
  }
  const walk = (table, parts) => {
    for (const part of parts) {
      if (!has(table, part)) table[part] = Object.create(null)
      table = Array.isArray(table[part]) ? table[part].at(-1) : table[part]
      if (!isObject(table)) fail('a key that is a value and a table')
    }
    return table
  }
  const put = (table, parts, value, last = walk(table, parts.slice(0, -1))) => (last[parts.at(-1)] = has(last, parts.at(-1)) ? fail('a key given twice') : value)
  const value = () => {
    sp()
    if (src[i] === '"' || src[i] === "'") return str()
    const many = src[i] === '['
    if (many || src[i] === '{') {
      const [close, out] = many ? [']', []] : ['}', Object.create(null)]
      for (i++, many ? blank() : sp(); src[i] !== close; many ? blank() : sp()) {
        if (many) out.push(value()), blank()
        else { const k = key(); put(out, k, src[i] === '=' ? (i++, value()) : fail('an inline table')), sp() }
        if (src[i] === ',') i++
        else if (src[i] !== close) fail(many ? 'an array' : 'an inline table')
      }
      return i++, out
    }
    const word = token(/[A-Za-z0-9_:.+-]+/y, 'a value')
    return word === 'true' ? true : word === 'false' ? false : word
  }
  for (blank(); i < src.length; blank()) {
    if (src[i] === '[') {
      const many = src[i + 1] === '['
      i += many ? 2 : 1
      const parts = key()
      if (src[i] !== ']' || (many && src[i + 1] !== ']')) fail('a table header')
      i += many ? 2 : 1
      const [parent, name] = [walk(root, parts.slice(0, -1)), parts.at(-1)]
      if (many && !has(parent, name)) parent[name] = []
      if (many && !Array.isArray(parent[name])) fail('a table given twice')
      current = many ? parent[name][parent[name].push(Object.create(null)) - 1] : walk(parent, [name])
    } else { const k = key(); put(current, k, src[i] === '=' ? (i++, value()) : fail('a key without =')) }
    comment()
    if (i < src.length && src[i] !== '\n' && !src.startsWith('\r\n', i)) fail('more after a value')
  }
  return root
}

// ── the five file types: each gives { eco, items, ... }; an item is { label, name, spec, how, direct, key?, from? } ──
const shape = (what) => new Finding(`has a shape this script does not read: ${what}`)
const entries = (value, at) => (value === undefined || value === null ? [] : isObject(value) ? Object.entries(value) : raise(shape(`${at} is not a table`)))
const strings = (value, at) => entries(value, at).map(([k, v]) => (typeof v === 'string' ? [k, v] : raise(shape(`${at}.${k} is not text`))))
/** How an npm spec installs: registry, workspace or exotic (git, URL, tarball, file:, link:, ...). */
const npmHow = (spec) =>
  spec.startsWith('workspace:') ? 'workspace' : spec.startsWith('catalog:') || !/[:/]|\.t(ar\.)?gz$/i.test(spec) ? 'registry' : 'exotic'
function npmItem(label, spec) {
  if (!spec.startsWith('npm:')) return { label, name: label, spec, how: npmHow(spec), direct: true }
  const alias = /^npm:((?:@[^@/]+\/)?[^@/]+)(?:@(.*))?$/s.exec(spec)
  return { label, name: alias ? alias[1] : label, spec, how: alias ? npmHow(alias[2] ?? '') : 'exotic', direct: true }
}
/** The package an override key aims at: `a>b@1` (pnpm), `**\/a/@s/b` (yarn), `name@range` (npm). */
function overrideName(key) {
  const groups = []
  for (const part of key.split('>').at(-1).split('/')) /^@[^/]*$/.test(groups.at(-1) ?? '') ? (groups[groups.length - 1] += `/${part}`) : groups.push(part)
  return /^(?:@[^@/]+\/)?[^@/]+/.exec(groups.at(-1))?.[0] ?? key
}
/** Override tables (npm, pnpm, yarn): each spec an item of the package the key aims at. */
function over(items, value, at) {
  for (const [k, v] of entries(value, at)) {
    const spec = isObject(v) ? v['.'] : v
    if (spec !== undefined && typeof spec !== 'string') throw shape(`${at}.${k} is not text`)
    if (spec !== undefined && spec !== '-') items.push(npmItem(overrideName(k), spec))
    if (isObject(v)) over(items, Object.fromEntries(Object.entries(v).filter(([n]) => n !== '.')), `${at}.${k}`)
  }
}
/** pnpm packageExtensions: { "<selector>": { dependencies, optionalDependencies, peerDependencies } }, each an item. */
function extensions(items, value, at) {
  for (const [k, ext] of entries(value, at)) {
    if (!isObject(ext)) throw shape(`${at}.${k} is not a table`)
    for (const s of ['dependencies', 'optionalDependencies', 'peerDependencies']) for (const [label, spec] of strings(ext[s], `${at}.${k}.${s}`)) items.push(npmItem(label, spec))
  }
}
function packageJson(text) {
  const doc = JSON.parse(text)
  if (!isObject(doc) || (doc.pnpm !== undefined && !isObject(doc.pnpm))) throw shape('not a JSON object, or pnpm not one')
  const [items, declared] = [[], new Set()]
  for (const s of SECTIONS) for (const [label, spec] of strings(doc[s], s)) items.push(npmItem(label, spec)), declared.add(label)
  over(items, doc.overrides, 'overrides'), over(items, doc.pnpm?.overrides, 'pnpm.overrides'), over(items, doc.resolutions, 'resolutions')
  extensions(items, doc.pnpm?.packageExtensions, 'pnpm.packageExtensions')
  return { eco: 'npm', items, declared, name: typeof doc.name === 'string' ? doc.name : null }
}
/**
 * pnpm-workspace.yaml: overrides, catalog, catalogs and packageExtensions, each spec a direct item; a registry setting
 * (registry, registries, @scope:registry) is an option line, `<key>: <value>`, gated when new.
 */
function pnpmWorkspace(text) {
  const doc = /^[ \t]*[^\s#]/m.test(text) ? yaml(text) : {}
  if (!isObject(doc)) throw shape('not a YAML map')
  const [items, options] = [[], []]
  for (const [key, value] of Object.entries(doc)) {
    if (/^(?:@[^\s:]+:)?registry$|^registries$/i.test(key)) {
      options.push({ line: `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`, risky: true })
    }
  }
  over(items, doc.overrides, 'overrides'), extensions(items, doc.packageExtensions, 'packageExtensions')
  for (const [label, spec] of strings(doc.catalog, 'catalog')) items.push(npmItem(label, spec))
  for (const [name, list] of entries(doc.catalogs, 'catalogs')) for (const [label, spec] of strings(list, `catalogs.${name}`)) items.push(npmItem(label, spec))
  return { eco: 'npm', items, options }
}
/**
 * .npmrc: a registry line (registry=, @scope:registry=, the key also in single or double quotes, spaces around =)
 * is an option line, gated when new.
 */
function npmrc(text) {
  const options = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (/^(["']?)(?:@[^\s:="']+:)?registry\1\s*=/i.test(line)) options.push({ line, risky: true })
  }
  return { eco: 'npm', items: [], options }
}
const lockName = (key) => /^\/?((?:@[^@/]+\/)?[^@/]+)@/.exec(key)?.[1]
function pnpmLock(text, dir) {
  const doc = yaml(text)
  if (!isObject(doc) || !/^[69]\.\d+$/.test(String(doc.lockfileVersion))) throw shape('a lockfileVersion other than 6 or 9')
  const [items, importers] = [[], new Map()]
  for (const [at, importer] of entries(doc.importers ?? { '.': doc }, 'importers')) {
    const labels = new Set()
    for (const s of SECTIONS.slice(0, 3)) {
      for (const [label, dep] of entries(importer?.[s], s)) {
        if (!isObject(dep) || typeof dep.specifier !== 'string' || typeof dep.version !== 'string') throw shape(`${s}.${label}`)
        const item = npmItem(label, dep.specifier)
        const [version, real] = [dep.version.replace(/\(.*$/s, ''), lockName(dep.version.replace(/\(.*$/s, ''))]
        items.push({ ...item, name: dep.version.startsWith('link:') ? item.name : real ?? item.name, spec: version, from: dep.specifier }), labels.add(label)
      }
    }
    importers.set(posix.join(dir, at), labels)
  }
  for (const [key, entry] of entries(doc.packages, 'packages')) {
    const name = typeof entry?.name === 'string' ? entry.name : lockName(key)
    if (!name || !isObject(entry?.resolution)) throw shape(`packages.${key}`)
    const [r, exotic] = [entry.resolution, Object.keys(entry.resolution).some((k) => k !== 'integrity')]
    const spec = exotic ? r.tarball ?? (r.repo ? `${r.repo}#${r.commit}` : r.directory ?? JSON.stringify(r)) : key
    items.push({ label: name, name, spec: String(spec), how: exotic ? 'exotic' : 'registry', direct: false, key })
  }
  return { eco: 'npm', items, importers }
}
function npmLock(text, dir, resolve, hosts) {
  const doc = JSON.parse(text)
  if (!isObject(doc) || ![2, 3].includes(doc.lockfileVersion) || !isObject(doc.packages)) throw shape('not lockfileVersion 2 or 3')
  const [items, importers] = [[], new Map()]
  for (const [key, entry] of Object.entries(doc.packages)) {
    if (!isObject(entry)) throw shape(`packages.${key}`)
    const at = key.lastIndexOf('node_modules/')
    if (at < 0) {
      const labels = new Set()
      for (const s of SECTIONS) {
        for (const [label, spec] of strings(entry[s], s)) {
          const installed = doc.packages[`${key ? `${key}/` : ''}node_modules/${label}`] ?? doc.packages[`node_modules/${label}`]
          const item = npmItem(label, spec)
          const name = typeof installed?.name === 'string' ? installed.name : item.name
          items.push({ ...item, name, spec: typeof installed?.version === 'string' ? installed.version : spec, from: spec }), labels.add(label)
        }
      }
      importers.set(posix.join(dir, key || '.'), labels)
    } else if (entry.link !== true) {
      const name = typeof entry.name === 'string' ? entry.name : key.slice(at + 13)
      const { version = '', resolved } = entry
      let url = null
      try { url = typeof resolved === 'string' && /^https:\/\/[^\s?#]+$/.test(resolved) ? new URL(resolved) : null } catch { url = null }
      const fromRegistry = url !== null && !url.username && !url.password && hosts.has(url.host) &&
        (url.host !== NPM_REGISTRY || url.pathname === `/${name}/-/${name.split('/').at(-1)}-${version}.tgz`)
      const plain = typeof version === 'string' && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?$/.test(version)
      const exotic = !plain || (resolved === undefined ? entry.inBundle !== true : !fromRegistry)
      items.push({ label: name, name, spec: exotic ? String(resolved ?? version) : key, how: exotic ? 'exotic' : 'registry', direct: false, key })
    }
  }
  return { eco: 'npm', items, importers }
}
function pep508(req) {
  const m = /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(?:\[[^\]]*\])?\s*(.*)$/s.exec(req)
  if (!m || !/^(@.*|[\s(<>=!~,.*0-9A-Za-z+)-]*(;.*)?)$/s.test(m[2])) throw shape(`the requirement ${JSON.stringify(req)}`)
  const [name, rest] = [pep503(m[1]), m[2]]
  if (rest.startsWith('@')) return { label: name, name, spec: rest.slice(1).split(/\s;/)[0].trim(), how: 'exotic', direct: true }
  return { label: name, name, spec: rest.split(';')[0].replace(/[\s()]/g, '') || '*', how: 'registry', direct: true }
}
function requirements(text, path, resolve) {
  const [items, options] = [[], []]
  for (const raw of text.replace(/\\\r?\n/g, '').split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/s, '').trim()
    if (line && !line.startsWith('-')) items.push(pep508(line.replace(/\s--hash[=\s]\S+/g, '').trim()))
    if (!line.startsWith('-')) continue
    const [, option, arg = ''] = /^(-[A-Za-z]|--[a-z-]+)(?:[\s=]\s*(.*))?$/s.exec(line) ?? []
    const egg = pep503(/#egg=([A-Za-z0-9._-]+)/.exec(arg)?.[1] ?? '-')
    if (option === '-e' || option === '--editable') items.push({ label: egg, name: egg, spec: arg, how: 'exotic', direct: true })
    else if (['-r', '--requirement', '-c', '--constraint'].includes(option)) options.push({ line, risky: !resolve(arg) })
    else if (GATED_OPTIONS.includes(option)) options.push({ line, risky: true })
    else if (!OTHER_OPTIONS.includes(option)) throw shape(`the option line ${JSON.stringify(line)}`)
  }
  return { eco: 'pypi', items, options }
}
function pyproject(text) {
  const [doc, items] = [toml(text), []]
  const obj = (value, at) => Object.fromEntries(entries(value, at))
  const reqs = (list, at) => {
    if (list !== undefined && !Array.isArray(list)) throw shape(`${at} is not an array`)
    for (const r of list ?? []) typeof r === 'string' ? items.push(pep508(r.trim())) : isObject(r) && Object.keys(r).join() === 'include-group' ? null : raise(shape(`${at} holds a value that is not text`))
  }
  const [project, tool, tables] = [obj(doc.project, 'project'), obj(doc.tool, 'tool'), []]
  const [uv, poetry, pdm] = [obj(tool.uv, 'tool.uv'), obj(tool.poetry, 'tool.poetry'), obj(tool.pdm, 'tool.pdm')]
  reqs(project.dependencies, 'project.dependencies'), reqs(obj(doc['build-system'], 'build-system').requires, 'build-system.requires')
  for (const k of ['dev-dependencies', 'override-dependencies', 'constraint-dependencies', 'build-constraint-dependencies']) reqs(uv[k], `tool.uv.${k}`)
  for (const [g, list] of entries(pdm['dev-dependencies'], 'tool.pdm.dev-dependencies')) reqs(list, g)
  // where a package is fetched from, or what overrides it: the table's whole value, gated when added or changed
  const table = (at, value) => value !== undefined && tables.push([at, JSON.stringify(value)])
  for (const k of UV_TABLES) table(`tool.uv.${k}`, uv[k])
  table('tool.poetry.source', poetry.source), table('tool.pdm.source', pdm.source), table('tool.pdm.resolution', pdm.resolution)
  const scan = (value, at) => {
    for (const [k, v] of isObject(value) ? Object.entries(value) : []) TOOL_KEY.test(k) ? table(`${at}.${k}`, v) : scan(v, `${at}.${k}`)
  }
  for (const [k, v] of Object.entries(tool)) if (!['uv', 'poetry', 'pdm'].includes(k)) scan(v, `tool.${k}`)
  for (const [g, list] of entries(project['optional-dependencies'], 'project.optional-dependencies')) reqs(list, g)
  for (const [g, list] of entries(doc['dependency-groups'], 'dependency-groups')) reqs(list, g)
  const add = (label, value, source) => {
    const name = pep503(label)
    if (Array.isArray(value)) return value.forEach((v) => add(label, v, source))
    if (typeof value === 'string' && !source) return items.push({ label: name, name, spec: value, how: 'registry', direct: true })
    if (!isObject(value)) throw shape(`the dependency ${label}`)
    const exotic = source || ['git', 'url', 'path', 'file'].some((k) => has(value, k))
    const how = source && value.workspace === true ? 'workspace' : exotic ? 'exotic' : 'registry'
    const table = Object.keys(value).sort().map((k) => `${k}=${typeof value[k] === 'string' ? value[k] : JSON.stringify(value[k])}`)
    items.push({ label: name, name, spec: how === 'registry' ? String(value.version ?? '*') : table.join(','), how, direct: true })
  }
  const groups = entries(poetry.group, 'tool.poetry.group').map(([g, v]) => obj(v, g).dependencies)
  for (const g of [poetry.dependencies, poetry['dev-dependencies'], ...groups]) {
    for (const [label, value] of entries(g, 'tool.poetry dependencies')) if (label !== 'python') add(label, value, false)
  }
  for (const [label, value] of entries(uv.sources, 'tool.uv.sources')) add(label, value, true)
  const name = [project.name, poetry.name].find((n) => typeof n === 'string')
  return { eco: 'pypi', items, tables, name: name ? pep503(name) : null }
}

// ── one commit's files, and the gate ──
const KINDS = { 'package.json': packageJson, 'package-lock.json': npmLock, 'pnpm-lock.yaml': pnpmLock, 'pnpm-workspace.yaml': pnpmWorkspace, '.npmrc': npmrc, 'pyproject.toml': pyproject }
const parserOf = (path) => KINDS[posix.basename(path)] ?? (/^requirements[^/]*\.txt$/.test(posix.basename(path)) ? requirements : null)
function snapshot(top, id, hosts) {
  const [tree, files] = [listTree(top, id), new Map()]
  const queue = [...tree.keys()].filter(parserOf).map((path) => [path, parserOf(path)])
  for (let q = 0; q < queue.length; q++) {
    const [path, parse] = queue[q]
    const resolve = (ref) => {
      const target = posix.normalize(posix.join(posix.dirname(path), ref))
      if (/^[A-Za-z][A-Za-z0-9+.-]*:|^\//.test(ref) || /^\.\.(\/|$)/.test(target) || !tree.has(target)) return false
      return queue.push([target, requirements])
    }
    try { if (!files.has(path)) files.set(path, parse(readText(top, tree.get(path)), parse === requirements ? path : posix.dirname(path), resolve, hosts)) } catch (error) {
      files.set(path, { problem: error instanceof Stop ? raise(error) : error instanceof SyntaxError ? 'is not valid JSON' : error.message })
    }
  }
  return files
}
/** Each (ecosystem, name) the files hold, but local workspace ones: Map `eco name` → { eco, name, direct, files }. */
function names(files) {
  const all = new Map()
  for (const [path, file] of files) {
    for (const item of (file.items ?? []).filter((it) => it.how !== 'workspace' && it.name !== '-')) {
      const k = `${file.eco} ${item.name}`
      if (!all.has(k)) all.set(k, { eco: file.eco, name: item.name, direct: false, files: new Set() })
      ;(all.get(k).direct ||= item.direct), all.get(k).files.add(path)
    }
  }
  return all
}
function gate(before, after, approved, atBase) {
  const [lines, findings] = [[], []]
  const exact = (item) => [item.spec, item.from].some((spec) => spec && [item.label, item.name].some((n) => approved.exact.includes(`${n}@${spec}`)))
  const local = (eco) => new Set([...after.values()].filter((f) => f.eco === eco && f.name).map((f) => f.name))
  const carried = { npm: local('npm'), pypi: local('pypi') }
  const specs = (items = []) => items.filter((it) => it.direct).reduce((m, it) => m.set(it.label, [...(m.get(it.label) ?? []), it.spec]), new Map())
  const show = (list) => (list ? [...new Set(list)].sort().join(', ') : '-')
  for (const [where, files] of [['the merge base', before], ['HEAD', after]]) for (const [path, f] of files) if (f.problem) findings.push(`${esc(path)} ${esc(f.problem)} at ${where}`)
  for (const [path, f] of [...after].sort(byKey).filter(([, f]) => !f.problem)) {
    const old = before.get(path)?.problem ? {} : before.get(path) ?? {}
    const [was, now] = [specs(old.items), specs(f.items)]
    for (const [label, list] of [...now].sort(byKey).filter(([label, list]) => show(was.get(label)) !== show(list))) {
      lines.push(`${f.eco} ${esc(label)} ${esc(show(was.get(label)))} -> ${esc(show(list))} ${esc(path)}`)
    }
    const oldKeys = new Map((old.items ?? []).filter((it) => it.key).map((it) => [it.key, it.spec]))
    for (const item of f.items) {
      if (item.key ? oldKeys.get(item.key) === item.spec : (was.get(item.label) ?? []).includes(item.spec)) continue
      const what = `${f.eco} ${esc(item.label)}@${esc(item.spec)} (${esc(path)})`
      if (item.how === 'exotic' && !exact(item)) findings.push(`${what} is not from the registry, and exact in the approved file does not list it`)
      if (item.how === 'workspace' && !carried[f.eco].has(item.name)) findings.push(`${what} is a workspace dependency that no manifest at HEAD carries`)
    }
    for (const [dir, labels] of f.importers ?? []) {
      const manifest = posix.join(dir, 'package.json')
      for (const label of [...labels].filter((l) => !old.importers?.get(dir)?.has(l) && !after.get(manifest)?.declared?.has(l))) {
        findings.push(`npm ${esc(label)} is a direct dependency of ${esc(dir)} in ${esc(path)} that ${esc(manifest)} does not declare`)
      }
    }
    const oldOptions = new Set((old.options ?? []).map((o) => o.line))
    for (const o of f.options ?? []) if (o.risky && !oldOptions.has(o.line)) findings.push(`${esc(path)} has a new option line: ${esc(o.line)}`)
    const oldTables = new Map(old.tables ?? [])
    for (const [at, value] of f.tables ?? []) {
      if (oldTables.get(at) === value || approved.exact.includes(`${at}@${value}`)) continue
      findings.push(`${esc(path)} adds or changes ${esc(at)}, which says where a package comes from or overrides it; exact in the approved file does not list ${esc(`${at}@${value}`)}`)
    }
  }
  const [was, kept, transitive] = [names(before), names(atBase), []]
  const holds = (file, e) => file?.eco === e.eco && (file.items ?? []).some((it) => it.name === e.name && it.how !== 'workspace')
  for (const [k, e] of [...names(after)].sort(byKey)) {
    // there before: at the merge base, and still at the base or in no file of HEAD that the merge base lacks it in
    if (was.has(k) && (kept.has(k) || [...e.files].every((p) => holds(before.get(p), e)))) continue
    if (!e.direct) transitive.push(e)
    else if (!(e.eco === 'npm' ? approved.npm.includes(e.name) : approved.pypi.map(pep503).includes(e.name))) {
      const where = [...e.files].sort().slice(0, 3).map(esc).join(', ')
      findings.push(`${e.eco} ${esc(e.name)} is a new name that the approved file at the base does not list (${where})`)
    }
  }
  for (const eco of ['npm', 'pypi']) {
    const list = transitive.filter((e) => e.eco === eco).map((e) => esc(e.name))
    const more = list.length > SHOWN ? `, and ${list.length - SHOWN} more` : ''
    if (list.length) lines.push(`deps-gate: ${list.length} new transitive ${eco} package(s), listed, not gated: ${list.slice(0, SHOWN).join(', ')}${more}`)
  }
  return { lines, findings }
}
function readApproved(top, base, path) {
  const entry = listTree(top, base, path).get(path)
  if (!entry) throw new Stop(`the approved file ${path} is missing at the base`, 3)
  let doc
  try { doc = JSON.parse(readText(top, entry, MAX_APPROVED)) } catch (error) {
    throw error instanceof Stop ? error : new Stop(`the approved file ${path} at the base ${error instanceof SyntaxError ? 'is not valid JSON' : error.message}`, 3)
  }
  const KEYS = ['npm', 'pypi', 'exact', 'registries']
  const good = (list, key) =>
    Array.isArray(list) && list.every((v) => typeof v === 'string' && v !== '' && !new RegExp(HIDDEN.source).test(v) && (key !== 'exact' || /^.+@./s.test(v)) &&
      (key !== 'registries' || /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/.test(v)))
  if (!isObject(doc) || Object.keys(doc).some((k) => !KEYS.includes(k)) || KEYS.some((k) => has(doc, k) && !good(doc[k], k))) {
    throw new Stop(`the approved file ${path} at the base is not { "npm": [names], "pypi": [names], "exact": ["<name>@<spec>"], "registries": [hosts] }`, 3)
  }
  return { npm: doc.npm ?? [], pypi: doc.pypi ?? [], exact: doc.exact ?? [], hosts: new Set([NPM_REGISTRY, ...(doc.registries ?? [])]) }
}
function main(args) {
  if (args.length !== 2 || args[0] !== '--base') return usage('the only option is --base <commit>, once')
  const name = args[1]
  if (!isCommitName(name) || !/^[A-Za-z0-9][A-Za-z0-9._/~^-]{0,255}$/.test(name)) {
    return usage('--base must be a commit id, or a branch or ref name: letters, digits and . _ / ~ ^ -, the first a letter or a digit')
  }
  const { ok, error, top } = openRepo()
  if (!ok) return stop(error, 3)
  try {
    const found = git(top, ['-c', 'core.warnAmbiguousRefs=true', 'rev-parse', '--verify', '--end-of-options', `${name}^{commit}`])
    const base = found.ok ? found.out.toString('latin1').trim() : ''
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base)) return usage(`${name} is not a commit in this repo`)
    if (/is ambiguous/.test(found.err)) return usage(`${name} is the name of more than one thing; give the commit's full id`)
    const settings = readCommitSettings(base)
    for (const error of settings.errors) process.stderr.write(`deps-gate: ${error}\n`)
    if (!settings.ok) return stop(`the settings at the base ${base} are in error`, 3)
    if (!settings.settings.optIn.depsGate) return process.stdout.write(`deps-gate: optIn.depsGate is off at the base ${base}; nothing checked\n`), 0
    const approved = readApproved(top, base, settings.settings.deps.approvedFile)
    const head = git(top, ['rev-parse', '--verify', 'HEAD^{commit}'])
    if (!head.ok) return stop('git cannot read HEAD', 3)
    const headId = head.out.toString('utf8').trim()
    const mergeBase = git(top, ['merge-base', base, headId])
    if (!mergeBase.ok) return usage(`${base} has no common commit with HEAD`)
    const forkPoint = mergeBase.out.toString('utf8').trim()
    const before = snapshot(top, forkPoint, approved.hosts)
    const atBase = forkPoint === base ? before : snapshot(top, base, approved.hosts)
    const { lines, findings } = gate(before, snapshot(top, headId, approved.hosts), approved, atBase)
    const tail = findings.length ? findings.map((f) => `deps-gate: ${f}`) : ['deps-gate: no unapproved package']
    process.stdout.write(`${[...lines, ...tail].join('\n')}\n`)
    return findings.length ? 1 : 0
  } catch (error) {
    if (error instanceof Stop) return stop(error.message, error.code)
    throw error
  }
}
const usage = (message) => (process.stderr.write(`deps-gate: ${esc(message)}\n${USAGE}\n`), 2)
const stop = (message, code) => (process.stderr.write(`deps-gate: ${esc(message)}\n`), code)
process.exitCode = main(process.argv.slice(2))
