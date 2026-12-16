/**
 * process-kit-final-fix-pages.test.mjs: the final fix pass of kit 1.8.4 for the two pages, the guards and the docs
 * (the walk's findings W1 to W9, the final review's M2, L3, L4, L5 and L7, the security review's L1, L3, L4, L5, L7,
 * L8, L9 and L10). Each case fails on the code before the fix.
 *
 * Every repo, home and state folder is a temporary folder; SAEN_STATE_DIR is set to one.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const CORE = join(REPO, 'kit', 'core', '.saen')
const GUARD = join(REPO, 'kit', 'guard', '.saen')
const load = (path) => import(path)

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-final-fix-b-')))
  scratch.push(d)
  return d
}
process.env.SAEN_STATE_DIR = temp()
const put = (path, data) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data)
}
const unescape = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

// ── the plan page ────────────────────────────────────────────────────────────

const BRIEF = '# Epic 8 brief: a test epic\n\n## Goal\n\nOne goal.\n'
const BATCHES = '# Epic 8: batches\n\n## Batch 1: all\n\n| Story | Model |\n|---|---|\n| 8.1 Orders | opus |\n| 8.2 Other | sonnet |\n'
const story = (n, title, screens, model = 'sonnet') =>
  `# Story 8.${n}: ${title}\n\n**Batch**: 1\n**Model**: ${model}\n\n## Goal\n\nA goal.\n\n## Screens and flow\n\n${screens}\n\n` +
  '## Done When\n\n- [ ] It works\n- [x] It was checked\n'
function planPage(stories, mockups = {}, links = {}) {
  const dir = join(temp(), 'epic')
  put(join(dir, 'BRIEF.md'), BRIEF)
  put(join(dir, 'BATCHES.md'), BATCHES)
  for (const [name, text] of Object.entries(stories)) put(join(dir, 'stories', name), text)
  for (const [name, data] of Object.entries(mockups)) put(join(dir, '_evidence', 'mockups', name), data)
  for (const [name, target] of Object.entries(links)) symlinkSync(target, join(dir, '_evidence', 'mockups', name))
  const r = spawnSync(process.execPath, [join(CORE, 'plan-page.mjs'), dir], { cwd: REPO, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: tmpdir() } })
  expect(r.stderr).toBe('')
  expect(r.status).toBe(0)
  return readFileSync(join(dir, '_evidence', 'plan.html'), 'utf8')
}

describe('W1: every link of a story that cannot be shown is named with its reason, and counted', () => {
  it('a missing file, a path outside the folder, a file too large and a link: each named; the banner counts all', () => {
    const outside = join(temp(), 'secret.html')
    put(outside, '<p>secret</p>')
    const screens = ['- [Shown](../_evidence/mockups/ok.png)', '- [Missing](../_evidence/mockups/gone.html)',
      '- [Outside](../../../../outside.html)', '- [Big](../_evidence/mockups/big.html)', '- [Link](../_evidence/mockups/sym.html)'].join('\n')
    const html = planPage({ 'STORY-8.1-orders.md': story(1, 'Orders', screens) },
      { 'ok.png': PNG, 'big.html': Buffer.alloc(1024 * 1024 + 1, 97) }, { 'sym.html': outside })
    const section = html.slice(html.indexOf('<h2 id="mockups">'), html.indexOf('<h2>Batch plan</h2>'))
    expect(section).toContain('<strong>Missing</strong> (no link): <code>_evidence/mockups/gone.html</code></p><p>Not shown and not linked: the file does not exist in _evidence/mockups/.</p>')
    expect(section).toContain('<strong>Outside</strong> (no link): <code>../../../../outside.html</code></p><p>Not shown and not linked: it points outside the epic&#39;s _evidence/mockups/ folder.</p>')
    expect(section).toMatch(/big\.html<\/a><\/strong><\/p><p>Not shown: the file is too large/)
    expect(section).toContain('Not shown and not linked: it is a link, not a regular file')
    expect(section).toContain('1 of 5 files are shown. 4 cannot be shown on this page.</strong> 2 of them are links to no file the page can read.')
    expect(section).not.toContain('secret')
  })
  it('a web address in the screens section is named; a backticked word that is no path is not', () => {
    const html = planPage({ 'STORY-8.1-orders.md': story(1, 'Orders', '- [Ok](../_evidence/mockups/ok.png)\n- [Site](https://example.invalid/a)\n- the `Save` button') }, { 'ok.png': PNG })
    expect(html).toContain('<strong>Site</strong> (no link): <code>https://example.invalid/a</code></p><p>Not shown and not linked: it is a web or other address, not a file of the epic.</p>')
    expect(html).not.toContain('<code>Save</code></p><p>Not shown')
  })
  it('the page says to commit the mockups before the question (final review L5)', () => {
    const html = planPage({ 'STORY-8.1-orders.md': story(1, 'Orders', '- [Ok](../_evidence/mockups/ok.png)') }, { 'ok.png': PNG })
    expect(html).toContain('commit the epic folder before the question is asked')
  })
})

describe('security L1: an HTML mockup cannot refresh or load from the network', () => {
  it('a meta refresh with a ">" inside an earlier attribute, a link and a base: all made inert', () => {
    const bad = '<!DOCTYPE html><html><head><meta name="a>b" http-equiv="refresh" content="0;url=https://example.invalid/x">' +
      '<META/http-equiv=refresh content="0;url=https://example.invalid/y"><link rel="preconnect" href="https://example.invalid/">' +
      '<base href="https://example.invalid/"></head><body><p>Login</p></body></html>'
    const html = planPage({ 'STORY-8.1-orders.md': story(1, 'Orders', '- [Login](../_evidence/mockups/login.html)') }, { 'login.html': bad })
    const doc = unescape(/srcdoc="([^"]*)"/.exec(html)[1])
    const ours = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'">'
    expect(doc.startsWith(`<!DOCTYPE html>${ours}<meta http-equiv="x-dns-prefetch-control" content="off">`)).toBe(true)
    const rest = doc.slice(doc.indexOf('<html'))
    expect(rest).not.toMatch(/<(meta|base|link)[\s/>]/i)
    expect(rest).not.toContain('example.invalid')
    expect(rest.toLowerCase()).not.toContain('refresh')
    expect(rest).toContain('<p>Login</p>')
  })
})

describe('W7, W8, W9: the story facts, the checklist and a model that differs from BATCHES.md', () => {
  const html = () => planPage({ 'STORY-8.1-orders.md': story(1, 'Orders', 'No UI', 'sonnet'), 'STORY-8.2-other.md': story(2, 'Other', 'No UI', 'sonnet') })
  it('keeps the facts in two columns at a narrow width', () => {
    expect(html()).not.toMatch(/dl\.meta\{grid-template-columns:1fr\}/)
  })
  it('shows a checklist line as a box with no bullet', () => {
    const page = html()
    expect(page).toContain('<li class="task">&#9744; It works</li>')
    expect(page).toContain('<li class="task">&#9745; It was checked</li>')
    expect(page).not.toContain('[ ] It works')
  })
  it('marks the story whose BATCHES.md row names another model, and only that one', () => {
    const page = html()
    expect(page.match(/BATCHES\.md says opus/g)).toHaveLength(1)
    const row = page.slice(page.indexOf('<a href="#s-8-1">8.1</a></td>'), page.indexOf('<a href="#s-8-2">8.2</a></td>'))
    expect(row).toContain('<span class="mism">BATCHES.md says opus</span>')
  })
})

// ── the epic data file and the compare page ─────────────────────────────────

describe('W2: the data file names a loose state folder once, from the home folder, with no absolute path', () => {
  it('three stores refused for the same folder: "~/..." once in the part, never the absolute path', async () => {
    const { main } = await load(join(CORE, 'epic-data.mjs'))
    const root = temp()
    const home = temp()
    mkdirSync(join(root, 'docs', 'epics', '9-x', '_evidence'), { recursive: true })
    const loose = () => { throw new Error(`${home}/.saen-kit has a looser mode than 700`) }
    const out = []
    const code = await main(['9-x'], { root, home: () => home, now: () => '2026-12-11T00:00:00.000Z', user: () => 'zed',
      out: (t) => out.push(t), err: (t) => out.push(t), checks: loose, reruns: loose, events: loose })
    expect(code).toBe(0)
    const body = readFileSync(join(root, 'docs', 'epics', '9-x', '_evidence', 'epic-data.json'), 'utf8')
    expect(body).not.toContain(home)
    expect(body).not.toContain(tmpdir())
    const data = JSON.parse(body)
    expect(data.runs.missing).toBe('~/.saen-kit has a looser mode than 700; STATUS.md is not there')
    expect(data.runs.missing.match(/looser/g)).toHaveLength(1)
  })
  it('a folder outside the home folder is "[path]"', async () => {
    const { main } = await load(join(CORE, 'epic-data.mjs'))
    const root = temp()
    mkdirSync(join(root, 'docs', 'epics', '9-x'), { recursive: true })
    const loose = () => { throw new Error('/var/state/kit has a looser mode than 700') }
    await main(['9-x'], { root, home: () => join(root, 'no-home'), now: () => 'x', user: () => '', out: () => {}, err: () => {},
      checks: loose, reruns: async () => [], events: async () => null })
    const body = readFileSync(join(root, 'docs', 'epics', '9-x', '_evidence', 'epic-data.json'), 'utf8')
    expect(body).toContain('[path] has a looser mode than 700')
    expect(body).not.toContain('/var/state')
  })
})

const rows = (k) => ({
  tokens: [{ stage: 'build', model: 'model-sonnet', agents: 1, in: 1000 * k, out: 0, cacheWrite: 0, cacheRead: 0 }],
  runs: [{ kind: 'check', runs: 1, failed: 0, ranS: 600, waitedS: 60 }],
  stages: [{ stage: 'build', failures: 1, loops: 0 }],
  questions: { approvals: 1, escalationsOwner: 0, escalationsLead: 0, open: 0 },
  lessons: [],
})
describe('W3 to W6, W2: the compare page', () => {
  const page = async (epics) => (await load(join(CORE, 'epic-compare-page.mjs'))).renderPage({ epics, folders: [], skipped: [], made: '2026-12-11T00:00:00Z' })
  const gone = { tokens: { missing: 'the token log is not there' }, runs: { missing: '/srv/someone/.saen-kit has a looser mode than 700' },
    stages: rows(1).stages, questions: rows(1).questions, lessons: [] }
  it('one row for the time, with the run total and the share; the token shares in a row of their own', async () => {
    const html = await page([{ repo: 'a', epic: '01-a', data: rows(1) }, { repo: 'a', epic: '02-b', data: rows(2) }, { repo: 'b', epic: '03-c', data: gone }])
    expect(html).toContain('<dt>Where the time went</dt><dd>Runs took 20 min and waiting took 2 min in the 2 epics with both figures (a 01, a 02); 9% of run plus wait time was waiting. b 03 is not counted.</dd>')
    expect(html).toContain('<dt>Where the tokens went</dt><dd>Build used 100% of the known tokens. By model: Sonnet 100%.</dd>')
  })
  it('a reason starts with a capital, and an absolute path in an old data file shows as [path]', async () => {
    const html = await page([{ repo: 'a', epic: '01-a', data: rows(1) }, { repo: 'b', epic: '03-c', data: gone }])
    expect(html).toContain('<strong>b 03-c, tokens:</strong> missing. The token log is not there.</li>')
    expect(html).toContain('[path] has a looser mode than 700')
    expect(html).not.toContain('/srv/someone')
  })
  it('the Repo header does not wrap, and a narrow page says the tables scroll sideways', async () => {
    const html = await page([{ repo: 'a', epic: '01-a', data: rows(1) }])
    expect(html).toContain('.cmp th:first-child{white-space:nowrap}')
    expect(html).toMatch(/@media\(max-width:700px\)\{\.scroll::before\{content:"Scroll the table sideways to see every column\."/)
  })
})

// ── approvals ────────────────────────────────────────────────────────────────

const UNCHECKED = "the owner's words were not checked ("
describe('security L3: "not checked" is the gate\'s flag, not the text of the lines', () => {
  it('a refusal whose line holds the phrase (an epic folder can) is not "only not checked"', async () => {
    const { onlyNotChecked } = await load(join(CORE, 'approvals-mockups.mjs'))
    const lines = [`approvals: UI approved: the commit of docs/epics/12-${UNCHECKED}x) cannot be read, so its mockups cannot be checked`]
    expect(onlyNotChecked({ allowed: false, epic: '12-x', lines })).toBe(false)
    expect(onlyNotChecked({ allowed: false, epic: '12-x', lines: [`approvals: Plan approved: ${UNCHECKED}no log)`], unchecked: true })).toBe(true)
  })
})

const WHO = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
function git(dir, args, date) {
  const env = { PATH: process.env.PATH ?? '', HOME: dir, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C', ...(date ? { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } : {}) }
  const r = spawnSync('git', [...WHO, ...args], { cwd: dir, encoding: 'utf8', env })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
const LOCK = JSON.stringify({ schemaVersion: 1, kitVersion: '1.8.4', layers: ['core'], files: {} })
function repoWithKit() {
  const root = temp()
  git(root, ['init', '-q', '-b', 'main'])
  put(join(root, '.saen', 'process-kit.lock.json'), LOCK)
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'kit'], '2026-12-01T00:00:00Z')
  return root
}

describe('security L4: a mockup\'s first commit is read with a literal path', () => {
  it('an epic folder named with "?" is not matched by an older folder of the same shape', async () => {
    const { mockupState } = await load(join(CORE, 'approvals-mockups.mjs'))
    const root = repoWithKit()
    put(join(root, 'docs/epics/12-dxmo/_evidence/mockups/list.png'), 'an older picture of another folder')
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', 'old'], '2026-12-02T00:00:00Z')
    put(join(root, 'docs/epics/12-d?mo/_evidence/mockups/list.png'), 'the picture, added after the answer')
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', 'late'], '2026-12-09T00:00:00Z')
    const states = {}
    mockupState({
      found: { folder: '12-d?mo', copy: { root } }, top: root, ref: null, keys: ['ui'], records: { ui: { words: 'ok' } }, states,
      scope: { chosen: [{ key: 'ui', message: { time: Date.parse('2026-12-08T10:00:00Z') } }] },
      stories: [{ id: '12.1', text: '# Story 12.1\n\n## Screens and flow\n\n- [List](../_evidence/mockups/list.png)\n' }],
    })
    expect(states.ui).toBe("12.1's mockup _evidence/mockups/list.png was added after the approval; show it on the plan page and ask a new question that names what changed")
  })
})

describe('final review L7: a slow history walk does not ask an old epic for mockups', () => {
  it('kitStart waits past 5 s for the first 1.8.4 commit', async () => {
    const { kitStart } = await load(join(CORE, 'approvals-mockups.mjs'))
    const root = repoWithKit()
    const bin = temp()
    const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
    put(join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do [ "$a" = "--first-parent" ] && sleep 6; done\nexec ${real} "$@"\n`)
    chmodSync(join(bin, 'git'), 0o755)
    const old = process.env.PATH
    process.env.PATH = `${bin}:${old}`
    try {
      expect(kitStart(root)).toBe(Date.parse('2026-12-01T00:00:00Z'))
    } finally {
      process.env.PATH = old
    }
  }, 30000)
})

// ── hooks.mjs ────────────────────────────────────────────────────────────────

describe('hooks.mjs: what counts as an entry, and a user settings file that is a link', () => {
  const world = () => {
    const repo = temp()
    const home = temp()
    put(join(repo, '.saen', 'process.json'), JSON.stringify({ layers: ['core', 'guard'] }))
    put(join(repo, '.saen', 'process-kit.lock.json'), JSON.stringify({ schemaVersion: 1, files: { '.saen/command-guard.mjs': 'x', '.saen/agent-lock.mjs': 'x' } }))
    return { repo, home }
  }
  const sys = async (w, extra = {}) => {
    const { SYSTEM } = await load(join(CORE, 'hooks.mjs'))
    const lines = []
    return { ...SYSTEM, cwd: () => w.repo, home: () => w.home, env: () => undefined, terminal: () => true,
      stateDir: () => process.env.SAEN_STATE_DIR, out: (t) => lines.push(...t.split('\n').filter(Boolean)), ask: async () => 'yes', lines, ...extra }
  }
  it('security L8: a name inside a shell comment or of another hook type is no entry', async () => {
    const { main } = await load(join(CORE, 'hooks.mjs'))
    const { entryOf, HOOKS } = await load(join(CORE, 'watchman-rules.mjs'))
    const w = world()
    const row = HOOKS.find((r) => r.script === 'command-guard.mjs')
    // 112.8 DW-8: agent-lock also has its watch rows (PreToolUse, PostToolUse, PostToolUseFailure); the user file holds them all
    const hooks = {}
    for (const lock of HOOKS.filter((r) => r.script === 'agent-lock.mjs')) (hooks[lock.event] ??= []).push(entryOf(lock))
    put(join(w.home, '.claude', 'settings.json'), JSON.stringify({ hooks }))
    const fake = { ...(row.matcher ? { matcher: row.matcher } : {}), hooks: [{ type: 'command', command: 'true # .saen/command-guard.mjs' }] }
    put(join(w.repo, '.claude', 'settings.json'), JSON.stringify({ hooks: { [row.event]: [fake] } }))
    const s = await sys(w)
    expect(await main(['check'], s)).toBe(1)
    expect(s.lines.some((l) => l.includes('.saen/command-guard.mjs, in .claude/settings.json'))).toBe(true)
    // 112.8 DW-8: check also names a missing status line, so a clean result needs a statusLine entry too
    put(join(w.repo, '.claude', 'settings.json'), JSON.stringify({ hooks: { [row.event]: [entryOf(row)] }, statusLine: { type: 'command', command: 'node .saen/statusline-context.mjs' } }))
    const again = await sys(w)
    expect(await main(['check'], again)).toBe(0)
  })
  it('final review L3: the user file is a link: the repo file is written, the user entries are printed, exit 1', async () => {
    const { main } = await load(join(CORE, 'hooks.mjs'))
    const w = world()
    const real = join(temp(), 'dotfiles-settings.json')
    put(real, '{"model":"x"}')
    mkdirSync(join(w.home, '.claude'))
    symlinkSync(real, join(w.home, '.claude', 'settings.json'))
    const s = await sys(w)
    expect(await main(['add'], s)).toBe(1)
    expect(JSON.parse(readFileSync(join(w.repo, '.claude', 'settings.json'), 'utf8')).hooks).toBeTypeOf('object')
    expect(readFileSync(real, 'utf8')).toBe('{"model":"x"}')
    expect(s.lines).toContain(`hooks: add these entries to ${join(w.home, '.claude', 'settings.json')} by hand, under "hooks":`)
    expect(s.lines.at(-1)).toMatch(/^hooks: refused: .*settings\.json is a link; its entries are printed above to add by hand; not written$/)
  })
  it('security L7: a repo .claude folder that is a link is refused; nothing is written through it', async () => {
    const { main } = await load(join(CORE, 'hooks.mjs'))
    const w = world()
    put(join(w.home, '.claude', 'settings.json'), '{}')
    const elsewhere = temp()
    symlinkSync(elsewhere, join(w.repo, '.claude'))
    const s = await sys(w)
    expect(await main(['add'], s)).toBe(1)
    expect(s.lines.at(-1)).toMatch(/\.claude is a link or not a folder; nothing written$/)
    expect(spawnSync('ls', ['-A', elsewhere], { encoding: 'utf8' }).stdout).toBe('')
  })
})

// ── the session guard ────────────────────────────────────────────────────────

describe('security L9: an epic is finished only when its status is exactly a finished word', () => {
  it('"Complete plan, building" and "Done soon" are not finished; "Done (PR 3)" and a dated "Merged" are', async () => {
    const saen = join(temp(), '.saen') // the guard module beside the core module it imports, as a synced repo has them
    mkdirSync(saen)
    for (const [from, name] of [[GUARD, 'session-handoff.mjs'], [CORE, 'opt-in.mjs']]) put(join(saen, name), readFileSync(join(from, name)))
    const { finished } = await load(join(saen, 'session-handoff.mjs'))
    const root = temp()
    const at = (value) => {
      put(join(root, 'docs', 'epics', '5-x', 'README.md'), `# Epic\n\n**Status**: ${value}\n`)
      return finished(root, '5-x')
    }
    expect(at('Complete plan, building')).toBe(false)
    expect(at('Done soon')).toBe(false)
    expect(at('Done (PR 3)')).toBe(true)
    expect(at('Merged 2026-12-01')).toBe(true)
    expect(at('**Done**')).toBe(true)
  })
})

// ── the texts that tell the lead to ask again ────────────────────────────────

describe('final review M2, security L10: "ask again" means a new question that names what changed', () => {
  const read = (path) => readFileSync(join(REPO, path), 'utf8').replace(/\s+/g, ' ')
  it('the skill, plan.md and the reference say so, and none says to ask the same question again', () => {
    const skill = read('kit/skills/.claude/skills/sl-epic-new/SKILL.md')
    expect(skill).not.toContain('ask the same question again')
    expect(skill).not.toContain('run the plan page again, then ask again.')
    expect(skill).toContain('run the plan page again and ask a new question that names what changed')
    expect(read('kit/core/docs/workflow/plan.md')).toContain('ask a new question that names what changed')
    expect(read('docs/reference.md')).toContain('show it on the plan page and ask a new question that names what changed')
  })
})

// ── epic-compare.mjs's writer and reader ─────────────────────────────────────

describe('security L12 (the compare half): no write through a link, no read through a linked docs folder', () => {
  const sys = (root, lines) => ({ cwd: () => root, home: () => root, stateDir: () => undefined, now: () => new Date('2026-12-11T00:00:00Z'),
    out: (t) => lines.push(t), err: (t) => lines.push(t) })
  it('a link waiting at the old temporary name is never written through', async () => {
    const { main } = await load(join(CORE, 'epic-compare.mjs'))
    const root = temp()
    const repo = join(root, 'repo')
    put(join(repo, 'docs', 'epics', '1-a', '_evidence', 'epic-data.json'), JSON.stringify({ v: 1, repo: 'repo', epic: '1-a', made: 'x', ...rows(1) }))
    const out = join(root, 'out')
    mkdirSync(out)
    const victim = join(root, 'victim.txt')
    put(victim, 'keep me')
    for (const name of ['compare.html', 'compare.json']) symlinkSync(victim, join(out, `${name}.${process.pid}.tmp`))
    const lines = []
    expect(await main(['--out', out, repo], sys(root, lines))).toBe(0)
    expect(readFileSync(victim, 'utf8')).toBe('keep me')
    expect(readFileSync(join(out, 'compare.html'), 'utf8')).toContain('Epic comparison')
  })
  it('a repo whose docs folder is a link is not read', async () => {
    const { readFolder } = await load(join(CORE, 'epic-compare.mjs'))
    const root = temp()
    const real = join(root, 'elsewhere')
    put(join(real, 'epics', '1-a', '_evidence', 'epic-data.json'), JSON.stringify({ v: 1, repo: 'x', epic: '1-a', ...rows(1) }))
    mkdirSync(join(root, 'repo'))
    symlinkSync(real, join(root, 'repo', 'docs'))
    const got = readFolder(join(root, 'repo'), root)
    expect(got.epics).toEqual([])
    expect(got.why).toBe('Its docs folder is a link, so it was not read.')
  })
})
