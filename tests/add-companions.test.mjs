// Tests for scripts/add-companions.mjs (story 106.0): the batch merge's one run that appends new kit files to
// kit/kit.json and size rows to tests/fixtures/kit/size-budget.json. Each case builds a small git repo from
// tests/fixtures/add-companions/base (a kit of a few files, sized to the fixture's own small margin and budget),
// commits the change under test on top of a `base` tag and runs main on it with the real git.
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { main, SYSTEM, USAGE, insertRow, parseArgs, parseNameStatus } from '../scripts/add-companions.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(REPO, 'scripts', 'add-companions.mjs');
const BASE = join(REPO, 'tests', 'fixtures', 'add-companions', 'base');
const SIZE_TEST = join(REPO, 'tests', 'kit', 'process-kit-size-budget.test.mjs');
const KIT_JSON = 'kit/kit.json';
const FIXTURE = 'tests/fixtures/kit/size-budget.json';
const REASON = 'changed in the test epic';

const scratch = [];
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true });
});

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete gitEnv[name];
const git = (dir, ...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd: dir, env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });

/** Text of exactly `lines` lines and `bytes` bytes, each line starting with the tag (so no two files look alike). */
function blob(tag, lines, bytes) {
  const each = Math.floor(bytes / lines);
  let out = '';
  for (let i = 1; i <= lines; i++) {
    const width = i === lines ? bytes - each * (lines - 1) : each;
    out += `${tag} ${String(i).padStart(3, '0')} `.padEnd(width - 1, ',') + '\n';
  }
  return out;
}

/** A repo from the fixture, `prepare(dir)` applied, committed and tagged `base`. */
function makeRepo(prepare = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'add-companions-'));
  scratch.push(dir);
  cpSync(BASE, dir, { recursive: true });
  prepare(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'tag', 'base');
  return dir;
}

/** Commits `edits`: a path mapped to its new text, or to null to delete it. */
function commit(dir, edits) {
  for (const [path, text] of Object.entries(edits)) {
    const file = join(dir, path);
    if (text === null) {
      rmSync(file);
    } else {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'change');
}

const read = (dir, path) => readFileSync(join(dir, path), 'utf8');
const readJson = (dir, path) => JSON.parse(read(dir, path));

/** Runs main in `dir` with the real git; the output is captured. */
function run(dir, args, over = {}) {
  const out = [];
  const err = [];
  const system = { ...SYSTEM, cwd: () => dir, out: (t) => out.push(t), err: (t) => err.push(t), ...over };
  const code = main(args, system);
  return { code, out: out.join(''), err: err.join('') };
}
const go = (dir, extra = []) => run(dir, ['--base', 'base', '--reason', REASON, ...extra]);
const linesOf = (text) => text.split('\n').filter(Boolean);

describe('the arguments and the git calls (DW-1)', () => {
  const dir = makeRepo();
  const cases = {
    'no arguments': [],
    'no --reason': ['--base', 'base'],
    'no --base': ['--reason', REASON],
    'an unknown option': ['--base', 'base', '--reason', REASON, '--force'],
    'a stray argument': ['--base', 'base', '--reason', REASON, 'extra'],
    '--base given twice': ['--base', 'base', '--base', 'base', '--reason', REASON],
    '--reason given twice': ['--base', 'base', '--reason', REASON, '--reason', REASON],
    '--check given twice': ['--base', 'base', '--reason', REASON, '--check', '--check'],
    '--base without a value': ['--reason', REASON, '--base'],
    '--base followed by an option': ['--base', '--reason', REASON],
    'a ref git cannot resolve': ['--base', 'no-such-ref', '--reason', REASON],
    'a ref that looks like an option': ['--base', '-1', '--reason', REASON],
    'an empty reason': ['--base', 'base', '--reason', ''],
    'a blank reason': ['--base', 'base', '--reason', '   '],
    'a reason of 121 characters': ['--base', 'base', '--reason', 'r'.repeat(121)],
    'a reason with a newline': ['--base', 'base', '--reason', 'one\ntwo'],
    'a reason with a control character': ['--base', 'base', '--reason', 'tab\there'],
  };
  for (const [name, args] of Object.entries(cases)) {
    it(`exits 2 with the usage line for ${name}`, () => {
      const r = run(dir, args);
      expect(r.code).toBe(2);
      expect(r.err).toContain(USAGE);
      expect(r.out).toBe('');
    });
  }

  it('prints the usage line as the three options', () => {
    expect(USAGE).toBe('usage: node scripts/add-companions.mjs --base <ref> --reason <text> [--check]');
  });

  it('accepts a reason of 1 and of 120 characters, and a ref that is a tag, a branch or HEAD~1', () => {
    commit(dir, { 'kit/core/docs/within.md': blob('within', 21, 410) });
    for (const reason of ['r', 'é'.repeat(120), 'a reason with spaces, digits 1-9 and (marks)']) {
      expect(run(dir, ['--base', 'base', '--reason', reason, '--check']).code).toBe(0);
    }
    for (const ref of ['main', 'HEAD~1', git(dir, 'rev-parse', 'base').trim()]) {
      expect(run(dir, ['--base', ref, '--reason', REASON, '--check']).code).toBe(0);
    }
  });

  it('parses the options the same way for the exported parser', () => {
    expect(parseArgs(['--base', 'abc', '--reason', 'why', '--check'])).toEqual({ base: 'abc', reason: 'why', check: true });
    expect(parseArgs(['--reason', 'why', '--base', 'abc'])).toEqual({ base: 'abc', reason: 'why', check: false });
  });

  it('reads git diff --name-status <ref>...HEAD from an argument list, with no shell', () => {
    const calls = [];
    const system = {
      ...SYSTEM,
      cwd: () => dir,
      out: () => {},
      err: () => {},
      git: (args, cwd) => {
        calls.push(args);
        expect(Array.isArray(args)).toBe(true);
        expect(cwd).toBe(dir);
        return SYSTEM.git(args, cwd);
      },
    };
    expect(main(['--base', 'base', '--reason', REASON, '--check'], system)).toBe(0);
    expect(calls).toContainEqual(['diff', '--name-status', 'base...HEAD']);
    expect(calls.every((a) => a.every((x) => typeof x === 'string'))).toBe(true);
  });

  it('never lets a ref reach a shell or become a git option', () => {
    const marker = join(dir, 'pwned');
    const output = join(dir, 'written-by-git');
    for (const base of [`base; touch ${marker}`, `$(touch ${marker})`, '`touch pwned`', `--output=${output}`, `base...HEAD --output=${output}`]) {
      expect(run(dir, ['--base', base, '--reason', REASON]).code).toBe(2);
    }
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(output)).toBe(false);
    const source = readFileSync(SCRIPT, 'utf8');
    expect(source).not.toMatch(/shell:\s*true|\bexecSync\b|(?<![.\w])exec\(/);
    expect(source).toMatch(/shell:\s*false/);
  });

  it('reads the status letters, a rename as a removal and an addition, in path order', () => {
    const text = 'M\tkit/b.md\nA\tkit/a.md\nD\tkit/c.md\nR100\tkit/old.md\tkit/new.md\nC75\tkit/x.md\tkit/y.md\n';
    expect(parseNameStatus(text)).toEqual([
      { kind: 'A', path: 'kit/a.md' },
      { kind: 'M', path: 'kit/b.md' },
      { kind: 'D', path: 'kit/c.md' },
      { kind: 'A', path: 'kit/new.md' },
      { kind: 'D', path: 'kit/old.md' },
      { kind: 'A', path: 'kit/y.md' },
    ]);
  });
});

describe('kit.json (DW-2)', () => {
  it('appends each added file to the end of its layer list, in path order, and keeps the JSON form', () => {
    const dir = makeRepo();
    const before = read(dir, KIT_JSON);
    commit(dir, {
      'kit/core/docs/zeta.md': blob('zeta', 12, 240),
      'kit/core/docs/alpha.md': blob('alpha', 12, 240),
      'kit/extra/docs/new-x.md': blob('newx', 12, 240),
      'kit/core/.saen/tool.mjs': blob('tool', 12, 240),
    });
    const r = go(dir);
    expect(r.code).toBe(0);
    const kit = readJson(dir, KIT_JSON);
    const original = JSON.parse(before);
    expect(kit.layers.core.files).toEqual([...original.layers.core.files, '.saen/tool.mjs', 'docs/alpha.md', 'docs/zeta.md']);
    expect(kit.layers.extra.files).toEqual([...original.layers.extra.files, 'docs/new-x.md']);
    expect(kit.retired).toEqual(original.retired);
    const after = read(dir, KIT_JSON);
    expect(after).toBe(`${JSON.stringify(kit, null, 2)}\n`);
    expect(after.endsWith('\n') && !after.endsWith('\n\n')).toBe(true);
    expect(after).toContain('\n      "files": [\n        "docs/over.md",');
  });

  it('does not add a file the list already holds, and keeps other hand edits to kit.json', () => {
    const dir = makeRepo();
    const kit = readJson(dir, KIT_JSON);
    kit.kitVersion = '9.9.9';
    kit.layers.core.files.push('docs/handmade.md');
    commit(dir, { [KIT_JSON]: `${JSON.stringify(kit, null, 2)}\n`, 'kit/core/docs/handmade.md': blob('handmade', 12, 240) });
    const r = go(dir);
    expect(r).toEqual({ code: 0, out: 'add-companions: nothing to add\n', err: '' });
    expect(readJson(dir, KIT_JSON)).toEqual(kit);
  });

  it('does not add a file under an unknown layer folder, a retired file or a file outside a layer, and says why', () => {
    const dir = makeRepo();
    const before = read(dir, KIT_JSON);
    commit(dir, {
      'kit/nolayer/docs/q.md': blob('q', 12, 240),
      'kit/core/docs/old.md': blob('old', 12, 240),
      'kit/NOTES.md': blob('notes', 12, 240),
    });
    const r = go(dir);
    expect(r.code).toBe(0);
    expect(linesOf(r.out)).toEqual([
      'add-companions: kit/NOTES.md: not added (not inside a layer folder)',
      'add-companions: kit/core/docs/old.md: not added (retired)',
      'add-companions: kit/nolayer/docs/q.md: not added (unknown layer nolayer)',
      'add-companions: nothing to add',
    ]);
    expect(read(dir, KIT_JSON)).toBe(before);
  });

  it('reports a removed file that the list holds and never removes it from the list', () => {
    const dir = makeRepo();
    const before = read(dir, KIT_JSON);
    commit(dir, { 'kit/core/docs/gone.md': null, 'kit/core/docs/unlisted.md': null });
    const r = go(dir);
    expect(r.code).toBe(0);
    expect(r.out).toContain('add-companions: kit/core/docs/gone.md: removed, but kit/kit.json still lists it (not removed from the list)');
    expect(r.out).not.toContain('unlisted');
    expect(read(dir, KIT_JSON)).toBe(before);
  });

  it('treats a rename as a removal of the old path and an addition of the new one', () => {
    const dir = makeRepo();
    mkdirSync(join(dir, 'kit/core/docs'), { recursive: true });
    renameSync(join(dir, 'kit/core/docs/moved.md'), join(dir, 'kit/core/docs/renamed.md'));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'rename');
    expect(git(dir, 'diff', '--name-status', 'base...HEAD')).toMatch(/^R100\t/);
    const r = go(dir);
    expect(r.out).toContain('add-companions: kit.json: core: docs/renamed.md');
    expect(r.out).toContain('add-companions: kit/core/docs/moved.md: removed, but kit/kit.json still lists it');
    const files = readJson(dir, KIT_JSON).layers.core.files;
    expect(files).toContain('docs/moved.md');
    expect(files.at(-1)).toBe('docs/renamed.md');
  });

  it('says so for a file name git quotes, and does not add it', () => {
    const dir = makeRepo();
    const before = read(dir, KIT_JSON);
    commit(dir, { 'kit/core/docs/caf\u00e9.md': blob('cafe', 12, 240) });
    const quoted = (args, cwd) => SYSTEM.git(['-c', 'core.quotePath=true', ...args], cwd);
    const r = run(dir, ['--base', 'base', '--reason', REASON], { git: quoted });
    expect(r.code).toBe(0);
    expect(r.out).toContain('"kit/core/docs/caf\\303\\251.md": not handled (git quotes this file name');
    expect(read(dir, KIT_JSON)).toBe(before);
  });

  it('does not touch a file that only changed and was never listed', () => {
    const dir = makeRepo();
    commit(dir, { 'kit/core/docs/unlisted.md': blob('unlisted', 90, 3000), 'README.md': 'text\n' });
    expect(go(dir)).toEqual({ code: 0, out: 'add-companions: nothing to add\n', err: '' });
  });
});

describe('size rows (DW-3)', () => {
  const lastOf = (dir, key) => readJson(dir, FIXTURE).files[key].at(-1);

  it('adds one record to a file over its record past the margin', () => {
    const dir = makeRepo();
    commit(dir, { 'kit/core/docs/over.md': blob('over', 30, 600) });
    expect(go(dir).code).toBe(0);
    expect(readJson(dir, FIXTURE).files['core/docs/over.md']).toHaveLength(2);
    expect(lastOf(dir, 'core/docs/over.md')).toEqual({ lines: 30, bytes: 600, reason: REASON });
  });

  it('adds one record to a file under its record past the margin', () => {
    const dir = makeRepo();
    commit(dir, { 'kit/core/docs/under.md': blob('under', 12, 240) });
    expect(go(dir).code).toBe(0);
    expect(lastOf(dir, 'core/docs/under.md')).toEqual({ lines: 12, bytes: 240, reason: REASON });
  });

  it('adds nothing to a file within the margin, at the edge on both sides', () => {
    const dir = makeRepo();
    const before = read(dir, FIXTURE);
    for (const [lines, bytes] of [[22, 440], [18, 360], [20, 400], [22, 360], [18, 440]]) {
      commit(dir, { 'kit/core/docs/within.md': blob('within', lines, bytes) });
      expect(go(dir, ['--check'])).toEqual({ code: 0, out: 'add-companions: nothing to add\n', err: '' });
      expect(read(dir, FIXTURE)).toBe(before);
    }
  });

  it('adds a record when only the bytes are past the margin', () => {
    const dir = makeRepo();
    commit(dir, { 'kit/core/docs/within.md': blob('within', 20, 441) });
    expect(go(dir).code).toBe(0);
    expect(lastOf(dir, 'core/docs/within.md')).toEqual({ lines: 20, bytes: 441, reason: REASON });
  });

  it('uses the latest record of a file, not an earlier one', () => {
    const dir = makeRepo();
    commit(dir, { 'kit/core/docs/history.md': blob('history', 20, 400) });
    expect(go(dir, ['--check']).code).toBe(0); // the first record (60 lines) would put this file far under
    commit(dir, { 'kit/core/docs/history.md': blob('history', 60, 1200) });
    expect(go(dir).code).toBe(0); // the size of the first record is far over the latest
    expect(readJson(dir, FIXTURE).files['core/docs/history.md']).toHaveLength(3);
  });

  it('takes the margin as the larger of the percent, rounded down, and the minimum', () => {
    const prepare = (dir) => {
      const doc = readJson(dir, FIXTURE);
      doc.files['core/docs/over.md'] = [{ lines: 205, bytes: 4100, reason: 'a big record' }];
      writeFileSync(join(dir, FIXTURE), `${JSON.stringify(doc, null, 2)}\n`);
      writeFileSync(join(dir, 'kit/core/docs/over.md'), blob('over', 205, 4100));
    };
    // 10 percent of 205 is 20.5, rounded down 20 (more than the minimum of 2); 10 percent of 4100 is 410
    for (const [lines, bytes, row] of [[225, 4510, false], [226, 4510, true], [225, 4511, true], [185, 3690, false], [184, 3690, true], [185, 3689, true]]) {
      const dir = makeRepo(prepare);
      commit(dir, { 'kit/core/docs/over.md': blob('over', lines, bytes) });
      expect(go(dir, ['--check']).code, `${lines} lines, ${bytes} bytes`).toBe(row ? 1 : 0);
    }
  });

  it('adds no row for a new file within its newFile limit, and one over the limit gets none, a message and exit 1', () => {
    const dir = makeRepo();
    const before = read(dir, FIXTURE);
    commit(dir, { 'kit/core/docs/new-ok.md': blob('ok', 40, 800), 'kit/core/docs/new-big.md': blob('big', 41, 800), 'kit/extra/docs/new-wide.md': blob('wide', 30, 801) });
    const r = go(dir);
    expect(r.code).toBe(1);
    expect(linesOf(r.err)).toEqual([
      'add-companions: core/docs/new-big.md is over the new-file limit; split it',
      'add-companions: extra/docs/new-wide.md is over the new-file limit; split it',
    ]);
    expect(read(dir, FIXTURE)).toBe(before);
    expect(readJson(dir, KIT_JSON).layers.core.files).toEqual(expect.arrayContaining(['docs/new-ok.md', 'docs/new-big.md']));
    expect(r.out).not.toContain('size row');
  });

  it('adds a record to a file already in the kit with no record that grows over its limit', () => {
    const dir = makeRepo();
    commit(dir, { 'kit/core/docs/plain.md': blob('plain', 45, 900) });
    const r = go(dir);
    expect(r.code).toBe(0);
    expect(readJson(dir, FIXTURE).files['core/docs/plain.md']).toEqual([{ lines: 45, bytes: 900, reason: REASON }]);
  });

  it('adds a new list for a new file of a type with no budget, in the fixture\'s own layout', () => {
    const dir = makeRepo();
    const before = read(dir, FIXTURE);
    commit(dir, { 'kit/core/data.txt': blob('data', 7, 70) });
    const r = go(dir);
    expect(r.code).toBe(0);
    expect(readJson(dir, FIXTURE).files['core/data.txt']).toEqual([{ lines: 7, bytes: 70, reason: REASON }]);
    const after = read(dir, FIXTURE);
    // Everything before the new key is what it was, with a comma after the last list.
    expect(after.startsWith(before.replace(/\n {4}\]\n {2}\}\n\}\n$/, '\n    ],\n'))).toBe(true);
    expect(after.endsWith(`    "core/data.txt": [\n      { "lines": 7, "bytes": 70, "reason": ${JSON.stringify(REASON)} }\n    ]\n  }\n}\n`)).toBe(true);
  });

  it('changes the fixture by one added line and one comma, and writes a reason with quotes safely', () => {
    const dir = makeRepo();
    const before = read(dir, FIXTURE).split('\n');
    commit(dir, { 'kit/core/docs/over.md': blob('over', 30, 600) });
    expect(run(dir, ['--base', 'base', '--reason', 'it says "why", \\ and é']).code).toBe(0);
    const after = read(dir, FIXTURE).split('\n');
    const at = before.findIndex((l, i) => l !== after[i]);
    expect(before[at]).toBe('      { "lines": 20, "bytes": 400, "reason": "the size at the start" }');
    expect(after[at]).toBe(`${before[at]},`);
    expect(after[at + 1]).toBe('      { "lines": 30, "bytes": 600, "reason": "it says \\"why\\", \\\\ and é" }');
    expect(after.slice(0, at)).toEqual(before.slice(0, at));
    expect(after.slice(at + 2)).toEqual(before.slice(at + 1));
    expect(readJson(dir, FIXTURE).files['core/docs/over.md'].at(-1).reason).toBe('it says "why", \\ and é');
  });

  it('gives each changed file one row, and none for a deleted file', () => {
    const dir = makeRepo();
    commit(dir, { 'kit/core/docs/over.md': blob('over', 30, 600), 'kit/core/docs/under.md': blob('under', 5, 100), 'kit/core/docs/gone.md': null });
    expect(go(dir).code).toBe(0);
    const files = readJson(dir, FIXTURE).files;
    expect([files['core/docs/over.md'].length, files['core/docs/under.md'].length, files['core/docs/gone.md'].length]).toEqual([2, 2, 1]);
  });

  it('stops with a message, and writes nothing, when the fixture cannot be read', () => {
    const dir = makeRepo();
    commit(dir, { 'kit/core/docs/over.md': blob('over', 30, 600), [FIXTURE]: '{ "files": ' });
    const kit = read(dir, KIT_JSON);
    const r = go(dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`add-companions: ${FIXTURE} is not valid JSON`);
    commit(dir, { [FIXTURE]: '{}\n', 'kit/core/docs/fresh.md': blob('fresh', 12, 240) });
    expect(go(dir).err).toContain(`${FIXTURE} must have margin`);
    expect(read(dir, KIT_JSON)).toBe(kit);
  });

  it('refuses to edit a fixture it cannot lay a row into, and writes neither file', () => {
    const dir = makeRepo();
    const doc = readJson(dir, FIXTURE);
    commit(dir, { 'kit/core/docs/over.md': blob('over', 30, 600), 'kit/core/docs/new.md': blob('new', 5, 100), [FIXTURE]: JSON.stringify(doc) });
    const kit = read(dir, KIT_JSON);
    const fixture = read(dir, FIXTURE);
    const r = go(dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain('cannot place the row for core/docs/over.md');
    expect([read(dir, KIT_JSON), read(dir, FIXTURE)]).toEqual([kit, fixture]);
  });
});

describe('insertRow', () => {
  const row = { lines: 3, bytes: 30, reason: 'r' };
  const item = '{ "lines": 3, "bytes": 30, "reason": "r" }';
  it('appends to a list, makes a list from an empty one and a new key in an empty files object', () => {
    const one = '{\n  "files": {\n    "a": [\n      { "lines": 1, "bytes": 2, "reason": "x" }\n    ]\n  }\n}\n';
    expect(JSON.parse(insertRow(one, 'a', row)).files.a).toHaveLength(2);
    expect(insertRow(one, 'a', row)).toContain(`"reason": "x" },\n      ${item}\n    ]`);
    expect(Object.keys(JSON.parse(insertRow(one, 'b', row)).files)).toEqual(['a', 'b']);
    expect(JSON.parse(insertRow('{\n  "files": {\n    "a": []\n  }\n}\n', 'a', row)).files.a).toEqual([{ lines: 3, bytes: 30, reason: 'r' }]);
    expect(JSON.parse(insertRow('{\n  "files": {}\n}\n', 'a', row)).files.a).toHaveLength(1);
    expect(JSON.parse(insertRow('{\n  "files": {\n    "a": [\n    ]\n  },\n  "z": 1\n}\n', 'b', row)).files.b).toHaveLength(1);
  });
  it('throws for a layout it does not know', () => {
    expect(() => insertRow('{ "files": { "a": [ { "lines": 1 } ] } }', 'a', row)).toThrow(/cannot|not laid out/);
  });
});

describe('the output (DW-4)', () => {
  it('prints one line per change and nothing else on stdout', () => {
    const dir = makeRepo();
    commit(dir, {
      'kit/core/docs/over.md': blob('over', 30, 600),
      'kit/core/docs/zeta.md': blob('zeta', 12, 240),
      'kit/core/docs/alpha.md': blob('alpha', 12, 240),
      'kit/extra/docs/x.md': blob('x', 5, 100),
    });
    const r = go(dir);
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
    expect(linesOf(r.out)).toEqual([
      'add-companions: kit.json: core: docs/alpha.md',
      'add-companions: kit.json: core: docs/zeta.md',
      'add-companions: size row: core/docs/over.md 30 lines',
      'add-companions: size row: extra/docs/x.md 5 lines',
    ]);
  });

  it('prints "nothing to add" when there is nothing to add', () => {
    const dir = makeRepo();
    expect(go(dir)).toEqual({ code: 0, out: 'add-companions: nothing to add\n', err: '' });
    commit(dir, { 'kit/core/docs/within.md': blob('within', 21, 410), 'README.md': 'a file outside the kit\n' });
    expect(go(dir)).toEqual({ code: 0, out: 'add-companions: nothing to add\n', err: '' });
  });

  it('--check prints the same lines, writes nothing and exits 1 when it would change a file', () => {
    const dir = makeRepo();
    commit(dir, { 'kit/core/docs/over.md': blob('over', 30, 600) });
    const before = [read(dir, KIT_JSON), read(dir, FIXTURE)];
    const sizeOnly = go(dir, ['--check']);
    expect(sizeOnly.code).toBe(1);
    expect(linesOf(sizeOnly.out)).toEqual(['add-companions: size row: core/docs/over.md 30 lines']);
    commit(dir, { 'kit/core/docs/fresh.md': blob('fresh', 12, 240) });
    const both = go(dir, ['--check']);
    expect(both.code).toBe(1);
    expect(linesOf(both.out)).toEqual(['add-companions: kit.json: core: docs/fresh.md', 'add-companions: size row: core/docs/over.md 30 lines']);
    expect([read(dir, KIT_JSON), read(dir, FIXTURE)]).toEqual(before);
    const kitOnly = makeRepo();
    commit(kitOnly, { 'kit/core/docs/fresh.md': blob('fresh', 12, 240) });
    expect(go(kitOnly, ['--check']).code).toBe(1);
    expect(readJson(kitOnly, KIT_JSON).layers.core.files).not.toContain('docs/fresh.md');
  });

  it('--check exits 0 when there is nothing to add, and 1 for a new file over its limit', () => {
    const dir = makeRepo();
    expect(go(dir, ['--check']).code).toBe(0);
    commit(dir, { 'kit/core/docs/new-big.md': blob('big', 45, 900) });
    go(dir);
    const r = go(dir, ['--check']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('core/docs/new-big.md is over the new-file limit; split it');
  });
});

describe('a second run, and the size test (DW-5)', () => {
  /**
   * The size test, unchanged, run on the files of `dir`: the test reads the kit and the fixture of the repo it sits in.
   * Its other cases read kit/core/.saen/turn.mjs of that repo while the file is loaded (the fixture holds one), and
   * only the case on the whole kit is run here.
   */
  function sizeTest(dir) {
    mkdirSync(join(dir, 'tests/kit'), { recursive: true });
    cpSync(SIZE_TEST, join(dir, 'tests/kit/process-kit-size-budget.test.mjs'));
    if (!existsSync(join(dir, 'node_modules'))) symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'), 'dir');
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^VITEST|^TEST$/.test(k)));
    const ran = spawnSync(process.execPath, [join(REPO, 'node_modules/vitest/vitest.mjs'), 'run', '--root', dir, 'tests/kit/process-kit-size-budget.test.mjs', '-t', 'every file kit/kit.json lists'], {
      cwd: dir, env: { ...env, NODE_ENV: 'test' }, encoding: 'utf8',
    });
    return { code: ran.status, text: `${ran.stdout}${ran.stderr}` };
  }
  const changes = () => ({
    'kit/core/docs/over.md': blob('over', 30, 600),
    'kit/core/docs/under.md': blob('under', 12, 240),
    'kit/core/docs/within.md': blob('within', 21, 410),
    'kit/core/docs/alpha.md': blob('alpha', 12, 240),
    'kit/extra/docs/new-x.md': blob('newx', 40, 800),
    'kit/core/data.txt': blob('data', 7, 70),
    'kit/nolayer/q.md': blob('q', 12, 240),
  });

  it('adds nothing on a second run, and leaves both files as the first run wrote them', () => {
    const dir = makeRepo();
    commit(dir, changes());
    expect(go(dir).code).toBe(0);
    const after = [read(dir, KIT_JSON), read(dir, FIXTURE)];
    const again = go(dir);
    expect(again).toEqual({ code: 0, out: expect.stringMatching(/^(add-companions: .* not added \(.*\)\n)*add-companions: nothing to add\n$/), err: '' });
    expect([read(dir, KIT_JSON), read(dir, FIXTURE)]).toEqual(after);
    expect(go(dir, ['--check']).code).toBe(0);
  });

  it('leaves the size test failing without the run and passing after one run', () => {
    const dir = makeRepo();
    const sound = sizeTest(dir);
    expect(sound.code, sound.text).toBe(0); // the fixture repo is sound before the change
    commit(dir, changes());
    const failing = sizeTest(dir);
    expect(failing.code).not.toBe(0);
    expect(failing.text).toContain('core/docs/over.md');
    expect(go(dir).code).toBe(0);
    const passing = sizeTest(dir);
    expect(passing.code, passing.text).toBe(0);
    expect(passing.text).toMatch(/1 passed/);
  });
});

describe('the script itself (DW-6)', () => {
  const source = readFileSync(SCRIPT, 'utf8');

  it('is within 500 lines and 40,960 bytes', () => {
    expect(source.split('\n').length - 1).toBeLessThanOrEqual(500);
    expect(Buffer.byteLength(source)).toBeLessThanOrEqual(40960);
  });

  it('imports only Node built-ins and exports main and a frozen SYSTEM', () => {
    const specifiers = [...source.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.every((s) => s.startsWith('node:'))).toBe(true);
    expect(typeof main).toBe('function');
    expect(Object.isFrozen(SYSTEM)).toBe(true);
    expect(Object.keys(SYSTEM).sort()).toEqual(['cwd', 'err', 'git', 'out', 'read', 'write']);
  });

  it('runs nothing when imported, and exits 2 with the usage line when started with no arguments', () => {
    const empty = mkdtempSync(join(tmpdir(), 'add-companions-import-'));
    scratch.push(empty);
    const imported = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)}); console.log(process.exitCode ?? 'none')`], {
      cwd: empty, encoding: 'utf8',
    });
    expect(imported.status).toBe(0);
    expect(imported.stdout).toBe('none\n');
    expect(imported.stderr).toBe('');
    const started = spawnSync(process.execPath, [SCRIPT], { cwd: empty, encoding: 'utf8' });
    expect(started.status).toBe(2);
    expect(started.stderr).toContain(USAGE);
  });

  it('is an sl-kit script: not listed in kit/kit.json, and it names no scope or home folder', () => {
    const kit = JSON.parse(readFileSync(join(REPO, KIT_JSON), 'utf8'));
    const listed = Object.values(kit.layers).flatMap((l) => l.files);
    expect(listed.some((f) => f.includes('add-companions'))).toBe(false);
    expect(source).not.toMatch(/@saen|\/home\/|\/Users\//i);
  });

  it('runs end to end from its file in a repo, with the real git', () => {
    const dir = makeRepo();
    commit(dir, { 'kit/core/docs/over.md': blob('over', 30, 600) });
    const ran = spawnSync(process.execPath, [SCRIPT, '--base', 'base', '--reason', REASON], { cwd: dir, encoding: 'utf8' });
    expect(ran.status).toBe(0);
    expect(ran.stdout).toBe('add-companions: size row: core/docs/over.md 30 lines\n');
    expect(readJson(dir, FIXTURE).files['core/docs/over.md']).toHaveLength(2);
  });
});
