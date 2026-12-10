import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { checkFiles } from '../../scripts/check-public-safe.mjs'
import { PKG, check, cleanup, put, runBin, syncedRepo } from '../fixtures/cli/helpers.mjs'

// Story 108.7: `saenlabs-kit check` flags repo instruction files that contradict a kit rule, and committed Claude
// settings that do not turn AI attribution off. Each describe is one Done When item of the story. The word patterns
// are in src/process/drift.mjs; the fixture lines are in tests/fixtures/cli/drift/.

afterEach(() => cleanup())

const FIX = join(PKG, 'tests', 'fixtures', 'cli', 'drift')
const WRONG = JSON.parse(readFileSync(join(FIX, 'wrong-lines.json'), 'utf8'))
const RIGHT = readFileSync(join(FIX, 'right-lines.txt'), 'utf8')
  .split('\n')
  .filter((l) => l !== '' && !l.startsWith('#'))
const KIT_REF = {
  'builder-suite': 'docs/WORKFLOW.md, Check order',
  'builder-none': 'docs/WORKFLOW.md, Check order',
  'batch-full': 'docs/workflow/build.md, Batch gate (step 5)',
  'approval-per-step': 'docs/process/RULES.md, Story-first gate',
  'ai-trailer': 'docs/process/RULES.md, Commit rules',
}
const ATTRIBUTION_LINE =
  'drift: .claude/settings.json: attribution: contradicts the kit (docs/process/RULES.md, Commit rules): ' +
  '.claude/settings.json at HEAD does not set "attribution": false'
const FILES = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', '.claude/CLAUDE.md', '.github/copilot-instructions.md']
const WRONG_SUITE = WRONG['builder-suite'][0]

/** A repo synced from kit A (layers core and checkpoint, so the rules apply) with these files in it. */
const repoWith = (files = {}, patch) => {
  const repo = syncedRepo(['core', 'checkpoint'], patch)
  for (const [rel, text] of Object.entries(files)) put(repo, rel, text)
  return repo
}
const findings = (lines) => lines.filter((l) => /^drift: .*(?:: contradicts the kit \(|: not JSON$)/.test(l))
const drift = (rule, path, n, text) => `drift: ${path}:${n}: ${rule}: contradicts the kit (${KIT_REF[rule]}): ${text}`

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'tester',
  GIT_AUTHOR_EMAIL: 'tester@example.com',
  GIT_COMMITTER_NAME: 'tester',
  GIT_COMMITTER_EMAIL: 'tester@example.com',
}
const git = (repo, args) => {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: GIT_ENV })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
}
/** Makes `repo` a git repository with one commit: its settings and, when `settings` is not null, Claude's. */
function commitIn(repo, settings) {
  git(repo, ['init', '-q'])
  const paths = ['.saen/process.json']
  if (settings !== null) {
    put(repo, '.claude/settings.json', settings)
    paths.push('.claude/settings.json')
  }
  git(repo, ['add', '--', ...paths])
  git(repo, ['commit', '-q', '-m', 'first', '--no-gpg-sign'])
}
const fixtureSettings = (name) => readFileSync(join(FIX, 'settings', name), 'utf8')

describe('DW-1: which files are read', () => {
  it('reads each of the five instruction files, naming its path and line', () => {
    const files = Object.fromEntries(FILES.map((f, i) => [f, `# Rules\n\nnote ${i}\n${WRONG_SUITE}\n`]))
    const r = check(repoWith(files))
    expect(r.code).toBe(1)
    expect(findings(r.lines)).toEqual(FILES.map((f) => drift('builder-suite', f, 4, WRONG_SUITE)))
  })

  it('reads no other file, whatever it holds', () => {
    const others = [
      'docs/CLAUDE.md',
      '.github/CLAUDE.md',
      '.claude/AGENTS.md',
      'README.md',
      'CONTRIBUTING.md',
      '.cursorrules',
      '.claude/agents/builder.md',
      '.claude/settings.local.json',
      'AGENT.md',
    ]
    const files = Object.fromEntries(others.map((f) => [f, `${WRONG_SUITE}\n`]))
    const r = check(repoWith({ ...files, 'GEMINI.md': `${WRONG_SUITE}\n` }))
    expect(findings(r.lines)).toEqual([drift('builder-suite', 'GEMINI.md', 1, WRONG_SUITE)])
    expect(r.lines.filter((l) => l.startsWith('note: drift'))).toEqual([])
  })

  it('reads no link: a linked file or a linked folder, with a note that says why', () => {
    const text = `${WRONG_SUITE}\n`
    const repo = repoWith({ 'docs/real.md': text, 'elsewhere/copilot-instructions.md': text })
    symlinkSync('docs/real.md', join(repo, 'CLAUDE.md'))
    symlinkSync('elsewhere', join(repo, '.github'))
    const r = check(repo)
    expect(findings(r.lines)).toEqual([])
    expect(r.lines.filter((l) => l.startsWith('note: drift'))).toEqual([
      'note: drift not checked: CLAUDE.md (a symbolic link)',
      'note: drift not checked: .github/copilot-instructions.md (a symbolic link)',
    ])
    expect(r.code).toBe(0)
  })

  it('reads a regular file of exactly 1 MiB and not one byte more; a folder of that name is not read either', () => {
    const line = `${WRONG_SUITE}\n`
    const pad = (bytes) => `${line}${'x'.repeat(bytes - line.length)}`
    const repo = repoWith({ '.claude/CLAUDE.md': pad(1024 * 1024), 'GEMINI.md': pad(1024 * 1024 + 1) })
    mkdirSync(join(repo, 'AGENTS.md'))
    const r = check(repo)
    expect(findings(r.lines)).toEqual([drift('builder-suite', '.claude/CLAUDE.md', 1, WRONG_SUITE)])
    expect(r.lines.filter((l) => l.startsWith('note: drift'))).toEqual([
      'note: drift not checked: AGENTS.md (not a regular file)',
      'note: drift not checked: GEMINI.md (over 1 MiB)',
    ])
  })
})

describe('DW-2: a line that contradicts a rule', () => {
  it('gives one line for each phrasing, with the rule, the kit file and section and the text, and exit 1', () => {
    expect(Object.keys(WRONG).sort()).toEqual(Object.keys(KIT_REF).sort())
    for (const [rule, lines] of Object.entries(WRONG)) expect(lines.length, rule).toBeGreaterThanOrEqual(3)
    const all = Object.entries(WRONG).flatMap(([rule, lines]) => lines.map((text) => ({ rule, text })))
    const r = check(repoWith({ 'CLAUDE.md': `${all.map((a) => a.text).join('\n')}\n` }))
    expect(r.code).toBe(1)
    expect(findings(r.lines)).toEqual(all.map((a, i) => drift(a.rule, 'CLAUDE.md', i + 1, a.text)))
  })

  it('the five fixture examples of the story are each one line of their own rule', () => {
    const cases = [
      ['builders run the full test suite before READY', 'builder-suite'],
      ['builders run no tests', 'builder-none'],
      ['run every check that reads a changed file at each batch merge', 'batch-full'],
      ['ask the owner to approve each story', 'approval-per-step'],
      ['add a Co-Authored-By line', 'ai-trailer'],
    ]
    const r = check(repoWith({ 'AGENTS.md': `${cases.map((c) => c[0]).join('\n')}\n` }))
    expect(findings(r.lines)).toEqual(cases.map(([text, rule], i) => drift(rule, 'AGENTS.md', i + 1, text)))
  })

  it('a phrasing that follows a negation is no finding, so the rule is not read from its words alone', async () => {
    const { rulesBrokenBy } = await import('../../src/process/drift.mjs')
    for (const [rule, lines] of Object.entries(WRONG)) {
      for (const text of lines) {
        expect(rulesBrokenBy(text), text).toEqual([rule])
        const bare = text.replace(/^- /, '')
        expect(rulesBrokenBy(`Never: ${bare.charAt(0).toLowerCase()}${bare.slice(1)}`), `never: ${bare}`).toEqual([])
      }
    }
  })
})

describe('DW-3: lines that agree with the kit', () => {
  it('gives no line for them; only the one wrong line among them is a finding', () => {
    expect(RIGHT.length).toBeGreaterThanOrEqual(10)
    const control = WRONG['batch-full'][1]
    const text = `${[...RIGHT.slice(0, 12), control, ...RIGHT.slice(12)].join('\n')}\n`
    const r = check(repoWith({ 'CLAUDE.md': text }))
    expect(r.code).toBe(1)
    expect(findings(r.lines)).toEqual([drift('batch-full', 'CLAUDE.md', 13, control)])
  })
})

describe('DW-4: the attribution setting at HEAD', () => {
  it('accepts false and empty strings; any other form of the setting gives the one line', () => {
    const table = [
      ['attribution-false.json', []],
      ['attribution-empty.json', []],
      ['attribution-half.json', [ATTRIBUTION_LINE]],
      ['attribution-true.json', [ATTRIBUTION_LINE]],
      ['attribution-missing.json', [ATTRIBUTION_LINE]],
      ['array.json', [ATTRIBUTION_LINE]],
      ['not-json.json', ['drift: .claude/settings.json: not JSON']],
    ]
    for (const [name, expected] of table) {
      const repo = repoWith()
      commitIn(repo, fixtureSettings(name))
      const r = check(repo)
      expect(findings(r.lines), name).toEqual(expected)
      expect(r.code, name).toBe(expected.length === 0 ? 0 : 1)
    }
  })

  it('a settings file that is not committed gives the same one line as a file without the setting', () => {
    const repo = repoWith()
    commitIn(repo, null)
    const r = check(repo)
    expect(findings(r.lines)).toEqual([ATTRIBUTION_LINE])
    expect(r.code).toBe(1)
  })

  it('reads the file at HEAD, not the work tree', () => {
    const bad = repoWith()
    commitIn(bad, fixtureSettings('attribution-missing.json'))
    put(bad, '.claude/settings.json', fixtureSettings('attribution-false.json'))
    expect(findings(check(bad).lines)).toEqual([ATTRIBUTION_LINE])
    const good = repoWith()
    commitIn(good, fixtureSettings('attribution-false.json'))
    put(good, '.claude/settings.json', fixtureSettings('attribution-missing.json'))
    expect(findings(check(good).lines)).toEqual([])
  })

  it('a folder with no commit has nothing committed to read: no line until the first commit', () => {
    const repo = repoWith()
    git(repo, ['init', '-q'])
    expect(findings(check(repo).lines)).toEqual([])
    git(repo, ['add', '--', '.saen/process.json'])
    git(repo, ['commit', '-q', '-m', 'first', '--no-gpg-sign'])
    expect(findings(check(repo).lines)).toEqual([ATTRIBUTION_LINE])
  })

  it('a repo that does not take the core layer is not read for drift; the same repo with core is', () => {
    const plain = syncedRepo(['checkpoint'])
    put(plain, 'CLAUDE.md', `${WRONG_SUITE}\n`)
    commitIn(plain, fixtureSettings('attribution-missing.json'))
    expect(findings(check(plain).lines)).toEqual([])
    const withCore = repoWith({ 'CLAUDE.md': `${WRONG_SUITE}\n` })
    commitIn(withCore, fixtureSettings('attribution-missing.json'))
    const expected = [drift('builder-suite', 'CLAUDE.md', 1, WRONG_SUITE), ATTRIBUTION_LINE]
    expect(findings(check(withCore).lines)).toEqual(expected)
  })
})

describe('DW-5: drift.allow', () => {
  const allowing = (allow) => (c) => (c.drift = { allow })
  it('turns that rule of that file into one note, and check exits 0 when nothing else is wrong', () => {
    const text = `${WRONG['builder-suite'].join('\n')}\n`
    const repo = repoWith({ 'CLAUDE.md': text }, allowing(['CLAUDE.md:builder-suite']))
    const r = check(repo)
    expect(findings(r.lines)).toEqual([])
    expect(r.lines.filter((l) => l.startsWith('note: drift'))).toEqual(['note: drift allowed: CLAUDE.md:builder-suite'])
    expect(r.code).toBe(0)
  })

  it('hides no other rule and no other file', () => {
    const files = { 'CLAUDE.md': `${WRONG['batch-full'][0]}\n${WRONG_SUITE}\n`, 'AGENTS.md': `${WRONG_SUITE}\n` }
    const r = check(repoWith(files, allowing(['CLAUDE.md:builder-suite', 7, 'AGENTS.md'])))
    expect(findings(r.lines)).toEqual([
      drift('batch-full', 'CLAUDE.md', 1, WRONG['batch-full'][0]),
      drift('builder-suite', 'AGENTS.md', 1, WRONG_SUITE),
    ])
    expect(r.code).toBe(1)
  })

  it('accepts the attribution finding of the settings file too', () => {
    const repo = repoWith({}, allowing(['.claude/settings.json:attribution']))
    commitIn(repo, fixtureSettings('attribution-missing.json'))
    const r = check(repo)
    expect(findings(r.lines)).toEqual([])
    const notes = r.lines.filter((l) => l.startsWith('note: drift'))
    expect(notes).toEqual(['note: drift allowed: .claude/settings.json:attribution'])
    expect(r.code).toBe(0)
  })
})

describe('DW-6: a printed line is escaped and cut', () => {
  const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/
  const shownOf = (line) => line.slice(line.indexOf('): ') + 3)

  it('escapes control and direction characters and cuts the text to 120 characters', () => {
    const wrong = `${WRONG_SUITE}\u001b[31m red \u202Eevil\u2066 \u2028 \u0007 ${'long '.repeat(80)}`
    const r = check(repoWith({ 'CLAUDE.md': `${wrong}\n` }))
    const [line] = findings(r.lines)
    expect(line).toMatch(/^drift: CLAUDE\.md:1: builder-suite: contradicts the kit \(/)
    expect(UNSAFE.test(line)).toBe(false)
    expect(r.lines.every((l) => !UNSAFE.test(l))).toBe(true)
    const shown = shownOf(line)
    expect(shown.length).toBeLessThanOrEqual(120)
    expect(shown.endsWith('...')).toBe(true)
    expect(shown.startsWith(`${WRONG_SUITE}\\x1b[31m red \\u202eevil`)).toBe(true)
  })

  it('shows a short line whole, escaped, with a lone carriage return and a tab kept on the one line', () => {
    const wrong = `${WRONG['builder-none'][0]}\tdone\rend`
    const r = check(repoWith({ 'CLAUDE.md': `${wrong}\r\n` }))
    const shown = `${WRONG['builder-none'][0]}\\x09done\\x0dend`
    expect(findings(r.lines)).toEqual([drift('builder-none', 'CLAUDE.md', 1, shown)])
  })

  it('lists at most 200 lines of a file and says how many more there are', () => {
    const wrong = WRONG['builder-none'][0]
    const r = check(repoWith({ 'CLAUDE.md': `${wrong}\n`.repeat(250) }))
    const found = findings(r.lines)
    expect(found.length).toBe(200)
    expect(found[199]).toBe(drift('builder-none', 'CLAUDE.md', 200, wrong))
    expect(r.lines).toContain('drift: CLAUDE.md: 50 more lines contradict the kit; the first 200 are listed')
    expect(r.code).toBe(1)
  })

  it('a line of exactly 120 characters is shown whole', () => {
    const wrong = `${WRONG_SUITE} ${'a'.repeat(120 - WRONG_SUITE.length - 1)}`
    expect(wrong.length).toBe(120)
    const r = check(repoWith({ 'CLAUDE.md': `${wrong}\n` }))
    expect(findings(r.lines)).toEqual([drift('builder-suite', 'CLAUDE.md', 1, wrong)])
  })
})

describe('DW-7: the kit repo itself', () => {
  it('prints no drift line for its own tree, and its own settings are read', async () => {
    const r = runBin(['check'], PKG)
    expect(findings(r.stdout.split('\n'))).toEqual([])
    const { driftReport } = await import('../../src/process/drift.mjs')
    expect(driftReport(PKG, ['core'], {})).toEqual({ problems: [], notes: [] })
  })
})

describe('DW-8: the rule table file', () => {
  const file = join(PKG, 'src', 'process', 'drift.mjs')
  it('is at most 500 lines and 40,960 bytes, with no line over 120 characters', () => {
    const text = readFileSync(file, 'utf8')
    expect(text.split('\n').length).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40960)
    expect(text.split('\n').filter((l) => l.length > 120)).toEqual([])
  })

  it('breaks no public-safe rule, so it names no product, repo or private path', () => {
    expect(checkFiles([{ path: 'src/process/drift.mjs', content: readFileSync(file) }])).toEqual([])
  })
})
