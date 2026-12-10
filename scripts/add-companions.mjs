#!/usr/bin/env node
// add-companions.mjs: writes the two companion files of new and changed kit files, once, at a batch merge.
//
//   node scripts/add-companions.mjs --base <ref> --reason <text> [--check]
//
// A story that adds a file under kit/<layer>/ would append it to kit/kit.json, and a story that changes a kit file
// would append a size row to tests/fixtures/kit/size-budget.json; every batch merge then conflicts in those two
// files. Stories leave both alone; the merger runs this once on the merged tip and commits its output.
//
// It reads `git diff --name-status <ref>...HEAD` and then:
//   kit.json   appends each file added under kit/<layer>/ (a layer kit.json names) that the layer's list does not
//              hold, in path order, to the end of that layer's list. A file under an unknown layer folder, or one
//              kit.json retires, is not added and is said so. A removed file is reported, never removed from the list.
//   size rows  for each changed file the lists hold, with the size test's rules (tests/kit/process-kit-size-budget.
//              test.mjs): the latest record of the file with the margin, or the newFile budget of its type when it has
//              no record. A file that would fail gets one record { lines, bytes, reason } appended to its list (a new
//              list for a file with none, which needs a type with no budget). A NEW file over its budget gets no row:
//              it is said so and the exit code is 1, because the answer is to split it. The file is still listed.
// Sizes are those of the files on disk, counted as the size test counts them (newline bytes, bytes).
//
// --check writes nothing and exits 1 when a file would change. Exit codes: 0 nothing (more) to do; 1 a file changed
// or would change under --check, or a problem the script cannot fix (a new file over its budget, a file it cannot
// read); 2 bad arguments (the usage line is printed). Run twice in a row, the second run changes nothing.
// <text> is 1 to 120 printable characters, not blank, on one line. Git runs from an argument list, with no shell.
//
// Importing this file runs nothing. It exports main and SYSTEM, for its tests; a test passes its own system to main.
// Plain Node built-ins only.
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const NAME = 'add-companions';
const KIT_JSON = 'kit/kit.json';
const FIXTURE = 'tests/fixtures/kit/size-budget.json';
export const USAGE = 'usage: node scripts/add-companions.mjs --base <ref> --reason <text> [--check]';

/** Everything this script asks of the system. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  /** Runs git with an argument list and no shell: { status, stdout, stderr }. */
  git: (args, cwd) => {
    const env = { ...process.env };
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[name];
    const ran = spawnSync('git', args, { cwd, env, encoding: 'utf8', shell: false, maxBuffer: 64 * 1024 * 1024 });
    return { status: ran.status, stdout: ran.stdout ?? '', stderr: ran.stderr || (ran.error ? ran.error.message : '') };
  },
  /** The bytes of a file, or null when it does not exist. */
  read: (file) => {
    try {
      return readFileSync(file);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  },
  write: (file, text) => writeFileSync(file, text),
});

class Stop extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}
const stop = (message, code) => {
  throw new Stop(message, code);
};
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isCount = (n) => Number.isInteger(n) && n >= 0;

// ── arguments ────────────────────────────────────────────────────────────────

/** Each option once; a value is the next argument and does not start with --. */
export function parseArgs(args) {
  const found = { check: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--check' || arg === '--base' || arg === '--reason') {
      const key = arg.slice(2);
      if (key in found && (key !== 'check' || found.check)) stop(`${arg} is given twice`, 2);
      if (key === 'check') {
        found.check = true;
        continue;
      }
      const value = args[++i];
      if (value === undefined || value.startsWith('--')) stop(`${arg} needs a value`, 2);
      found[key] = value;
    } else {
      stop(`unknown argument ${JSON.stringify(arg)}`, 2);
    }
  }
  if (found.base === undefined) stop('--base <ref> is required', 2);
  if (found.base.startsWith('-')) stop('--base must be a commit, not an option', 2);
  if (found.reason === undefined) stop('--reason <text> is required', 2);
  const length = [...found.reason].length;
  if (length < 1 || length > 120 || found.reason.trim() === '' || /[\p{C}\p{Zl}\p{Zp}]/u.test(found.reason)) {
    stop('--reason must be 1 to 120 printable characters on one line', 2);
  }
  return found;
}

// ── git ──────────────────────────────────────────────────────────────────────

/** `git diff --name-status` lines as { kind: 'A' | 'M' | 'D' | 'T', path }; a rename is a removal and an addition. */
export function parseNameStatus(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const [status, first, second] = line.split('\t');
    if (!status || first === undefined) continue;
    const kind = status[0];
    if ((kind === 'R' || kind === 'C') && second !== undefined) {
      if (kind === 'R') out.push({ kind: 'D', path: first });
      out.push({ kind: 'A', path: second });
    } else {
      out.push({ kind, path: first });
    }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// ── kit.json ─────────────────────────────────────────────────────────────────

function readJson(system, root, file, what) {
  const bytes = system.read(join(root, file));
  if (bytes === null) stop(`${file} not found; run this at the root of the repo`);
  try {
    return { text: bytes.toString('utf8'), doc: JSON.parse(bytes.toString('utf8')) };
  } catch (error) {
    return stop(`${file} is not valid JSON (${what}): ${error.message}`);
  }
}

/** Splits kit/<layer>/<rest>. Returns null for a path outside kit/ or kit/kit.json itself. */
function kitPath(path) {
  if (!path.startsWith('kit/') || path === KIT_JSON) return null;
  const m = /^kit\/([^/]+)\/(.+)$/.exec(path);
  return m ? { layer: m[1], rel: m[2] } : { layer: null, rel: path.slice(4) };
}

/**
 * Appends the added files to the layers' lists (in memory) and says what it did and did not do. Returns the changed
 * files the lists hold (for the size rows) and whether kit.json changed.
 */
function planKit(kit, entries, say) {
  const layers = kit.layers;
  if (!isObject(layers) || !Object.values(layers).every((l) => isObject(l) && Array.isArray(l.files))) {
    stop(`${KIT_JSON}: layers must be an object whose layers each have a files list`);
  }
  const retired = new Set(Array.isArray(kit.retired) ? kit.retired : []);
  const changed = [];
  let edited = false;
  for (const { kind, path } of entries) {
    if (path.startsWith('"kit/')) {
      say(`${path}: not handled (git quotes this file name; use plain letters, digits and . _ - in kit file names)`);
      continue;
    }
    const at = kitPath(path);
    if (!at) continue;
    const known = at.layer !== null && Object.hasOwn(layers, at.layer);
    const listed = known && layers[at.layer].files.includes(at.rel);
    if (kind === 'D') {
      if (listed) say(`${path}: removed, but ${KIT_JSON} still lists it (not removed from the list)`);
      continue;
    }
    if (kind === 'A' && !listed) {
      const why = at.layer === null ? 'not inside a layer folder' : !known ? `unknown layer ${at.layer}` : retired.has(at.rel) ? 'retired' : '';
      if (why) {
        say(`${path}: not added (${why})`);
        continue;
      }
      layers[at.layer].files.push(at.rel);
      edited = true;
      say(`kit.json: ${at.layer}: ${at.rel}`);
    }
    if (known && layers[at.layer].files.includes(at.rel)) changed.push({ ...at, path, isNew: kind === 'A', key: `${at.layer}/${at.rel}` });
  }
  return { changed, edited };
}

// ── the size budget ──────────────────────────────────────────────────────────

function checkBudget(doc) {
  const { margin, newFile, files } = isObject(doc) ? doc : {};
  const sound =
    isObject(margin) && margin.percent > 0 && margin.percent < 100 && isCount(margin.minLines) && isCount(margin.minBytes) &&
    isObject(newFile) && Object.values(newFile).every((b) => isObject(b) && isCount(b.lines) && isCount(b.bytes)) &&
    isObject(files);
  if (!sound) stop(`${FIXTURE} must have margin (percent, minLines, minBytes), newFile and files, as the size test reads them`);
}

/** The size test's room around a record: the larger of the percent (rounded down) and the minimum. */
const room = (record, percent, minimum) => Math.max(Math.floor((record * percent) / 100), minimum);

/** Lines (newline bytes) and bytes of a file's content. */
function measure(bytes) {
  let lines = 0;
  for (const byte of bytes) if (byte === 10) lines++;
  return { lines, bytes: bytes.length };
}

/** What the size test would say about one file, from the budget: 'row' (needs a record), 'split' (too large) or null. */
function judge(budget, file, size) {
  const list = budget.files[file.key];
  if (list !== undefined) {
    const record = Array.isArray(list) ? list.at(-1) : undefined;
    if (!isObject(record) || !isCount(record.lines) || !isCount(record.bytes)) stop(`${FIXTURE}: files[${JSON.stringify(file.key)}] has no usable record (its last item); fix it by hand`);
    const { percent, minLines, minBytes } = budget.margin;
    const l = room(record.lines, percent, minLines);
    const b = room(record.bytes, percent, minBytes);
    const outside = (value, base, margin) => value > base + margin || value < Math.max(0, base - margin);
    return outside(size.lines, record.lines, l) || outside(size.bytes, record.bytes, b) ? 'row' : null;
  }
  const limit = budget.newFile[extname(file.rel)];
  if (!limit) return 'row';
  if (size.lines <= limit.lines && size.bytes <= limit.bytes) return null;
  return file.isNew ? 'split' : 'row';
}

/**
 * Inserts one record into the fixture's text, laid out as the fixture is: one item per line, one object per line,
 * nested by 2 spaces. The caller checks the result by parsing it. Returns the new text.
 */
export function insertRow(text, key, row) {
  const lines = text.split('\n');
  const item = `{ "lines": ${row.lines}, "bytes": ${row.bytes}, "reason": ${JSON.stringify(row.reason)} }`;
  const indentOf = (line) => line.slice(0, line.length - line.trimStart().length);
  const lineOf = (prefix) => {
    const at = lines.flatMap((l, i) => (l.trimStart().startsWith(prefix) ? [i] : []));
    if (at.length > 1) stop(`${FIXTURE}: ${prefix.trim()} is on ${at.length} lines; cannot place the row for ${key}`);
    return at.length === 1 ? at[0] : -1;
  };
  // Puts the lines of `entry` last in the list or object that line i opens, a comma after what was last.
  const place = (i, prefix, open, close, entry, tail) => {
    const rest = lines[i].trimStart().slice(prefix.length);
    const indent = indentOf(lines[i]);
    if (rest.startsWith(open + close)) {
      lines.splice(i, 1, `${indent}${prefix}${open}`, ...entry, `${indent}${close}${rest.slice(2)}`);
      return;
    }
    const end = lines.findIndex((l, j) => j > i && (l === indent + close || l === `${indent}${close},`));
    if (rest !== open || end < 0 || (end > i + 1 && !lines[end - 1].endsWith(tail))) {
      stop(`${FIXTURE}: cannot place the row for ${key}: ${prefix.trim()} is not laid out one entry per line`);
    }
    if (end > i + 1) lines[end - 1] += ',';
    lines.splice(end, 0, ...entry);
  };
  const keyed = `${JSON.stringify(key)}: `;
  const at = lineOf(keyed);
  if (at >= 0) {
    place(at, keyed, '[', ']', [`${indentOf(lines[at])}  ${item}`], '}');
  } else {
    const files = lineOf('"files": ');
    if (files < 0) stop(`${FIXTURE}: cannot place the row for ${key}: no "files" line`);
    const inner = `${indentOf(lines[files])}  `;
    place(files, '"files": ', '{', '}', [`${inner}${keyed}[`, `${inner}  ${item}`, `${inner}]`], ']');
  }
  return lines.join('\n');
}

/** The fixture's text with every row added; each insertion is checked by parsing the result. */
function addRows(text, rows) {
  const expected = JSON.parse(text);
  for (const row of rows) {
    text = insertRow(text, row.key, row);
    expected.files[row.key] = [...(expected.files[row.key] ?? []), { lines: row.lines, bytes: row.bytes, reason: row.reason }];
    if (JSON.stringify(JSON.parse(text)) !== JSON.stringify(expected)) stop(`${FIXTURE}: the row for ${row.key} did not land as planned; add it by hand`);
  }
  return text;
}

// ── main ─────────────────────────────────────────────────────────────────────

function run(args, system) {
  const { base, reason, check } = parseArgs(args);
  const root = system.cwd();
  const git = (list) => system.git(list, root);
  if (git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`]).status !== 0) {
    stop(`--base ${JSON.stringify(base)} is not a commit git can resolve`, 2);
  }
  const diff = git(['diff', '--name-status', `${base}...HEAD`]);
  if (diff.status !== 0) stop(`git diff failed: ${diff.stderr.trim().split('\n')[0]}`);
  const entries = parseNameStatus(diff.stdout);

  const lines = [];
  const note = (text) => {
    lines.push(`${NAME}: ${text}`);
  };
  const kitFile = readJson(system, root, KIT_JSON, 'the kit');
  const { changed, edited } = planKit(kitFile.doc, entries, note);

  const rows = [];
  const problems = [];
  let budgetFile = null;
  if (changed.length > 0) {
    budgetFile = readJson(system, root, FIXTURE, 'the size budget');
    const budget = budgetFile.doc;
    checkBudget(budget);
    for (const file of changed) {
      const bytes = system.read(join(root, file.path));
      if (bytes === null) continue; // not on disk: the size test says so
      const size = measure(bytes);
      const verdict = judge(budget, file, size);
      if (verdict === 'row') rows.push({ key: file.key, ...size, reason });
      if (verdict === 'split') problems.push(`${file.key} is over the new-file limit; split it`);
    }
  }
  // Both new texts exist (and a row that cannot land is a refusal) before anything is printed or written.
  const fixtureText = rows.length > 0 ? addRows(budgetFile.text, rows) : null;
  const kitText = `${JSON.stringify(kitFile.doc, null, 2)}\n`;
  for (const row of rows) note(`size row: ${row.key} ${row.lines} lines`);
  const changes = edited || rows.length > 0;
  if (!changes) note('nothing to add');
  for (const text of lines) system.out(`${text}\n`);
  for (const text of problems) system.err(`${NAME}: ${text}\n`);
  if (changes && !check) {
    if (fixtureText !== null) system.write(join(root, FIXTURE), fixtureText);
    if (edited) system.write(join(root, KIT_JSON), kitText);
  }
  return problems.length > 0 || (changes && check) ? 1 : 0;
}

/** Runs the script; returns the exit code. */
export function main(args, system = SYSTEM) {
  try {
    return run(args, system);
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    system.err(`${NAME}: ${error.message}\n`);
    if (error.code === 2) system.err(`${USAGE}\n`);
    return error.code;
  }
}

function startedAsScript() {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedAsScript()) process.exitCode = main(process.argv.slice(2));
