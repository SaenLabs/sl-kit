#!/usr/bin/env node
// public-readiness.mjs: before the package is published to npm and the repo is made public, checks that nothing
// private is in anything that would become public, and lists the GitHub settings still to set (RELEASING.md).
//
//   PUBLIC_SAFE_NAMES_FILE=<file> node scripts/public-readiness.mjs [--repo <owner>/<name>]
//
// It checks, with the rules of scripts/check-public-safe.mjs (the private names come from PUBLIC_SAFE_NAMES_FILE):
//   - the files of every commit reachable from every branch, tag and pull request head GitHub has, every local tag
//     and HEAD (`check-public-safe.mjs --rev <commit>` on each), and the message of each of those commits
//     (`--messages`). A ref GitHub has whose commit is not in this checkout is a problem: fetch it and run again.
//   - the text GitHub holds: each pull request's title, body, branch name, reviews and review comments, each issue
//     and comment, each release, each branch and tag name, the repo's description, homepage and topics.
//   - the files `npm pack --dry-run --json --ignore-scripts` would ship; a file outside bin/, src/, kit/, README,
//     LICENSE, CHANGELOG and package.json is a problem too.
//   - with gitleaks installed, `gitleaks git` over the same commits; without it the run can never be READY.
//   - each setting of RELEASING.md's "Settings checklist before the repo is public" the API shows, as set, not set
//     or "check by hand" (the API did not answer). Anything but "set" is a problem, except the approval policy for
//     outside contributors' workflow runs, which GitHub shows only for a public repo: it is listed to check by hand
//     right after the repo is made public, and does not block READY.
//
// It changes nothing: git is only read, `gh` is only called as `gh api --method GET`, npm only packs with --dry-run
// and --ignore-scripts and a throwaway cache. It never fetches: the owner fetches first (RELEASING.md).
//
// NOT READ. GitHub holds more than this script reads, and making the repo public cannot be undone for any of it:
// the edit history of pull request, issue and comment texts; commits a branch was force-pushed away from (GitHub
// still serves them by id); Actions run logs and artifacts; commit comments; review comments' diff hunks; labels and
// milestones; discussions; the wiki and its history; release asset files. The report always prints this list
// (NOT_READ) under "Not read: check by hand before going public", and READY means READY for what this script reads.
//
// Output: each problem names a commit, a pull request or issue number, or a place ("branch 2 of 5 on GitHub"),
// never the matched text, a name from the names file, or a token. The last line is the verdict.
//
// Exit codes: 0 READY; 1 NOT READY; 2 a usage error (bad arguments, PUBLIC_SAFE_NAMES_FILE not set, unreadable or
// empty, not inside a git repo, no GitHub repo known). Plain Node, git, gh and npm; no dependency.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAMES_FILE_VARIABLE, checkFiles, checkMessages, parseNames } from './check-public-safe.mjs';

const CHECK_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-public-safe.mjs');

// As kit/core/.saen/opt-in.mjs: git never opens a bare repo it was not pointed at.
const SAFE_GIT = ['-c', 'safe.bareRepository=explicit'];

// A text from GitHub longer than this is not scanned: it is a problem, to be read by eye.
export const MAX_TEXT = 1_000_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 200;
const PARALLEL = 4;

// What GitHub holds that this script never reads (NOT READ in the header): printed in every report.
export const NOT_READ = Object.freeze([
  'the edit history of pull request, issue and comment texts (GitHub keeps each earlier version)',
  'commits a branch was force-pushed away from, which GitHub still serves by id',
  'GitHub Actions run logs and artifacts',
  'commit comments',
  "review comments' diff hunks",
  'labels and milestones',
  'discussions',
  'the wiki and its history',
  'release asset files',
]);

// The top-level entries the npm package may hold.
const PACKAGE_DIRS = ['bin/', 'src/', 'kit/'];
const PACKAGE_FILES = /^(?:README(?:\.md)?|LICEN[CS]E(?:\.md|\.txt)?|CHANGELOG(?:\.md)?|package\.json)$/i;

// The environment for every child: none of the caller's GIT_* variables (they can name another repo), no prompts.
function childEnv(extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...extra };
}

function git(top, args, input) {
  return spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
    cwd: top,
    input,
    env: childEnv({ LC_ALL: 'C' }),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
}

const isSha = (value) => typeof value === 'string' && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(value);
const isNumber = (value) => Number.isSafeInteger(value) && value >= 0;

// ---------------------------------------------------------------------------------------------------- GitHub (GET)

// The one way this script calls gh: `gh api --method GET <endpoint>`. { data } or { error, http }.
export function ghGet(endpoint) {
  const result = spawnSync('gh', ['api', '--method', 'GET', '-H', 'Accept: application/vnd.github+json', endpoint], {
    env: childEnv({ GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1', GH_PAGER: '' }),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) return { error: 'gh could not start (is it installed?)' };
  if (result.status !== 0) {
    // gh's own message can hold text from the server; only the HTTP status is kept.
    let http = /\(HTTP (\d{3})\)/.exec(result.stderr ?? '')?.[1];
    try {
      const status = String(JSON.parse(result.stdout).status ?? '');
      if (/^\d{3}$/.test(status)) http ??= status;
    } catch {
      // not JSON: only the stderr status counts
    }
    return { error: http ? `GitHub answered HTTP ${http}` : 'gh failed', http: http ? Number(http) : undefined };
  }
  try {
    return { data: JSON.parse(result.stdout) };
  } catch {
    return { error: 'GitHub answered something that is not JSON' };
  }
}

// Every item of a list endpoint, one page at a time. { items } or { error }.
function ghList(path) {
  const items = [];
  const join = path.includes('?') ? '&' : '?';
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const answer = ghGet(`${path}${join}per_page=${PAGE_SIZE}&page=${page}`);
    if (answer.error) return answer;
    if (!Array.isArray(answer.data)) return { error: 'GitHub answered something that is not a list' };
    items.push(...answer.data);
    if (answer.data.length < PAGE_SIZE) return { items };
  }
  return { error: `more than ${MAX_PAGES} pages` };
}

// ---------------------------------------------------------------------------------------------------- the report

function makeReport() {
  const lines = [];
  let problems = 0;
  let settings = 0;
  return {
    section(title) {
      lines.push('', `## ${title}`);
    },
    info(text) {
      lines.push(`  ${text}`);
    },
    problem(text, kind) {
      problems += 1;
      if (kind === 'setting') settings += 1;
      lines.push(`  PROBLEM: ${text}`);
    },
    get problems() {
      return problems;
    },
    get settingProblems() {
      return settings;
    },
    print(stream) {
      stream.write(`${lines.join('\n')}\n`);
    },
  };
}

// ---------------------------------------------------------------------------------------------------- GitHub data

// Reads what GitHub has for the repo. Each list is [] with a problem when it cannot be read.
function readGitHub(slug, report) {
  const base = `repos/${slug}`;
  const github = { refsComplete: true };
  const need = (what, answer) => {
    if (answer.error) {
      report.problem(`cannot read ${what} from GitHub: ${answer.error}`);
      github.refsComplete = false;
      return [];
    }
    return answer.items;
  };
  const repo = ghGet(base);
  if (repo.error || typeof repo.data !== 'object' || repo.data === null || Array.isArray(repo.data)) {
    report.problem(`cannot read the repo from GitHub: ${repo.error ?? 'not an object'}`);
    github.repo = null;
  } else {
    github.repo = repo.data;
  }
  github.branches = need('the branches', ghList(`${base}/branches`));
  github.tags = need('the tags', ghList(`${base}/tags`));
  github.pulls = need('the pull requests', ghList(`${base}/pulls?state=all`));
  github.issues = need('the issues', ghList(`${base}/issues?state=all`));
  github.issueComments = need('the issue and pull request comments', ghList(`${base}/issues/comments`));
  github.reviewComments = need('the pull request review comments', ghList(`${base}/pulls/comments`));
  github.releases = need('the releases', ghList(`${base}/releases`));
  github.reviews = [];
  for (const pull of github.pulls) {
    if (!isNumber(pull?.number)) continue;
    const reviews = need(`the reviews of pull request #${pull.number}`, ghList(`${base}/pulls/${pull.number}/reviews`));
    for (const review of reviews) github.reviews.push({ number: pull.number, review });
  }
  return github;
}

// ---------------------------------------------------------------------------------------------------- commits

// The commits to check: each ref tip GitHub has, every local tag, and HEAD. A GitHub tip missing here is a problem.
function collectTips(top, github, report) {
  const tips = new Set();
  const missing = [];
  const add = (sha, where) => {
    if (!isSha(sha)) {
      report.problem(`${where} has no commit id GitHub gave in the expected form`);
      return;
    }
    if (git(top, ['cat-file', '-e', `${sha}^{commit}`]).status !== 0) missing.push({ sha, where });
    else tips.add(sha);
  };
  github.branches.forEach((branch, index) =>
    add(branch?.commit?.sha, `branch ${index + 1} of ${github.branches.length} on GitHub`));
  github.tags.forEach((tag, index) => add(tag?.commit?.sha, `tag ${index + 1} of ${github.tags.length} on GitHub`));
  for (const pull of github.pulls) {
    if (isNumber(pull?.number)) add(pull?.head?.sha, `the head of pull request #${pull.number}`);
  }
  for (const { sha, where } of missing) {
    report.problem(
      `${where} points at commit ${sha}, which this checkout does not have; fetch it ` +
        "(git fetch <remote> --tags '+refs/heads/*:refs/remotes/<remote>/*' '+refs/pull/*/head:refs/remotes/<remote>/pull/*') " +
        'and run again',
    );
  }
  const local = git(top, ['for-each-ref', '--format=%(objectname) %(*objectname)', 'refs/tags']);
  if (local.status === 0) {
    for (const line of local.stdout.split('\n')) {
      const [object, peeled] = line.split(' ');
      const sha = peeled || object;
      if (isSha(sha) && git(top, ['cat-file', '-e', `${sha}^{commit}`]).status === 0) tips.add(sha);
    }
  }
  const head = git(top, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  if (head.status === 0 && isSha(head.stdout.trim())) tips.add(head.stdout.trim());
  return [...tips];
}

function runCheck(top, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CHECK_SCRIPT, ...args], { cwd: top, env: childEnv() });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('error', () => resolve({ status: null, output }));
    child.on('close', (status) => resolve({ status, output }));
  });
}

// The `<where>:<line>: <rule>: ...` lines check-public-safe prints.
function findingsIn(output) {
  return output
    .split('\n')
    .map((line) => /^(.+):(\d+): ([a-z-]+): /.exec(line))
    .filter(Boolean)
    .map(([, where, line, rule]) => ({ where, line: Number(line), rule }));
}

async function inParallel(items, work) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker));
  return results;
}

async function checkCommits(top, tips, report) {
  report.section('Commits: the files of every commit and every message');
  if (tips.length === 0) {
    report.problem('no commit to check');
    return 0;
  }
  const list = git(top, ['rev-list', '--stdin'], `${tips.join('\n')}\n`);
  if (list.status !== 0) {
    report.problem('git cannot list the commits');
    return 0;
  }
  const commits = list.stdout.split('\n').filter(isSha);
  const results = await inParallel(commits, (commit) => runCheck(top, ['--rev', commit]));
  commits.forEach((commit, index) => {
    const { status, output } = results[index];
    if (status === 0) return;
    if (status !== 1) {
      report.problem(`commit ${commit}: check-public-safe could not check it`);
      return;
    }
    const rules = [...new Set(findingsIn(output).map((finding) => finding.rule))].join(', ');
    report.problem(
      `commit ${commit}: ${findingsIn(output).length} problem(s) in its files (${rules}); ` +
        `see where with: node scripts/check-public-safe.mjs --rev ${commit}`,
    );
  });

  // Messages: one --messages run per tip; a commit reachable from two tips is reported once.
  const messageResults = await inParallel(tips, (tip) => runCheck(top, ['--messages', tip]));
  const seen = new Map();
  messageResults.forEach(({ status, output }, index) => {
    if (status === 0) return;
    if (status !== 1) {
      report.problem(`the messages reachable from commit ${tips[index]}: check-public-safe could not check them`);
      return;
    }
    for (const { where, rule } of findingsIn(output)) {
      if (!seen.has(where)) seen.set(where, new Set());
      seen.get(where).add(rule);
    }
  });
  for (const [commit, rules] of seen) {
    report.problem(`the message of commit ${commit}: ${[...rules].join(', ')}`);
  }
  report.info(`${commits.length} commit(s) checked, from ${tips.length} branch, tag and pull request tip(s)`);
  return commits.length;
}

// ---------------------------------------------------------------------------------------------------- text

function textOf(...parts) {
  return parts.filter((part) => typeof part === 'string').join('\n');
}

function numberFromUrl(url, kind) {
  const match = typeof url === 'string' ? new RegExp(`/${kind}/(\\d+)$`).exec(url) : null;
  return match ? Number(match[1]) : null;
}

function checkGitHubText(github, names, report) {
  report.section('GitHub: pull requests, issues, comments, releases, branch and tag names');
  const items = [];
  const add = (label, text) => items.push({ label, text });
  if (github.repo) {
    add("the repo's description", textOf(github.repo.description));
    add("the repo's homepage", textOf(github.repo.homepage));
    add("the repo's topics", Array.isArray(github.repo.topics) ? textOf(...github.repo.topics) : '');
  }
  github.branches.forEach((branch, index) =>
    add(`the name of branch ${index + 1} of ${github.branches.length} on GitHub`, textOf(branch?.name)));
  github.tags.forEach((tag, index) =>
    add(`the name of tag ${index + 1} of ${github.tags.length} on GitHub`, textOf(tag?.name)));
  let pullCount = 0;
  for (const pull of github.pulls) {
    const label = isNumber(pull?.number) ? `pull request #${pull.number}` : 'a pull request with no number';
    pullCount += 1;
    add(`${label} (title and body)`, textOf(pull?.title, pull?.body));
    add(`${label} (branch names)`, textOf(pull?.head?.ref, pull?.head?.label));
  }
  for (const { number, review } of github.reviews) add(`a review on pull request #${number}`, textOf(review?.body));
  for (const comment of github.reviewComments) {
    const number = numberFromUrl(comment?.pull_request_url, 'pulls');
    add(`a review comment on ${number === null ? 'a pull request' : `pull request #${number}`}`,
      textOf(comment?.body, comment?.path));
  }
  let issueCount = 0;
  for (const issue of github.issues) {
    if (issue && Object.hasOwn(issue, 'pull_request')) continue; // a pull request: checked above
    issueCount += 1;
    add(isNumber(issue?.number) ? `issue #${issue.number}` : 'an issue with no number', textOf(issue?.title, issue?.body));
  }
  for (const comment of github.issueComments) {
    const number = numberFromUrl(comment?.issue_url, 'issues');
    add(`a comment on ${number === null ? 'an issue or pull request' : `issue or pull request #${number}`}`,
      textOf(comment?.body));
  }
  github.releases.forEach((release, index) =>
    add(`release ${index + 1} of ${github.releases.length}`, textOf(release?.name, release?.tag_name, release?.body)));

  const scannable = [];
  for (const item of items) {
    if (item.text.length > MAX_TEXT) report.problem(`${item.label}: larger than ${MAX_TEXT} characters; read it by eye`);
    else scannable.push(item);
  }
  const found = checkMessages(scannable.map((item, index) => ({ commit: String(index), message: item.text })), names);
  const byItem = new Map();
  for (const { file, rule } of found) {
    if (!byItem.has(file)) byItem.set(file, new Set());
    byItem.get(file).add(rule);
  }
  for (const [index, rules] of byItem) report.problem(`${scannable[Number(index)].label}: ${[...rules].join(', ')}`);
  report.info(`${pullCount} pull request(s), ${issueCount} issue(s), ${items.length} text(s) checked`);
  return pullCount + issueCount;
}

// ---------------------------------------------------------------------------------------------------- npm

function checkPackage(top, names, report) {
  report.section('npm: the files the package would ship');
  const cache = mkdtempSync(join(tmpdir(), 'public-readiness-npm-'));
  let result;
  try {
    result = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
      cwd: top,
      env: childEnv({
        npm_config_cache: cache,
        npm_config_update_notifier: 'false',
        npm_config_fund: 'false',
        npm_config_audit: 'false',
        npm_config_logs_max: '0',
      }),
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      shell: process.platform === 'win32',
    });
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
  if (result.error || result.status !== 0) {
    report.problem('npm pack --dry-run failed');
    return 0;
  }
  let files;
  try {
    const parsed = JSON.parse(result.stdout);
    files = parsed[0].files.map((file) => file.path);
    if (!files.every((path) => typeof path === 'string')) throw new Error('bad path');
  } catch {
    report.problem('npm pack --dry-run answered something that is not the expected JSON');
    return 0;
  }
  const contents = [];
  files.forEach((path, index) => {
    const ok = PACKAGE_DIRS.some((dir) => path.startsWith(dir)) || PACKAGE_FILES.test(path);
    const shown = checkFiles([{ path, content: Buffer.alloc(0) }], names).length > 0
      ? `(path hidden, file ${index + 1} of the package)`
      : path;
    if (!ok) report.problem(`${shown}: not one of bin/, src/, kit/, README, LICENSE, CHANGELOG, package.json`);
    try {
      contents.push({ path, content: readFileSync(join(top, path)) });
    } catch {
      report.problem(`${shown}: cannot be read`);
    }
  });
  for (const { file, line, rule } of checkFiles(contents, names)) report.problem(`package file ${file}:${line}: ${rule}`);
  report.info(`${files.length} file(s) would ship`);
  return files.length;
}

// ---------------------------------------------------------------------------------------------------- gitleaks

function checkGitleaks(top, tips, report) {
  report.section('gitleaks: secrets in the history');
  const version = spawnSync('gitleaks', ['version'], { env: childEnv(), encoding: 'utf8' });
  if (version.error) {
    report.problem('gitleaks is not installed, so secrets were checked by this repo\'s rules only; install gitleaks ' +
      '(https://github.com/gitleaks/gitleaks) and run again');
    return;
  }
  if (tips.length === 0) return;
  const dir = mkdtempSync(join(tmpdir(), 'public-readiness-gitleaks-'));
  const reportPath = join(dir, 'report.json');
  try {
    const run = spawnSync('gitleaks', [
      'git', '--no-banner', '--redact', '--exit-code', '0', '--report-format', 'json', '--report-path', reportPath,
      `--log-opts=${tips.join(' ')}`, top,
    ], { cwd: top, env: childEnv(), encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (run.error || run.status !== 0 || !existsSync(reportPath)) {
      report.problem('gitleaks failed (it needs version 8.19 or later, which has `gitleaks git`)');
      return;
    }
    let findings;
    try {
      findings = JSON.parse(readFileSync(reportPath, 'utf8'));
      if (!Array.isArray(findings)) throw new Error('not a list');
    } catch {
      report.problem('gitleaks wrote a report that is not a JSON list');
      return;
    }
    for (const finding of findings) {
      const commit = /^[0-9a-f]{7,64}$/.test(finding?.Commit ?? '') ? finding.Commit : 'an unknown commit';
      const rule = /^[A-Za-z0-9_.:-]{1,64}$/.test(finding?.RuleID ?? '') ? finding.RuleID : 'a rule';
      report.problem(`gitleaks: commit ${commit}: ${rule}`);
    }
    report.info(`${findings.length} gitleaks finding(s)`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------------- settings

const SET = 'set';
const NOT_SET = 'not set';
const BY_HAND = 'check by hand';
// The one setting GitHub refuses to show for a private repo: listed, not counted, so READY can come before going public.
const AFTER_PUBLIC = 'check by hand right after the repo is made public';

// Each rule GitHub reports for a ruleset, by type.
function rulesByType(ruleset) {
  const rules = new Map();
  for (const rule of Array.isArray(ruleset?.rules) ? ruleset.rules : []) {
    if (typeof rule?.type === 'string') rules.set(rule.type, rule.parameters ?? {});
  }
  return rules;
}

function includes(ruleset, patterns) {
  const include = ruleset?.conditions?.ref_name?.include;
  return Array.isArray(include) && include.some((ref) => patterns.includes(ref));
}

function readRulesets(slug) {
  const list = ghList(`repos/${slug}/rulesets?includes_parents=true`);
  if (list.error) return list;
  const full = [];
  for (const item of list.items) {
    if (!isNumber(item?.id)) continue;
    const one = ghGet(`repos/${slug}/rulesets/${item.id}`);
    if (one.error) return one;
    full.push(one.data);
  }
  return { rulesets: full.filter((ruleset) => ruleset?.enforcement === 'active') };
}

function mainRuleset(rulesets) {
  const candidates = rulesets.filter((ruleset) =>
    ruleset?.target === 'branch' && includes(ruleset, ['refs/heads/main', '~DEFAULT_BRANCH', '~ALL']));
  if (candidates.length === 0) return [NOT_SET, 'no active branch ruleset covers main'];
  const missing = new Set();
  for (const ruleset of candidates) {
    missing.clear();
    const rules = rulesByType(ruleset);
    const pr = rules.get('pull_request');
    if (!pr || !(pr.required_approving_review_count >= 1)) missing.add('a pull request with an approval');
    if (!pr?.require_code_owner_review) missing.add('code-owner review');
    const checks = rules.get('required_status_checks');
    if (!checks || !(checks.required_status_checks?.length > 0)) missing.add('a required check');
    if (checks && !checks.strict_required_status_checks_policy) missing.add('checks up to date');
    if (!rules.has('non_fast_forward')) missing.add('no force push');
    if (!rules.has('deletion')) missing.add('no deletion');
    if (Array.isArray(ruleset.bypass_actors) && ruleset.bypass_actors.length > 0) missing.add('an empty bypass list');
    if (!Array.isArray(ruleset.bypass_actors)) missing.add('a readable bypass list');
    if (missing.size === 0) return [SET, ''];
  }
  return [NOT_SET, `missing: ${[...missing].join(', ')}`];
}

function tagRuleset(rulesets) {
  const candidates = rulesets.filter((ruleset) =>
    ruleset?.target === 'tag' && includes(ruleset, ['refs/tags/v*', '~ALL']));
  if (candidates.length === 0) return [NOT_SET, 'no active tag ruleset covers v*'];
  for (const ruleset of candidates) {
    const rules = rulesByType(ruleset);
    if (['creation', 'update', 'deletion'].every((type) => rules.has(type))) {
      const actors = Array.isArray(ruleset.bypass_actors) ? ruleset.bypass_actors.length : 0;
      return [SET, `${actors} bypass actor(s); only the maintainer should be one`];
    }
  }
  return [NOT_SET, 'missing: rules against creating, updating and deleting v* tags'];
}

function readObject(endpoint) {
  const answer = ghGet(endpoint);
  if (answer.error) return answer;
  if (typeof answer.data !== 'object' || answer.data === null || Array.isArray(answer.data)) {
    return { error: 'GitHub answered something that is not an object' };
  }
  return { data: answer.data };
}

function checkSettings(slug, github, report) {
  report.section("Settings: RELEASING.md's checklist before the repo is public");
  const results = [];
  const add = (name, [state, note]) => results.push({ name, state, note });
  const byHand = (error) => [BY_HAND, `the API did not answer (${error})`];
  const owner = slug.split('/')[0];

  const fork = readObject(`repos/${slug}/actions/permissions/fork-pr-contributor-approval`);
  add('Actions: approval for workflow runs from all outside contributors', fork.error
    ? (fork.http === 422 ? [AFTER_PUBLIC, 'GitHub shows it only for a public repo'] : byHand(fork.error))
    : fork.data.approval_policy === 'all_external_contributors'
      ? [SET, '']
      : [NOT_SET, 'the policy is not "all outside contributors"']);

  const workflow = readObject(`repos/${slug}/actions/permissions/workflow`);
  add('Actions: the default workflow token is read-only', workflow.error
    ? byHand(workflow.error)
    : workflow.data.default_workflow_permissions === 'read' ? [SET, ''] : [NOT_SET, 'it can write']);
  add('Actions: may not create or approve pull requests', workflow.error
    ? byHand(workflow.error)
    : workflow.data.can_approve_pull_request_reviews === false ? [SET, ''] : [NOT_SET, 'they may']);

  const actions = readObject(`repos/${slug}/actions/permissions`);
  let allowed;
  if (actions.error) allowed = byHand(actions.error);
  else if (actions.data.allowed_actions !== 'selected') allowed = [NOT_SET, 'every action is allowed'];
  else {
    const selected = readObject(`repos/${slug}/actions/permissions/selected-actions`);
    if (selected.error) allowed = byHand(selected.error);
    else if (selected.data.github_owned_allowed !== true) allowed = [NOT_SET, "GitHub's own actions are not allowed"];
    else if (actions.data.sha_pinning_required === true) allowed = [SET, ''];
    else if (actions.data.sha_pinning_required === false) allowed = [NOT_SET, 'pinning by commit is not required'];
    else allowed = [BY_HAND, 'the API does not show whether pinning by commit is required'];
  }
  add('Actions: only actions from GitHub, pinned by commit', allowed);

  const rulesets = readRulesets(slug);
  add('Ruleset on main', rulesets.error ? byHand(rulesets.error) : mainRuleset(rulesets.rulesets));
  add('Ruleset on v* tags', rulesets.error ? byHand(rulesets.error) : tagRuleset(rulesets.rulesets));

  const security = github.repo?.security_and_analysis;
  const status = (key) => security?.[key]?.status;
  add('Secret scanning', !security || status('secret_scanning') === undefined
    ? [BY_HAND, 'the API does not show it to this account']
    : status('secret_scanning') === 'enabled' ? [SET, ''] : [NOT_SET, 'off']);
  add('Push protection', !security || status('secret_scanning_push_protection') === undefined
    ? [BY_HAND, 'the API does not show it to this account']
    : status('secret_scanning_push_protection') === 'enabled' ? [SET, ''] : [NOT_SET, 'off']);

  const reporting = readObject(`repos/${slug}/private-vulnerability-reporting`);
  add('Private vulnerability reporting', reporting.error
    ? byHand(reporting.error)
    : reporting.data.enabled === true ? [SET, ''] : [NOT_SET, 'off']);

  add('Wiki off', !github.repo || typeof github.repo.has_wiki !== 'boolean'
    ? [BY_HAND, 'the repo could not be read']
    : github.repo.has_wiki ? [NOT_SET, 'the wiki is on'] : [SET, '']);

  const org = readObject(`orgs/${owner}`);
  add('Two-factor authentication required for every member', org.error
    ? byHand(org.error)
    : typeof org.data.two_factor_requirement_enabled !== 'boolean'
      ? [BY_HAND, 'the API does not show it to this account']
      : org.data.two_factor_requirement_enabled ? [SET, ''] : [NOT_SET, 'not required']);

  for (const { name, state, note } of results) {
    const line = `${name}: ${state}${note ? ` (${note})` : ''}`;
    if (state === SET || state === AFTER_PUBLIC) report.info(line);
    else report.problem(line, 'setting');
  }
  report.info('Pull request titles and bodies: checked with the GitHub text above');
}

// ---------------------------------------------------------------------------------------------------- main

function usage(message) {
  process.stderr.write(`public-readiness: ${message}\n`);
  process.stderr.write(`usage: ${NAMES_FILE_VARIABLE}=<file> node scripts/public-readiness.mjs [--repo <owner>/<name>]\n`);
  return 2;
}

const SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// The GitHub repo package.json names, as owner/name, or undefined.
function slugFromPackage(top) {
  try {
    const pkg = JSON.parse(readFileSync(join(top, 'package.json'), 'utf8'));
    const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
    const match = /github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url ?? '');
    return match ? `${match[1]}/${match[2]}` : undefined;
  } catch {
    return undefined;
  }
}

export async function main(argv, out = process.stdout) {
  let slug;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--repo') {
      slug = argv[index + 1];
      if (!slug || !SLUG.test(slug)) return usage('--repo needs <owner>/<name>');
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      usage('checks that nothing private would become public; changes nothing');
      return 0;
    } else {
      return usage(`unknown argument ${JSON.stringify(arg)}`);
    }
  }

  const namesFile = process.env[NAMES_FILE_VARIABLE];
  if (!namesFile) return usage(`${NAMES_FILE_VARIABLE} is not set; no verdict without the private names`);
  let names;
  try {
    names = parseNames(readFileSync(namesFile, 'utf8'));
  } catch {
    return usage(`cannot read the file ${NAMES_FILE_VARIABLE} points at; no verdict`);
  }
  if (names.length === 0) return usage(`the file ${NAMES_FILE_VARIABLE} points at holds no names; no verdict`);

  const topResult = git(process.cwd(), ['rev-parse', '--show-toplevel']);
  if (topResult.status !== 0) return usage('not inside a git repo');
  const top = topResult.stdout.trim();
  slug ??= slugFromPackage(top);
  if (!slug || !SLUG.test(slug)) return usage('no GitHub repo in package.json; pass --repo <owner>/<name>');

  const report = makeReport();
  report.info(`public-readiness for ${slug}; private names checked: ${names.length}; nothing is changed`);
  report.section('GitHub: reading (GET only)');
  const github = readGitHub(slug, report);
  report.info(`${github.branches.length} branch(es), ${github.tags.length} tag(s), ${github.pulls.length} pull ` +
    `request(s) on GitHub`);
  const tips = collectTips(top, github, report);
  const commitCount = await checkCommits(top, tips, report);
  const textCount = checkGitHubText(github, names, report);
  const fileCount = checkPackage(top, names, report);
  checkGitleaks(top, tips, report);
  checkSettings(slug, github, report);

  report.print(out);
  out.write(`\nNot read: check by hand before going public\n${NOT_READ.map((item) => `  - ${item}`).join('\n')}\n`);
  const privateProblems = report.problems - report.settingProblems;
  out.write(`\nprivate content and checks: ${privateProblems === 0 ? 'nothing private found' : `${privateProblems} problem(s)`}; ` +
    `settings: ${report.settingProblems === 0 ? 'all set' : `${report.settingProblems} not set or to check by hand`}\n`);
  if (report.problems === 0) {
    out.write(
      `public-readiness: READY for what this script reads; see the list "Not read" above — nothing private found in ` +
        `${commitCount} commits, ${commitCount} messages, ${textCount} pull requests and issues, the npm package ` +
        `(${fileCount} files); every setting in RELEASING.md is set.\n`,
    );
    return 0;
  }
  out.write(`public-readiness: NOT READY — ${report.problems} problems; nothing was changed.\n`);
  return 1;
}

function startedAsScript() {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedAsScript()) process.exitCode = await main(process.argv.slice(2));
