#!/usr/bin/env node
// epic-compare.mjs: compare epics across repos, on this computer (kit 1.8.4).
//
//   node .saen/epic-compare.mjs [--out <folder>] <repo folder>...
//
// Reads docs/epics/*/_evidence/epic-data.json of each repo folder named, and nothing else in them, and writes
// compare.html (one page, light mode) and compare.json (v 1: the epics read, the files skipped with reasons) to
// <state folder>/compare/ or to --out. It sends nothing: it opens no network connection and changes nothing in the
// repos it reads. Both written paths are printed.
//
// A data file is skipped, with its reason, when it is a link, not a regular file, over 1 MiB, not JSON, or of a
// version other than 1; the rest is still compared. Text in a data file is untrusted and is escaped on the page.
//
// Exit 0: a page was written. 1: no epic data was found (the page and the file are still written, and say why).
// 2: usage. 3: the state folder setting is in error (SAEN_STATE_DIR must be a full path).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins only.
// Importing it runs nothing.
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, statSync, writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { userInfo } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { figuresOf, renderPage } from './epic-compare-page.mjs'

const USAGE = 'usage: node .saen/epic-compare.mjs [--out <folder>] <repo folder>...'
const MAX_BYTES = 1024 * 1024
const MAX_EPICS = 1000
const FILE = join('_evidence', 'epic-data.json')

/** Everything this script asks of the system. A test passes its own. */
export const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  home: () => userInfo().homedir,
  stateDir: () => process.env.SAEN_STATE_DIR,
  now: () => new Date(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const stat = (path) => attempt(() => lstatSync(path, { throwIfNoEntry: false }), undefined)
const isDir = (path) => stat(path)?.isDirectory() === true

/** The text of a regular file of at most 1 MiB, not a link; or `{ why }`. */
function readData(path) {
  const st = stat(path)
  if (!st) return { gone: true }
  if (st.isSymbolicLink()) return { why: 'It is a link.' }
  if (!st.isFile()) return { why: 'It is not a regular file.' }
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    const now = fstatSync(fd)
    if (!now.isFile()) return { why: 'It is not a regular file.' }
    if (now.size > MAX_BYTES) return { why: 'It is over 1 MiB.' }
    const buf = Buffer.alloc(now.size)
    let at = 0
    while (at < buf.length) {
      const n = readSync(fd, buf, at, buf.length - at, at)
      if (n === 0) break
      at += n
    }
    return { text: buf.subarray(0, at).toString('utf8') }
  } catch {
    return { why: 'It cannot be read.' }
  } finally {
    if (fd !== undefined) attempt(() => closeSync(fd))
  }
}

const named = (v) => typeof v === 'string' && v.length > 0 && v.length <= 200

/** One repo folder: { epics, skipped, why } (`why` says why a folder with no epic gave nothing). */
export function readFolder(folder, cwd) {
  const top = resolve(cwd, folder)
  const result = { epics: [], skipped: [], why: null }
  const info = attempt(() => statSync(top), null)
  if (!info) return { ...result, why: 'The folder was not found.' }
  if (!info.isDirectory()) return { ...result, why: 'It is not a folder.' }
  const epicsDir = join(top, 'docs', 'epics')
  if (stat(join(top, 'docs'))?.isSymbolicLink()) return { ...result, why: 'Its docs folder is a link, so it was not read.' }
  if (!isDir(epicsDir)) return { ...result, why: 'It has no docs/epics folder.' }
  const names = (attempt(() => readdirSync(epicsDir)) ?? []).sort().slice(0, MAX_EPICS).filter((n) => isDir(join(epicsDir, n)))
  let without = 0
  for (const name of names) {
    const path = join(epicsDir, name, FILE)
    const rel = join('docs', 'epics', name, FILE)
    const inner = join(epicsDir, name, '_evidence')
    if (stat(inner)?.isSymbolicLink()) { result.skipped.push({ folder, file: rel, why: 'The _evidence folder is a link.' }); continue }
    const got = readData(path)
    if (got.gone) { without += 1; continue }
    if (got.why) { result.skipped.push({ folder, file: rel, why: got.why }); continue }
    let data = null
    try { data = JSON.parse(got.text) } catch { data = undefined }
    if (data === undefined || !isObj(data)) { result.skipped.push({ folder, file: rel, why: 'It is not JSON of the known shape.' }); continue }
    if (data.v !== 1) {
      result.skipped.push({ folder, file: rel, why: `It is version ${String(data.v).slice(0, 20)}, and this page reads version 1.` })
      continue
    }
    if (!named(data.repo) || !named(data.epic)) { result.skipped.push({ folder, file: rel, why: 'It names no repo or epic.' }); continue }
    result.epics.push({ folder, file: rel, repo: data.repo, epic: data.epic, data })
  }
  if (!result.epics.length) {
    const list = result.skipped.map((s) => `${basename(s.file)} ${s.why.replace(/^It /, '')}`)
    const parts = []
    if (without) parts.push(`It has ${without} ${without === 1 ? 'epic' : 'epics'} under docs/epics/, and none has _evidence/epic-data.json.`)
    if (list.length) parts.push(`${list.length} ${list.length === 1 ? 'file' : 'files'} skipped: ${list.join('; ')}`)
    result.why = parts.join(' ') || 'It has no epic under docs/epics/.'
  }
  return result
}

function parse(args) {
  const folders = []
  let out = null
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--out') {
      if (out !== null || i + 1 >= args.length || args[i + 1].startsWith('--')) return null
      out = args[i + 1]
      i += 1
    } else if (args[i].startsWith('--')) return null
    else folders.push(args[i])
  }
  return folders.length ? { folders, out } : null
}

function outFolder(parsed, system) {
  if (parsed.out !== null) return resolve(system.cwd(), parsed.out)
  const given = system.stateDir()
  if (given !== undefined && given !== '') {
    if (!isAbsolute(given)) throw new Error('SAEN_STATE_DIR must be a full path')
    return join(given, 'compare')
  }
  return join(system.home(), '.saen-kit', 'compare')
}

function put(folder, name, text) {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const path = join(folder, name)
  const tmp = join(folder, `.${randomUUID()}.tmp`) // a new name, never a link: wx refuses one that exists
  writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' })
  renameSync(tmp, path)
  return path
}

export async function main(args, system = SYSTEM) {
  const parsed = parse(args)
  if (!parsed) { system.err(`${USAGE}\n`); return 2 }
  let dir
  try { dir = outFolder(parsed, system) } catch (error) { system.err(`epic-compare: ${error.message}\n`); return 3 }
  const seen = new Set()
  const folders = []
  const epics = []
  const skipped = []
  for (const folder of parsed.folders) {
    const key = resolve(system.cwd(), folder)
    if (seen.has(key)) continue
    seen.add(key)
    const got = readFolder(folder, system.cwd())
    epics.push(...got.epics)
    skipped.push(...got.skipped)
    if (!got.epics.length) folders.push({ folder, why: got.why })
  }
  const made = system.now().toISOString()
  const page = renderPage({ epics, folders, skipped, made })
  const json = {
    v: 1, made,
    epics: epics.map((e) => ({ repo: e.repo, epic: e.epic, folder: e.folder, file: e.file, figures: summary(figuresOf(e.data)), data: e.data })),
    skipped, folders,
  }
  let htmlPath
  let jsonPath
  try {
    htmlPath = put(dir, 'compare.html', page)
    jsonPath = put(dir, 'compare.json', `${JSON.stringify(json, null, 2)}\n`)
  } catch (error) {
    system.err(`epic-compare: cannot write to ${dir}: ${error.code ?? 'error'}\n`)
    return 3
  }
  system.out(`page: ${htmlPath}\ndata: ${jsonPath}\n`)
  if (!epics.length) { system.err('epic-compare: no epic data was found; the page says why.\n'); return 1 }
  return 0
}

/** The figures as the JSON file holds them: a number, or { missing: <why> }. */
function summary(f) {
  const one = (x) => (x.ok ? x.n : { missing: x.why })
  return {
    tokens: one(f.tokens), runS: one(f.runs.run), waitedS: one(f.runs.wait), failures: one(f.failures), loops: one(f.loops),
    questions: one(f.questions),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code })
}
