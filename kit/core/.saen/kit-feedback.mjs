#!/usr/bin/env node
// kit-feedback.mjs: a suggestion for the kit, from a repo that uses it, scrubbed and handed to a person to post.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and
// opt-in.mjs (the repo and its settings). Nothing here posts by itself: `send` opens GitHub's new-issue form in the
// browser, filled in, and a person reads it and presses Submit there (ruling R19). It asks nothing on the terminal.
//
//   node .saen/kit-feedback.mjs new <slug>     <slug> is 1-48 of a-z, 0-9 and -
//       Writes .saen/kit-feedback/<YYYY-MM-DD>-<slug>.md with a title line and the headings ## Kit area, ## Problem,
//       ## Evidence (numbers only), ## How general and ## Proposal. A file that is there already is not touched (exit 1).
//   node .saen/kit-feedback.mjs send
//       Reads the setting kitFeedback of .saen/process.json: `off` (the default) reads and sends nothing; `draft-only`
//       scans and prints, and prints the gh command for a person to run; `form` scans, prints and opens the form.
//
// WHICH FILES. Each entry of .saen/kit-feedback/ named <YYYY-MM-DD>-<slug>.md that is a regular file (never a link) of
// at most 256 KiB. Any other entry gets one line and is not read. A file with a line `Issue: #<n>` (a person adds it
// when the issue is up) or `Form opened: <date>` (this script adds it) is skipped, so no form is opened twice.
//
// THE SCAN, before anything is printed or opened. PUBLIC_SAFE_NAMES_FILE must name a readable regular file (not a link)
// of names, one per line (# comments and blank lines skipped); unset, missing or unreadable: exit 3, nothing scanned or
// opened. Every line, and every two lines joined (a token cut in two), is checked for: a name of that file (whole
// words, any spelling: `Some-Name`, `some_name`, `SomeName`), an e-mail address, a URL other than
// github.com/SaenLabs/sl-kit, a host name or IP address, an absolute path (/home/, /Users/, C:\), a GitHub, npm or AWS
// token, an sk- key, a private key, and a run of 32 or more hex or base64 characters. gitleaks, when it is on PATH,
// scans the file too (absent: one line says it was not run). A finding is printed as `<file>:<line>: <rule>`, never the
// matched text; that file is not sent; the exit code is 1. So is a file with no title, a missing heading, or a body
// over 60,000 characters.
//
// THE FORM. For a clean file the title and body are printed in full (control and direction characters escaped). The
// title is the file's `# ` line, cut to 80 characters; the body has the issue form's field headings. `form` runs
// `gh issue create --web --repo SaenLabs/sl-kit --label from-adopter --title <title> --body-file <temp file>` from an
// argument list, never through a shell, with gh's output left on the terminal (nothing reads it, so no issue number
// is ever written). With no gh on PATH, or when gh fails, it prints the new-issue address (the body cut to 8,000
// characters) for a person to open. Then it appends `Form opened: <YYYY-MM-DD>` to the file.
//
// Exit codes: 0 done (also nothing to send); 1 a finding or a refused file; 2 usage; 3 settings in error, no names
// file, no repo, or a system other than Linux and macOS. Importing this file runs nothing. It exports SYSTEM, main and
// scan, for its tests; a test passes its own system to main.
import { spawnSync } from 'node:child_process'
import { accessSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync } from 'node:fs'
import { readdirSync, readFileSync, realpathSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, delimiter, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { openRepo, readWorkTreeSettings } from './opt-in.mjs'

const NAME = 'kit-feedback'
const USAGE = 'usage: node .saen/kit-feedback.mjs new <slug> | send'
const FOLDER = join('.saen', 'kit-feedback')
const KIT_REPO = 'SaenLabs/sl-kit'
const LABEL = 'from-adopter'
const SLUG = /^[a-z0-9-]{1,48}$/
const ENTRY = /^\d{4}-\d{2}-\d{2}-[a-z0-9-]{1,48}\.md$/
const MAX_FILE = 256 * 1024
const MAX_NAMES = 1024 * 1024
const MAX_BODY = 60_000
const URL_BODY = 8_000
const MAX_TITLE = 80
const SENT = /^(?:Issue: #\d+|Form opened:)/m
const HEADINGS = ['Kit area', 'Problem', 'Evidence', 'How general', 'Proposal']
// the suggestion file's heading -> the issue form's field label, in the form's order
const FORM_FIELDS = [
  ['Kit area', 'Kit file or rule'],
  ['Problem', 'Problem'],
  ['Proposal', 'Proposed change'],
  ['Evidence', 'Evidence, as numbers only'],
  ['How general', 'How general'],
]
// control characters, and the Unicode marks that reorder the text around them or break a line
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g // eslint-disable-line no-control-regex

const LINE_OFF = `${NAME}: kitFeedback is off in this repo; nothing was read or sent`
const LINE_NO_NAMES = `${NAME}: PUBLIC_SAFE_NAMES_FILE is not set; nothing was opened`
const lineOpened = (file) => `${NAME}: the form for ${file} is open in your browser; read it, then press Submit to post it publicly`

/** Everything this script asks of the system besides the suggestion files. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  platform: process.platform,
  cwd: () => process.cwd(),
  now: () => Date.now(),
  namesFile: () => process.env.PUBLIC_SAFE_NAMES_FILE,
  repo: (cwd) => openRepo(cwd),
  settings: (top) => readWorkTreeSettings(top),
  /** The full path of an executable `command` on PATH, or null. */
  which: (command) => {
    const runs = (path) => { try { accessSync(path, constants.X_OK); return !lstatSync(path).isDirectory() } catch { return false } }
    const folders = (process.env.PATH ?? '').split(delimiter).filter((folder) => isAbsolute(folder))
    return folders.map((folder) => join(folder, command)).find(runs) ?? null
  },
  /** A new private folder for the body file and gitleaks's run. */
  tempDir: () => mkdtempSync(join(tmpdir(), 'kit-feedback-')),
  /** gitleaks over `text`: { status, stdout }. Its config and ignore file come from `cwd`, an empty folder. */
  gitleaks: (path, text, cwd) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GITLEAKS_')))
    const args = ['stdin', '--no-banner', '--no-color', '--redact', '--log-level', 'error', '--exit-code', '1',
      '--gitleaks-ignore-path', cwd, '--report-format', 'json', '--report-path', '-']
    const result = spawnSync(path, args, { cwd, env, input: text, stdio: ['pipe', 'pipe', 'ignore'], timeout: 120_000, maxBuffer: 16 * 1024 * 1024 })
    return { status: result.error ? null : result.status, stdout: result.stdout ? result.stdout.toString('utf8') : '' }
  },
  /** Runs gh with `args`: no shell, nothing on its stdin, its output left on the terminal. Returns its exit status. */
  gh: (path, args) => {
    const env = { ...process.env, GH_PROMPT_DISABLED: '1' }
    const result = spawnSync(path, args, { env, stdio: ['ignore', 'inherit', 'inherit'], timeout: 120_000 })
    return result.error ? null : result.status
  },
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

class Refused extends Error {
  constructor(code, message) { super(message); this.code = code } // prettier-ignore
}

/** A text as it may be printed: a control or direction character as \xNN or \uNNNN. */
const show = (text) =>
  String(text).replace(HIDDEN, (c) => {
    const code = c.charCodeAt(0)
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
  })

const two = (n) => String(n).padStart(2, '0')
const today = (ms) => ((d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`)(new Date(ms))

/** A file's text, read without following a link: null when it is no regular file or is larger than `max`. */
function readRegular(path, max) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > max) return null
    return readFileSync(fd).toString('utf8')
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// ── the scrubber ─────────────────────────────────────────────────────────────

/** A name as it is compared: lower case, letters and digits only (as scripts/check-public-safe.mjs). */
const normal = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, '')

function parseNames(text) {
  const names = new Set()
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    if (normal(trimmed) !== '') names.add(normal(trimmed))
  }
  return [...names]
}

/** True when whole words of `line` in a row, joined, are one of `names`: `Zebra Fox`, `zebra-fox`, `ZebraFox`. */
function holdsName(line, names) {
  if (names.length === 0) return false
  const wanted = new Set(names)
  const longest = Math.max(...names.map((name) => name.length))
  const words = []
  for (const run of line.match(/[A-Za-z0-9]+/g) ?? []) {
    for (const part of run.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/)) words.push(part.toLowerCase())
  }
  for (let start = 0; start < words.length; start += 1) {
    let joined = ''
    for (let end = start; end < words.length && joined.length <= longest; end += 1) {
      joined += words[end]
      if (wanted.has(joined)) return true
    }
  }
  return false
}

// the kit repo's own address, which may stay; what follows it is still scanned
const OWN_REPO = /(?:https?:\/\/)?(?:www\.)?github\.com\/SaenLabs\/sl-kit(?=$|[/#?\s)\]>,;:'"`]|\.(?:$|\s))/gi
// top-level domains a host name ends in; not file extensions such as .md, .sh, .js, .py or .json
const TLDS = 'com|net|org|io|dev|app|ai|co|cloud|tech|info|biz|edu|gov|mil|xyz|online|uk|ca|de|fr|eu|au|nz|jp|cn|ru|br|nl|se|ch|es|pl|gg|ly|tv|internal|intranet|corp|lan|local|localdomain'

/** The rules, in the order findings are printed. Each tests one line of text. */
const RULES = [
  ['email', (s) => /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/.test(s)],
  ['url', (s) => /\b[a-z][a-z0-9+.-]*:\/\/\S|\bwww\.\S/i.test(s.replace(OWN_REPO, ' '))],
  ['host', (s) => {
    const rest = s.replace(OWN_REPO, ' ')
    return new RegExp(`(?<![A-Za-z0-9_-])[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.(?:${TLDS})(?![A-Za-z0-9_-]|\\.[A-Za-z])`, 'i').test(rest) ||
      /\blocalhost\b/i.test(rest) || /(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.]*\d)/.test(rest)
  }],
  ['path', (s) => /(?<![A-Za-z0-9._~-])\/(?:home|Users)\//.test(s) || /(?<![A-Za-z0-9])[A-Za-z]:(?:\\|\/(?!\/))/.test(s)],
  ['github-token', (s) => /\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{22,}/.test(s)],
  ['npm-token', (s) => /\bnpm_[A-Za-z0-9]{20,}/.test(s)],
  ['aws-key', (s) => /\b(?:AKIA|ASIA|ABIA|ACCA|AGPA|AIDA|AIPA|ANPA|ANVA|AROA|APKA)[A-Z0-9]{16}/.test(s) ||
    /aws_secret_access_key\s*[=:]/i.test(s)],
  ['sk-key', (s) => /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/.test(s)],
  ['private-key', (s) => /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY/.test(s)],
  ['hex-run', (s) => /(?<![0-9a-fA-F])[0-9a-fA-F]{32,}/.test(s)],
  ['base64-run', (s) => (s.match(/[A-Za-z0-9+/]{32,}={0,2}/g) ?? []).some((run) => /[0-9]/.test(run) && /[A-Za-z]/.test(run))],
]

/**
 * The findings of `text`: `{ line, rule }`, never the matched text. Each line is checked, then each two lines joined
 * (the first one's end and the second one's start, without the space between): a rule found only there counts at
 * the first line.
 */
export function scan(text, names) {
  const lines = text.split(/\r?\n/)
  const found = []
  const rulesOf = (s) => [...RULES.filter(([, test]) => test(s)).map(([rule]) => rule), ...(holdsName(s, names) ? ['name'] : [])]
  const each = lines.map(rulesOf)
  lines.forEach((line, i) => {
    for (const rule of each[i]) found.push({ line: i + 1, rule })
    if (i + 1 < lines.length) {
      for (const rule of rulesOf(line.trimEnd() + lines[i + 1].trimStart())) {
        if (!each[i].includes(rule) && !each[i + 1].includes(rule)) found.push({ line: i + 1, rule })
      }
    }
  })
  return found
}

function gitleaksFindings(system, path, text, work) {
  const result = system.gitleaks(path, text, work)
  if (result.status === 0) return []
  if (result.status !== 1) return [{ line: 0, rule: 'gitleaks-failed' }]
  try {
    const report = JSON.parse(result.stdout)
    if (!Array.isArray(report) || report.length === 0) return [{ line: 0, rule: 'gitleaks-failed' }]
    return report.map((leak) => ({
      line: Number.isInteger(leak?.StartLine) ? leak.StartLine : 0,
      rule: `gitleaks:${String(leak?.RuleID ?? 'unknown').replace(/[^a-z0-9-]/gi, '-').slice(0, 48)}`,
    }))
  } catch {
    return [{ line: 0, rule: 'gitleaks-failed' }]
  }
}

// ── the suggestion file ──────────────────────────────────────────────────────

function template(slug) {
  return `# ${slug.replace(/-/g, ' ')}

<!-- The line above is the issue title (80 characters at most). This text is posted publicly: describe the kit,
not your repo. Give counts and times, never code, paths, host names, people or product names. -->

## Kit area

<!-- The file under kit/, or the rule, that this is about. -->

## Problem

<!-- What went wrong or cost time when you followed the rule or file. -->

## Evidence

<!-- Numbers only: counts, minutes or percentages, such as "4 of 12 stories sent back at the READY check". -->

## How general

<!-- One of: this repo / any repo with <a named tool or setting> / every repo. -->

## Proposal

<!-- What the kit file or rule should say or do instead. -->
`
}

/** { title, body } of a suggestion's text, or { problem } when its title or a heading is missing. */
function compose(text) {
  // a comment becomes one space, so that removing it never joins two parts of a word
  const plain = text.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
  const lines = plain.split(/\r?\n/)
  const titleLine = lines.find((line) => /^# \S/.test(line))
  if (titleLine === undefined) return { problem: 'no title (a line starting "# ")' }
  let title = titleLine.slice(2).trim()
  if (title.length > MAX_TITLE) title = cut(title, MAX_TITLE)
  const sections = new Map()
  let current = null
  for (const line of lines) {
    const heading = /^## (.+?)\s*$/.exec(line)
    if (heading) {
      current = HEADINGS.includes(heading[1]) && !sections.has(heading[1]) ? heading[1] : null
      if (current !== null) sections.set(current, [])
    } else if (current !== null) {
      sections.get(current).push(line)
    }
  }
  const missing = HEADINGS.find((heading) => !sections.has(heading))
  if (missing !== undefined) return { problem: `no "## ${missing}" heading` }
  const parts = FORM_FIELDS.map(([heading, label]) => `### ${label}\n\n${sections.get(heading).join('\n').trim() || '_No response_'}`)
  parts.push('### Public safety\n\n- [ ] This contains no code, paths, names or details from a private repo')
  return { title, body: `${parts.join('\n\n')}\n` }
}

/** The first `n` characters of `text`, never half of a surrogate pair. */
function cut(text, n) {
  const part = text.slice(0, n)
  return /[\ud800-\udbff]$/.test(part) ? part.slice(0, -1) : part
}

const quote = (arg) => (/^[A-Za-z0-9_./:=@-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`)

function formUrl(title, body) {
  let text = body
  if (text.length > URL_BODY) text = `${cut(text, URL_BODY)}\n\n_The text was cut to 8,000 characters; paste the rest from the suggestion file._\n`
  const query = [['labels', LABEL], ['title', title], ['body', text]].map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&')
  return { url: `https://github.com/${KIT_REPO}/issues/new?${query}`, wasCut: text !== body }
}

function appendOpened(path, date) {
  const text = readRegular(path, MAX_FILE)
  if (text === null) throw new Refused(1, `${show(basename(path))} changed while it was sent; add "Form opened: ${date}" by hand`)
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW)
  try {
    writeSync(fd, `${text.endsWith('\n') || text === '' ? '' : '\n'}Form opened: ${date}\n`)
  } finally {
    closeSync(fd)
  }
}

// ── the commands ─────────────────────────────────────────────────────────────

function repoTop(system) {
  const { ok, error, top } = system.repo(system.cwd())
  if (ok !== true || typeof top !== 'string') throw new Refused(3, `this is not a repo: ${show(error ?? 'no top folder')}`)
  return top
}

/** The kit-feedback folder of `top`, refused when .saen or it is a link or no folder. null when it is not there. */
function folderOf(top, create) {
  for (const [path, last] of [[join(top, '.saen'), false], [join(top, FOLDER), true]]) {
    let stat = null
    try {
      stat = lstatSync(path)
    } catch {
      if (!create) return null
      mkdirSync(path, { mode: 0o755 })
      continue
    }
    if (!stat.isDirectory()) throw new Refused(3, `${last ? FOLDER : '.saen'} is a link or not a folder; nothing was ${create ? 'written' : 'read'}`)
  }
  return join(top, FOLDER)
}

function newFile(system, slug) {
  const folder = folderOf(repoTop(system), true)
  const name = `${today(system.now())}-${slug}.md`
  try {
    writeFileSync(join(folder, name), template(slug), { flag: 'wx', mode: 0o644 })
  } catch (error) {
    if (error.code === 'EEXIST') throw new Refused(1, `${join(FOLDER, name)} is there already; it was not changed`)
    throw error
  }
  system.out(`${NAME}: wrote ${join(FOLDER, name)}; fill it in, then run node .saen/kit-feedback.mjs send\n`)
  return 0
}

function readNames(system) {
  const path = system.namesFile()
  const text = typeof path === 'string' && path !== '' && isAbsolute(path) ? readRegular(path, MAX_NAMES) : null
  if (text === null) throw new Refused(3, LINE_NO_NAMES.slice(NAME.length + 2))
  return parseNames(text)
}

function send(system) {
  const top = repoTop(system)
  const read = system.settings(top)
  if (read.ok !== true) {
    for (const error of read.errors ?? []) system.err(`${NAME}: ${show(error)}\n`)
    throw new Refused(3, 'the settings are in error; nothing was read or sent')
  }
  const mode = read.settings.kitFeedback ?? 'off'
  if (mode === 'off') {
    system.out(`${LINE_OFF}\n`)
    return 0
  }
  if (mode !== 'draft-only' && mode !== 'form') throw new Refused(3, `kitFeedback is ${show(String(mode))}; nothing was read or sent`)
  const names = readNames(system)
  const folder = folderOf(top, false)
  if (folder === null) {
    system.out(`${NAME}: no ${FOLDER} folder; nothing to send\n`)
    return 0
  }
  const leaks = system.which('gitleaks')
  if (leaks === null) system.out(`${NAME}: gitleaks is not on PATH; it was not run\n`)
  let code = 0
  let sent = 0
  for (const entry of readdirSync(folder).sort()) {
    const shown = join(FOLDER, show(entry))
    if (!ENTRY.test(entry)) {
      system.out(`${NAME}: ${shown} is not read: not a <YYYY-MM-DD>-<slug>.md name\n`)
      continue
    }
    const path = join(folder, entry)
    const text = readRegular(path, MAX_FILE)
    if (text === null) {
      system.out(`${NAME}: ${shown} is not read: a link, not a regular file, or over 256 KiB\n`)
      continue
    }
    if (SENT.test(text)) {
      system.out(`${NAME}: ${shown} is skipped: it has an Issue or Form opened line\n`)
      continue
    }
    const result = sendOne(system, { path, shown, text, names, leaks, mode })
    code = Math.max(code, result)
    if (result === 0) sent += 1
  }
  if (sent === 0 && code === 0) system.out(`${NAME}: nothing to send\n`)
  return code
}

function sendOne(system, { path, shown, text, names, leaks, mode }) {
  const work = system.tempDir()
  let keep = false
  try {
    const findings = scan(text, names)
    if (leaks !== null) findings.push(...gitleaksFindings(system, leaks, text, work))
    const composed = compose(text)
    const problems = findings.map(({ line, rule }) => `${shown}:${line}: ${rule}`)
    if (composed.problem) problems.push(`${shown}: ${composed.problem}`)
    else if (composed.body.length > MAX_BODY) problems.push(`${shown}: the body is ${composed.body.length} characters, over ${MAX_BODY}`)
    if (problems.length > 0) {
      for (const line of problems) system.out(`${line}\n`)
      system.out(`${NAME}: ${shown} is not sent\n`)
      return 1
    }
    const { title, body } = composed
    system.out(`${NAME}: ${shown}, as it would be posted:\n--- title\n${show(title)}\n--- body\n`)
    for (const line of body.replace(/\n$/, '').split('\n')) system.out(`${show(line)}\n`)
    system.out('--- end\n')
    const bodyFile = join(work, 'body.md')
    writeFileSync(bodyFile, body, { flag: 'wx', mode: 0o600 })
    const args = ['issue', 'create', '--web', '--repo', KIT_REPO, '--label', LABEL, '--title', title, '--body-file', bodyFile]
    if (mode === 'draft-only') {
      keep = true
      system.out(`${NAME}: draft-only: nothing was opened; to open the form, run:\n${show(['gh', ...args].map(quote).join(' '))}\n`)
      return 0
    }
    const gh = system.which('gh')
    const status = gh === null ? null : system.gh(gh, args)
    if (status === 0) {
      system.out(`${lineOpened(shown)}\n`)
    } else {
      const { url, wasCut } = formUrl(title, body)
      const why = gh === null ? 'gh is not on PATH' : `gh did not open the form (exit ${status ?? 'none'})`
      system.out(`${NAME}: ${why}; open this address for ${shown}, read the form, then press Submit to post it publicly:\n${url}\n`)
      if (wasCut) system.out(`${NAME}: the body in that address is cut to 8,000 characters; paste the rest from ${shown}\n`)
    }
    appendOpened(path, today(system.now()))
    return 0
  } finally {
    if (!keep) rmSync(work, { recursive: true, force: true })
  }
}

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(args, system = SYSTEM) {
  try {
    if (system.platform !== 'linux' && system.platform !== 'darwin') throw new Refused(3, 'this script runs on Linux and macOS only')
    if (args.length === 2 && args[0] === 'new' && SLUG.test(args[1])) return newFile(system, args[1])
    if (args.length === 1 && args[0] === 'send') return send(system)
    system.err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`)
    return 2
  } catch (error) {
    if (error instanceof Refused) {
      system.err(`${NAME}: ${error.message}\n`)
      return error.code
    }
    system.err(`${NAME}: an error: ${show(error instanceof Error ? error.message : String(error))}\n`)
    return 1
  }
}

/** How node started this script: 'file' from its file (also through a link), null when imported, else 'other'. */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    if (/^\[eval\d+\]$/.test(basename(own))) return 'other'
    const [, arg] = process.argv
    if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return null
    const script = realpathSync(own)
    if (existsSync(arg) && realpathSync(arg) === script) return 'file'
    if (!isAbsolute(arg)) return null
    return realpathSync(createRequire(own).resolve(arg)) === script ? 'other' : null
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
