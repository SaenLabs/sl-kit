// Rules for every GitHub Actions workflow in this repo. Pull requests from forks run CI, so a workflow must give
// them nothing to steal and no way to write: see CONTRIBUTING.md and the rules below. release.yml publishes to npm
// with trusted publishing, so it has rules of its own: a v* tag is its only trigger, no npm token exists anywhere,
// only the publish job gets an OIDC token, and that job stops unless the tag is on main and equals package.json's
// version (story 100.5). Both run the test suite as one job per test group (scripts/test-group.mjs), so every test
// file must run in exactly one group, and ci.yml ends with `ci-ok`, the one check a branch rule requires.
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { CATCH_ALL, GROUPS, groupNames, main as testGroupMain, vitestArgs } from '../scripts/test-group.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const workflowDir = join(repoRoot, '.github', 'workflows');

const FORBIDDEN_TRIGGERS = ['pull_request_target', 'workflow_run'];
const PINNED_ACTION = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.\/-]+@[0-9a-f]{40}$/;
const PINNED_IMAGE = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/;
// Values an outside author controls: the event payload (titles, bodies, branch and file names) and the head branch.
const UNTRUSTED_EXPRESSION = /\$\{\{[^}]*\b(github\.event\b|github\.head_ref\b)[^}]*\}\}/;
const SECRETS_EXPRESSION = /\$\{\{[^}]*\bsecrets\b[^}]*\}\}/;
const LEVELS = { none: 0, read: 1, write: 2 };

// The release rules.
const RELEASE = 'release.yml';
// A publish by any package manager, the npm stage command included.
const PUBLISH_RUN = /\b(?:npm|npx|pnpm|yarn)\b.*\bpublish\b/;
// Labels of GitHub-hosted runners. npm trusted publishing does not accept a self-hosted one.
const GITHUB_HOSTED = /^(?:ubuntu|windows|macos)-(?:latest|\d+(?:\.\d+)?)(?:-arm)?$/;
// A token in any form: the usual secret names, the variable setup-node's registry-url reads, an .npmrc auth line.
const TOKEN_TEXT = /NPM_TOKEN|NODE_AUTH_TOKEN|_authToken/;
const MIN_NODE = '22.14.0';
const MIN_NPM = '11.5.1';
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;
const INSTALL_NPM = /^npm install --global npm@(\d+\.\d+\.\d+)$/;
// The steps that must run before the publish, in the publish job, by name. The tests further down run each script.
const GUARDS = ['Install npm', 'Check the tools', 'Check the tag is on main', 'Check the tag matches package.json'];
// The step that looks on npm for this version first, and the only `if` the publish step may have: a version the
// maintainer already published by hand with this exact tarball is skipped, and the run passes.
const ON_NPM = { name: 'Check whether npm already has this version', id: 'on_npm' };
const PUBLISH_IF = "steps.on_npm.outputs.published != 'true'";
// The test step of the job that runs one test group per matrix job, and what that step's env must hold: the group
// name comes from the workflow's own matrix, never from event data.
const TEST_RUN = 'node scripts/test-group.mjs "$TEST_GROUP"';
const TEST_ENV = { TEST_GROUP: '${{ matrix.group }}' };
// The other checks, run once, in one job.
const CHECK_RUNS = ['npm ci', 'npm run check:public-safe', 'node .saen/process-kit-check.mjs', 'node bin/saenlabs-kit.mjs check'];
// ci.yml's aggregate job: its name is the check a branch rule requires, so it must stay exactly this.
const CI_OK = 'ci-ok';
const CI_OK_RESULTS = { RESULTS: "${{ join(needs.*.result, ' ') }}" };
// Scripts npm runs itself during `npm publish`: none may exist, so the job with the OIDC token runs no repo code.
// The GitHub environment the publish job runs in.
const RELEASE_ENVIRONMENT = 'npm';
// ci.yml's concurrency group must hold the ref, so runs of different branches and pull requests never cancel each other.
const REF_IN_GROUP = /\$\{\{\s*github\.ref\s*\}\}/;
const CI_TIMEOUT = 20;
const PUBLISH_LIFECYCLE = ['prepublish', 'prepublishOnly', 'prepack', 'prepare', 'postpack', 'publish', 'postpublish'];

function triggersOf(workflow) {
  const on = workflow.on;
  if (typeof on === 'string') return { [on]: null };
  if (Array.isArray(on)) return Object.fromEntries(on.map((name) => [name, null]));
  return on && typeof on === 'object' ? on : {};
}

function jobsOf(workflow) {
  return workflow.jobs && typeof workflow.jobs === 'object' ? Object.entries(workflow.jobs) : [];
}

function stepsOf(job) {
  return Array.isArray(job?.steps) ? job.steps : [];
}

const publishes = (step) => typeof step?.run === 'string' && PUBLISH_RUN.test(step.run);
const jobPublishes = (job) => stepsOf(job).some(publishes);
const isAction = (step, name) => typeof step?.uses === 'string' && step.uses.startsWith(`${name}@`);
const needsOf = (job) => (typeof job?.needs === 'string' ? [job.needs] : Array.isArray(job?.needs) ? job.needs : []);
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const runsOf = (job) => stepsOf(job).map((step) => (typeof step?.run === 'string' ? step.run.trim() : step?.run));
const runsTests = (job) => runsOf(job).includes(TEST_RUN);
// A job or step that always counts: no `if` that could skip it and no `continue-on-error` that could hide its failure.
const counts = (item) => item?.if === undefined && item?.['continue-on-error'] === undefined;
const runsChecks = (job) => counts(job)
  && CHECK_RUNS.every((run) => stepsOf(job).some((step) => counts(step) && step.run?.trim?.() === run));

function atLeast(version, min) {
  const [a, b] = [version, min].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

// The rules only release.yml has. `add` takes a rule and where it broke.
function checkRelease(workflow, text, add) {
  const triggers = triggersOf(workflow);
  const push = triggers.push;
  const tagOnly = Object.keys(triggers).join(',') === 'push' && push && typeof push === 'object'
    && Object.keys(push).join(',') === 'tags' && sameJson(push.tags, ['v*']);
  if (!tagOnly) add('release-triggers', Object.keys(triggers).join(','));

  const jobs = jobsOf(workflow);
  for (const [jobName, job] of jobs) {
    if (typeof job?.['runs-on'] !== 'string' || !GITHUB_HOSTED.test(job['runs-on'])) add('release-runner', jobName);
  }

  if (TOKEN_TEXT.test(text)) add('release-no-token', 'a token name');
  for (const [jobName, job] of jobs) {
    for (const step of stepsOf(job)) {
      if (isAction(step, 'actions/setup-node') && step.with?.['registry-url'] !== undefined) {
        add('release-no-token', `${jobName}: registry-url`);
      }
    }
  }

  const publishSteps = jobs.flatMap(([jobName, job]) => stepsOf(job).filter(publishes).map((step) => [jobName, step]));
  if (publishSteps.length !== 1 || publishSteps[0][1].run.trim() !== 'npm publish') {
    add('release-publish', publishSteps.map(([jobName, step]) => `${jobName}: ${step.run.trim()}`).join('; ') || 'none');
  }

  for (const [jobName, job] of jobs) {
    const idToken = job?.permissions && typeof job.permissions === 'object' ? job.permissions['id-token'] : undefined;
    if (jobPublishes(job)) {
      if (!sameJson(job.permissions, { contents: 'read', 'id-token': 'write' })) add('release-id-token', jobName);
    } else if (idToken !== undefined && idToken !== 'none') {
      add('release-id-token', jobName);
    }
  }

  const publishJob = jobs.find(([, job]) => jobPublishes(job));
  if (!publishJob) return;
  const [jobName, job] = publishJob;
  const steps = stepsOf(job);
  const before = steps.slice(0, steps.findIndex(publishes));

  const checkout = before.find((step) => isAction(step, 'actions/checkout'));
  if (checkout?.with?.['fetch-depth'] !== 0 || checkout?.with?.['persist-credentials'] !== false) {
    add('release-guards', `${jobName}: checkout`);
  }
  for (const name of GUARDS) {
    if (!before.some((step) => step.name === name && typeof step.run === 'string')) add('release-guards', `${jobName}: ${name}`);
  }

  // The publish is skipped only on the output of the npm check, which runs before it and always counts.
  const onNpm = before.find((step) => step.name === ON_NPM.name);
  const publishStep = steps.find(publishes);
  if (onNpm?.id !== ON_NPM.id || typeof onNpm.run !== 'string' || !counts(onNpm) || publishStep.if !== PUBLISH_IF
    || publishStep['continue-on-error'] !== undefined) {
    add('release-skip-published', `${jobName}: ${String(publishStep.if)}`);
  }

  const node = before.find((step) => isAction(step, 'actions/setup-node'))?.with?.['node-version'];
  if (typeof node !== 'string' || !EXACT_VERSION.test(node) || !atLeast(node, MIN_NODE)) add('release-node', String(node));

  const npm = before.find((step) => step.name === 'Install npm')?.run?.trim().match(INSTALL_NPM)?.[1];
  if (!npm || !atLeast(npm, MIN_NPM)) add('release-npm', String(npm));

  // The publish waits for the job that runs every test group and the job that runs the other checks, and has no `if`
  // of its own, which could start it when one of them failed.
  const needed = needsOf(job).map((need) => workflow.jobs?.[need]);
  if (!needed.some(runsTests) || !needed.some(runsChecks) || job.if !== undefined) add('release-needs-verify', jobName);

  // The publish waits in the `npm` environment, where the maintainer approves it and only v* tags may deploy; npm's
  // trusted publisher names that environment, so a run outside it cannot publish.
  const environment = typeof job.environment === 'string' ? job.environment : job.environment?.name;
  if (environment !== RELEASE_ENVIRONMENT) add('release-environment', `${jobName}: ${String(environment)}`);
}

// The rules only ci.yml has: a newer push to the same branch or pull request cancels the run before it, and every
// job stops after CI_TIMEOUT minutes at most.
function checkCi(workflow, add) {
  const concurrency = workflow.concurrency;
  const group = typeof concurrency === 'object' && concurrency !== null ? concurrency.group : undefined;
  if (typeof group !== 'string' || !REF_IN_GROUP.test(group) || concurrency['cancel-in-progress'] !== true) {
    add('ci-concurrency', JSON.stringify(concurrency ?? null));
  }
  for (const [jobName, job] of jobsOf(workflow)) {
    if (job?.uses !== undefined) continue; // a job that calls a reusable workflow takes no timeout-minutes
    const minutes = job?.['timeout-minutes'];
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > CI_TIMEOUT) add('ci-timeout', `${jobName}: ${minutes}`);
  }
}

// The rules ci.yml and release.yml share: one job runs the test groups, one per matrix job, with exactly the groups
// scripts/test-group.mjs has, each once; a red group does not cancel the others; and one job runs the other checks.
// The test further down asks vitest which files each group runs.
function checkTestJobs(workflow, add) {
  const jobs = jobsOf(workflow);
  const testJobs = jobs.filter(([, job]) => runsTests(job));
  if (testJobs.length !== 1) add('test-groups', `${testJobs.length} jobs run ${TEST_RUN}`);
  for (const [jobName, job] of testJobs) {
    const steps = stepsOf(job);
    const testStep = steps.find((step) => typeof step?.run === 'string' && step.run.trim() === TEST_RUN);
    const matrix = job.strategy?.matrix;
    const groupsOk = matrix && typeof matrix === 'object' && Object.keys(matrix).join(',') === 'group'
      && sameJson(matrix.group, groupNames());
    const installed = runsOf(job).indexOf('npm ci') !== -1 && runsOf(job).indexOf('npm ci') < steps.indexOf(testStep);
    const always = counts(job) && steps.every(counts);
    // the step's time limit, TEST_GROUP_LIMIT_MINUTES, is limitProblems' rule (story 119.10)
    const { [LIMIT_ENV]: _limit, ...env } = testStep?.env ?? {};
    if (!groupsOk || !testStep || !sameJson(env, TEST_ENV) || !installed || !always) add('test-groups', jobName);
    if (job.strategy?.['fail-fast'] !== false) add('test-fail-fast', jobName);
  }
  if (!jobs.some(([, job]) => runsChecks(job))) add('checks-job', CHECK_RUNS.join('; '));
}

// The test step's time limit (story 119.10): its rules are in tests/workflows-limits.test.mjs.
const LIMIT_ENV = 'TEST_GROUP_LIMIT_MINUTES';

// ci.yml's aggregate job: named ci-ok, it needs every other job, runs even when one failed, and fails unless each
// passed (the script itself is run by a test further down).
function checkCiOk(workflow, add) {
  const jobs = jobsOf(workflow);
  const job = workflow.jobs?.[CI_OK];
  if (!job) {
    add('ci-ok', 'missing');
    return;
  }
  const others = jobs.map(([name]) => name).filter((name) => name !== CI_OK).sort();
  const steps = stepsOf(job);
  const ok = (job.name === undefined || job.name === CI_OK) && job.if === 'always()'
    && sameJson([...needsOf(job)].sort(), others)
    && steps.length === 1 && sameJson(steps[0].env, CI_OK_RESULTS) && typeof steps[0].run === 'string';
  if (!ok) add('ci-ok', CI_OK);
}

// Returns one { rule, where } per broken rule; an empty list means the workflow is safe.
function checkWorkflow(text, fileName) {
  const problems = [];
  const add = (rule, where) => problems.push({ rule, where });
  const workflow = parse(text) ?? {};
  const triggers = triggersOf(workflow);

  for (const name of FORBIDDEN_TRIGGERS) if (name in triggers) add('forbidden-trigger', name);

  if (fileName === 'ci.yml') {
    const names = Object.keys(triggers).sort();
    const branches = triggers.push?.branches;
    const pushOnlyMain = Array.isArray(branches) && branches.length === 1 && branches[0] === 'main'
      && Object.keys(triggers.push).length === 1;
    if (names.join(',') !== 'pull_request,push' || !pushOnlyMain) add('ci-triggers', names.join(','));
    checkCi(workflow, add);
    checkCiOk(workflow, add);
  }
  if (fileName === 'ci.yml' || fileName === RELEASE) checkTestJobs(workflow, add);

  const top = workflow.permissions;
  const topIsContentsRead = top && typeof top === 'object' && Object.keys(top).length === 1 && top.contents === 'read';
  if (!topIsContentsRead) add('top-permissions', JSON.stringify(top ?? null));
  const topLevel = (scope) => (topIsContentsRead ? LEVELS[top[scope]] ?? 0 : 0);

  for (const [jobName, job] of jobsOf(workflow)) {
    const perms = job?.permissions;
    if (perms !== undefined) {
      if (typeof perms !== 'object' || perms === null) {
        add('job-permissions', `${jobName}: ${perms}`);
      } else {
        for (const [scope, level] of Object.entries(perms)) {
          // The one raise allowed anywhere: the OIDC token, for the job of release.yml that publishes.
          const oidc = fileName === RELEASE && scope === 'id-token' && level === 'write' && jobPublishes(job);
          if (!(level in LEVELS) || (LEVELS[level] > topLevel(scope) && !oidc)) add('job-permissions', `${jobName}: ${scope}`);
        }
      }
    }
    if (job?.secrets !== undefined) add('secrets', `${jobName}: secrets`);

    const uses = [job?.uses, ...stepsOf(job).map((step) => step?.uses)].filter((value) => value !== undefined);
    for (const value of uses) {
      const local = typeof value === 'string' && value.startsWith('./');
      if (!local && !PINNED_ACTION.test(value) && !PINNED_IMAGE.test(value)) add('unpinned-action', `${jobName}: ${value}`);
    }

    for (const step of stepsOf(job)) {
      if (typeof step?.run === 'string' && UNTRUSTED_EXPRESSION.test(step.run)) {
        add('inline-untrusted', `${jobName}: ${step.name ?? step.run.split('\n')[0]}`);
      }
      if (fileName !== RELEASE && publishes(step)) add('publish-outside-release', `${jobName}: ${step.run.trim()}`);
    }
  }

  if (SECRETS_EXPRESSION.test(text)) add('secrets', 'a secrets expression');
  if (fileName === RELEASE) checkRelease(workflow, text, add);
  return problems;
}

function workflowFiles() {
  return readdirSync(workflowDir).filter((name) => /\.ya?ml$/.test(name));
}

function readWorkflow(name) {
  return readFileSync(join(workflowDir, name), 'utf8');
}

// A broken copy of a workflow: `change` edits the parsed workflow in place.
function brokenCopy(name, change) {
  const workflow = parse(readWorkflow(name));
  change(workflow);
  return stringify(workflow);
}
const brokenCi = (change) => brokenCopy('ci.yml', change);
// A new job in a broken copy of ci.yml, which ci-ok waits for, so only the rule under test breaks.
const addCiJob = (w, name, job) => { w.jobs[name] = job; w.jobs[CI_OK].needs.push(name); };
const brokenRelease = (change) => brokenCopy(RELEASE, change);

function rulesOf(text, fileName = 'ci.yml') {
  return [...new Set(checkWorkflow(text, fileName).map((problem) => problem.rule))];
}
const releaseRulesOf = (text) => rulesOf(text, RELEASE);

// In a parsed release.yml: the publish job's steps, and one step by name.
const publishSteps = (w) => w.jobs.publish.steps;
const stepNamed = (w, name) => publishSteps(w).find((step) => step.name === name);
const withoutStep = (w, name) => { w.jobs.publish.steps = publishSteps(w).filter((step) => step.name !== name); };

describe('workflows in this repo', () => {
  it('has a ci.yml and a release.yml', () => {
    expect(workflowFiles()).toContain('ci.yml');
    expect(workflowFiles()).toContain(RELEASE);
  });

  for (const name of workflowFiles()) {
    it(`${name} keeps every rule`, () => {
      expect(checkWorkflow(readWorkflow(name), name)).toEqual([]);
    });
  }

  it('ci.yml installs with npm ci, runs the test groups, the public-safety check and the kit check', () => {
    const jobs = parse(readWorkflow('ci.yml')).jobs;
    expect(runsOf(jobs.test).filter(Boolean)).toEqual(['npm ci', TEST_RUN]);
    expect(jobs.test.strategy).toEqual({ 'fail-fast': false, matrix: { group: groupNames() } });
    expect(runsOf(jobs.checks).filter(Boolean)).toEqual(CHECK_RUNS);
  });

  it('DW-6: the budget group is a matrix job of the test job in ci.yml and release.yml, which ci-ok and publish wait for', () => {
    expect(GROUPS.budget).toEqual(['tests/kit/process-kit-speed-budget.test.mjs']);
    expect(parse(readWorkflow('ci.yml')).jobs.test.strategy.matrix.group).toContain('budget');
    expect(parse(readWorkflow(RELEASE)).jobs.verify.strategy.matrix.group).toContain('budget');
    expect(parse(readWorkflow('ci.yml')).jobs[CI_OK].needs).toContain('test');
  });

  it('DW-8: the group the batch merge\'s unit run uses leaves the budget file out', () => {
    expect(vitestArgs(CATCH_ALL)).toContain('tests/kit/process-kit-speed-budget.test.mjs');
    expect(vitestArgs(CATCH_ALL).filter((arg) => arg !== '--exclude')).toEqual(Object.values(GROUPS).flat());
    expect(vitestFiles(vitestArgs(CATCH_ALL))).not.toContain('tests/kit/process-kit-speed-budget.test.mjs');
  });

  it('ci.yml ends with ci-ok, which needs every other job and runs even when one failed', () => {
    const { jobs } = parse(readWorkflow('ci.yml'));
    expect(Object.keys(jobs)).toEqual(['test', 'checks', CI_OK]);
    expect(jobs[CI_OK].name).toBeUndefined();
    expect(jobs[CI_OK].needs).toEqual(['test', 'checks']);
    expect(jobs[CI_OK].if).toBe('always()');
  });

  it('release.yml publishes only after every test group and the other checks, the same as ci.yml', () => {
    const release = parse(readWorkflow(RELEASE)).jobs;
    const ci = parse(readWorkflow('ci.yml')).jobs;
    expect(release.publish.needs).toEqual(['verify', 'checks']);
    expect(release.publish.if).toBeUndefined();
    expect(release.verify.strategy).toEqual(ci.test.strategy);
    // the same steps, but for the time limit each test step passes: its own job's timeout-minutes (119.10)
    const withoutLimit = (job) => stepsOf(job).map(({ env, ...step }) => {
      if (env === undefined) return step;
      const { [LIMIT_ENV]: _limit, ...rest } = env;
      return { ...step, env: rest };
    });
    expect(withoutLimit(release.verify)).toEqual(withoutLimit(ci.test));
    expect(stepsOf(release.verify).at(-1).env[LIMIT_ENV]).toBe(release.verify['timeout-minutes']);
    expect(stepsOf(ci.test).at(-1).env[LIMIT_ENV]).toBe(ci.test['timeout-minutes']);
    expect(stepsOf(release.checks)).toEqual(stepsOf(ci.checks));
  });

  it('ci.yml cancels an older run of the same ref, and its jobs stop after 20 minutes', () => {
    const workflow = parse(readWorkflow('ci.yml'));
    expect(workflow.concurrency).toEqual({ group: 'ci-${{ github.ref }}', 'cancel-in-progress': true });
    for (const [, job] of jobsOf(workflow)) expect(job['timeout-minutes']).toBe(CI_TIMEOUT);
  });

  it('release.yml publishes from the npm environment', () => {
    expect(parse(readWorkflow(RELEASE)).jobs.publish.environment).toBe(RELEASE_ENVIRONMENT);
  });

  it('ci.yml uses .nvmrc for the Node version and keeps no git credentials, in every job', () => {
    const steps = jobsOf(parse(readWorkflow('ci.yml'))).flatMap(([, job]) => stepsOf(job));
    const checkouts = steps.filter((step) => isAction(step, 'actions/checkout'));
    const setupNodes = steps.filter((step) => isAction(step, 'actions/setup-node'));
    expect(checkouts).toHaveLength(2);
    expect(setupNodes).toHaveLength(2);
    for (const step of checkouts) expect(step.with?.['persist-credentials']).toBe(false);
    for (const step of setupNodes) expect(step.with?.['node-version-file']).toBe('.nvmrc');
  });

  it('release.yml keeps no git credentials in any job', () => {
    const steps = jobsOf(parse(readWorkflow(RELEASE))).flatMap(([, job]) => stepsOf(job));
    const checkouts = steps.filter((step) => isAction(step, 'actions/checkout'));
    expect(checkouts.length).toBeGreaterThan(0);
    for (const step of checkouts) expect(step.with?.['persist-credentials']).toBe(false);
  });
});

describe('each rule fails on a broken copy of ci.yml', () => {
  it('pull_request_target', () => {
    const text = brokenCi((w) => { w.on.pull_request_target = null; });
    expect(rulesOf(text)).toContain('forbidden-trigger');
  });

  it('workflow_run', () => {
    const text = brokenCi((w) => { w.on.workflow_run = { workflows: ['CI'] }; });
    expect(rulesOf(text)).toContain('forbidden-trigger');
  });

  it('a forbidden trigger in any workflow file, written as a list', () => {
    expect(rulesOf('on: [pull_request_target]\npermissions:\n  contents: read\njobs: {}\n', 'other.yml'))
      .toEqual(['forbidden-trigger']);
  });

  it('ci.yml runs on another event', () => {
    const text = brokenCi((w) => { w.on.schedule = [{ cron: '0 0 * * *' }]; });
    expect(rulesOf(text)).toEqual(['ci-triggers']);
  });

  it('ci.yml runs on a push to any branch', () => {
    const text = brokenCi((w) => { w.on.push = null; });
    expect(rulesOf(text)).toEqual(['ci-triggers']);
  });

  it('ci.yml runs on a push to a branch other than main', () => {
    const text = brokenCi((w) => { w.on.push.branches = ['main', 'release/**']; });
    expect(rulesOf(text)).toEqual(['ci-triggers']);
  });

  it('top-level permissions missing', () => {
    const text = brokenCi((w) => { delete w.permissions; });
    expect(rulesOf(text)).toEqual(['top-permissions']);
  });

  it('top-level write-all', () => {
    const text = brokenCi((w) => { w.permissions = 'write-all'; });
    expect(rulesOf(text)).toEqual(['top-permissions']);
  });

  it('top-level contents: write', () => {
    const text = brokenCi((w) => { w.permissions = { contents: 'write' }; });
    expect(rulesOf(text)).toEqual(['top-permissions']);
  });

  it('top-level read plus another scope', () => {
    const text = brokenCi((w) => { w.permissions = { contents: 'read', 'pull-requests': 'write' }; });
    expect(rulesOf(text)).toEqual(['top-permissions']);
  });

  it('a job that sets write-all', () => {
    const text = brokenCi((w) => { Object.values(w.jobs)[0].permissions = 'write-all'; });
    expect(rulesOf(text)).toEqual(['job-permissions']);
  });

  it('a job that sets contents: write', () => {
    const text = brokenCi((w) => { Object.values(w.jobs)[0].permissions = { contents: 'write' }; });
    expect(rulesOf(text)).toEqual(['job-permissions']);
  });

  it('a job that adds a scope the top level does not grant', () => {
    const text = brokenCi((w) => { Object.values(w.jobs)[0].permissions = { 'id-token': 'write' }; });
    expect(rulesOf(text)).toEqual(['job-permissions']);
  });

  it('an action pinned to a tag', () => {
    const text = brokenCi((w) => { Object.values(w.jobs)[0].steps[0].uses = 'actions/checkout@v4'; });
    expect(rulesOf(text)).toEqual(['unpinned-action']);
  });

  it('an action pinned to a short SHA', () => {
    const text = brokenCi((w) => { Object.values(w.jobs)[0].steps[0].uses = 'actions/checkout@3d3c42e'; });
    expect(rulesOf(text)).toEqual(['unpinned-action']);
  });

  it('a reusable workflow pinned to a branch', () => {
    const text = brokenCi((w) => { addCiJob(w, 'reuse', { uses: 'some-org/some-repo/.github/workflows/x.yml@main' }); });
    expect(rulesOf(text)).toEqual(['unpinned-action']);
  });

  it('a pull request title inline in run (script injection)', () => {
    const text = brokenCi((w) => {
      Object.values(w.jobs)[0].steps.push({ run: 'echo "${{ github.event.pull_request.title }}"' });
    });
    expect(rulesOf(text)).toEqual(['inline-untrusted']);
  });

  it('the head branch name inline in run', () => {
    const text = brokenCi((w) => {
      Object.values(w.jobs)[0].steps.push({ run: 'git log\necho ${{github.head_ref}}' });
    });
    expect(rulesOf(text)).toEqual(['inline-untrusted']);
  });

  it('a secret referenced', () => {
    const text = brokenCi((w) => {
      Object.values(w.jobs)[0].steps.push({ run: 'npm whoami', env: { TOKEN: '${{ secrets.NPM_TOKEN }}' } });
    });
    expect(rulesOf(text)).toEqual(['secrets']);
  });

  it('secrets passed to a reusable workflow', () => {
    const text = brokenCi((w) => {
      addCiJob(w, 'reuse', { uses: `./.github/workflows/other.yml`, secrets: 'inherit' });
    });
    expect(rulesOf(text)).toEqual(['secrets']);
  });

  it('ci.yml publishes (only release.yml may)', () => {
    const text = brokenCi((w) => { Object.values(w.jobs)[0].steps.push({ run: 'npm publish' }); });
    expect(rulesOf(text)).toEqual(['publish-outside-release']);
  });

  it('ci.yml publishes with another package manager', () => {
    const text = brokenCi((w) => { Object.values(w.jobs)[0].steps.push({ run: 'pnpm publish --no-git-checks' }); });
    expect(rulesOf(text)).toEqual(['publish-outside-release']);
  });

  it('ci.yml without concurrency', () => {
    const text = brokenCi((w) => { delete w.concurrency; });
    expect(rulesOf(text)).toEqual(['ci-concurrency']);
  });

  it('ci.yml that lets an older run of the same ref go on', () => {
    const text = brokenCi((w) => { w.concurrency['cancel-in-progress'] = false; });
    expect(rulesOf(text)).toEqual(['ci-concurrency']);
  });

  it('ci.yml with one group for every ref, so one pull request cancels another', () => {
    const text = brokenCi((w) => { w.concurrency.group = 'ci-${{ github.workflow }}'; });
    expect(rulesOf(text)).toEqual(['ci-concurrency']);
  });

  it('ci.yml with concurrency as a bare group name', () => {
    const text = brokenCi((w) => { w.concurrency = 'ci-${{ github.ref }}'; });
    expect(rulesOf(text)).toEqual(['ci-concurrency']);
  });

  it('a ci.yml job with no timeout', () => {
    const text = brokenCi((w) => { delete Object.values(w.jobs)[0]['timeout-minutes']; });
    expect(rulesOf(text)).toEqual(['ci-timeout']);
  });

  it('a ci.yml job with a timeout over 20 minutes', () => {
    const text = brokenCi((w) => { Object.values(w.jobs)[0]['timeout-minutes'] = 360; });
    expect(rulesOf(text)).toEqual(['ci-timeout']);
  });

  it('the aggregate job with a timeout over 20 minutes', () => {
    const text = brokenCi((w) => { w.jobs[CI_OK]['timeout-minutes'] = 30; });
    expect(rulesOf(text)).toEqual(['ci-timeout']);
  });

  it('a test group left out of the matrix', () => {
    const text = brokenCi((w) => { w.jobs.test.strategy.matrix.group = groupNames().filter((name) => name !== 'command-guard'); });
    expect(rulesOf(text)).toEqual(['test-groups']);
  });

  it('a test group twice in the matrix', () => {
    const text = brokenCi((w) => { w.jobs.test.strategy.matrix.group.push('run-ledger'); });
    expect(rulesOf(text)).toEqual(['test-groups']);
  });

  it('a group the script does not have', () => {
    const text = brokenCi((w) => { w.jobs.test.strategy.matrix.group.push('everything'); });
    expect(rulesOf(text)).toEqual(['test-groups']);
  });

  it('a second matrix key, which would run each group more than once', () => {
    const text = brokenCi((w) => { w.jobs.test.strategy.matrix.node = ['22', '24']; });
    expect(rulesOf(text)).toEqual(['test-groups']);
  });

  it('the group name taken from event data', () => {
    const text = brokenCi((w) => { stepsOf(w.jobs.test).at(-1).env.TEST_GROUP = '${{ github.event.pull_request.title }}'; });
    expect(rulesOf(text)).toEqual(['test-groups']);
  });

  it('the group name inline in the shell line, not through env', () => {
    const text = brokenCi((w) => { stepsOf(w.jobs.test).at(-1).run = 'node scripts/test-group.mjs ${{ matrix.group }}'; });
    expect(rulesOf(text)).toEqual(['test-groups']);
  });

  it('the test groups run without npm ci first', () => {
    const text = brokenCi((w) => { w.jobs.test.steps = stepsOf(w.jobs.test).filter((step) => step.run !== 'npm ci'); });
    expect(rulesOf(text)).toEqual(['test-groups']);
  });

  it('the whole suite in one job again, with no test groups', () => {
    const text = brokenCi((w) => { stepsOf(w.jobs.test).at(-1).run = 'npm test'; delete stepsOf(w.jobs.test).at(-1).env; });
    expect(rulesOf(text)).toEqual(['test-groups']);
  });

  it('the test step switched off by an if', () => {
    const text = brokenCi((w) => { stepsOf(w.jobs.test).at(-1).if = "matrix.group != 'full-check'"; });
    expect(rulesOf(text)).toEqual(['test-groups']);
  });

  it('a test group whose failure does not count (continue-on-error)', () => {
    const text = brokenCi((w) => { w.jobs.test['continue-on-error'] = true; });
    expect(rulesOf(text)).toEqual(['test-groups']);
  });

  it('a check whose failure does not count, or that an if can skip', () => {
    const step = (w) => stepsOf(w.jobs.checks).find((s) => s.run === 'node bin/saenlabs-kit.mjs check');
    expect(rulesOf(brokenCi((w) => { step(w)['continue-on-error'] = true; }))).toEqual(['checks-job']);
    expect(rulesOf(brokenCi((w) => { step(w).if = "github.event_name == 'push'"; }))).toEqual(['checks-job']);
    expect(rulesOf(brokenCi((w) => { w.jobs.checks['continue-on-error'] = true; }))).toEqual(['checks-job']);
  });

  it('one red group cancels the others (fail-fast left at its default)', () => {
    const text = brokenCi((w) => { delete w.jobs.test.strategy['fail-fast']; });
    expect(rulesOf(text)).toEqual(['test-fail-fast']);
  });

  it('the other checks job without one of its checks', () => {
    for (const run of CHECK_RUNS) {
      const text = brokenCi((w) => { w.jobs.checks.steps = stepsOf(w.jobs.checks).filter((step) => step.run !== run); });
      expect(rulesOf(text), run).toEqual(['checks-job']);
    }
  });

  it('no ci-ok job', () => {
    const text = brokenCi((w) => { delete w.jobs[CI_OK]; });
    expect(rulesOf(text)).toEqual(['ci-ok']);
  });

  it('ci-ok under another check name', () => {
    const text = brokenCi((w) => { w.jobs[CI_OK].name = 'CI passed'; });
    expect(rulesOf(text)).toEqual(['ci-ok']);
  });

  it('ci-ok that does not wait for a job', () => {
    const text = brokenCi((w) => { w.jobs[CI_OK].needs = ['test']; });
    expect(rulesOf(text)).toEqual(['ci-ok']);
  });

  it('a new job that ci-ok does not wait for', () => {
    const text = brokenCi((w) => { w.jobs.lint = { ...w.jobs.checks }; });
    expect(rulesOf(text)).toEqual(['ci-ok']);
  });

  it('ci-ok skipped when a job failed (no if: always())', () => {
    const text = brokenCi((w) => { delete w.jobs[CI_OK].if; });
    expect(rulesOf(text)).toEqual(['ci-ok']);
  });

  it('ci-ok reading something other than the results of the jobs it needs', () => {
    const text = brokenCi((w) => { w.jobs[CI_OK].steps[0].env.RESULTS = 'success'; });
    expect(rulesOf(text)).toEqual(['ci-ok']);
  });
});

describe('each release rule fails on a broken copy of release.yml', () => {
  it('the publish job outside the npm environment', () => {
    const text = brokenRelease((w) => { delete w.jobs.publish.environment; });
    expect(releaseRulesOf(text)).toEqual(['release-environment']);
  });

  it('the publish job in another environment', () => {
    const text = brokenRelease((w) => { w.jobs.publish.environment = 'production'; });
    expect(releaseRulesOf(text)).toEqual(['release-environment']);
  });

  it('the npm environment written as an object is the same rule kept', () => {
    const text = brokenRelease((w) => { w.jobs.publish.environment = { name: 'npm' }; });
    expect(releaseRulesOf(text)).toEqual([]);
  });

  it('a pull request trigger', () => {
    const text = brokenRelease((w) => { w.on.pull_request = null; });
    expect(releaseRulesOf(text)).toEqual(['release-triggers']);
  });

  it('a manual trigger', () => {
    const text = brokenRelease((w) => { w.on.workflow_dispatch = null; });
    expect(releaseRulesOf(text)).toEqual(['release-triggers']);
  });

  it('a push to a branch', () => {
    const text = brokenRelease((w) => { w.on.push.branches = ['main']; });
    expect(releaseRulesOf(text)).toEqual(['release-triggers']);
  });

  it('any tag, not only v*', () => {
    const text = brokenRelease((w) => { w.on.push.tags = ['*']; });
    expect(releaseRulesOf(text)).toEqual(['release-triggers']);
  });

  it('pull_request_target', () => {
    const text = brokenRelease((w) => { w.on.pull_request_target = null; });
    expect(releaseRulesOf(text)).toEqual(['forbidden-trigger', 'release-triggers']);
  });

  it('a self-hosted runner', () => {
    const text = brokenRelease((w) => { w.jobs.publish['runs-on'] = 'self-hosted'; });
    expect(releaseRulesOf(text)).toEqual(['release-runner']);
  });

  it('a runner chosen by labels', () => {
    const text = brokenRelease((w) => { w.jobs.verify['runs-on'] = ['self-hosted', 'linux']; });
    expect(releaseRulesOf(text)).toEqual(['release-runner']);
  });

  it('the npm token as a secret (break-it: secrets.NPM_TOKEN)', () => {
    const text = brokenRelease((w) => { stepNamed(w, 'Publish').env = { NODE_AUTH_TOKEN: '${{ secrets.NPM_TOKEN }}' }; });
    expect(releaseRulesOf(text)).toEqual(['secrets', 'release-no-token']);
  });

  it('a token named in a variable, with no secrets expression', () => {
    const text = brokenRelease((w) => { w.env = { NPM_TOKEN: '${{ vars.PUBLISH }}' }; });
    expect(releaseRulesOf(text)).toEqual(['release-no-token']);
  });

  it('setup-node writing a token line to .npmrc (registry-url)', () => {
    const text = brokenRelease((w) => {
      publishSteps(w).find((step) => isAction(step, 'actions/setup-node')).with['registry-url'] = 'https://registry.npmjs.org';
    });
    expect(releaseRulesOf(text)).toEqual(['release-no-token']);
  });

  it('an OIDC token for the job that runs the tests', () => {
    const text = brokenRelease((w) => { w.jobs.verify.permissions = { contents: 'read', 'id-token': 'write' }; });
    expect(releaseRulesOf(text)).toEqual(['job-permissions', 'release-id-token']);
  });

  it('the OIDC token at the top level', () => {
    const text = brokenRelease((w) => { w.permissions['id-token'] = 'write'; });
    expect(releaseRulesOf(text)).toContain('top-permissions');
  });

  it('the publish job without an OIDC token', () => {
    const text = brokenRelease((w) => { w.jobs.publish.permissions = { contents: 'read' }; });
    expect(releaseRulesOf(text)).toEqual(['release-id-token']);
  });

  it('the publish job with contents: write', () => {
    const text = brokenRelease((w) => { w.jobs.publish.permissions.contents = 'write'; });
    expect(releaseRulesOf(text)).toEqual(['job-permissions', 'release-id-token']);
  });

  it('the publish with options', () => {
    const text = brokenRelease((w) => { stepNamed(w, 'Publish').run = 'npm publish --tag next'; });
    expect(releaseRulesOf(text)).toEqual(['release-publish']);
  });

  it('a second publish', () => {
    const text = brokenRelease((w) => { publishSteps(w).push({ run: 'npm stage publish' }); });
    expect(releaseRulesOf(text)).toEqual(['release-publish']);
  });

  it('a publish in the job that runs the tests, which has no OIDC token and no guards', () => {
    const text = brokenRelease((w) => { w.jobs.verify.steps.push({ run: 'npm publish' }); });
    expect(releaseRulesOf(text)).toEqual(expect.arrayContaining(['release-publish', 'release-id-token', 'release-guards']));
  });

  it('no publish at all, so the OIDC token is on a job that does not publish', () => {
    const text = brokenRelease((w) => { withoutStep(w, 'Publish'); });
    expect(releaseRulesOf(text)).toEqual(['job-permissions', 'release-publish', 'release-id-token']);
  });

  it('the version check removed (break-it: the tag and package.json differ)', () => {
    const text = brokenRelease((w) => { withoutStep(w, 'Check the tag matches package.json'); });
    expect(releaseRulesOf(text)).toEqual(['release-guards']);
  });

  it('the version check moved after the publish', () => {
    const text = brokenRelease((w) => {
      const step = stepNamed(w, 'Check the tag matches package.json');
      withoutStep(w, step.name);
      publishSteps(w).push(step);
    });
    expect(releaseRulesOf(text)).toEqual(['release-guards']);
  });

  it('the check that the tag is on main removed', () => {
    const text = brokenRelease((w) => { withoutStep(w, 'Check the tag is on main'); });
    expect(releaseRulesOf(text)).toEqual(['release-guards']);
  });

  it('the checkout without history, so main is not there to compare', () => {
    const text = brokenRelease((w) => { delete publishSteps(w)[0].with['fetch-depth']; });
    expect(releaseRulesOf(text)).toEqual(['release-guards']);
  });

  it('the npm check removed, so a version published by hand fails the run', () => {
    const text = brokenRelease((w) => { withoutStep(w, ON_NPM.name); });
    expect(releaseRulesOf(text)).toEqual(['release-skip-published']);
  });

  it('the npm check moved after the publish', () => {
    const text = brokenRelease((w) => {
      const step = stepNamed(w, ON_NPM.name);
      withoutStep(w, step.name);
      publishSteps(w).push(step);
    });
    expect(releaseRulesOf(text)).toEqual(['release-skip-published']);
  });

  it('the npm check allowed to fail', () => {
    const text = brokenRelease((w) => { stepNamed(w, ON_NPM.name)['continue-on-error'] = true; });
    expect(releaseRulesOf(text)).toEqual(['release-skip-published']);
  });

  it('the publish not gated on the npm check', () => {
    const text = brokenRelease((w) => { delete stepNamed(w, 'Publish').if; });
    expect(releaseRulesOf(text)).toEqual(['release-skip-published']);
  });

  it('the publish gated on something else', () => {
    const text = brokenRelease((w) => { stepNamed(w, 'Publish').if = 'always()'; });
    expect(releaseRulesOf(text)).toEqual(['release-skip-published']);
  });

  it('the check of the tools removed', () => {
    const text = brokenRelease((w) => { withoutStep(w, 'Check the tools'); });
    expect(releaseRulesOf(text)).toEqual(['release-guards']);
  });

  it('Node older than 22.14', () => {
    const text = brokenRelease((w) => { publishSteps(w)[1].with['node-version'] = '22.13.1'; });
    expect(releaseRulesOf(text)).toEqual(['release-node']);
  });

  it('Node as a range, not an exact version', () => {
    const text = brokenRelease((w) => { publishSteps(w)[1].with['node-version'] = '22'; });
    expect(releaseRulesOf(text)).toEqual(['release-node']);
  });

  it('Node from .nvmrc in the publish job', () => {
    const text = brokenRelease((w) => {
      delete publishSteps(w)[1].with['node-version'];
      publishSteps(w)[1].with['node-version-file'] = '.nvmrc';
    });
    expect(releaseRulesOf(text)).toEqual(['release-node']);
  });

  it('npm older than 11.5.1', () => {
    const text = brokenRelease((w) => { stepNamed(w, 'Install npm').run = 'npm install --global npm@11.5.0'; });
    expect(releaseRulesOf(text)).toEqual(['release-npm']);
  });

  it('npm at a moving tag', () => {
    const text = brokenRelease((w) => { stepNamed(w, 'Install npm').run = 'npm install --global npm@latest'; });
    expect(releaseRulesOf(text)).toEqual(['release-npm']);
  });

  it('the npm install removed', () => {
    const text = brokenRelease((w) => { withoutStep(w, 'Install npm'); });
    expect(releaseRulesOf(text)).toEqual(['release-guards', 'release-npm']);
  });

  it('the publish not waiting for the tests', () => {
    const text = brokenRelease((w) => { delete w.jobs.publish.needs; });
    expect(releaseRulesOf(text)).toEqual(['release-needs-verify']);
  });

  it('the publish waiting for the test groups but not the other checks', () => {
    const text = brokenRelease((w) => { w.jobs.publish.needs = ['verify']; });
    expect(releaseRulesOf(text)).toEqual(['release-needs-verify']);
  });

  it('the publish waiting for the other checks but not the test groups', () => {
    const text = brokenRelease((w) => { w.jobs.publish.needs = 'checks'; });
    expect(releaseRulesOf(text)).toEqual(['release-needs-verify']);
  });

  it('the publish starting even when a test group failed (an if of its own)', () => {
    const text = brokenRelease((w) => { w.jobs.publish.if = 'always()'; });
    expect(releaseRulesOf(text)).toEqual(['release-needs-verify']);
  });

  it('the checks job without one of its checks', () => {
    for (const run of CHECK_RUNS) {
      const text = brokenRelease((w) => { w.jobs.checks.steps = w.jobs.checks.steps.filter((step) => step.run !== run); });
      expect(releaseRulesOf(text), run).toEqual(['checks-job', 'release-needs-verify']);
    }
  });

  it('the tests job without its test step', () => {
    const text = brokenRelease((w) => { w.jobs.verify.steps = w.jobs.verify.steps.filter((step) => step.run !== TEST_RUN); });
    expect(releaseRulesOf(text)).toEqual(['test-groups', 'release-needs-verify']);
  });

  it('a test group left out of the release matrix', () => {
    const text = brokenRelease((w) => { w.jobs.verify.strategy.matrix.group = groupNames().slice(1); });
    expect(releaseRulesOf(text)).toEqual(['test-groups']);
  });

  it('one red group cancels the others in the release', () => {
    const text = brokenRelease((w) => { w.jobs.verify.strategy['fail-fast'] = true; });
    expect(releaseRulesOf(text)).toEqual(['test-fail-fast']);
  });

  it('an action pinned to a tag', () => {
    const text = brokenRelease((w) => { publishSteps(w)[0].uses = 'actions/checkout@v7'; });
    expect(releaseRulesOf(text)).toEqual(['unpinned-action']);
  });
});

describe('the checker does not flag the safe forms', () => {
  it('an untrusted value passed through env and quoted in the shell', () => {
    const text = brokenCi((w) => {
      Object.values(w.jobs)[0].steps.push({
        env: { TITLE: '${{ github.event.pull_request.title }}' },
        run: 'echo "$TITLE"',
      });
    });
    expect(rulesOf(text)).toEqual([]);
  });

  it('a job that lowers its permissions', () => {
    const text = brokenCi((w) => { Object.values(w.jobs)[0].permissions = { contents: 'none' }; });
    expect(rulesOf(text)).toEqual([]);
  });

  it('a newer Node and npm in release.yml', () => {
    const text = brokenRelease((w) => {
      publishSteps(w)[1].with['node-version'] = '24.11.1';
      stepNamed(w, 'Install npm').run = 'npm install --global npm@12.0.0';
    });
    expect(releaseRulesOf(text)).toEqual([]);
  });
});

// Which test files each group runs, as vitest itself selects them: `vitest list --filesOnly` with the group's
// arguments, the same arguments scripts/test-group.mjs gives `vitest run`. Never `--json`: it takes the next
// argument as a file to write.
const vitestBin = join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs');
const listed = new Map();
function vitestFiles(args) {
  const key = JSON.stringify(args);
  if (!listed.has(key)) {
    const r = spawnSync(process.execPath, [vitestBin, 'list', '--filesOnly', ...args], { cwd: repoRoot, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`vitest list ${args.join(' ')} exited ${r.status}: ${r.stderr}`);
    listed.set(key, r.stdout.split('\n').map((line) => line.trim()).filter((line) => line.endsWith('.test.mjs')).sort());
  }
  return listed.get(key);
}

// One line per problem: a test file that no group of the job's matrix runs, or that more than one runs; a group
// that is not in the script; a named group that runs a file it does not list, or misses one it does.
function coverageProblems(text, jobName, groups = GROUPS) {
  const names = parse(text).jobs?.[jobName]?.strategy?.matrix?.group;
  if (!Array.isArray(names)) return [`${jobName}: no matrix of test groups`];
  const problems = [];
  const runs = new Map(vitestFiles([]).map((file) => [file, []]));
  for (const name of names) {
    const args = vitestArgs(name, groups);
    if (!args) {
      problems.push(`${name}: not a group`);
      continue;
    }
    const files = vitestFiles(args);
    if (name !== CATCH_ALL && !sameJson(files, [...groups[name]].sort())) problems.push(`${name}: runs ${files.join(', ')}`);
    for (const file of files) runs.set(file, [...(runs.get(file) ?? []), name]);
  }
  for (const [file, where] of runs) {
    if (where.length !== 1) problems.push(`${file}: ${where.length === 0 ? 'in no group' : `in ${where.join(', ')}`}`);
  }
  return problems;
}

describe('every test file runs in exactly one test group', () => {
  it('vitest finds the whole suite under tests/', () => {
    const all = vitestFiles([]);
    expect(all.length).toBeGreaterThanOrEqual(20);
    expect(all).toContain('tests/workflows.test.mjs');
    for (const file of all) expect(file).toMatch(/^tests\/.+\.test\.mjs$/);
  });

  for (const [name, job] of [['ci.yml', 'test'], [RELEASE, 'verify']]) {
    it(`${name}: each file in one group of the ${job} matrix, and the groups cover them all`, () => {
      expect(coverageProblems(readWorkflow(name), job)).toEqual([]);
    });
  }

  it('the catch-all group excludes only the files the named groups list, so a new test file runs there', () => {
    const listedFiles = Object.values(GROUPS).flat();
    expect(vitestArgs(CATCH_ALL)).toEqual(listedFiles.flatMap((file) => ['--exclude', file]));
    expect(new Set(listedFiles).size).toBe(listedFiles.length);
    expect(groupNames().at(-1)).toBe(CATCH_ALL);
  });

  it('a group left out of the matrix leaves its files out', () => {
    const text = brokenCi((w) => { w.jobs.test.strategy.matrix.group = groupNames().filter((name) => name !== 'command-guard'); });
    expect(coverageProblems(text, 'test')).toEqual(['tests/kit/process-kit-command-guard.test.mjs: in no group']);
  });

  it('the catch-all left out of the matrix leaves every other file out', () => {
    const text = brokenCi((w) => { w.jobs.test.strategy.matrix.group = groupNames().filter((name) => name !== CATCH_ALL); });
    expect(coverageProblems(text, 'test')).toContain('tests/workflows.test.mjs: in no group');
  });

  it('a group twice in the matrix runs its files twice', () => {
    const text = brokenCi((w) => { w.jobs.test.strategy.matrix.group.push('run-ledger'); });
    expect(coverageProblems(text, 'test')).toEqual(['tests/kit/process-kit-run-ledger.test.mjs: in run-ledger, run-ledger']);
  });

  it('a file listed in two named groups runs twice', () => {
    const groups = { ...GROUPS, 'command-guard': [...GROUPS['command-guard'], 'tests/kit/process-kit-turn.test.mjs'] };
    expect(coverageProblems(readWorkflow('ci.yml'), 'test', groups))
      .toEqual(['tests/kit/process-kit-turn.test.mjs: in command-guard, fix-lane-and-turn']);
  });

  it('a listed path that matches more files than it names (vitest filters by part of the path)', () => {
    const groups = { ...GROUPS, 'run-ledger': ['tests/kit/process-kit-run-ledger'] };
    expect(coverageProblems(readWorkflow('ci.yml'), 'test', groups)).toEqual([
      'run-ledger: runs tests/kit/process-kit-run-ledger-stacks.test.mjs, tests/kit/process-kit-run-ledger.test.mjs',
      'tests/kit/process-kit-run-ledger-stacks.test.mjs: in run-ledger, rest',
      'tests/kit/process-kit-run-ledger.test.mjs: in run-ledger, rest',
    ]);
  });

  it('a listed path with a typo runs nothing, and the file it meant stays in the catch-all', () => {
    const groups = { ...GROUPS, 'command-guard': ['tests/kit/process-kit-comand-guard.test.mjs'] };
    expect(coverageProblems(readWorkflow('ci.yml'), 'test', groups)).toEqual(['command-guard: runs ']);
  });

  it('a group the script does not have', () => {
    const text = brokenCi((w) => { w.jobs.test.strategy.matrix.group.push('everything'); });
    expect(coverageProblems(text, 'test')).toEqual(['everything: not a group']);
  });
});

// scripts/test-group.mjs, run: main takes a system (the root, the groups, vitest's path, the output and the spawn),
// so a test can run it on a throwaway root and see what it gives vitest (story 106.15, DW-4).
describe('scripts/test-group.mjs, run', () => {
  const made = [];
  const temp = () => {
    const dir = mkdtempSync(join(tmpdir(), 'saenlabs-kit-test-group-'));
    made.push(dir);
    return dir;
  };
  afterAll(() => {
    while (made.length) rmSync(made.pop(), { recursive: true, force: true });
  });

  // main with a system that records what it prints and what it would start; `spawn` is vitest's stand-in.
  const runMain = (argv, system = {}, spawn = () => ({ status: 0 })) => {
    const seen = { out: '', err: '', spawned: [] };
    const code = testGroupMain(argv, {
      root: repoRoot,
      groups: GROUPS,
      vitest: join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs'),
      out: (text) => { seen.out += text; },
      err: (text) => { seen.err += text; },
      spawn: (command, args, options) => { seen.spawned.push({ command, args, options }); return spawn(command, args, options); },
      ...system,
    });
    return { code, ...seen };
  };

  // A root with the given test files and a vitest config that runs every tests/**/*.test.mjs.
  const lab = (files) => {
    const root = temp();
    symlinkSync(join(repoRoot, 'node_modules'), join(root, 'node_modules')); // the test files import vitest
    writeFileSync(join(root, 'vitest.config.mjs'), "export default { test: { include: ['tests/**/*.test.mjs'] } };\n");
    for (const file of files) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), "import { it } from 'vitest';\nit('runs', () => {});\n");
    }
    return root;
  };

  it('DW-4: a named group that lists a file that does not exist exits 1, names the group and the file, and never starts vitest', () => {
    const root = lab(['tests/a.test.mjs']);
    const groups = { slow: ['tests/a.test.mjs', 'tests/gone.test.mjs'] };
    const r = runMain(['slow'], { root, groups });
    expect(r.code).toBe(1);
    expect(r.err).toBe('test-group: slow lists tests/gone.test.mjs, which does not exist\n');
    expect(r.out).toBe('');
    expect(r.spawned).toEqual([]);
  });

  it('DW-4: every missing file of the group is named, one line each, in the group\'s order', () => {
    const root = lab(['tests/a.test.mjs']);
    const groups = { slow: ['tests/z.test.mjs', 'tests/a.test.mjs', 'tests/y.test.mjs'] };
    const r = runMain(['slow'], { root, groups });
    expect(r.code).toBe(1);
    expect(r.err).toBe('test-group: slow lists tests/z.test.mjs, which does not exist\ntest-group: slow lists tests/y.test.mjs, which does not exist\n');
    expect(r.spawned).toEqual([]);
  });

  it('DW-4: a group whose files all exist starts vitest with exactly those files and exits with its code', () => {
    const root = lab(['tests/a.test.mjs', 'tests/b.test.mjs']);
    const groups = { slow: ['tests/a.test.mjs', 'tests/b.test.mjs'] };
    for (const status of [0, 1, 7]) {
      const r = runMain(['slow'], { root, groups }, () => ({ status }));
      expect(r.code).toBe(status);
      expect(r.err).toBe('');
      expect(r.spawned).toHaveLength(1);
      expect(r.spawned[0].args.slice(1)).toEqual(['run', 'tests/a.test.mjs', 'tests/b.test.mjs']);
      expect(r.spawned[0].options.cwd).toBe(root);
    }
  });

  it('DW-4: every named group of this repo lists files that exist, so each starts vitest here', () => {
    for (const name of Object.keys(GROUPS)) {
      const r = runMain([name]);
      expect(r.err, name).toBe('');
      expect(r.code, name).toBe(0);
      expect(r.spawned.map((s) => s.args.slice(1)), name).toEqual([['run', ...GROUPS[name]]]);
    }
  });

  it('DW-4: the catch-all names no file as missing, whatever the named groups list', () => {
    const root = lab(['tests/a.test.mjs']);
    const groups = { slow: ['tests/gone.test.mjs'] };
    const r = runMain([CATCH_ALL], { root, groups });
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
    expect(r.spawned[0].args.slice(1)).toEqual(['run', '--exclude', 'tests/gone.test.mjs']);
  });

  it('DW-4: a run of rest that selects no file exits 1: vitest\'s own "no test files" exit', () => {
    const root = lab(['tests/a.test.mjs', 'tests/b.test.mjs']);
    const groups = { first: ['tests/a.test.mjs'], second: ['tests/b.test.mjs'] };
    const outputs = [];
    const real = (command, args, options) => {
      const r = spawnSync(command, args, { ...options, stdio: 'pipe', encoding: 'utf8' });
      outputs.push(`${r.stdout}${r.stderr}`);
      return r;
    };
    const rest = runMain([CATCH_ALL], { root, groups }, real);
    expect(rest.spawned[0].args.slice(1)).toEqual(['run', '--exclude', 'tests/a.test.mjs', '--exclude', 'tests/b.test.mjs']);
    expect(outputs[0]).toMatch(/No test files found/);
    expect(rest.code).toBe(1);
    // and the same root with one file left over for rest runs it and exits 0
    const groupsLeft = { first: ['tests/a.test.mjs'] };
    const left = runMain([CATCH_ALL], { root, groups: groupsLeft }, real);
    expect(outputs[1]).toMatch(/1 passed/);
    expect(left.code).toBe(0);
  }, 60000);

  it('a missing or unknown group, or no vitest, exits 2 as before', () => {
    expect(runMain([]).code).toBe(2);
    const unknown = runMain(['nope']);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain('usage: node scripts/test-group.mjs <group> | --list');
    expect(runMain(['a', 'b']).code).toBe(2);
    const noVitest = runMain(['run-ledger'], { vitest: join(temp(), 'vitest.mjs') });
    expect(noVitest.code).toBe(2);
    expect(noVitest.err).toBe('test-group: vitest is not installed; run npm ci first\n');
    expect(noVitest.spawned).toEqual([]);
  });

  it('--list prints the group names, one per line, the catch-all last', () => {
    const r = runMain(['--list']);
    expect(r.code).toBe(0);
    expect(r.out).toBe(`${groupNames().join('\n')}\n`);
    expect(r.spawned).toEqual([]);
  });

  it('vitest that could not start, or was stopped by a signal, exits 1', () => {
    const failed = runMain(['run-ledger'], {}, () => ({ status: null, error: new Error('spawn failed') }));
    expect(failed.code).toBe(1);
    expect(failed.err).toBe('test-group: vitest could not start: spawn failed\n');
    const killed = runMain(['run-ledger'], {}, () => ({ status: null, signal: 'SIGKILL' }));
    expect(killed.code).toBe(1);
    expect(killed.err).toBe('test-group: vitest was stopped by SIGKILL\n');
  });
});

// ci-ok's step, run with bash as GitHub runs a step, for the results GitHub can give a job it needs.
describe('ci-ok, run', () => {
  const script = () => parse(readWorkflow('ci.yml')).jobs[CI_OK].steps[0].run;
  const runStep = (results) => {
    const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script()], {
      env: { ...process.env, RESULTS: results }, encoding: 'utf8',
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };

  it('passes when every job it needs passed', () => {
    expect(runStep('success success')).toEqual({ code: 0, out: '' });
  });

  it.each([
    ['success failure', 'ended as failure'],
    ['failure success', 'ended as failure'],
    ['success cancelled', 'ended as cancelled'],
    ['skipped success', 'ended as skipped'],
    ['', 'no job results'],
  ])('fails for the results %j', (results, message) => {
    const r = runStep(results);
    expect(r.code).toBe(1);
    expect(r.out).toContain(message);
  });
});

// The guard steps of release.yml, run with bash as GitHub runs a step (bash -e, pipefail), in throwaway folders.
describe('the release guards, run', () => {
  const made = [];
  const temp = () => {
    const dir = mkdtempSync(join(tmpdir(), 'saenlabs-kit-release-'));
    made.push(dir);
    return dir;
  };
  afterAll(() => {
    while (made.length) rmSync(made.pop(), { recursive: true, force: true });
  });

  const script = (name) => stepNamed(parse(readWorkflow(RELEASE)), name).run;
  const runStep = (name, cwd, env) => {
    const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script(name)], {
      cwd, env: { ...process.env, ...env }, encoding: 'utf8',
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };

  describe('the tag matches package.json (break-it: a version mismatch stops the release)', () => {
    const repo = () => {
      const dir = temp();
      writeFileSync(join(dir, 'package.json'), '{ "name": "x", "version": "1.4.0" }\n');
      return dir;
    };

    it('passes for v1.4.0', () => {
      expect(runStep('Check the tag matches package.json', repo(), { GITHUB_REF_NAME: 'v1.4.0' })).toEqual({ code: 0, out: '' });
    });

    it.each(['v1.4.1', 'v1.3.0', '1.4.0', 'v1.4.0-rc.1', 'v1.4', 'v', ''])('stops for the tag %j', (tag) => {
      const r = runStep('Check the tag matches package.json', repo(), { GITHUB_REF_NAME: tag });
      expect(r.code).toBe(1);
      expect(r.out).toContain('::error::the tag');
    });

    it("passes for this repo's own package.json and the matching tag", () => {
      const { version } = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
      expect(runStep('Check the tag matches package.json', repoRoot, { GITHUB_REF_NAME: `v${version}` }).code).toBe(0);
    });
  });

  describe('the tag is on main', () => {
    const git = (cwd, ...args) => {
      const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
        cwd,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.com',
        },
      });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout.trim();
    };
    // main has commit A, origin/main points to it; a side branch adds commit B on top.
    const repo = () => {
      const dir = temp();
      git(dir, 'init', '-q', '-b', 'main');
      git(dir, 'commit', '-q', '--allow-empty', '-m', 'a');
      git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
      const onMain = git(dir, 'rev-parse', 'HEAD');
      git(dir, 'checkout', '-q', '-b', 'side');
      git(dir, 'commit', '-q', '--allow-empty', '-m', 'b');
      return { dir, onMain, offMain: git(dir, 'rev-parse', 'HEAD') };
    };

    it('passes for a commit on main', () => {
      const { dir, onMain } = repo();
      expect(runStep('Check the tag is on main', dir, { GITHUB_SHA: onMain })).toEqual({ code: 0, out: '' });
    });

    it('stops for a commit that is not on main', () => {
      const { dir, offMain } = repo();
      const r = runStep('Check the tag is on main', dir, { GITHUB_SHA: offMain });
      expect(r.code).toBe(1);
      expect(r.out).toContain('is not on main');
    });
  });

  describe('the tools are new enough for trusted publishing', () => {
    // A folder with stand-in node and npm commands that print the given versions, first on the PATH.
    const tools = (node, npm) => {
      const dir = temp();
      for (const [name, version] of [['node', node], ['npm', npm]]) {
        writeFileSync(join(dir, name), `#!/bin/sh\necho ${version}\n`);
        chmodSync(join(dir, name), 0o755);
      }
      return { PATH: `${dir}:${process.env.PATH}` };
    };

    it.each([
      ['v22.14.0', '11.5.1'],
      ['v22.23.5', '11.21.3'],
      ['v24.11.1', '12.0.0'],
    ])('passes for node %s and npm %s', (node, npm) => {
      expect(runStep('Check the tools', temp(), tools(node, npm))).toEqual({ code: 0, out: '' });
    });

    it.each([
      ['v22.13.1', '11.21.3', 'node 22.13.1 is older than 22.14.0'],
      ['v22.9.0', '11.21.3', 'node 22.9.0 is older than 22.14.0'],
      ['v20.19.0', '11.21.3', 'node 20.19.0 is older than 22.14.0'],
      ['v22.23.5', '11.5.0', 'npm 11.5.0 is older than 11.5.1'],
      ['v22.23.5', '10.9.9', 'npm 10.9.9 is older than 11.5.1'],
    ])('stops for node %s and npm %s', (node, npm, message) => {
      const r = runStep('Check the tools', temp(), tools(node, npm));
      expect(r.code).toBe(1);
      expect(r.out).toContain(message);
    });
  });
});

// The npm check, run with a stand-in npm on the PATH that answers `npm view` and `npm pack` as the registry would.
describe('the npm check, run', () => {
  const made = [];
  afterAll(() => {
    while (made.length) rmSync(made.pop(), { recursive: true, force: true });
  });
  const LOCAL = 'sha512-local';
  // view: what `npm view` prints and its exit code; stderr: what it prints there.
  const run = ({ view = '', viewCode = 0, stderr = '' }) => {
    const dir = mkdtempSync(join(tmpdir(), 'saenlabs-kit-on-npm-'));
    made.push(dir);
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(join(dir, 'package.json'), '{ "name": "saenlabs-kit", "version": "1.4.0" }\n');
    writeFileSync(join(dir, 'view.out'), view);
    writeFileSync(join(dir, 'view.err'), stderr);
    writeFileSync(join(bin, 'npm'), [
      '#!/bin/sh',
      `echo "$*" >> '${join(dir, 'calls')}'`,
      'case "$1" in',
      `  view) cat '${join(dir, 'view.out')}'; cat '${join(dir, 'view.err')}' >&2; exit ${viewCode} ;;`,
      `  pack) echo '[{"name":"saenlabs-kit","integrity":"${LOCAL}"}]' ;;`,
      '  *) exit 9 ;;',
      'esac',
      '',
    ].join('\n'));
    chmodSync(join(bin, 'npm'), 0o755);
    const output = join(dir, 'output');
    writeFileSync(output, '');
    const script = stepNamed(parse(readWorkflow(RELEASE)), ON_NPM.name).run;
    const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
      cwd: dir,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_OUTPUT: output },
      encoding: 'utf8',
    });
    const calls = (() => { try { return readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n'); } catch { return []; } })();
    return { code: r.status, out: `${r.stdout}${r.stderr}`, output: readFileSync(output, 'utf8'), calls };
  };

  it('the same tarball on npm: published=true, a notice, and the run passes', () => {
    const r = run({ view: `${LOCAL}\n` });
    expect(r.code).toBe(0);
    expect(r.output).toBe('published=true\n');
    expect(r.out).toContain('::notice::saenlabs-kit@1.4.0 is already on npm with the same tarball');
    expect(r.calls).toEqual(['view saenlabs-kit@1.4.0 dist.integrity', 'pack --dry-run --json --ignore-scripts']);
  });

  it('another tarball on npm for this version: the run stops (break-it)', () => {
    const r = run({ view: 'sha512-other\n' });
    expect(r.code).toBe(1);
    expect(r.output).toBe('');
    expect(r.out).toContain('::error::saenlabs-kit@1.4.0 is already on npm with another tarball');
  });

  it('the version not on npm (E404): published=false, and the publish runs', () => {
    const r = run({ viewCode: 1, stderr: 'npm error code E404\nnpm error 404 No match found for version 1.4.0\n' });
    expect(r.code).toBe(0);
    expect(r.output).toBe('published=false\n');
    expect(r.calls).toEqual(['view saenlabs-kit@1.4.0 dist.integrity']);
  });

  it('any other npm error: the run stops', () => {
    const r = run({ viewCode: 1, stderr: 'npm error code ETIMEDOUT\n' });
    expect(r.code).toBe(1);
    expect(r.output).toBe('');
    expect(r.out).toContain('ETIMEDOUT');
    expect(r.out).toContain('::error::could not ask npm whether saenlabs-kit@1.4.0 exists');
  });
});

describe('the package as released (DW-2)', () => {
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  const lifecycle = (scripts) => PUBLISH_LIFECYCLE.filter((name) => scripts && Object.hasOwn(scripts, name));

  it('is public, at 1.9.9, with the repository npm checks provenance against', () => {
    expect(pkg.private).toBeUndefined();
    expect(pkg.version).toBe('1.9.9');
    expect(pkg.repository?.url).toBe('git+https://github.com/SaenLabs/sl-kit.git');
    expect(pkg.publishConfig?.access).toBe('public');
  });

  it("has the kit's version, so a tag names both", () => {
    expect(JSON.parse(readFileSync(join(repoRoot, 'kit', 'kit.json'), 'utf8')).kitVersion).toBe(pkg.version);
  });

  it('npm publish runs no script of this package in the job that holds the OIDC token', () => {
    expect(lifecycle(pkg.scripts)).toEqual([]);
  });

  it('a lifecycle script is caught', () => {
    expect(lifecycle({ ...pkg.scripts, prepare: 'node x.mjs', postpublish: 'node y.mjs' })).toEqual(['prepare', 'postpublish']);
  });
});

describe('the 1.6.0 notes in docs/reference.md (moved from the README in 105.2) and the changelog (DW-13, DW-14, DW-15)', () => {
  // Line breaks and indentation do not matter to a reader, so they do not matter here.
  const flat = (text) => text.replace(/\s+/g, ' ');
  const readme = flat(readFileSync(join(repoRoot, 'docs', 'reference.md'), 'utf8'));
  const changelogText = readFileSync(join(repoRoot, 'CHANGELOG.md'), 'utf8');
  const changelog = flat(changelogText.slice(changelogText.indexOf('\n## 1.6.0\n'), changelogText.indexOf('\n## 1.5.0\n')));
  const stageFiles = ['settings.md', 'plan.md', 'build.md', 'finish-and-release.md', 'bug-path.md'];

  it('DW-13: the reference (docs/reference.md) tells a repo to have its size check skip the files the kit lock lists', () => {
    const afterTheSync = readme.slice(readme.indexOf('## After the sync'), readme.indexOf('## The quality floor'));
    expect(afterTheSync).toContain(
      'Kit files are checked by the kit lock, run as they are and never edited in your repo. ' +
        'If your repo limits file size, have that check skip the files `.saen/process-kit.lock.json` lists.',
    );
  });

  it('DW-14: the 1.6.0 notes send a repo with an extra layer to its distributor\'s copy of the kit', () => {
    expect(changelog).toContain('A repo whose settings name an extra layer that this package does not ship syncs from the copy of the kit its distributor provides');
    expect(changelog).toContain('not from this public package');
  });

  it('DW-15: the reference names the settings file, and says a repo with its own WORKFLOW.md still gets the stage files', () => {
    expect(readme).toContain('`docs/workflow/settings.md`, after the sync, lists the optional keys');
    expect(readme).not.toContain('`docs/WORKFLOW.md`, after the sync, lists the optional keys');
    expect(readme).toContain(
      'A repo that keeps its own `docs/WORKFLOW.md` this way (an excluded kit file) still receives the five stage files ' +
        'in `docs/workflow/`',
    );
    expect(readme).toContain('which its own file does not point to');
  });

  it('DW-15: the five stage files the reference names are the five the kit ships', () => {
    // 1.8.0: the `recipes/` folder (story 106.8) is not a stage file; any other folder or file still counts.
    // 1.8.3: nor is `sessions.md` (story 109.7), the page for the lead and the worker; 1.9.2: nor `drive.md` (113.9), the driver's.
    const shipped = readdirSync(join(repoRoot, 'kit', 'core', 'docs', 'workflow'), { withFileTypes: true })
      .filter((e) => !['sessions.md', 'drive.md', 'settings-release.md', 'two-machines.md'].includes(e.name) &&(e.isFile() || e.name !== 'recipes')).map((e) => e.name).sort();
    expect(shipped).toEqual([...stageFiles].sort());
    expect(readdirSync(join(repoRoot, 'kit', 'core', 'docs', 'workflow'))).toContain('drive.md');
    for (const file of stageFiles) expect(readme, file).toContain(`\`${file}\``);
  });
});
