/**
 * process-kit-ratchet.test.mjs — story 101.7: shrink-only baselines, `kit/core/.saen/ratchet.mjs`.
 *
 * Each case makes a git repo in a temporary folder with the kit's opt-in.mjs and ratchet.mjs, commits a base (its
 * settings list the baselines, with each baseline file) and a head (the files a pull request changed), and runs
 * `ratchet.mjs check --base <base>` with node (spawnSync, no shell). Every process gets a small environment with an
 * empty temporary home folder, so nothing is read from the real one.
 *
 * The formats, as their docs (Context7, 2026-12-04) give them: ESLint's bulk suppressions file
 * (`eslint-suppressions.json`) is `{ "<file>": { "<rule>": { "count": n } } }` (eslint/eslint
 * lib/services/suppressions-service.js); a gitleaks JSON report is a list of findings, each with `File`, `RuleID`,
 * `StartLine`, `Fingerprint` and more (gitleaks/gitleaks report/finding.go), the fingerprint holding the line.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const KIT_SAEN = join(REPO, 'kit', 'core', '.saen')

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-ratchet-') {
  const d = mkdtempSync(join(tmpdir(), prefix))
  scratch.push(d)
  return d
}
const HOME = temp('kit-ratchet-home-')
const ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir() }

function git(dir, ...args) {
  const r = spawnSync(
    'git',
    ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } },
  )
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

const json = (value) => `${JSON.stringify(value, null, 2)}\n`
const put = (repo, rel, text) => {
  mkdirSync(dirname(join(repo, rel)), { recursive: true })
  writeFileSync(join(repo, rel), text)
}
const settingsWith = (baselines, extra = {}) => json({ ...extra, qualityFloor: { baselines } })

/**
 * Commits `base` (a map of path to text; `.saen/process.json` among them) and then the changes in `head` (text, or
 * null to delete), and returns the repo and the base's id. The scripts are copied in and stay untracked.
 */
function history(base, head = {}) {
  const repo = temp()
  git(repo, 'init', '-q')
  for (const [rel, text] of Object.entries(base)) put(repo, rel, text)
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  const baseId = git(repo, 'rev-parse', 'HEAD')
  for (const [rel, text] of Object.entries(head)) {
    if (text === null) rmSync(join(repo, rel))
    else put(repo, rel, text)
  }
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'head')
  for (const f of ['opt-in.mjs', 'ratchet.mjs']) copyFileSync(join(KIT_SAEN, f), join(repo, '.saen', f))
  return { repo, base: baseId }
}

function ratchet(repo, ...args) {
  const r = spawnSync(process.execPath, [join(repo, '.saen', 'ratchet.mjs'), ...args], { cwd: repo, encoding: 'utf8', env: ENV })
  return { code: r.status, out: r.stdout, err: r.stderr, lines: r.stdout.split('\n').filter(Boolean) }
}
const run = ({ repo, base }) => ratchet(repo, 'check', '--base', base)

/** One baseline of `kind` at `file`, from `before` to `after`. */
const one = (kind, file, before, after) =>
  run(history({ '.saen/process.json': settingsWith([{ file, kind }]), [file]: before }, { [file]: after }))

const eslint = (entries) => json(Object.fromEntries(entries.map(([file, rules]) => [file, Object.fromEntries(rules.map(([rule, count]) => [rule, { count }]))])))
const leak = (File, RuleID, StartLine) => ({
  Description: 'a key',
  StartLine,
  EndLine: StartLine,
  File,
  RuleID,
  Commit: '',
  Fingerprint: `${File}:${RuleID}:${StartLine}`,
})

// ── DW-7 ─────────────────────────────────────────────────────────────────────

describe('ratchet.mjs check: each kind compared in its own form (DW-7)', () => {
  const ES = 'eslint-suppressions.json'
  const GL = '.gitleaks-baseline.json'
  const LN = 'known.txt'
  const CT = 'warnings.count'
  const base = {
    eslint: eslint([['src/a.ts', [['no-unused-vars', 2], ['eqeqeq', 1]]]]),
    gitleaks: json([leak('src/a.ts', 'generic-api-key', 3), leak('src/b.ts', 'aws-key', 9)]),
    lines: 'one\ntwo\nthree\n',
    count: '7\n',
  }
  const FILE = { eslint: ES, gitleaks: GL, lines: LN, count: CT }
  const cases = [
    // kind, name, head, exit, what the line says
    ['eslint', 'a count up', eslint([['src/a.ts', [['no-unused-vars', 3], ['eqeqeq', 1]]]]), 1, 'grew: src/a.ts no-unused-vars 2 to 3'],
    ['eslint', 'a new (file, rule) pair', eslint([['src/a.ts', [['no-unused-vars', 2], ['eqeqeq', 1]]], ['src/c.ts', [['eqeqeq', 1]]]]), 1, 'grew: new: src/c.ts eqeqeq (1)'],
    ['eslint', 'a new rule in a known file', eslint([['src/a.ts', [['no-unused-vars', 1], ['eqeqeq', 1], ['no-var', 1]]]]), 1, 'grew: new: src/a.ts no-var (1)'],
    ['eslint', 'the same', base.eslint, 0, 'did not grow'],
    ['eslint', 'smaller', eslint([['src/a.ts', [['no-unused-vars', 1]]]]), 0, 'shrank by 2'],
    ['gitleaks', 'a new (File, RuleID) pair', json([leak('src/a.ts', 'generic-api-key', 3), leak('src/b.ts', 'aws-key', 9), leak('src/c.ts', 'aws-key', 1)]), 1, 'grew: new: src/c.ts aws-key (1)'],
    ['gitleaks', 'a count up', json([leak('src/a.ts', 'generic-api-key', 3), leak('src/a.ts', 'generic-api-key', 30), leak('src/b.ts', 'aws-key', 9)]), 1, 'grew: src/a.ts generic-api-key 1 to 2'],
    ['gitleaks', 'a moved line with the same pair', json([leak('src/a.ts', 'generic-api-key', 40), leak('src/b.ts', 'aws-key', 2)]), 0, 'did not grow'],
    ['gitleaks', 'smaller', json([leak('src/b.ts', 'aws-key', 9)]), 0, 'shrank by 1'],
    ['lines', 'a new line', 'one\ntwo\nthree\nfour\n', 1, 'grew: new: "four"'],
    ['lines', 'the same, reordered, with blank lines and CRLF', 'three\r\n\r\ntwo\n   \none', 0, 'did not grow'],
    ['lines', 'smaller', 'one\n', 0, 'shrank by 2'],
    ['count', 'higher', '8\n', 1, 'grew: 7 to 8'],
    ['count', 'the same', ' 7 ', 0, 'did not grow'],
    ['count', 'lower', '4', 0, 'shrank by 3'],
  ]
  it.each(cases)('%s, %s: exit %s', (kind, _name, head, code, says) => {
    const r = one(kind, FILE[kind], base[kind], head)
    expect([r.code, r.err]).toEqual([code, ''])
    expect(r.lines).toEqual([`ratchet: ${FILE[kind]} (${kind}) ${says}`])
  })
  it('several baselines: each its own line, and one that grew fails the whole', () => {
    const baselines = [{ file: CT, kind: 'count' }, { file: LN, kind: 'lines' }]
    const r = run(history({ '.saen/process.json': settingsWith(baselines), [CT]: '3', [LN]: 'a\nb\n' }, { [CT]: '2', [LN]: 'a\nb\nc\n' }))
    expect(r.code).toBe(1)
    expect(r.lines).toEqual([`ratchet: ${CT} (count) shrank by 1`, `ratchet: ${LN} (lines) grew: new: "c"`])
  })
  it('many new items: the line names five and counts the rest', () => {
    const r = one('lines', LN, 'a\n', 'a\n1\n2\n3\n4\n5\n6\n7\n')
    expect(r.code).toBe(1)
    expect(r.lines).toEqual([`ratchet: ${LN} (lines) grew: new: "1"; new: "2"; new: "3"; new: "4"; new: "5", and 2 more`])
  })
  it('the work tree is not read: only HEAD is compared', () => {
    const h = history({ '.saen/process.json': settingsWith([{ file: CT, kind: 'count' }]), [CT]: '3' })
    writeFileSync(join(h.repo, CT), '999')
    expect(run(h).lines).toEqual([`ratchet: ${CT} (count) did not grow`])
  })
})

// ── DW-8 ─────────────────────────────────────────────────────────────────────

describe('ratchet.mjs refusals (DW-8)', () => {
  const S = '.saen/process.json'
  const F = 'baseline/known.txt'
  const listed = settingsWith([{ file: F, kind: 'lines' }])

  it('no list at the base: one line, exit 0', () => {
    const r = run(history({ [S]: json({}) }))
    expect([r.code, r.lines.length]).toEqual([0, 1])
    expect(r.lines[0]).toMatch(/lists no baseline in qualityFloor\.baselines$/)
  })
  it('a baseline the base lists but does not have: exit 1, one line', () => {
    const r = run(history({ [S]: listed }, { [F]: 'a\n' }))
    expect([r.code, r.lines]).toEqual([1, [`ratchet: ${F} (lines) the base lists a baseline it does not have`]])
  })
  it.each([
    ['deleted at HEAD', { [F]: null }],
    ['renamed at HEAD', { [F]: null, 'baseline/known-2.txt': 'a\n' }],
  ])('%s: exit 1, "remove it from qualityFloor.baselines on main first"', (_name, head) => {
    const r = run(history({ [S]: listed, [F]: 'a\n' }, head))
    expect([r.code, r.lines]).toEqual([
      1,
      [`ratchet: ${F} (lines) is not at HEAD (deleted or renamed); remove it from qualityFloor.baselines on main first`],
    ])
  })
  it('turned into a link at HEAD: exit 1', () => {
    const h = history({ [S]: listed, [F]: 'a\nb\n', 'empty.txt': '' })
    rmSync(join(h.repo, F))
    symlinkSync('../empty.txt', join(h.repo, F))
    git(h.repo, 'add', '-A')
    git(h.repo, 'commit', '-q', '-m', 'link')
    const r = run(h)
    expect([r.code, r.lines]).toEqual([1, [`ratchet: ${F} (lines) is a symbolic link at HEAD; a baseline must be a regular file`]])
  })
  it('a folder that is a link at HEAD: the baseline is not at HEAD', () => {
    const h = history({ [S]: listed, [F]: 'a\n', 'other/known.txt': '' })
    rmSync(join(h.repo, 'baseline'), { recursive: true })
    symlinkSync('other', join(h.repo, 'baseline'))
    git(h.repo, 'add', '-A')
    git(h.repo, 'commit', '-q', '-m', 'link')
    expect(run(h).code).toBe(1)
  })
  it('a submodule at HEAD: exit 1', () => {
    const h = history({ [S]: listed, [F]: 'a\n' })
    git(h.repo, 'rm', '-q', '--cached', F)
    git(h.repo, 'update-index', '--add', '--cacheinfo', `160000,${h.base},${F}`)
    git(h.repo, 'commit', '-q', '-m', 'submodule')
    const r = run(h)
    expect([r.code, r.lines]).toEqual([1, [`ratchet: ${F} (lines) is a submodule at HEAD; a baseline must be a regular file`]])
  })
  it('a JSON key given twice in one object: exit 1', () => {
    const before = '{"a.ts":{"eqeqeq":{"count":5}}}'
    const twice = '{"a.ts":{"eqeqeq":{"count":5}},"a.ts":{"eqeqeq":{"count":1}}}'
    const r = run(history({ [S]: settingsWith([{ file: 's.json', kind: 'eslint' }]), 's.json': before }, { 's.json': twice }))
    expect([r.code, r.lines]).toEqual([1, ['ratchet: s.json (eslint) gives the JSON key "a.ts" twice in one object at HEAD']])
    // also inside, and when the key is written with an escape
    const inner = '{"a.ts":{"eqeqeq":{"count":5},"eq\\u0065qeq":{"count":1}}}'
    expect(run(history({ [S]: settingsWith([{ file: 's.json', kind: 'eslint' }]), 's.json': before }, { 's.json': inner })).code).toBe(1)
  })
  it.each([
    ['eslint', '[]', 'is not an ESLint suppressions file ({ file: { rule: { count } } })'],
    ['eslint', '{"a.ts":{"r":{"count":-1}}}', 'is not an ESLint suppressions file ({ file: { rule: { count } } })'],
    ['eslint', '{"a.ts":{"r":{"count":1,"x":2}}}', 'is not an ESLint suppressions file ({ file: { rule: { count } } })'],
    ['eslint', '{"a.ts":', 'is not valid JSON'],
    ['gitleaks', '{}', 'is not a gitleaks JSON report (a list of findings with File and RuleID)'],
    ['gitleaks', '[{"File":"a"}]', 'is not a gitleaks JSON report (a list of findings with File and RuleID)'],
    ['count', 'seven', 'is not one whole number'],
    ['count', '1.5', 'is not one whole number'],
    ['count', '1\n2', 'is not one whole number'],
    ['lines', Buffer.from([0xff, 0xfe, 0x0a]), 'is not valid UTF-8'],
  ])('%s %j is not valid in its kind: exit 1', (kind, head, says) => {
    const good = { eslint: '{}', gitleaks: '[]', count: '1', lines: 'a\n' }[kind]
    const r = run(history({ [S]: settingsWith([{ file: 'b', kind }]), b: good }, { b: head }))
    expect(r.code).toBe(1)
    expect(r.lines).toEqual([`ratchet: b (${kind}) ${says} at HEAD`])
  })
  it('a base copy that is not valid in its kind: exit 1', () => {
    const r = run(history({ [S]: settingsWith([{ file: 'b', kind: 'count' }]), b: 'x' }, { b: '1' }))
    expect(r.code).toBe(1)
    expect(r.lines[0]).toMatch(/^ratchet: b \(count\) is not one whole number at the base [0-9a-f]{40}$/)
  })
  it('over 16 MiB: exit 1', () => {
    const big = 'a\n'.repeat(8 * 1024 * 1024 + 1)
    const r = run(history({ [S]: listed, [F]: 'a\n' }, { [F]: big }))
    expect([r.code, r.lines]).toEqual([1, [`ratchet: ${F} (lines) is larger than ${16 * 1024 * 1024} bytes at HEAD`]])
  })
  it.each([[['check', '--base', '$(id)']], [['check', '--base', '-x']], [['check']], [['check', '--base', 'a', 'b']], [['show', '--base', 'x']]])(
    'bad arguments %j: exit 2',
    (args) => {
      const h = history({ [S]: listed, [F]: 'a\n' })
      const r = ratchet(h.repo, ...args)
      expect([r.code, r.out]).toEqual([2, ''])
    },
  )
  it('settings in error at the base: exit 3', () => {
    const r = run(history({ [S]: json({ qualityFloor: { baselines: [{ file: F, kind: 'size' }] } }), [F]: 'a\n' }))
    expect([r.code, r.out]).toEqual([3, ''])
    expect(r.err).toContain('qualityFloor.baselines[0].kind: must be one of eslint, gitleaks, lines, count')
  })
  it('HEAD settings that add a baseline or change a kind are ignored: the base list is used', () => {
    const r = run(
      history(
        { [S]: settingsWith([{ file: 'c', kind: 'count' }]), c: '5', hidden: 'a\n' },
        { [S]: settingsWith([{ file: 'c', kind: 'lines' }, { file: 'hidden', kind: 'lines' }]), c: '6', hidden: 'a\nb\n' },
      ),
    )
    expect([r.code, r.lines]).toEqual([1, ['ratchet: c (count) grew: 5 to 6']])
    // and a list dropped at HEAD is still the base's list
    const dropped = run(history({ [S]: settingsWith([{ file: 'c', kind: 'count' }]), c: '5' }, { [S]: json({}), c: '6' }))
    expect([dropped.code, dropped.lines]).toEqual([1, ['ratchet: c (count) grew: 5 to 6']])
  })
  it('with optIn.judgeFromMain on at the base, a baseline no judgeFiles pattern fits: exit 1', () => {
    const extra = { optIn: { judgeFromMain: true }, judgeFiles: ['.saen/**', 'tests/**'] }
    const r = run(history({ [S]: settingsWith([{ file: F, kind: 'lines' }], extra), [F]: 'a\n' }))
    expect(r.code).toBe(1)
    expect(r.lines).toEqual([
      `ratchet: ${F} (lines) is a baseline that no judgeFiles pattern at the base fits; add it to judgeFiles on main`,
      `ratchet: ${F} (lines) did not grow`,
    ])
    const fits = run(history({ [S]: settingsWith([{ file: F, kind: 'lines' }], { ...extra, judgeFiles: ['baseline/*.txt'] }), [F]: 'a\n' }))
    expect([fits.code, fits.lines]).toEqual([0, [`ratchet: ${F} (lines) did not grow`]])
  })
})
