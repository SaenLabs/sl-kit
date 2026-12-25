#!/usr/bin/env node
// test-group.mjs: runs one group of the test suite. CI and the release workflow run one job per group side by side,
// so each job ends within its time limit; `npm test` still runs every file in one go.
//
//   node scripts/test-group.mjs <group>    runs that group's test files with vitest and exits with vitest's code
//   node scripts/test-group.mjs --list     prints the group names, one per line
//
// Each named group lists its test files by path; the groups are sized by how long their files take. The last group,
// `rest`, runs every test file that no named group lists (vitest's include minus an --exclude for each listed file),
// so a new test file runs there without a change here. tests/workflows.test.mjs asks vitest which files each group
// selects and fails unless every test file runs in exactly one group, and unless the test matrix of ci.yml and of
// release.yml lists exactly these groups.
//
// A named group that lists a file that is not on disk stops before vitest starts: `test-group: <group> lists <file>,
// which does not exist` for each such file, exit 1 (vitest would run the files that are there and exit 0, so a typo
// or a deleted file would drop its tests from the group without a word). A run of `rest` that selects no file ends
// with vitest's own "No test files found", exit 1; the script adds nothing to that.
//
// The time limit (story 119.10): the workflow passes the job's timeout-minutes as TEST_GROUP_LIMIT_MINUTES. After
// vitest ends, the script prints `test-group: <group> ran <m> min, within 60% of <limit>`, or, when the group ran
// longer than 60% of the limit, `test-group: <group> ran <m> min, over 60% of <limit>` and exits 1 even though vitest
// was green, so a group that grows is split long before the job's own limit cancels it. Unset (a run by hand), no
// limit applies and no line is printed.
//
// Exit codes: vitest's own; 1 when a named group lists a file that does not exist, vitest could not start or was
// stopped by a signal, or a green group ran over 60% of its limit; 2 for a missing or unknown group, vitest not
// installed, or a TEST_GROUP_LIMIT_MINUTES that is not a whole number of minutes from 1 to 360.
//
// Importing this file runs nothing. It exports main and SYSTEM too (the root, the groups, vitest's path, the output,
// the spawn, the env and the clock), for tests/workflows.test.mjs, which runs main on a throwaway root.
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

// Group name -> the test files it runs, as paths from the repo root.
export const GROUPS = {
  'full-check': ['tests/kit/process-kit-full-check.test.mjs'],
  'run-ledger': ['tests/kit/process-kit-run-ledger.test.mjs'],
  'command-guard': ['tests/kit/process-kit-command-guard.test.mjs'],
  'fix-lane-and-turn': ['tests/kit/process-kit-fix-lane-check.test.mjs', 'tests/kit/process-kit-turn.test.mjs'],
  // The slowest files `rest` held (rest ran 17 of CI's 20 minutes on f741c46): split into two groups by their CI
  // times, so each group, and `rest`, runs about 16 minutes of file time, under 60% of the job's limit (119.10).
  'slow-a': [
    'tests/kit/process-kit-agent-start-guard.test.mjs',
    'tests/kit/process-kit-batch-check.test.mjs',
    'tests/kit/process-kit-broker-lend.test.mjs',
    'tests/kit/process-kit-chain-links.test.mjs',
    'tests/kit/process-kit-check-gate-batch.test.mjs',
    'tests/kit/process-kit-command-guard-approvals.test.mjs',
    'tests/kit/process-kit-full-check-time.test.mjs',
    'tests/kit/process-kit-local-gate.test.mjs',
    'tests/kit/process-kit-opt-in.test.mjs',
    'tests/kit/process-kit-release-report-check.test.mjs',
    'tests/kit/process-kit-release-report.test.mjs',
    'tests/kit/process-kit-session-pair.test.mjs',
    'tests/kit/process-kit-slow-guard-1-8-8.test.mjs',
    'tests/kit/process-kit-story-db.test.mjs',
    'tests/public-readiness.test.mjs',
  ],
  'slow-b': [
    'tests/kit/process-kit-agent-lock-ready.test.mjs',
    'tests/kit/process-kit-agent-lock.test.mjs',
    'tests/kit/process-kit-broker-aged.test.mjs',
    'tests/kit/process-kit-broker-names.test.mjs',
    'tests/kit/process-kit-broker.test.mjs',
    'tests/kit/process-kit-drive-fixes.test.mjs',
    'tests/kit/process-kit-drive.test.mjs',
    'tests/kit/process-kit-full-check-plan.test.mjs',
    'tests/kit/process-kit-full-check-results.test.mjs',
    'tests/kit/process-kit-merge-story.test.mjs',
    'tests/kit/process-kit-owner-away.test.mjs',
    'tests/kit/process-kit-pair-guard.test.mjs',
    'tests/kit/process-kit-parallel-suite.test.mjs',
    'tests/kit/process-kit-session-guard.test.mjs',
    'tests/kit/process-kit-slow-approvals-1-8-6.test.mjs',
    'tests/kit/process-kit-slow-approvals-1-8-7.test.mjs',
  ],
  // The speed budgets (real wall-clock times): its own CI job, and left out of `rest`, which the batch merge's unit run
  // uses, so a loaded shared machine cannot turn a batch merge red by chance.
  budget: ['tests/kit/process-kit-speed-budget.test.mjs'],
};

// The group that runs every test file the named groups do not list.
export const CATCH_ALL = 'rest';

// Everything main asks of the system. A test passes its own.
export const SYSTEM = Object.freeze({
  root: repoRoot,
  groups: GROUPS,
  vitest: join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs'),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  spawn: (command, args, options) => spawnSync(command, args, options),
  env: process.env,
  now: () => Date.now(),
});

export function groupNames(groups = GROUPS) {
  return [...Object.keys(groups), CATCH_ALL];
}

// The arguments after `vitest run` for one group, or undefined for a name that is not a group.
export function vitestArgs(name, groups = GROUPS) {
  if (name === CATCH_ALL) return Object.values(groups).flat().flatMap((file) => ['--exclude', file]);
  return Object.hasOwn(groups, name) ? [...groups[name]] : undefined;
}

// The files a named group lists that are not on disk under `root`, in the group's order; none for `rest`.
export function missingFiles(name, groups = GROUPS, root = repoRoot) {
  return Object.hasOwn(groups, name) ? groups[name].filter((file) => !existsSync(join(root, file))) : [];
}

export function main(argv, system = SYSTEM) {
  if (argv.length === 1 && argv[0] === '--list') {
    system.out(`${groupNames(system.groups).join('\n')}\n`);
    return 0;
  }
  const args = argv.length === 1 ? vitestArgs(argv[0], system.groups) : undefined;
  if (!args) {
    system.err(`usage: node scripts/test-group.mjs <group> | --list\ngroups: ${groupNames(system.groups).join(', ')}\n`);
    return 2;
  }
  const missing = missingFiles(argv[0], system.groups, system.root);
  for (const file of missing) system.err(`test-group: ${argv[0]} lists ${file}, which does not exist\n`);
  if (missing.length > 0) return 1;
  if (!existsSync(system.vitest)) {
    system.err('test-group: vitest is not installed; run npm ci first\n');
    return 2;
  }
  const limit = limitOf(system.env ?? {});
  if (limit === null) {
    system.err(`test-group: TEST_GROUP_LIMIT_MINUTES must be a whole number of minutes from 1 to ${MAX_LIMIT}\n`);
    return 2;
  }
  const now = system.now ?? Date.now;
  const started = now();
  const r = system.spawn(process.execPath, [system.vitest, 'run', ...args], { cwd: system.root, stdio: 'inherit' });
  if (r.error) {
    system.err(`test-group: vitest could not start: ${r.error.message}\n`);
    return 1;
  }
  if (r.status === null) {
    system.err(`test-group: vitest was stopped by ${r.signal}\n`);
    return 1;
  }
  if (limit === undefined) return r.status;
  const minutes = (now() - started) / 60000;
  const over = minutes > SHARE * limit;
  const line = `test-group: ${argv[0]} ran ${minutes.toFixed(1)} min, ${over ? 'over' : 'within'} 60% of ${limit}\n`;
  if (over) system.err(line);
  else system.out(line);
  return r.status === 0 && over ? 1 : r.status;
}

// The share of the job's limit a group may run (story 119.10): a group past it fails its job, so a slow group is
// split before the job's own limit cancels it.
export const SHARE = 0.6;
const MAX_LIMIT = 360;

// TEST_GROUP_LIMIT_MINUTES, the job's timeout-minutes as the workflow passes it: undefined when unset (a run by hand),
// null when it is not a whole number from 1 to MAX_LIMIT.
export function limitOf(env) {
  const text = env.TEST_GROUP_LIMIT_MINUTES;
  if (text === undefined || text === '') return undefined;
  if (!/^\d+$/.test(String(text))) return null;
  const minutes = Number(text);
  return minutes >= 1 && minutes <= MAX_LIMIT ? minutes : null;
}

function startedAsScript() {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedAsScript()) process.exitCode = main(process.argv.slice(2));
