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
// Exit codes: vitest's own; 1 when a named group lists a file that does not exist, or vitest could not start or was
// stopped by a signal; 2 for a missing or unknown group, or vitest not installed.
//
// Importing this file runs nothing. It exports main and SYSTEM too (the root, the groups, vitest's path, the output
// and the spawn), for tests/workflows.test.mjs, which runs main on a throwaway root.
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
  const r = system.spawn(process.execPath, [system.vitest, 'run', ...args], { cwd: system.root, stdio: 'inherit' });
  if (r.error) {
    system.err(`test-group: vitest could not start: ${r.error.message}\n`);
    return 1;
  }
  if (r.status === null) {
    system.err(`test-group: vitest was stopped by ${r.signal}\n`);
    return 1;
  }
  return r.status;
}

function startedAsScript() {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedAsScript()) process.exitCode = main(process.argv.slice(2));
