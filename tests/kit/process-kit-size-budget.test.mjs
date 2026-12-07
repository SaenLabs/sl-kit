/**
 * process-kit-size-budget.test.mjs — story 101.10: a size budget for kit files.
 *
 * A kit script that grows without limit ends up excluded by an adopting repo's own file-size rule. This test reads
 * `kit/kit.json` (the files the kit ships) and `tests/fixtures/kit/size-budget.json` (the budget) and fails when:
 *   - a recorded file is more than the margin over its record (the record is the last item of the file's history), or
 *     more than the margin under it, so headroom never piles up;
 *   - a file with no record is over the budget for its type (`newFile`), or has a type with no budget;
 *   - the fixture itself is wrong: not strict JSON (a duplicate key counts), a history item without a one-line
 *     `reason`, a record with no last item, a `margin` or `newFile` entry without a `why`, or a recorded path that
 *     `kit/kit.json` no longer lists.
 * Lines are counted as `wc -l` counts them (the newline characters); bytes are the size on disk. The margin for a
 * record is the larger of `margin.percent` of the record (rounded down) and the minimum, for lines and for bytes.
 *
 * When this test fails on a real change, the message ends in the row to put in the fixture: a history item
 * `{ "lines": L, "bytes": B, "reason": "<one line>" }` appended to the file's list under `files`, or, for a file with
 * no row yet, a new key under `files` with that item as a one-item list. The other way out is to shorten the file.
 * The test only reads; nothing in the kit changes.
 *
 * `checkSizeBudget` is the one function behind the real check (DW-1) and the cases (DW-2 to DW-5); the cases build a
 * small kit folder and fixture in a temporary folder, or copy the real kit, and call it.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const REAL_KIT = join(REPO, 'kit')
const FIXTURE_REL = 'tests/fixtures/kit/size-budget.json'
const REAL_FIXTURE = join(REPO, FIXTURE_REL)

const q = (s) => JSON.stringify(s)
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isCount = (n) => Number.isInteger(n) && n >= 0
const isText = (s) => typeof s === 'string' && s.trim() !== ''

/**
 * Strict JSON: what JSON.parse accepts, and a repeated key in one object is an error naming the key and the object
 * (JSON.parse keeps the last one without a word). Objects are built without a prototype.
 */
function parseStrictJson(text) {
  let i = 0
  const fail = (message) => {
    throw new Error(`${message} (at offset ${i})`)
  }
  const space = () => {
    while (i < text.length && ' \t\n\r'.includes(text[i])) i++
  }
  const string = () => {
    const start = i
    i++
    while (i < text.length && text[i] !== '"') {
      if (text[i] === '\\') i++
      i++
    }
    if (i >= text.length) fail('unterminated string')
    i++
    try {
      return JSON.parse(text.slice(start, i))
    } catch {
      i = start
      return fail('invalid string')
    }
  }
  const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y
  const value = (where) => {
    space()
    const c = text[i]
    if (c === '{') {
      i++
      const object = Object.create(null)
      space()
      if (text[i] === '}') {
        i++
        return object
      }
      for (;;) {
        space()
        if (text[i] !== '"') fail('expected a key')
        const key = string()
        if (Object.hasOwn(object, key)) fail(`duplicate key ${q(key)} in ${where || 'the top level'}`)
        space()
        if (text[i] !== ':') fail('expected ":"')
        i++
        object[key] = value(where ? `${where}[${q(key)}]` : key)
        space()
        if (text[i] === ',') {
          i++
          continue
        }
        if (text[i] === '}') {
          i++
          return object
        }
        fail('expected "," or "}"')
      }
    }
    if (c === '[') {
      i++
      const list = []
      space()
      if (text[i] === ']') {
        i++
        return list
      }
      for (;;) {
        list.push(value(`${where}[${list.length}]`))
        space()
        if (text[i] === ',') {
          i++
          continue
        }
        if (text[i] === ']') {
          i++
          return list
        }
        fail('expected "," or "]"')
      }
    }
    if (c === '"') return string()
    for (const [word, v] of [['true', true], ['false', false], ['null', null]]) {
      if (text.startsWith(word, i)) {
        i += word.length
        return v
      }
    }
    NUMBER.lastIndex = i
    const m = NUMBER.exec(text)
    if (!m) fail('unexpected character')
    i += m[0].length
    return Number(m[0])
  }
  const result = value('')
  space()
  if (i < text.length) fail('unexpected text after the value')
  return result
}

/** Lines as `wc -l` counts them (newline characters) and bytes on disk. */
function measure(file) {
  const buf = readFileSync(file)
  let lines = 0
  for (const byte of buf) if (byte === 10) lines++
  return { lines, bytes: buf.length }
}

/** The files `kit/kit.json` lists, as `<layer>/<path>` (the form the fixture uses) with their place on disk. */
function listedFiles(kitRoot) {
  const kit = JSON.parse(readFileSync(join(kitRoot, 'kit.json'), 'utf8'))
  const out = []
  for (const [layer, def] of Object.entries(kit.layers)) {
    for (const file of def.files) out.push({ path: `${layer}/${file}`, abs: join(kitRoot, layer, file) })
  }
  return out
}

/** How far a size may move from its record: the larger of `percent` of the record (rounded down) and the minimum. */
const marginOf = (record, percent, minimum) => Math.max(Math.floor((record * percent) / 100), minimum)

/**
 * Reads the fixture and returns what it holds and what is wrong with it. `sizeOf(path)` gives the current size of a
 * file kit.json lists (or undefined), so a message about a record can carry the row that fixes it.
 */
function loadFixture(text, label, sizeOf) {
  const problems = []
  let doc
  try {
    doc = parseStrictJson(text)
  } catch (error) {
    return { problems: [`${label}: not strict JSON: ${error.message}`] }
  }
  if (!isObject(doc)) return { problems: [`${label}: the top level must be an object`] }
  if (doc.schemaVersion !== 1) problems.push(`${label}: schemaVersion must be 1, not ${q(doc.schemaVersion)}`)

  let margin = null
  if (!isObject(doc.margin)) {
    problems.push(`${label}: margin is missing; it needs percent, minLines, minBytes and why`)
  } else {
    const m = doc.margin
    const before = problems.length
    if (typeof m.percent !== 'number' || !(m.percent > 0 && m.percent < 100)) {
      problems.push(`${label}: margin.percent must be a number above 0 and below 100, not ${q(m.percent)}`)
    }
    for (const key of ['minLines', 'minBytes']) {
      if (!isCount(m[key])) problems.push(`${label}: margin.${key} must be a whole number of 0 or more, not ${q(m[key])}`)
    }
    if (!isText(m.why)) problems.push(`${label}: margin.why is missing or blank; say why the margin is what it is`)
    if (problems.length === before) margin = { percent: m.percent, minLines: m.minLines, minBytes: m.minBytes }
  }

  const budgets = new Map()
  if (!isObject(doc.newFile)) {
    problems.push(`${label}: newFile is missing; it holds the budget of a new file for each type`)
  } else {
    for (const [ext, b] of Object.entries(doc.newFile)) {
      const before = problems.length
      if (!/^\.[^./\\]+$/.test(ext)) problems.push(`${label}: newFile[${q(ext)}] is not a file type (it must look like ".mjs")`)
      else if (!isObject(b)) problems.push(`${label}: newFile[${q(ext)}] must be an object with lines, bytes and why`)
      else {
        for (const key of ['lines', 'bytes']) {
          if (!isCount(b[key]) || b[key] === 0) problems.push(`${label}: newFile[${q(ext)}].${key} must be a whole number above 0, not ${q(b[key])}`)
        }
        if (!isText(b.why)) problems.push(`${label}: newFile[${q(ext)}].why is missing or blank; say why the budget is what it is`)
      }
      if (problems.length === before) budgets.set(ext, { lines: b.lines, bytes: b.bytes })
    }
  }

  const records = new Map()
  const rows = []
  if (!isObject(doc.files)) {
    problems.push(`${label}: files is missing; it holds each recorded file's history`)
  } else {
    for (const [path, list] of Object.entries(doc.files)) {
      rows.push(path)
      const at = `${label}: files[${q(path)}]`
      if (!Array.isArray(list)) {
        problems.push(`${at} must be a list of history items; the last item is the record`)
        continue
      }
      if (list.length === 0) {
        const size = sizeOf(path)
        const add = size ? ` Add { "lines": ${size.lines}, "bytes": ${size.bytes}, "reason": "<one line>" }.` : ''
        problems.push(`${at} is an empty list, so ${path} has no record (the last item is the record).${add}`)
        continue
      }
      let sound = true
      list.forEach((item, n) => {
        const here = `${at}[${n}]`
        if (!isObject(item)) {
          problems.push(`${here} must be an object with lines, bytes and reason, not ${q(item)}`)
          sound = false
          return
        }
        for (const key of ['lines', 'bytes']) {
          if (!isCount(item[key])) {
            problems.push(`${here}.${key} must be a whole number of 0 or more, not ${q(item[key])}`)
            sound = false
          }
        }
        if (!isText(item.reason) || /[\r\n]/.test(item.reason)) {
          problems.push(`${here}.reason is missing, blank or not one line; every history item says in one line why the size is what it is`)
          sound = false
        }
      })
      if (sound) records.set(path, list[list.length - 1])
    }
  }
  return { problems, margin, budgets, records, rows }
}

/**
 * The check. Returns the findings (an empty list when every file passes), each naming the file or the fixture entry
 * and what to put in the fixture. `kitRoot` is a folder laid out like `kit/`; `fixtureText` is the fixture's text.
 */
function checkSizeBudget(kitRoot, fixtureText, label = FIXTURE_REL) {
  const listed = listedFiles(kitRoot)
  const present = new Map()
  for (const { path, abs } of listed) if (existsSync(abs)) present.set(path, measure(abs))
  const fixture = loadFixture(fixtureText, label, (path) => present.get(path))
  const findings = [...fixture.problems]
  if (!fixture.records) return findings

  const listedPaths = new Set(listed.map((f) => f.path))
  for (const path of fixture.rows) {
    if (!listedPaths.has(path)) {
      findings.push(`${label}: files[${q(path)}] is recorded, but kit/kit.json does not list ${path}; delete that row (or list the file in kit/kit.json)`)
    }
  }

  const row = (path, size, why) =>
    `in ${label}, ${fixture.records.has(path) ? `append this item to the list for files[${q(path)}]` : `add this under "files"`}: ${
      fixture.records.has(path) ? '' : `${q(path)}: [ `
    }{ "lines": ${size.lines}, "bytes": ${size.bytes}, "reason": "<${why}, one line>" }${fixture.records.has(path) ? '' : ' ]'}`

  for (const { path } of listed) {
    const size = present.get(path)
    if (!size) {
      findings.push(`kit/kit.json lists ${path}, but kit/${path} does not exist`)
      continue
    }
    const record = fixture.records.get(path)
    if (record) {
      if (!fixture.margin) continue
      const { percent, minLines, minBytes } = fixture.margin
      const room = { lines: marginOf(record.lines, percent, minLines), bytes: marginOf(record.bytes, percent, minBytes) }
      const top = { lines: record.lines + room.lines, bytes: record.bytes + room.bytes }
      const bottom = { lines: Math.max(0, record.lines - room.lines), bytes: Math.max(0, record.bytes - room.bytes) }
      const what = `${path} has ${size.lines} lines, ${size.bytes} bytes; its record is ${record.lines} lines, ${record.bytes} bytes`
      const over = []
      if (size.lines > top.lines) over.push(`${size.lines - top.lines} lines over`)
      if (size.bytes > top.bytes) over.push(`${size.bytes - top.bytes} bytes over`)
      const under = []
      if (size.lines < bottom.lines) under.push(`${bottom.lines - size.lines} lines under`)
      if (size.bytes < bottom.bytes) under.push(`${bottom.bytes - size.bytes} bytes under`)
      if (over.length) {
        findings.push(
          `${what}, and the limit (record plus margin) is ${top.lines} lines, ${top.bytes} bytes (${over.join(', ')}). ` +
            `Shorten the file, or ${row(path, size, 'why it grew')}`,
        )
      } else if (under.length) {
        findings.push(
          `${what}, and the lowest size without a new record (record minus margin) is ${bottom.lines} lines, ${bottom.bytes} bytes (${under.join(', ')}). ` +
            `Lower the record so headroom does not pile up: ${row(path, size, 'why it shrank')}`,
        )
      }
      continue
    }
    if (fixture.rows.includes(path)) continue // a row that is malformed is already reported
    const ext = extname(path)
    const budget = fixture.budgets.get(ext)
    const what = `${path} is a new file (it has no row under "files") with ${size.lines} lines, ${size.bytes} bytes`
    if (!budget) {
      findings.push(
        `${what}, and files of ${ext ? `type ${ext}` : 'no file type'} have no budget. Give the type a budget under "newFile" in ${label} ` +
          `(${q(ext)}: { "lines": N, "bytes": N, "why": "<one line>" }), or ${row(path, size, "the owner's reason")}`,
      )
    } else if (size.lines > budget.lines || size.bytes > budget.bytes) {
      const over = []
      if (size.lines > budget.lines) over.push(`${size.lines - budget.lines} lines over`)
      if (size.bytes > budget.bytes) over.push(`${size.bytes - budget.bytes} bytes over`)
      findings.push(
        `${what}; a new ${ext} file may have ${budget.lines} lines and ${budget.bytes} bytes at most (${over.join(', ')}). ` +
          `Shorten it, or ${row(path, size, "the owner's reason the file must be this large")}`,
      )
    }
  }
  return findings
}

// ---------------------------------------------------------------------------------------------------------------
// Cases

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const temp = (prefix = 'kit-size-') => {
  const d = mkdtempSync(join(tmpdir(), prefix))
  scratch.push(d)
  return d
}

/** Text with exactly `lines` newline characters and `bytes` bytes. */
function blob(lines, bytes) {
  if (lines === 0) return 'x'.repeat(bytes)
  const spare = bytes - lines
  if (spare < 0) throw new Error(`${bytes} bytes cannot hold ${lines} lines`)
  const each = Math.floor(spare / lines)
  const first = each + (spare - each * lines)
  return `${'x'.repeat(first)}\n${`${'x'.repeat(each)}\n`.repeat(lines - 1)}`
}

/** A small kit folder: a `kit.json` listing each path (`<layer>/<rest>`) and each file at the size given. */
function smallKit(sizes) {
  const root = temp()
  const layers = {}
  for (const [path, size] of Object.entries(sizes)) {
    const [layer, ...rest] = path.split('/')
    ;(layers[layer] ??= { files: [] }).files.push(rest.join('/'))
    if (size === null) continue // listed, but not on disk
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), blob(size.lines, size.bytes))
  }
  writeFileSync(join(root, 'kit.json'), JSON.stringify({ schemaVersion: 1, kitVersion: '0.0.0', layers, retired: [] }))
  return root
}

const WHY = 'a reason'
const MARGIN = { percent: 5, minLines: 20, minBytes: 1024, why: WHY }
const NEW_FILE = { '.mjs': { lines: 500, bytes: 40960, why: WHY }, '.md': { lines: 350, bytes: 30720, why: WHY } }
const item = (lines, bytes, reason = 'the size when recorded') => ({ lines, bytes, reason })
/** A fixture's text; `files` maps a path to its history list. */
const fixtureText = (files, parts = {}) => JSON.stringify({ schemaVersion: 1, margin: MARGIN, newFile: NEW_FILE, files, ...parts })

/** One recorded file `core/a.mjs`, recorded at 1000 lines and 50000 bytes, now at the given size. */
function recordedCase(lines, bytes, record = item(1000, 50000)) {
  const kit = smallKit({ 'core/a.mjs': { lines, bytes } })
  return checkSizeBudget(kit, fixtureText({ 'core/a.mjs': [record] }))
}

/** One new file (no row) at the given size. */
function newFileCase(name, lines, bytes) {
  const kit = smallKit({ [`core/${name}`]: { lines, bytes } })
  return checkSizeBudget(kit, fixtureText({}))
}

describe('the real kit (DW-1)', () => {
  it('every file kit/kit.json lists is within its record and margin, or within the new-file budget', () => {
    const findings = checkSizeBudget(REAL_KIT, readFileSync(REAL_FIXTURE, 'utf8'))
    expect(findings, findings.map((f) => `\n  - ${f}`).join('')).toEqual([])
  })

  it('the helpers measure as wc -l does: newline characters and bytes on disk', () => {
    const dir = temp()
    const file = join(dir, 'f.txt')
    writeFileSync(file, 'a\nb\nc') // two newlines, the last line unterminated
    expect(measure(file)).toEqual({ lines: 2, bytes: 5 })
    writeFileSync(file, blob(7, 100))
    expect(measure(file)).toEqual({ lines: 7, bytes: 100 })
    writeFileSync(file, '')
    expect(measure(file)).toEqual({ lines: 0, bytes: 0 })
  })
})

describe('a recorded file, on a temporary copy of the real kit (DW-2)', () => {
  const fixture = readFileSync(REAL_FIXTURE, 'utf8')
  const record = JSON.parse(fixture).files['core/.saen/turn.mjs'].at(-1)
  const limitLines = record.lines + Math.max(Math.floor(record.lines * 0.05), 20)
  const limitBytes = record.bytes + Math.max(Math.floor(record.bytes * 0.05), 1024)

  function copyWith(change) {
    const root = temp()
    cpSync(REAL_KIT, root, { recursive: true })
    const file = join(root, 'core', '.saen', 'turn.mjs')
    writeFileSync(file, change(readFileSync(file, 'utf8')))
    return checkSizeBudget(root, fixture)
  }
  const grow = (text, lines) => `${text}${'\n'.repeat(lines - (text.split('\n').length - 1))}`

  it('the unchanged copy passes', () => {
    expect(copyWith((t) => t)).toEqual([])
  })

  it('a copy grown to exactly the line limit passes; one more line fails, naming the file, its size, the record and the limit', () => {
    expect(copyWith((t) => grow(t, limitLines))).toEqual([])
    const findings = copyWith((t) => grow(t, limitLines + 1))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toContain('core/.saen/turn.mjs')
    expect(findings[0]).toContain(`${limitLines + 1} lines`)
    expect(findings[0]).toContain(`record is ${record.lines} lines, ${record.bytes} bytes`)
    expect(findings[0]).toContain(`limit (record plus margin) is ${limitLines} lines, ${limitBytes} bytes`)
  })

  it('a copy grown to exactly the byte limit passes; one more byte fails', () => {
    // Padding without newlines keeps the line count where it is.
    const pad = (text, bytes) => `${text}${'x'.repeat(bytes - Buffer.byteLength(text))}`
    expect(copyWith((t) => pad(t, limitBytes))).toEqual([])
    const findings = copyWith((t) => pad(t, limitBytes + 1))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toContain('core/.saen/turn.mjs')
    expect(findings[0]).toContain(`${limitBytes + 1} bytes`)
    expect(findings[0]).toContain('1 bytes over')
  })
})

describe('a recorded file, on a small kit (DW-2)', () => {
  // Record 1000 lines and 50000 bytes: the margin is 5 %, so 50 lines and 2500 bytes; the limit is 1050 and 52500.
  it.each([
    [1050, 50000, true],
    [1000, 52500, true],
    [1050, 52500, true],
    [1051, 50000, false],
    [1000, 52501, false],
    [1051, 52501, false],
  ])('at %i lines and %i bytes (record 1000 and 50000): passes is %s', (lines, bytes, passes) => {
    const findings = recordedCase(lines, bytes)
    if (passes) expect(findings).toEqual([])
    else {
      expect(findings).toHaveLength(1)
      expect(findings[0]).toContain('core/a.mjs')
      expect(findings[0]).toContain(`${lines} lines, ${bytes} bytes`)
      expect(findings[0]).toContain('record is 1000 lines, 50000 bytes')
      expect(findings[0]).toContain('limit (record plus margin) is 1050 lines, 52500 bytes')
    }
  })

  it('the failure names the row to add: a history item with the file’s size and a reason to fill in', () => {
    const [finding] = recordedCase(1051, 50000)
    expect(finding).toContain('tests/fixtures/kit/size-budget.json')
    expect(finding).toContain('append this item to the list for files["core/a.mjs"]')
    expect(finding).toContain('{ "lines": 1051, "bytes": 50000, "reason": "<why it grew, one line>" }')
  })

  // Record 33 lines and 1000 bytes (the retro template): 5 % is 1 line and 50 bytes, so the minimums, 20 and 1024, apply.
  it.each([
    [53, 1000, true],
    [54, 1000, false],
    [33, 2024, true],
    [33, 2025, false],
  ])('the minimum margin: %i lines and %i bytes (record 33 and 1000): passes is %s', (lines, bytes, passes) => {
    const findings = recordedCase(lines, bytes, item(33, 1000))
    if (passes) expect(findings).toEqual([])
    else {
      expect(findings).toHaveLength(1)
      expect(findings[0]).toContain('limit (record plus margin) is 53 lines, 2024 bytes')
    }
  })

  it('the percentage rounds down: 5 % of 1391 lines is 69, so the limit is 1460', () => {
    const record = item(1391, 70474)
    expect(recordedCase(1460, 70474, record)).toEqual([])
    expect(recordedCase(1461, 70474, record)).toHaveLength(1)
    // 5 % of 70474 bytes is 3523, so the byte limit is 73997.
    expect(recordedCase(1391, 73997, record)).toEqual([])
    expect(recordedCase(1391, 73998, record)).toHaveLength(1)
  })

  it('the record is the last history item, not an earlier one', () => {
    const kit = smallKit({ 'core/a.mjs': { lines: 1400, bytes: 70000 } })
    const text = fixtureText({ 'core/a.mjs': [item(1000, 50000), item(1391, 70474)] })
    expect(checkSizeBudget(kit, text)).toEqual([])
    const old = fixtureText({ 'core/a.mjs': [item(1391, 70474), item(1000, 50000)] })
    expect(checkSizeBudget(kit, old)).toHaveLength(1)
  })

  it('a recorded file over the new-file budget passes while it stays within its record', () => {
    const kit = smallKit({ 'core/big.mjs': { lines: 1391, bytes: 70474 } })
    expect(checkSizeBudget(kit, fixtureText({ 'core/big.mjs': [item(1391, 70474)] }))).toEqual([])
  })
})

describe('a new file, with no row (DW-3)', () => {
  it.each([
    ['a.mjs', 500, 40960, true],
    ['a.mjs', 10, 200, true],
    ['a.mjs', 501, 40960, false],
    ['a.mjs', 500, 40961, false],
    ['a.mjs', 501, 40961, false],
    ['a.md', 350, 30720, true],
    ['a.md', 351, 30720, false],
    ['a.md', 350, 30721, false],
    ['a.md', 351, 30721, false],
  ])('%s at %i lines and %i bytes: passes is %s', (name, lines, bytes, passes) => {
    const findings = newFileCase(name, lines, bytes)
    if (passes) expect(findings).toEqual([])
    else {
      expect(findings).toHaveLength(1)
      expect(findings[0]).toContain(`core/${name} is a new file`)
      expect(findings[0]).toContain(`${lines} lines, ${bytes} bytes`)
      const ext = extname(name)
      expect(findings[0]).toContain(`a new ${ext} file may have ${NEW_FILE[ext].lines} lines and ${NEW_FILE[ext].bytes} bytes at most`)
    }
  })

  it('an over-budget new file is told the row to add, with a reason for the owner to give', () => {
    const [finding] = newFileCase('big.mjs', 501, 41000)
    expect(finding).toContain('tests/fixtures/kit/size-budget.json')
    expect(finding).toContain('add this under "files": "core/big.mjs": [ { "lines": 501, "bytes": 41000, "reason": "<the owner\'s reason the file must be this large, one line>" } ]')
    expect(finding).toContain('1 lines over, 40 bytes over')
  })

  it.each(['a.json', 'a.sh', 'a.mjs.bak', 'LICENSE'])('a new file of another type, %s, fails even when tiny', (name) => {
    const findings = newFileCase(name, 3, 30)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toContain(`core/${name} is a new file`)
    expect(findings[0]).toContain('have no budget')
    expect(findings[0]).toContain('under "newFile"')
  })

  it('a new file of another type passes once the fixture gives its type a budget, or the file a row', () => {
    const kit = smallKit({ 'core/a.json': { lines: 3, bytes: 30 } })
    const withBudget = fixtureText({}, { newFile: { ...NEW_FILE, '.json': { lines: 10, bytes: 100, why: WHY } } })
    expect(checkSizeBudget(kit, withBudget)).toEqual([])
    const tooBig = fixtureText({}, { newFile: { ...NEW_FILE, '.json': { lines: 2, bytes: 100, why: WHY } } })
    expect(checkSizeBudget(kit, tooBig)).toHaveLength(1)
    expect(checkSizeBudget(kit, fixtureText({ 'core/a.json': [item(3, 30)] }))).toEqual([])
  })

  it('an over-budget new file passes once it has a row (the owner’s reason), and is then held to that record', () => {
    const kit = smallKit({ 'core/big.mjs': { lines: 600, bytes: 45000 } })
    expect(checkSizeBudget(kit, fixtureText({ 'core/big.mjs': [item(600, 45000, 'the owner’s reason')] }))).toEqual([])
    expect(checkSizeBudget(kit, fixtureText({ 'core/big.mjs': [item(500, 40000)] }))).toHaveLength(1)
  })
})

describe('a file more than the margin under its record (DW-4)', () => {
  // Record 1000 lines and 50000 bytes: the lowest size without a new record is 950 lines and 47500 bytes.
  it.each([
    [950, 50000, true],
    [1000, 47500, true],
    [950, 47500, true],
    [949, 50000, false],
    [1000, 47499, false],
    [900, 40000, false],
  ])('at %i lines and %i bytes (record 1000 and 50000): passes is %s', (lines, bytes, passes) => {
    const findings = recordedCase(lines, bytes)
    if (passes) expect(findings).toEqual([])
    else {
      expect(findings).toHaveLength(1)
      expect(findings[0]).toContain('core/a.mjs')
      expect(findings[0]).toContain('lowest size without a new record (record minus margin) is 950 lines, 47500 bytes')
    }
  })

  it('the failure asks for the lower record and gives the row', () => {
    const [finding] = recordedCase(949, 49000)
    expect(finding).toContain('Lower the record')
    expect(finding).toContain('1 lines under')
    expect(finding).toContain('append this item to the list for files["core/a.mjs"]')
    expect(finding).toContain('{ "lines": 949, "bytes": 49000, "reason": "<why it shrank, one line>" }')
  })

  it('the minimum margin holds below the record too: a 33-line record may fall to 13 lines', () => {
    expect(recordedCase(13, 1000, item(33, 1000))).toEqual([])
    const findings = recordedCase(12, 1000, item(33, 1000))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toContain('is 13 lines')
  })

  it('a file back at its lowered record passes', () => {
    expect(recordedCase(949, 49000, item(949, 49000))).toEqual([])
  })
})

describe('a fixture that is wrong (DW-5)', () => {
  const ok = { lines: 10, bytes: 100 }
  const kit = () => smallKit({ 'core/a.mjs': ok })
  const fixtureWith = (files, parts) => fixtureText(files, parts)

  it('the control fixture passes, so each case below fails for its own reason', () => {
    expect(checkSizeBudget(kit(), fixtureWith({ 'core/a.mjs': [item(10, 100)] }))).toEqual([])
  })

  it.each([
    ['a history item with no reason', [{ lines: 10, bytes: 100 }], 'files["core/a.mjs"][0].reason is missing'],
    ['a history item with a blank reason', [{ lines: 10, bytes: 100, reason: '   ' }], 'files["core/a.mjs"][0].reason is missing, blank'],
    ['a history item with an empty reason', [{ lines: 10, bytes: 100, reason: '' }], 'files["core/a.mjs"][0].reason'],
    ['a history item whose reason is not text', [{ lines: 10, bytes: 100, reason: 42 }], 'files["core/a.mjs"][0].reason'],
    ['a history item whose reason is two lines', [{ lines: 10, bytes: 100, reason: 'one\ntwo' }], 'files["core/a.mjs"][0].reason'],
    ['an earlier item with no reason, the last one fine', [{ lines: 5, bytes: 50 }, item(10, 100)], 'files["core/a.mjs"][0].reason'],
    ['the last item with no reason, an earlier one fine', [item(5, 50), { lines: 10, bytes: 100 }], 'files["core/a.mjs"][1].reason'],
    ['a history item without lines', [{ bytes: 100, reason: WHY }], 'files["core/a.mjs"][0].lines'],
    ['a history item with fractional bytes', [{ lines: 10, bytes: 99.5, reason: WHY }], 'files["core/a.mjs"][0].bytes'],
    ['a history item that is null (the last item missing)', [item(5, 50), null], 'files["core/a.mjs"][1] must be an object'],
    ['a record that is not a list', { lines: 10, bytes: 100, reason: WHY }, 'files["core/a.mjs"] must be a list'],
  ])('%s fails, naming the entry', (_name, list, expected) => {
    const findings = checkSizeBudget(kit(), fixtureWith({ 'core/a.mjs': list }))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toContain(expected)
    expect(findings[0]).toContain('size-budget.json')
  })

  it('an empty list (a record whose last item is missing) fails, naming the file and giving the row for its size', () => {
    const findings = checkSizeBudget(kit(), fixtureWith({ 'core/a.mjs': [] }))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toContain('files["core/a.mjs"] is an empty list')
    expect(findings[0]).toContain('{ "lines": 10, "bytes": 100, "reason": "<one line>" }')
  })

  it('a recorded path that kit/kit.json no longer lists fails, naming the path', () => {
    const findings = checkSizeBudget(kit(), fixtureWith({ 'core/a.mjs': [item(10, 100)], 'core/gone.mjs': [item(1, 10)] }))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toContain('files["core/gone.mjs"] is recorded, but kit/kit.json does not list core/gone.mjs')
    expect(findings[0]).toContain('delete that row')
  })

  it('a recorded path whose layer differs from the listed one is not listed either', () => {
    const findings = checkSizeBudget(kit(), fixtureWith({ 'guard/a.mjs': [item(10, 100)] }))
    expect(findings.some((f) => f.includes('files["guard/a.mjs"] is recorded, but kit/kit.json does not list'))).toBe(true)
  })

  const base = `"margin": ${JSON.stringify(MARGIN)}, "newFile": ${JSON.stringify(NEW_FILE)}`
  it.each([
    [
      'in files',
      `{ "schemaVersion": 1, ${base}, "files": { "core/a.mjs": [ ${JSON.stringify(item(10, 100))} ], "core/a.mjs": [ ${JSON.stringify(item(99, 99))} ] } }`,
      'duplicate key "core/a.mjs" in files',
    ],
    [
      'in margin',
      `{ "schemaVersion": 1, "margin": { "percent": 5, "percent": 50, "minLines": 20, "minBytes": 1024, "why": "w" }, "newFile": ${JSON.stringify(NEW_FILE)}, "files": {} }`,
      'duplicate key "percent" in margin',
    ],
    [
      'in a newFile entry',
      `{ "schemaVersion": 1, "margin": ${JSON.stringify(MARGIN)}, "newFile": { ".mjs": { "lines": 500, "bytes": 40960, "why": "w", "lines": 9999 } }, "files": {} }`,
      'duplicate key "lines" in newFile[".mjs"]',
    ],
    [
      'in a history item',
      `{ "schemaVersion": 1, ${base}, "files": { "core/a.mjs": [ { "lines": 10, "bytes": 100, "reason": "r", "bytes": 5000 } ] } }`,
      'duplicate key "bytes" in files["core/a.mjs"][0]',
    ],
    ['at the top level', `{ "schemaVersion": 1, ${base}, "files": {}, "files": {} }`, 'duplicate key "files" in the top level'],
  ])('a duplicate JSON key %s fails, naming the key and where it is', (_name, text, expected) => {
    const findings = checkSizeBudget(kit(), text)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toContain(expected)
    expect(findings[0]).toContain('not strict JSON')
  })

  it.each([
    ['a margin without why', { margin: { percent: 5, minLines: 20, minBytes: 1024 } }, 'margin.why is missing or blank'],
    ['a margin with a blank why', { margin: { ...MARGIN, why: ' ' } }, 'margin.why is missing or blank'],
    ['a margin with no entry at all', { margin: undefined }, 'margin is missing'],
    ['a margin percent of 0', { margin: { ...MARGIN, percent: 0 } }, 'margin.percent'],
    ['a margin percent that is text', { margin: { ...MARGIN, percent: '5' } }, 'margin.percent'],
    ['a margin without minLines', { margin: { percent: 5, minBytes: 1024, why: WHY } }, 'margin.minLines'],
    ['a margin without minBytes', { margin: { percent: 5, minLines: 20, why: WHY } }, 'margin.minBytes'],
    ['a newFile entry without why', { newFile: { ...NEW_FILE, '.mjs': { lines: 500, bytes: 40960 } } }, 'newFile[".mjs"].why is missing or blank'],
    ['a newFile entry with a blank why', { newFile: { ...NEW_FILE, '.md': { lines: 350, bytes: 30720, why: '' } } }, 'newFile[".md"].why is missing or blank'],
    ['a newFile entry without lines', { newFile: { ...NEW_FILE, '.md': { bytes: 30720, why: WHY } } }, 'newFile[".md"].lines'],
    ['a newFile entry that is not a file type', { newFile: { ...NEW_FILE, mjs: { lines: 1, bytes: 1, why: WHY } } }, 'newFile["mjs"] is not a file type'],
    ['no newFile entry at all', { newFile: undefined }, 'newFile is missing'],
    ['a schemaVersion of 2', { schemaVersion: 2 }, 'schemaVersion must be 1'],
  ])('%s fails, naming the entry', (_name, parts, expected) => {
    const findings = checkSizeBudget(kit(), fixtureWith({ 'core/a.mjs': [item(10, 100)] }, parts))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toContain(expected)
  })

  it('text that is not strict JSON fails: a trailing comma, a comment, and text after the value', () => {
    for (const text of [`{ "schemaVersion": 1, }`, `{ "schemaVersion": 1 } // note`, `{ "schemaVersion": 1 } {}`, '', '[]']) {
      const findings = checkSizeBudget(kit(), text)
      expect(findings).toHaveLength(1)
      expect(findings[0]).toContain('size-budget.json')
    }
  })

  it('a kit.json that lists a file that is not on disk fails, naming it', () => {
    const missing = smallKit({ 'core/a.mjs': ok, 'core/missing.mjs': null })
    const findings = checkSizeBudget(missing, fixtureWith({ 'core/a.mjs': [item(10, 100)] }))
    expect(findings).toEqual(['kit/kit.json lists core/missing.mjs, but kit/core/missing.mjs does not exist'])
  })

  it('every problem is reported, not only the first', () => {
    const findings = checkSizeBudget(
      kit(),
      fixtureWith({ 'core/a.mjs': [{ lines: 10, bytes: 100 }], 'core/gone.mjs': [item(1, 10)] }, { margin: { ...MARGIN, why: '' } }),
    )
    expect(findings).toHaveLength(3)
  })

  it('a key named __proto__ is an ordinary key and does not change how the fixture is read', () => {
    const text = `{ "schemaVersion": 1, ${base}, "files": { "__proto__": [ ${JSON.stringify(item(1, 1))} ] } }`
    const findings = checkSizeBudget(kit(), text)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toContain('files["__proto__"] is recorded, but kit/kit.json does not list')
  })
})

describe('the fixture’s own numbers (DW-6)', () => {
  const fixture = parseStrictJson(readFileSync(REAL_FIXTURE, 'utf8'))

  it('is strict JSON and carries the margin and the new-file budgets with a why each', () => {
    expect(fixture.schemaVersion).toBe(1)
    expect(fixture.margin).toMatchObject({ percent: 5, minLines: 20, minBytes: 1024 })
    expect(fixture.newFile['.mjs']).toMatchObject({ lines: 500, bytes: 40960 })
    expect(fixture.newFile['.md']).toMatchObject({ lines: 350, bytes: 30720 })
    for (const entry of [fixture.margin, fixture.newFile['.mjs'], fixture.newFile['.md']]) expect(isText(entry.why)).toBe(true)
  })

  it('records only paths kit/kit.json lists, each with at least one item', () => {
    const listed = new Set(listedFiles(REAL_KIT).map((f) => f.path))
    for (const [path, list] of Object.entries(fixture.files)) {
      expect(listed.has(path), `${path} is not listed in kit/kit.json`).toBe(true)
      expect(list.length).toBeGreaterThan(0)
    }
  })
})
