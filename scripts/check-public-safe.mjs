#!/usr/bin/env node
// check-public-safe.mjs: fails when a tracked file, or a commit message, holds something that must never be public.
//
//   node scripts/check-public-safe.mjs                       checks every file in git's index
//   node scripts/check-public-safe.mjs --rev <commit>        checks every file in that commit (for scanning history)
//   node scripts/check-public-safe.mjs --messages <range>    checks the message of every commit in a range, such as
//                                                            main..HEAD, or every commit reachable from HEAD
//
// The rules are the same for everyone: private package scopes, home folder paths, internal hosts, tokens and keys.
// Private product and repo names are not in this repo. They are checked only when the environment variable
// PUBLIC_SAFE_NAMES_FILE points at a file that lists them, one name per line (blank lines and lines starting
// with # are skipped). Without it the check says that names were not checked.
//
// Exit codes: 0 clean; 1 one or more problems; 2 bad arguments, an unreadable names file, or not inside a git repo.
//
// Each problem is printed as `<file>:<line>: <rule>: <what to do>` (for a message, `<commit>:<line>: ...`). The
// matched text is never printed: CI logs of a public repo are public. When a file's own path breaks a rule, the path
// is hidden too and the file is named by its place in `git ls-files` (or `git ls-tree -r --name-only <commit>`),
// line 0.
//
// It reads git's index, not the working tree, so as a pre-commit hook it checks exactly what is being committed.
// Binary files (a NUL byte in the first 8000 bytes) are checked by path only. Node built-ins and git only.
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const NAMES_FILE_VARIABLE = 'PUBLIC_SAFE_NAMES_FILE';

// The org's npm scope, built from parts so that this file does not hold it.
const PRIVATE_SCOPE = new RegExp(['@', 'saen', 'labs'].join(''), 'i');

export const RULES = {
  'private-scope': 'a private npm scope; use the public package name',
  'private-name': 'a private product or repo name; remove it',
  'home-path': 'an absolute home folder path; use ~ or a relative path',
  'internal-host': 'an internal host name or private IP address; use example.com',
  'github-token': 'a GitHub token; remove it and revoke it',
  'npm-token': 'an npm token; remove it and revoke it',
  'aws-key': 'an AWS key; remove it and revoke it',
  'private-key': 'a private key; remove it and replace the key',
  'token-assignment': 'a secret value assigned in a file; read it from the environment instead',
};

const PATTERN_RULES = [
  ['private-scope', [PRIVATE_SCOPE]],
  [
    'home-path',
    [
      /(?<![A-Za-z0-9._~-])\/(?:home|Users)\/[A-Za-z0-9_][A-Za-z0-9._-]*/,
      /\b[A-Za-z]:[\\/]+Users[\\/]+[A-Za-z0-9_][A-Za-z0-9._-]*/,
    ],
  ],
  [
    'internal-host',
    [
      // In a URL or after user@ only, so that code such as `settings.internal` is not a host.
      /(?:\/\/|@)[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:internal|intranet|corp|lan|local)(?![a-z0-9-])/i,
      /\b[a-z0-9-]+\.railway\.internal\b/i,
      /\b[a-z0-9]{20}\.supabase\.(?:co|in)\b/i,
      /\b[a-z0-9-]+\.up\.railway\.app\b/i,
      // A private IPv4 address: four numbers, so a version such as 10.6.0 is not one.
      /(?<![\d.])(?:10\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}|192\.168\.\d{1,3})\.\d{1,3}(?![\d.]*\d)/,
    ],
  ],
  ['github-token', [/\bgh[pousr]_[A-Za-z0-9]{36,}/, /\bgithub_pat_[A-Za-z0-9_]{22,}/]],
  ['npm-token', [/\bnpm_[A-Za-z0-9]{36,}/]],
  [
    'aws-key',
    [
      /\b(?:AKIA|ASIA|ABIA|ACCA|AGPA|AIDA|AIPA|ANPA|ANVA|AROA|APKA)[A-Z0-9]{16}\b/,
      /aws_secret_access_key\s*[=:]\s*["']?[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/i,
    ],
  ],
  ['private-key', [/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/]],
];

// NAME_TOKEN=value, NAME_SECRET: "value", const NAME_PASSWORD = 'value'. A value is reported when it is 8 or more
// characters of token alphabet holding at least one letter and one digit, and is not a reference such as
// ${VAR}, $VAR, <placeholder>, {{ expression }}, %VAR% or process.env.VAR.
const ASSIGNMENT =
  /\b[A-Z][A-Z0-9_]*_(?:TOKEN|SECRET|PASSWORD|API_KEY|ACCESS_KEY|PRIVATE_KEY)\s*[=:]\s*["'`]?([^\s"'`,;)]*)/g;

function isSecretValue(value) {
  if (/^(?:\$|<|\{|%|process\.env\b)/.test(value)) return false;
  const token = /^[A-Za-z0-9_\-./+=]+$/.test(value) ? value : '';
  return token.length >= 8 && /[A-Za-z]/.test(token) && /\d/.test(token);
}

function hasSecretAssignment(line) {
  for (const match of line.matchAll(ASSIGNMENT)) if (isSecretValue(match[1])) return true;
  return false;
}

// A name as the check compares it: lower case, with everything but the letters a-z and digits 0-9 removed, so one
// entry covers every spelling: `Some-Name`, `some_name`, `SomeName`, `some name`.
export function normalizeName(name) {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

// The names in a names file's text: one per line, blank lines and # comments skipped, each normalized.
export function parseNames(text) {
  const names = new Set();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const name = normalizeName(trimmed);
    if (name !== '') names.add(name);
  }
  return [...names];
}

// Words of a line: runs of letters and digits, split again at camelCase humps, in lower case.
function wordsOf(line) {
  const words = [];
  for (const run of line.match(/[A-Za-z0-9]+/g) ?? []) {
    for (const part of run.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/)) words.push(part.toLowerCase());
  }
  return words;
}

// A line holds a name when whole words in a row, joined, equal it: `Zebra Fox`, `zebra-fox` and `ZebraFox` all hold
// `zebrafox`; `zebrafoxes` does not.
function makeNameMatcher(names) {
  const wanted = new Set(names);
  const longest = Math.max(0, ...names.map((name) => name.length));
  if (longest === 0) return () => false;
  return (line) => {
    const words = wordsOf(line);
    for (let start = 0; start < words.length; start += 1) {
      let joined = '';
      for (let end = start; end < words.length; end += 1) {
        joined += words[end];
        if (joined.length > longest) break;
        if (wanted.has(joined)) return true;
      }
    }
    return false;
  };
}

// The rules one line of text breaks, in RULES order.
export function rulesBrokenBy(line, nameMatches) {
  const broken = [];
  for (const [rule, patterns] of PATTERN_RULES) {
    if (patterns.some((pattern) => pattern.test(line))) broken.push(rule);
  }
  if (nameMatches(line)) broken.push('private-name');
  if (hasSecretAssignment(line)) broken.push('token-assignment');
  return Object.keys(RULES).filter((rule) => broken.includes(rule));
}

function git(args, input) {
  return spawnSync('git', args, { input, maxBuffer: 1024 * 1024 * 1024 });
}

// [{ path, sha }] for every blob in the index, or in a commit's tree.
function listBlobs(rev) {
  const result = rev === undefined
    ? git(['ls-files', '--stage', '-z'])
    : git(['ls-tree', '-r', '--full-tree', '-z', rev, '--']);
  if (result.status !== 0) return null;
  const blobs = [];
  for (const entry of result.stdout.toString('utf8').split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    const fields = entry.slice(0, tab).split(' ');
    const mode = fields[0];
    const sha = rev === undefined ? fields[1] : fields[2];
    if (mode === '160000') continue; // a submodule: its files live in another repo
    blobs.push({ path: entry.slice(tab + 1), sha });
  }
  return blobs;
}

// The contents of each blob, read in one `git cat-file --batch` call.
function readBlobs(blobs) {
  if (blobs.length === 0) return [];
  const result = git(['cat-file', '--batch'], `${blobs.map((blob) => blob.sha).join('\n')}\n`);
  if (result.status !== 0) return null;
  const out = result.stdout;
  const contents = [];
  let at = 0;
  for (let index = 0; index < blobs.length; index += 1) {
    const headerEnd = out.indexOf(0x0a, at);
    const header = out.subarray(at, headerEnd).toString('utf8').split(' ');
    if (header[1] !== 'blob') return null;
    const size = Number(header[2]);
    contents.push(out.subarray(headerEnd + 1, headerEnd + 1 + size));
    at = headerEnd + 1 + size + 1;
  }
  return contents;
}

// [{ commit, message }] for every commit in the range, newest first; null when git cannot read the range.
function readMessages(range) {
  const result = git(['-c', 'log.showSignature=false', 'log', '--no-color', '--format=%x00%H%n%B', range, '--']);
  if (result.status !== 0) return null;
  return result.stdout
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      const newline = entry.indexOf('\n');
      return { commit: entry.slice(0, newline), message: entry.slice(newline + 1) };
    });
}

function isBinary(buffer) {
  return buffer.subarray(0, 8000).includes(0);
}

function problemsInText(text, where, nameMatches, problems) {
  text.split('\n').forEach((line, lineIndex) => {
    for (const rule of rulesBrokenBy(line, nameMatches)) problems.push({ file: where, line: lineIndex + 1, rule });
  });
}

// `names` are the private names, normalized; an empty list checks every other rule.
export function checkFiles(files, names = []) {
  const nameMatches = makeNameMatcher(names);
  const problems = [];
  files.forEach(({ path, content }, index) => {
    const pathRules = rulesBrokenBy(path, nameMatches);
    const shownPath = pathRules.length > 0 ? `(path hidden, file ${index + 1} of the listing)` : path;
    for (const rule of pathRules) problems.push({ file: shownPath, line: 0, rule });
    if (isBinary(content)) return;
    problemsInText(content.toString('utf8'), shownPath, nameMatches, problems);
  });
  return problems;
}

export function checkMessages(messages, names = []) {
  const nameMatches = makeNameMatcher(names);
  const problems = [];
  for (const { commit, message } of messages) problemsInText(message, commit.slice(0, 12), nameMatches, problems);
  return problems;
}

function usage(message) {
  process.stderr.write(`check-public-safe: ${message}\n`);
  process.stderr.write('usage: node scripts/check-public-safe.mjs [--rev <commit> | --messages <range>]\n');
  process.stderr.write(`       ${NAMES_FILE_VARIABLE}=<file> also checks the private names listed in that file\n`);
  return 2;
}

// The names from PUBLIC_SAFE_NAMES_FILE: { names } (an empty list when it is not set) or { error }.
function loadNames(env) {
  const file = env[NAMES_FILE_VARIABLE];
  if (file === undefined || file === '') return { names: [], checked: false };
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return { error: `cannot read the file ${NAMES_FILE_VARIABLE} points at` };
  }
  const names = parseNames(text);
  if (names.length === 0) return { error: `the file ${NAMES_FILE_VARIABLE} points at holds no names` };
  return { names, checked: true };
}

export function main(argv, env = process.env) {
  let rev;
  let range;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = argv[index + 1];
    if (arg === '--rev' || arg === '--messages') {
      if (value === undefined || value === '' || value.startsWith('-')) {
        return usage(arg === '--rev' ? '--rev needs a commit' : '--messages needs a range of commits');
      }
      if (arg === '--rev') rev = value;
      else range = value;
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      usage('checks tracked files, or commit messages, for private names, home paths, internal hosts and secrets');
      return 0;
    } else {
      return usage(`unknown argument ${JSON.stringify(arg)}`);
    }
  }
  if (rev !== undefined && range !== undefined) return usage('--rev and --messages cannot be used together');

  const loaded = loadNames(env);
  if (loaded.error) return usage(loaded.error);
  const namesNote = loaded.checked
    ? `private names checked: ${loaded.names.length}`
    : `private names not checked: ${NAMES_FILE_VARIABLE} is not set`;

  let problems;
  let where;
  if (range !== undefined) {
    const messages = readMessages(range);
    if (messages === null) return usage('cannot read that range of commits (or not inside a git repo)');
    problems = checkMessages(messages, loaded.names);
    where = `${messages.length} commit message(s)`;
  } else {
    const blobs = listBlobs(rev);
    if (blobs === null) return usage(rev === undefined ? 'not inside a git repo' : 'cannot read that commit');
    const contents = readBlobs(blobs);
    if (contents === null) return usage('cannot read the files from git');
    const files = blobs.map((blob, index) => ({ path: blob.path, content: contents[index] }));
    problems = checkFiles(files, loaded.names);
    where = `${files.length} ${rev === undefined ? 'files in the index' : 'files in that commit'}`;
  }

  for (const { file, line, rule } of problems) process.stderr.write(`${file}:${line}: ${rule}: ${RULES[rule]}\n`);
  if (problems.length > 0) {
    const fileCount = new Set(problems.map((problem) => problem.file)).size;
    const unit = range !== undefined ? 'commit message(s)' : 'file(s)';
    process.stderr.write(`public-safety: ${problems.length} problem(s) in ${fileCount} ${unit}; ${namesNote}\n`);
    return 1;
  }
  process.stdout.write(`public-safety: clean (${where}; ${namesNote})\n`);
  return 0;
}

function startedAsScript() {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedAsScript()) process.exitCode = main(process.argv.slice(2));
