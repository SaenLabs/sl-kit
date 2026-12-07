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
// Exit codes: vitest's own; 1 when vitest could not start or was stopped by a signal; 2 for a missing or unknown
// group, or vitest not installed.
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
};

// The group that runs every test file the named groups do not list.
export const CATCH_ALL = 'rest';

export function groupNames(groups = GROUPS) {
  return [...Object.keys(groups), CATCH_ALL];
}

// The arguments after `vitest run` for one group, or undefined for a name that is not a group.
export function vitestArgs(name, groups = GROUPS) {
  if (name === CATCH_ALL) return Object.values(groups).flat().flatMap((file) => ['--exclude', file]);
  return Object.hasOwn(groups, name) ? [...groups[name]] : undefined;
}

function main(argv) {
  if (argv.length === 1 && argv[0] === '--list') {
    process.stdout.write(`${groupNames().join('\n')}\n`);
    return 0;
  }
  const args = argv.length === 1 ? vitestArgs(argv[0]) : undefined;
  if (!args) {
    process.stderr.write(`usage: node scripts/test-group.mjs <group> | --list\ngroups: ${groupNames().join(', ')}\n`);
    return 2;
  }
  const vitest = join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs');
  if (!existsSync(vitest)) {
    process.stderr.write('test-group: vitest is not installed; run npm ci first\n');
    return 2;
  }
  const r = spawnSync(process.execPath, [vitest, 'run', ...args], { cwd: repoRoot, stdio: 'inherit' });
  if (r.error) {
    process.stderr.write(`test-group: vitest could not start: ${r.error.message}\n`);
    return 1;
  }
  if (r.status === null) {
    process.stderr.write(`test-group: vitest was stopped by ${r.signal}\n`);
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
