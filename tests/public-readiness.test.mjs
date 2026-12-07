// Tests for scripts/public-readiness.mjs (story 101.16). Every case runs the real script in a throwaway git repo,
// with a stub `gh` that answers from a JSON file and logs each call, a stub `gitleaks` when a case wants one, and the
// real npm behind a logging stub. PATH holds only the stub folder, so no real gh or gitleaks is ever reached and
// nothing goes over the network.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(repoRoot, 'scripts', 'public-readiness.mjs');
const NAMES_VARIABLE = 'PUBLIC_SAFE_NAMES_FILE';
const SLUG = 'example-org/fixture-kit';
const LEAK = 'Zebra Fox Product';
const FAKE_TOKEN = `ghp_${'a1B2'.repeat(9)}`;

const tempDirs = [];
const scratch = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function which(command) {
  const result = spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' });
  return result.status === 0 ? realpathSync(result.stdout.trim()) : undefined;
}

// The stub folder: git and node linked in, gh and npm as logging stubs, gitleaks only when asked.
function stubBin({ gitleaks } = {}) {
  const bin = scratch('readiness-bin-');
  symlinkSync(which('git'), join(bin, 'git'));
  symlinkSync(process.execPath, join(bin, 'node'));
  const stub = (name, body) => {
    writeFileSync(join(bin, name), `#!${process.execPath}\n${body}`);
    chmodSync(join(bin, name), 0o755);
  };
  const log = `const fs = require('node:fs');
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ tool: process.argv[1].split('/').pop(), args: process.argv.slice(2) }) + '\\n');
`;
  stub('gh', `${log}
const args = process.argv.slice(2);
const endpoint = args[args.length - 1];
const [path, query = ''] = endpoint.split('?');
const page = Number(new URLSearchParams(query).get('page') ?? '1');
const data = JSON.parse(fs.readFileSync(process.env.STUB_GH_DATA, 'utf8'));
if (!Object.hasOwn(data, path)) { process.stderr.write('gh: Not Found (HTTP 404)\\n'); process.exit(1); }
const answer = data[path];
if (answer && answer.__raw !== undefined) { process.stdout.write(answer.__raw); process.exit(0); }
if (answer && answer.__http !== undefined) { process.stderr.write('gh: secret text from the server (HTTP ' + answer.__http + ')\\n'); process.exit(1); }
process.stdout.write(JSON.stringify(Array.isArray(answer) && page > 1 ? [] : answer));
`);
  stub('npm', `${log}
const r = require('node:child_process').spawnSync(process.execPath, [${JSON.stringify(which('npm'))}, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
`);
  if (gitleaks) {
    stub('gitleaks', `${log}
const args = process.argv.slice(2);
if (args[0] === 'version') { process.stdout.write('8.21.2\\n'); process.exit(0); }
const out = args[args.indexOf('--report-path') + 1];
fs.writeFileSync(out, process.env.STUB_GITLEAKS_REPORT ?? '[]');
`);
  }
  return bin;
}

function cleanEnv(extra) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_') || key.startsWith('npm_')) delete env[key];
  delete env[NAMES_VARIABLE];
  return { ...env, ...extra };
}

function git(cwd, ...args) {
  const result = spawnSync('git', ['-c', 'init.defaultBranch=main', '-c', 'user.name=Test', '-c',
    'user.email=test@example.com', ...args], { cwd, encoding: 'utf8', env: cleanEnv() });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function write(dir, files) {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) {
      rmSync(join(dir, path));
      continue;
    }
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

function commit(dir, files, message) {
  write(dir, files);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', message);
  return git(dir, 'rev-parse', 'HEAD');
}

const PACKAGE = {
  name: 'fixture-kit',
  version: '1.0.0',
  license: 'MIT',
  repository: { type: 'git', url: `git+https://github.com/${SLUG}.git` },
  files: ['bin/', 'src/', 'kit/'],
  scripts: { prepack: "node -e \"require('fs').writeFileSync('PREPACK_RAN', '')\"" },
};

// A repo whose first commit holds the stand-in private name and whose second removes it (when `leak`).
function makeRepo({ leak = false } = {}) {
  const dir = scratch('readiness-repo-');
  git(dir, 'init', '-q');
  const files = {
    'package.json': `${JSON.stringify(PACKAGE, null, 2)}\n`,
    'README.md': '# fixture\n',
    LICENSE: 'MIT\n',
    'bin/fixture.mjs': 'console.log(1);\n',
    'kit/a.md': leak ? `Made for ${LEAK}.\n` : 'Made for everyone.\n',
  };
  const first = commit(dir, files, 'first commit');
  const head = leak ? commit(dir, { 'kit/a.md': 'Made for everyone.\n' }, 'second commit') : first;
  return { dir, first, head };
}

function namesFile(text = `# stand-in\n${LEAK}\n`) {
  const file = join(scratch('readiness-names-'), 'names.txt');
  writeFileSync(file, text);
  return file;
}

const ACTIVE_MAIN = {
  id: 1, target: 'branch', enforcement: 'active', bypass_actors: [],
  conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
  rules: [
    { type: 'pull_request', parameters: { required_approving_review_count: 1, require_code_owner_review: true } },
    { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: true, required_status_checks: [{ context: 'ci-ok' }] } },
    { type: 'non_fast_forward' },
    { type: 'deletion' },
  ],
};
const ACTIVE_TAGS = {
  id: 2, target: 'tag', enforcement: 'active', bypass_actors: [{ actor_type: 'RepositoryRole', actor_id: 5 }],
  conditions: { ref_name: { include: ['refs/tags/v*'], exclude: [] } },
  rules: [{ type: 'creation' }, { type: 'update' }, { type: 'deletion' }],
};

// What GitHub answers for a clean repo with every setting set; `changes` replaces or (null) removes endpoints.
function githubData(head, changes = {}) {
  const base = `repos/${SLUG}`;
  const data = {
    [base]: {
      description: 'Rules and scripts.', homepage: '', topics: ['kit'], has_wiki: false,
      security_and_analysis: { secret_scanning: { status: 'enabled' }, secret_scanning_push_protection: { status: 'enabled' } },
    },
    [`${base}/branches`]: [{ name: 'main', commit: { sha: head } }],
    [`${base}/tags`]: [],
    [`${base}/pulls`]: [],
    [`${base}/issues`]: [],
    [`${base}/issues/comments`]: [],
    [`${base}/pulls/comments`]: [],
    [`${base}/releases`]: [],
    [`${base}/actions/permissions/fork-pr-contributor-approval`]: { approval_policy: 'all_external_contributors' },
    [`${base}/actions/permissions/workflow`]: { default_workflow_permissions: 'read', can_approve_pull_request_reviews: false },
    [`${base}/actions/permissions`]: { enabled: true, allowed_actions: 'selected', sha_pinning_required: true },
    [`${base}/actions/permissions/selected-actions`]: { github_owned_allowed: true, verified_allowed: false, patterns_allowed: [] },
    [`${base}/rulesets`]: [{ id: 1 }, { id: 2 }],
    [`${base}/rulesets/1`]: ACTIVE_MAIN,
    [`${base}/rulesets/2`]: ACTIVE_TAGS,
    [`${base}/private-vulnerability-reporting`]: { enabled: true },
    'orgs/example-org': { two_factor_requirement_enabled: true },
  };
  for (const [key, value] of Object.entries(changes)) {
    const path = key.startsWith('orgs/') ? key : `${base}${key}`;
    if (value === null) delete data[path];
    else data[path] = value;
  }
  return data;
}

function run(dir, { data, names = namesFile(), gitleaks = true, gitleaksReport, args = [], env = {} } = {}) {
  const bin = stubBin({ gitleaks });
  const work = scratch('readiness-stub-');
  const log = join(work, 'log.jsonl');
  writeFileSync(log, '');
  const dataFile = join(work, 'gh.json');
  writeFileSync(dataFile, JSON.stringify(data ?? {}));
  const extra = { PATH: bin, STUB_LOG: log, STUB_GH_DATA: dataFile, ...env };
  if (names !== null) extra[NAMES_VARIABLE] = names;
  if (gitleaksReport !== undefined) extra.STUB_GITLEAKS_REPORT = JSON.stringify(gitleaksReport);
  const result = spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8', env: cleanEnv(extra), timeout: 60000 });
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const output = `${result.stdout}${result.stderr}`;
  const lines = result.stdout.trim().split('\n');
  return { status: result.status, output, last: lines[lines.length - 1], calls };
}

const problems = (output) => output.split('\n').filter((line) => line.includes('PROBLEM: '));

beforeAll(() => {
  expect(which('git')).toBeTruthy();
  expect(which('npm')).toBeTruthy();
});

describe('public-readiness: a clean repo with every setting set', () => {
  it('prints READY with the approved words and exits 0', () => {
    const { dir, head } = makeRepo();
    const result = run(dir, { data: githubData(head) });
    expect(problems(result.output)).toEqual([]);
    expect(result.last).toBe(
      'public-readiness: READY for what this script reads; see the list "Not read" above — nothing private found in ' +
        '1 commits, 1 messages, 0 pull requests and issues, the npm package (5 files); every setting in RELEASING.md is set.',
    );
    expect(result.status).toBe(0);
  });

  it('M8: lists what GitHub holds that it never reads, in every report, READY or not', () => {
    const notRead = [
      'Not read: check by hand before going public',
      '  - the edit history of pull request, issue and comment texts (GitHub keeps each earlier version)',
      '  - commits a branch was force-pushed away from, which GitHub still serves by id',
      '  - GitHub Actions run logs and artifacts',
      '  - commit comments',
      "  - review comments' diff hunks",
      '  - labels and milestones',
      '  - discussions',
      '  - the wiki and its history',
      '  - release asset files',
    ].join('\n');
    const { dir, head } = makeRepo();
    expect(run(dir, { data: githubData(head) }).output).toContain(notRead);
    const leaky = makeRepo({ leak: true });
    const result = run(leaky.dir, { data: githubData(leaky.head) });
    expect(result.status).toBe(1);
    expect(result.output).toContain(notRead);
  });
});

describe('public-readiness: DW-1, every commit and message of every ref', () => {
  it('a private name in an old commit that a later commit removed: exit 1, the commit named, never the text', () => {
    const { dir, first, head } = makeRepo({ leak: true });
    const result = run(dir, { data: githubData(head) });
    expect(result.status).toBe(1);
    expect(result.last).toMatch(/^public-readiness: NOT READY — \d+ problems; nothing was changed\.$/);
    expect(problems(result.output).some((line) => line.includes(`commit ${first}`) && line.includes('private-name'))).toBe(true);
    expect(problems(result.output).some((line) => line.includes(`commit ${head}:`))).toBe(false);
    expect(result.output.toLowerCase()).not.toContain('zebra');
  });

  it('a private name only on a tag GitHub has, off main, is found', () => {
    const { dir, head } = makeRepo();
    git(dir, 'checkout', '-q', '-b', 'side');
    const side = commit(dir, { 'kit/b.md': `${LEAK}\n` }, 'side commit');
    git(dir, 'checkout', '-q', 'main');
    git(dir, 'branch', '-q', '-D', 'side');
    const result = run(dir, { data: githubData(head, { '/tags': [{ name: 'v0.1.0', commit: { sha: side } }] }) });
    expect(result.status).toBe(1);
    expect(problems(result.output).some((line) => line.includes(`commit ${side}`))).toBe(true);
  });

  it('a private name in a commit message is found, naming the commit', () => {
    const { dir } = makeRepo();
    const head = commit(dir, { 'kit/c.md': 'c\n' }, `Ported from ${LEAK}`);
    const result = run(dir, { data: githubData(head) });
    expect(result.status).toBe(1);
    expect(problems(result.output).some((line) => line.includes(`the message of commit ${head.slice(0, 12)}`))).toBe(true);
    expect(result.output.toLowerCase()).not.toContain('zebra');
  });

  it('a branch GitHub has whose commit is not in this checkout is a problem: fetch and run again', () => {
    const { dir, head } = makeRepo();
    const absent = 'f'.repeat(40);
    const data = githubData(head, { '/branches': [{ name: 'main', commit: { sha: head } }, { name: 'old', commit: { sha: absent } }] });
    const result = run(dir, { data });
    expect(result.status).toBe(1);
    expect(problems(result.output).some((line) => line.includes(`branch 2 of 2 on GitHub points at commit ${absent}`))).toBe(true);
  });
});

describe('public-readiness: DW-2, the text GitHub holds', () => {
  const textCase = (title, changes, expected) =>
    it(title, () => {
      const { dir, head } = makeRepo();
      const result = run(dir, { data: githubData(head, changes(head)) });
      expect(result.status).toBe(1);
      expect(problems(result.output).some((line) => line.includes(expected))).toBe(true);
      expect(result.output.toLowerCase()).not.toContain('zebra');
    });

  textCase('a private name in a pull request body: exit 1, the pull request number only', (head) => ({
    '/pulls': [{ number: 7, title: 'Fix', body: `Copied from ${LEAK}.`, head: { sha: head, ref: 'fix', label: 'o:fix' } }],
    '/pulls/7/reviews': [],
  }), 'pull request #7 (title and body): private-name');
  textCase('a private name in a review comment', (head) => ({
    '/pulls/comments': [{ body: LEAK, path: 'a.md', pull_request_url: `https://api.github.com/repos/${SLUG}/pulls/3` }],
  }), 'a review comment on pull request #3: private-name');
  textCase('a private name in a review', (head) => ({
    '/pulls': [{ number: 4, title: 'x', body: '', head: { sha: head, ref: 'x' } }],
    '/pulls/4/reviews': [{ body: `see ${LEAK}` }],
  }), 'a review on pull request #4: private-name');
  textCase('a private name in an issue', () => ({ '/issues': [{ number: 9, title: LEAK, body: null }] }), 'issue #9: private-name');
  textCase('a private name in an issue comment', () => ({
    '/issues/comments': [{ body: LEAK, issue_url: `https://api.github.com/repos/${SLUG}/issues/11` }],
  }), 'a comment on issue or pull request #11: private-name');
  textCase('a private name in a release', () => ({ '/releases': [{ name: 'v1', tag_name: 'v1', body: LEAK }] }),
    'release 1 of 1: private-name');
  textCase('a private name in a branch name', (head) => ({
    '/branches': [{ name: 'main', commit: { sha: head } }, { name: 'zebra-fox-product-port', commit: { sha: head } }],
  }), 'the name of branch 2 of 2 on GitHub: private-name');
  textCase('a token in a pull request title is found and never printed', (head) => ({
    '/pulls': [{ number: 5, title: FAKE_TOKEN, body: '', head: { sha: head, ref: 'x' } }],
    '/pulls/5/reviews': [],
  }), 'pull request #5 (title and body): github-token');
  textCase('a huge pull request body is not scanned: read it by eye', (head) => ({
    '/pulls': [{ number: 6, title: 'x', body: `\u001b[2J${'a'.repeat(1_000_001)}`, head: { sha: head, ref: 'x' } }],
    '/pulls/6/reviews': [],
  }), 'pull request #6 (title and body): larger than 1000000 characters; read it by eye');

  it('a GitHub answer that is not JSON fails closed, with no server text printed', () => {
    const { dir, head } = makeRepo();
    const result = run(dir, { data: githubData(head, { '/issues': { __raw: '<html>Moved: zebra</html>' } }) });
    expect(result.status).toBe(1);
    expect(problems(result.output).some((line) => line.includes('cannot read the issues from GitHub: GitHub answered something that is not JSON'))).toBe(true);
    expect(result.output).not.toContain('html');
  });
});

describe('public-readiness: DW-3, the npm package', () => {
  it('lists the files that would ship; a file outside the expected list and a leak in a packed file are problems', () => {
    const { dir } = makeRepo();
    const head = commit(dir, {
      'package.json': `${JSON.stringify({ ...PACKAGE, files: [...PACKAGE.files, 'docs/'] }, null, 2)}\n`,
      'docs/notes.md': 'notes\n',
      'src/x.mjs': `// ${LEAK}\n`,
    }, 'more files');
    const result = run(dir, { data: githubData(head) });
    expect(result.status).toBe(1);
    const found = problems(result.output);
    expect(found.some((line) => line.includes('docs/notes.md: not one of bin/, src/, kit/'))).toBe(true);
    expect(found.some((line) => line.includes('package file src/x.mjs:1: private-name'))).toBe(true);
    expect(result.output).toContain('7 file(s) would ship');
    expect(result.output.toLowerCase()).not.toContain('zebra');
  });

  it('runs npm pack --dry-run --json --ignore-scripts only: the prepack script never runs', () => {
    const { dir, head } = makeRepo();
    const result = run(dir, { data: githubData(head) });
    const npmCalls = result.calls.filter((call) => call.tool === 'npm');
    expect(npmCalls.map((call) => call.args)).toEqual([['pack', '--dry-run', '--json', '--ignore-scripts']]);
    expect(existsSync(join(dir, 'PREPACK_RAN'))).toBe(false);
  });
});

describe('public-readiness: DW-4, gitleaks', () => {
  it('without gitleaks the report says so and the run can never be READY', () => {
    const { dir, head } = makeRepo();
    const result = run(dir, { data: githubData(head), gitleaks: false });
    expect(result.status).toBe(1);
    expect(problems(result.output)).toEqual([expect.stringContaining('gitleaks is not installed')]);
    expect(result.last).toBe('public-readiness: NOT READY — 1 problems; nothing was changed.');
  });

  it('with gitleaks, its findings over the same commits are counted and printed without the secret', () => {
    const { dir, head } = makeRepo();
    const report = [{ RuleID: 'github-pat', Commit: head, File: 'kit/zebra.md', Secret: FAKE_TOKEN, Match: FAKE_TOKEN }];
    const result = run(dir, { data: githubData(head), gitleaksReport: report });
    expect(result.status).toBe(1);
    expect(problems(result.output)).toEqual([`  PROBLEM: gitleaks: commit ${head}: github-pat`]);
    expect(result.output).toContain('1 gitleaks finding(s)');
    expect(result.output).not.toContain(FAKE_TOKEN);
    const call = result.calls.find((c) => c.tool === 'gitleaks' && c.args[0] === 'git');
    expect(call.args).toContain('--redact');
    expect(call.args).toContain(`--log-opts=${head}`);
  });
});

describe('public-readiness: DW-5, the settings checklist', () => {
  it('lists each setting as set, not set or check by hand', () => {
    const { dir, head } = makeRepo();
    const data = githubData(head, {
      '': { has_wiki: true, security_and_analysis: { secret_scanning: { status: 'enabled' }, secret_scanning_push_protection: { status: 'disabled' } } },
      '/actions/permissions/workflow': { default_workflow_permissions: 'write', can_approve_pull_request_reviews: false },
      '/rulesets/1': { ...ACTIVE_MAIN, bypass_actors: [{ actor_type: 'OrganizationAdmin' }] },
      '/rulesets': [{ id: 1 }],
      '/private-vulnerability-reporting': { __http: 403 },
      '/actions/permissions': { enabled: true, allowed_actions: 'selected' },
      'orgs/example-org': {},
      '/actions/permissions/fork-pr-contributor-approval': { __http: 422 },
    });
    const result = run(dir, { data });
    expect(result.status).toBe(1);
    const out = result.output;
    expect(out).toContain('  Actions: approval for workflow runs from all outside contributors: check by hand right after the repo is made public (GitHub shows it only for a public repo)');
    expect(out).toContain('PROBLEM: Actions: the default workflow token is read-only: not set (it can write)');
    expect(out).toContain('  Actions: may not create or approve pull requests: set');
    expect(out).toContain('PROBLEM: Actions: only actions from GitHub, pinned by commit: check by hand');
    expect(out).toContain('PROBLEM: Ruleset on main: not set (missing: an empty bypass list)');
    expect(out).toContain('PROBLEM: Ruleset on v* tags: not set (no active tag ruleset covers v*)');
    expect(out).toContain('  Secret scanning: set');
    expect(out).toContain('PROBLEM: Push protection: not set (off)');
    expect(out).toContain('PROBLEM: Private vulnerability reporting: check by hand (the API did not answer (GitHub answered HTTP 403))');
    expect(out).toContain('PROBLEM: Wiki off: not set (the wiki is on)');
    expect(out).toContain('PROBLEM: Two-factor authentication required for every member: check by hand');
    expect(out).toContain('settings: 8 not set or to check by hand');
    expect(out).toContain('nothing private found');
    expect(out).not.toContain('secret text from the server');
  });
});

describe('public-readiness: DW-6, no verdict without the names', () => {
  it('without PUBLIC_SAFE_NAMES_FILE: exit 2, no verdict, nothing read from GitHub', () => {
    const { dir, head } = makeRepo();
    const result = run(dir, { data: githubData(head), names: null });
    expect(result.status).toBe(2);
    expect(result.output).toContain('PUBLIC_SAFE_NAMES_FILE is not set');
    expect(result.output).not.toMatch(/READY/);
    expect(result.calls).toEqual([]);
  });

  it('a names file that is missing or holds no names: exit 2, no verdict', () => {
    const { dir, head } = makeRepo();
    for (const names of [join(scratch('readiness-none-'), 'absent.txt'), namesFile('# only a comment\n\n')]) {
      const result = run(dir, { data: githubData(head), names });
      expect(result.status).toBe(2);
      expect(result.output).not.toMatch(/READY/);
    }
  });

  it('a bad argument: exit 2', () => {
    const { dir, head } = makeRepo();
    expect(run(dir, { data: githubData(head), args: ['--repo', 'not a slug'] }).status).toBe(2);
    expect(run(dir, { data: githubData(head), args: ['--push'] }).status).toBe(2);
  });

  it('never prints a name from the file or a token from the environment', () => {
    const { dir, head } = makeRepo({ leak: true });
    const result = run(dir, { data: githubData(head), env: { GH_TOKEN: FAKE_TOKEN, GITHUB_TOKEN: FAKE_TOKEN } });
    expect(result.status).toBe(1);
    expect(result.last).toMatch(/^public-readiness: NOT READY — /);
    expect(result.output).not.toContain(FAKE_TOKEN);
    expect(result.output.toLowerCase()).not.toMatch(/zebra|fox ?product/);
  });
});

describe('public-readiness: DW-7, it changes nothing', () => {
  it('only GET requests to GitHub, and the repo refs, index and working tree are unchanged', () => {
    const { dir, head } = makeRepo({ leak: true });
    git(dir, 'tag', '-a', 'v1.0.0', '-m', 'v1.0.0');
    const state = () => [
      git(dir, 'for-each-ref', '--format=%(refname) %(objectname)'),
      git(dir, 'status', '--porcelain', '--ignored'),
      git(dir, 'rev-parse', 'HEAD'),
      git(dir, 'stash', 'list'),
    ];
    const before = state();
    const data = githubData(head, {
      '/pulls': [{ number: 2, title: 'x', body: 'y', head: { sha: head, ref: 'x' } }],
      '/pulls/2/reviews': [],
    });
    const result = run(dir, { data, gitleaksReport: [] });
    expect(result.status).toBe(1);
    expect(state()).toEqual(before);
    const ghCalls = result.calls.filter((call) => call.tool === 'gh');
    expect(ghCalls.length).toBeGreaterThan(10);
    for (const { args } of ghCalls) {
      expect(args.slice(0, 3)).toEqual(['api', '--method', 'GET']);
      expect(args.filter((arg) => /^(?:-X|--method|-f|-F|--field|--raw-field|--input)$/.test(arg))).toEqual(['--method']);
    }
    expect(result.calls.every((call) => ['gh', 'npm', 'gitleaks'].includes(call.tool))).toBe(true);
  });
});
