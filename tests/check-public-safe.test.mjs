// Tests for scripts/check-public-safe.mjs. Every case runs the real script in a throwaway git repo.
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(repoRoot, 'scripts', 'check-public-safe.mjs');
const hook = join(repoRoot, '.githooks', 'pre-commit');
const fixtureDir = join(repoRoot, 'tests', 'fixtures', 'public-safe');
const SPLICE = '{{}}';

const NAMES_VARIABLE = 'PUBLIC_SAFE_NAMES_FILE';

// Each rule's fixture file. Every line with the splice marker must be reported under this rule.
const RULE_FIXTURES = {
  'private-scope': 'private-scope.txt',
  'private-name': 'private-name.txt',
  'home-path': 'home-path.txt',
  'internal-host': 'internal-host.txt',
  'github-token': 'github-token.txt',
  'npm-token': 'npm-token.txt',
  'aws-key': 'aws-key.txt',
  'private-key': 'private-key.txt',
  'token-assignment': 'token-assignment.txt',
};

const tempDirs = [];
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

// Git's own variables (a hook sets some) must not point the throwaway repos at this one, and the maintainer's names
// file must not reach a case that sets its own (or none).
function cleanEnv(namesFile) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  delete env[NAMES_VARIABLE];
  if (namesFile !== undefined) env[NAMES_VARIABLE] = namesFile;
  return env;
}

function scratchDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

// A names file outside any repo, holding `text`.
function namesFile(text) {
  const file = join(scratchDir('public-safe-names-'), 'names.txt');
  writeFileSync(file, text);
  return file;
}

// A made-up name that stands in for a private one, in a names file of its own.
let standInFile;
function standIn() {
  standInFile ??= namesFile('# a stand-in for a private name\n\nZebra Fox Product\n');
  return standInFile;
}

function git(cwd, ...args) {
  const result = spawnSync('git', ['-c', 'init.defaultBranch=main', ...args], {
    cwd,
    encoding: 'utf8',
    env: cleanEnv(),
  });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

function makeRepo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'public-safe-'));
  tempDirs.push(dir);
  git(dir, 'init', '-q');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, 'add', '-A');
  return dir;
}

function commit(dir, message) {
  git(dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', message);
}

function runCheck(cwd, args = [], names = undefined) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env: cleanEnv(names) });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function rawFixture(name) {
  return readFileSync(join(fixtureDir, name), 'utf8');
}

function materialize(raw) {
  return raw.replaceAll(SPLICE, '');
}

function markedLines(raw) {
  return raw
    .split('\n')
    .map((line, index) => (line.includes(SPLICE) ? index + 1 : 0))
    .filter(Boolean);
}

// The whitespace-free run of text around each marker, as it reads once the marker is gone.
function offendingRuns(raw) {
  const runs = [];
  for (const line of raw.split('\n')) {
    let at = line.indexOf(SPLICE);
    while (at !== -1) {
      let start = at;
      while (start > 0 && !/\s/.test(line[start - 1])) start -= 1;
      let end = at + SPLICE.length;
      while (end < line.length && !/\s/.test(line[end])) end += 1;
      runs.push(materialize(line.slice(start, end)));
      at = line.indexOf(SPLICE, at + SPLICE.length);
    }
  }
  return runs;
}

function findings(output) {
  return output
    .split('\n')
    .map((line) => /^(.+):(\d+): ([a-z-]+): /.exec(line))
    .filter(Boolean)
    .map(([, file, line, rule]) => ({ file, line: Number(line), rule }));
}

describe('check-public-safe: one fixture per rule', () => {
  it('has a fixture for every rule and nothing else', () => {
    const files = readdirSync(fixtureDir).filter((name) => name.endsWith('.txt'));
    expect(files.sort()).toEqual([...Object.values(RULE_FIXTURES), 'clean.txt'].sort());
  });

  for (const [rule, fixture] of Object.entries(RULE_FIXTURES)) {
    it(`${rule}: fails on ${fixture}, naming file, line and rule, never the text`, () => {
      const raw = rawFixture(fixture);
      const dir = makeRepo({ [`docs/${fixture}`]: materialize(raw) });
      const { status, output } = runCheck(dir, [], standIn());

      expect(status).toBe(1);
      const found = findings(output);
      expect(found.every((f) => f.file === `docs/${fixture}` && f.rule === rule)).toBe(true);
      expect([...new Set(found.map((f) => f.line))].sort((a, b) => a - b)).toEqual(markedLines(raw));
      for (const run of offendingRuns(raw)) expect(output).not.toContain(run);
    });
  }

  it('clean.txt passes, near misses included', () => {
    const dir = makeRepo({ 'docs/clean.txt': materialize(rawFixture('clean.txt')) });
    const { status, output } = runCheck(dir, [], standIn());
    expect(output).not.toMatch(/: [a-z-]+: /);
    expect(status).toBe(0);
  });

  // With no names file: the stand-in name is not private, so only the markers keep the other rules quiet.
  it('the fixtures, as committed, pass: the markers keep the repo clean', () => {
    const files = {};
    for (const name of readdirSync(fixtureDir)) files[name] = rawFixture(name);
    const dir = makeRepo(files);
    expect(runCheck(dir).status).toBe(0);
  });
});

describe('check-public-safe: private names come only from PUBLIC_SAFE_NAMES_FILE', () => {
  const leak = () => makeRepo({ 'docs/a.md': 'See the zebra-fox-product repo.\n' });

  it('without the variable, names are not checked and the output says so', () => {
    const { status, output } = runCheck(leak());
    expect(status).toBe(0);
    expect(output).toContain(`private names not checked: ${NAMES_VARIABLE} is not set`);
  });

  it('with it, each name in the file is refused, in every spelling, and the output counts the names', () => {
    const dir = makeRepo({ 'docs/a.md': 'one zebra-fox-product\ntwo ZebraFoxProduct\nthree zebra_fox product\nzebrafoxes\n' });
    const { status, output } = runCheck(dir, [], standIn());
    expect(status).toBe(1);
    expect(findings(output)).toEqual([1, 2, 3].map((line) => ({ file: 'docs/a.md', line, rule: 'private-name' })));
    expect(output).toContain('private names checked: 1');
    expect(output.toLowerCase()).not.toContain('zebra');
  });

  it('a names file that cannot be read, or holds no names, is an error (exit 2), never a silent pass', () => {
    const dir = leak();
    expect(runCheck(dir, [], join(scratchDir('public-safe-gone-'), 'missing.txt')).status).toBe(2);
    expect(runCheck(dir, [], namesFile('# only a comment\n\n   \n')).status).toBe(2);
  });

  it('the script holds no list of names, plain or hashed', () => {
    const text = readFileSync(script, 'utf8');
    expect(text).not.toMatch(/[0-9a-f]{64}/);
    expect(text).not.toMatch(/PRIVATE_NAME_HASHES/);
  });
});

describe('check-public-safe: what it reads', () => {
  it('checks file names and hides a path that leaks', () => {
    const dir = makeRepo({ 'docs/zebra-fox-product.md': 'nothing to see\n' });
    const { status, output } = runCheck(dir, [], standIn());
    expect(status).toBe(1);
    expect(output).toContain('private-name');
    expect(output).toContain('path hidden');
    expect(output.toLowerCase()).not.toContain('zebra');
  });

  it('reads the files in the index, not the working tree, and says so', () => {
    const dir = makeRepo({ 'a.txt': materialize(rawFixture('npm-token.txt')) });
    writeFileSync(join(dir, 'a.txt'), 'fixed in the working tree only\n');
    expect(runCheck(dir).status).toBe(1);
    git(dir, 'add', 'a.txt');
    const fixed = runCheck(dir);
    expect(fixed.status).toBe(0);
    expect(fixed.output).toContain('public-safety: clean (1 files in the index;');
  });

  it('ignores files that are not tracked', () => {
    const dir = makeRepo({ 'ok.txt': 'fine\n' });
    writeFileSync(join(dir, 'untracked.txt'), materialize(rawFixture('github-token.txt')));
    expect(runCheck(dir).status).toBe(0);
  });

  it('--rev checks a commit, for scanning history', () => {
    const dir = makeRepo({ 'leak.txt': materialize(rawFixture('private-key.txt')) });
    commit(dir, 'leak');
    git(dir, 'rm', '-q', 'leak.txt');
    writeFileSync(join(dir, 'ok.txt'), 'fine\n');
    git(dir, 'add', 'ok.txt');
    commit(dir, 'remove the leak');
    expect(runCheck(dir).status).toBe(0);
    expect(runCheck(dir, ['--rev', 'HEAD']).status).toBe(0);
    const old = runCheck(dir, ['--rev', 'HEAD~1']);
    expect(old.status).toBe(1);
    expect(old.output).toContain('leak.txt:2: private-key');
  });

  it('exits 2 on bad arguments and outside a git repo', () => {
    const dir = makeRepo({ 'ok.txt': 'fine\n' });
    expect(runCheck(dir, ['--nope']).status).toBe(2);
    expect(runCheck(dir, ['--extra-name-hash', '0'.repeat(64)]).status).toBe(2);
    expect(runCheck(dir, ['--rev', '--output=x']).status).toBe(2);
    expect(runCheck(dir, ['--messages']).status).toBe(2);
    expect(runCheck(dir, ['--messages', '--all']).status).toBe(2);
    const notRepo = scratchDir('public-safe-norepo-');
    expect(runCheck(notRepo).status).toBe(2);
    expect(runCheck(notRepo, ['--messages', 'HEAD']).status).toBe(2);
  });
});

describe('check-public-safe: --messages', () => {
  // Three commits: a clean one, one whose message leaks, one whose message names the stand-in.
  function history() {
    const dir = makeRepo({ 'ok.txt': 'fine\n' });
    commit(dir, 'first commit');
    const token = materialize(rawFixture('github-token.txt')).split('\n')[1];
    writeFileSync(join(dir, 'ok.txt'), 'fine again\n');
    git(dir, 'add', 'ok.txt');
    commit(dir, `fix: the build\n\nThe old value was ${token}`);
    writeFileSync(join(dir, 'ok.txt'), 'fine at last\n');
    git(dir, 'add', 'ok.txt');
    commit(dir, 'docs: as the ZebraFoxProduct repo does');
    return { dir, token };
  }

  it('checks every message in the range, naming commit, line and rule, never the text', () => {
    const { dir, token } = history();
    const leaky = git(dir, 'rev-parse', 'HEAD~1').trim().slice(0, 12);
    const { status, output } = runCheck(dir, ['--messages', 'HEAD'], standIn());
    expect(status).toBe(1);
    expect(findings(output)).toEqual(
      [
        { file: git(dir, 'rev-parse', 'HEAD').trim().slice(0, 12), line: 1, rule: 'private-name' },
        { file: leaky, line: 3, rule: 'github-token' },
      ],
    );
    expect(output).not.toContain(token);
    expect(output.toLowerCase()).not.toContain('zebra');
  });

  it('a range holds only its commits; without the names file a name is not checked', () => {
    const { dir } = history();
    const firstOnly = runCheck(dir, ['--messages', 'HEAD~2'], standIn());
    expect(firstOnly.status).toBe(0);
    expect(firstOnly.output).toContain('public-safety: clean (1 commit message(s);');
    expect(runCheck(dir, ['--messages', 'HEAD~1..HEAD']).status).toBe(0);
    expect(runCheck(dir, ['--messages', 'HEAD~1..HEAD'], standIn()).status).toBe(1);
  });

  it('cannot be used with --rev, and a range git cannot read is an error', () => {
    const { dir } = history();
    expect(runCheck(dir, ['--messages', 'HEAD', '--rev', 'HEAD']).status).toBe(2);
    expect(runCheck(dir, ['--messages', 'no-such-branch..HEAD']).status).toBe(2);
  });
});

describe('check-public-safe: this repo', () => {
  // With the maintainer's names file, when it is set, so that a name in a tracked file fails here too.
  it('passes', () => {
    const { status, output } = runCheck(repoRoot, [], process.env[NAMES_VARIABLE]);
    expect(output).not.toMatch(/: [a-z-]+: /);
    expect(status).toBe(0);
  });

  // The maintainer keeps the plain list outside this repo; point PUBLIC_SAFE_NAMES_FILE at it to run this.
  const ownNames = process.env[NAMES_VARIABLE];
  it.runIf(ownNames)('catches every name in the private list (PUBLIC_SAFE_NAMES_FILE)', () => {
    const names = readFileSync(ownNames, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'));
    expect(names.length).toBeGreaterThan(0);
    const dir = makeRepo({ 'names.txt': `${names.join('\n')}\n` });
    const { status, output } = runCheck(dir, [], ownNames);
    expect(status).toBe(1);
    const lines = findings(output)
      .filter((f) => f.rule === 'private-name')
      .map((f) => f.line);
    expect([...new Set(lines)].sort((a, b) => a - b)).toEqual(names.map((_, index) => index + 1));
    expect(output).toContain(`private names checked: ${names.length}`);
  });
});

describe('pre-commit hook', () => {
  function repoWithHook() {
    const dir = makeRepo({ 'ok.txt': 'fine\n' });
    mkdirSync(join(dir, 'scripts'));
    mkdirSync(join(dir, '.githooks'));
    copyFileSync(script, join(dir, 'scripts', 'check-public-safe.mjs'));
    copyFileSync(hook, join(dir, '.githooks', 'pre-commit'));
    chmodSync(join(dir, '.githooks', 'pre-commit'), 0o755);
    git(dir, 'add', '-A');
    return dir;
  }

  function commitWithHook(dir, names = undefined) {
    return spawnSync(
      'git',
      ['-c', 'core.hooksPath=.githooks', '-c', 'user.name=Test', '-c', 'user.email=test@example.com',
        'commit', '-q', '-m', 'test'],
      { cwd: dir, encoding: 'utf8', env: cleanEnv(names) },
    );
  }

  it('checks the private names when PUBLIC_SAFE_NAMES_FILE is set, and only then', () => {
    const dir = repoWithHook();
    expect(commitWithHook(dir).status).toBe(0);
    writeFileSync(join(dir, 'notes.txt'), 'as the zebra fox product repo does\n');
    git(dir, 'add', 'notes.txt');
    const blocked = commitWithHook(dir, standIn());
    expect(blocked.status).not.toBe(0);
    expect(`${blocked.stdout}${blocked.stderr}`).toContain('notes.txt:1: private-name');
    expect(git(dir, 'rev-list', '--count', 'HEAD').trim()).toBe('1');
    expect(commitWithHook(dir).status).toBe(0);
  });

  it('is in the repo and executable', () => {
    expect(existsSync(hook)).toBe(true);
    const mode = git(repoRoot, 'ls-files', '-s', '.githooks/pre-commit').split(' ')[0];
    expect(mode).toBe('100755');
  });

  it('blocks a commit that leaks and allows a clean one', () => {
    const dir = repoWithHook();
    expect(commitWithHook(dir).status).toBe(0);
    writeFileSync(join(dir, 'leak.txt'), materialize(rawFixture('github-token.txt')));
    git(dir, 'add', 'leak.txt');
    const blocked = commitWithHook(dir);
    expect(blocked.status).not.toBe(0);
    expect(`${blocked.stdout}${blocked.stderr}`).toContain('leak.txt:2: github-token');
    expect(git(dir, 'rev-list', '--count', 'HEAD').trim()).toBe('1');
  });
});
