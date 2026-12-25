// The test groups' time limits (story 119.10, DW-5 and DW-6; moved here from tests/workflows.test.mjs by lead ruling 3,
// so that file stops growing). The test step of ci.yml and of release.yml passes its own job's timeout-minutes as
// TEST_GROUP_LIMIT_MINUTES, and scripts/test-group.mjs fails a green group that ran over 60% of it; both workflows
// list the same groups; and each release job's timeout-minutes is at least the matching ci.yml job's (verify runs
// what test runs; checks what checks runs).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { GROUPS, groupNames, main as testGroupMain } from '../scripts/test-group.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const readWorkflow = (name) => readFileSync(join(repoRoot, '.github', 'workflows', name), 'utf8');
const RELEASE = 'release.yml';
const TEST_RUN = 'node scripts/test-group.mjs "$TEST_GROUP"';
const LIMIT_ENV = 'TEST_GROUP_LIMIT_MINUTES';
const MATCHING_JOBS = { verify: 'test', checks: 'checks' };
const jobsOf = (workflow) => (workflow.jobs && typeof workflow.jobs === 'object' ? Object.entries(workflow.jobs) : []);
const stepsOf = (job) => (Array.isArray(job?.steps) ? job.steps : []);
const testStepOf = (job) => stepsOf(job).find((step) => typeof step?.run === 'string' && step.run.trim() === TEST_RUN);

// Returns one { rule, where } per broken rule: group-limit, group-lists or release-limit.
function limitProblems(ciText, releaseText) {
  const problems = [];
  const add = (rule, where) => problems.push({ rule, where });
  const workflows = [['ci.yml', parse(ciText) ?? {}], [RELEASE, parse(releaseText) ?? {}]];
  const groups = [];
  for (const [file, workflow] of workflows) {
    const testJobs = jobsOf(workflow).filter(([, job]) => testStepOf(job) !== undefined);
    groups.push(testJobs.map(([, job]) => job.strategy?.matrix?.group));
    for (const [jobName, job] of testJobs) {
      const limit = testStepOf(job).env?.[LIMIT_ENV];
      const minutes = job['timeout-minutes'];
      if (!Number.isInteger(minutes) || !Number.isInteger(limit) || limit !== minutes) add('group-limit', `${file} ${jobName}: ${LIMIT_ENV} ${limit}, timeout-minutes ${minutes}`);
    }
  }
  if (JSON.stringify(groups[0]) !== JSON.stringify(groups[1])) add('group-lists', `ci.yml ${JSON.stringify(groups[0])}, ${RELEASE} ${JSON.stringify(groups[1])}`);
  const [ci, release] = workflows.map(([, workflow]) => workflow);
  for (const [releaseJob, ciJob] of Object.entries(MATCHING_JOBS)) {
    const [r, c] = [release.jobs?.[releaseJob]?.['timeout-minutes'], ci.jobs?.[ciJob]?.['timeout-minutes']];
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < c) add('release-limit', `${RELEASE} ${releaseJob} ${r}, ci.yml ${ciJob} ${c}`);
  }
  return problems;
}
const limitRulesOf = (ciText, releaseText) => [...new Set(limitProblems(ciText, releaseText).map((problem) => problem.rule))];

describe('119.10 DW-6: the workflows pass each job\'s limit, list the same groups, and no release job is under CI', () => {
  it('this repo\'s ci.yml and release.yml keep every rule', () => {
    expect(limitProblems(readWorkflow('ci.yml'), readWorkflow(RELEASE))).toEqual([]);
    const [ci, release] = [parse(readWorkflow('ci.yml')).jobs, parse(readWorkflow(RELEASE)).jobs];
    expect([ci.test['timeout-minutes'], release.verify['timeout-minutes']]).toEqual([20, 25]); // main f741c46's, kept
    expect(release.checks['timeout-minutes']).toBeGreaterThanOrEqual(ci.checks['timeout-minutes']);
    expect(ci.test.strategy.matrix.group).toEqual(groupNames());
  });
  const breaks = [
    // B-5: a release job at 15 against CI's 20, the step's limit kept equal to the job's
    ['the release test job at 15', ['release-limit'], (c, r) => { r.jobs.verify['timeout-minutes'] = 15; testStepOf(r.jobs.verify).env[LIMIT_ENV] = 15; }],
    ['the release checks job at 15', ['release-limit'], (c, r) => { r.jobs.checks['timeout-minutes'] = 15; }],
    ['a group left out of the release list', ['group-lists'], (c, r) => { r.jobs.verify.strategy.matrix.group = groupNames().filter((name) => name !== 'slow-b'); }],
    ['no limit passed in ci.yml', ['group-limit'], (c) => { delete testStepOf(c.jobs.test).env[LIMIT_ENV]; }],
    ['release.yml passing CI\'s limit, not its own', ['group-limit'], (c, r) => { testStepOf(r.jobs.verify).env[LIMIT_ENV] = 20; }],
    ['the limit as a string', ['group-limit'], (c) => { testStepOf(c.jobs.test).env[LIMIT_ENV] = '20'; }],
  ];
  for (const [name, rules, change] of breaks) {
    it(`breaks: ${name}`, () => {
      const [c, r] = [parse(readWorkflow('ci.yml')), parse(readWorkflow(RELEASE))];
      change(c, r);
      expect(limitRulesOf(stringify(c), stringify(r))).toEqual(rules);
    });
  }
});

describe('119.10 DW-5: scripts/test-group.mjs fails a green group past 60% of its limit', () => {
  // main with a system that records what it prints; vitest's stand-in returns `status`, and the clock gives `minutes`
  // between the start and the end of vitest's run.
  const runMain = (argv, env, minutes = 0, status = 0) => {
    const seen = { out: '', err: '', spawned: 0 };
    const times = [0, minutes * 60000];
    const code = testGroupMain(argv, {
      root: repoRoot, groups: GROUPS, vitest: join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs'),
      out: (text) => { seen.out += text; }, err: (text) => { seen.err += text; },
      spawn: () => { seen.spawned++; return { status }; }, env, now: () => times.shift(),
    });
    return { code, ...seen };
  };
  it('B-5: a green group that ran 13 of a 20-minute limit exits 1 with the line; 12 is within', () => {
    const over = runMain(['run-ledger'], { TEST_GROUP_LIMIT_MINUTES: '20' }, 13);
    expect(over.code).toBe(1);
    expect(over.err).toBe('test-group: run-ledger ran 13.0 min, over 60% of 20\n');
    const within = runMain(['rest'], { TEST_GROUP_LIMIT_MINUTES: '20' }, 12);
    expect([within.code, within.err]).toEqual([0, '']);
    expect(within.out).toBe('test-group: rest ran 12.0 min, within 60% of 20\n');
  });
  it('a red group keeps vitest\'s code and still prints its time; no limit set prints nothing', () => {
    for (const status of [1, 7]) {
      const red = runMain(['run-ledger'], { TEST_GROUP_LIMIT_MINUTES: '20' }, 13, status);
      expect(red.code).toBe(status);
      expect(red.err).toBe('test-group: run-ledger ran 13.0 min, over 60% of 20\n');
    }
    const unset = runMain(['run-ledger'], {}, 300);
    expect([unset.code, unset.out, unset.err]).toEqual([0, '', '']);
  });
  it('a limit that is not a whole number of minutes from 1 to 360 exits 2 before vitest starts', () => {
    for (const bad of ['abc', '0', '1.5', '-3', '361']) {
      const r = runMain(['run-ledger'], { TEST_GROUP_LIMIT_MINUTES: bad });
      expect(r.code, bad).toBe(2);
      expect(r.err).toBe('test-group: TEST_GROUP_LIMIT_MINUTES must be a whole number of minutes from 1 to 360\n');
      expect(r.spawned).toBe(0);
    }
  });
});
