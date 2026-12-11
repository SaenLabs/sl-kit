/**
 * process-kit-plan-page-mockups.test.mjs — story 110.1: the Mockups section of the plan page
 * (`kit/core/.saen/plan-page-mockups.mjs`), the mockup link rule (`mockup-links.mjs`) and a plan page with no brief.
 *
 * The script runs with node as a person runs it. Each case makes an epic folder in a temporary folder.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SAEN = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = join(SAEN, 'plan-page.mjs')

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-plan-mockups-')))
  scratch.push(d)
  return d
}
const ENV = { PATH: process.env.PATH ?? '', HOME: tmpdir(), LC_ALL: 'C' }
const run = (dir) => spawnSync(process.execPath, [SCRIPT, dir], { cwd: REPO, encoding: 'utf8', env: ENV })
const put = (path, data) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data)
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const BRIEF = '# Epic 8 brief: a test epic\n\n## Goal\n\nOne goal.\n'
const BATCHES = '# Epic 8: batches\n\n## Batch 1: all\n\n| Story | Model |\n|---|---|\n| 8.1 Only | sonnet |\n'
const story = (n, title, screens = 'No UI', goal = 'A goal.') =>
  `# Story 8.${n}: ${title}\n\n**Batch**: 1\n**Model**: sonnet\n\n## Goal\n\n${goal}\n\n## Screens and flow\n\n${screens}\n\n## Done When\n\n- [ ] done\n`
const OTHER = { 'STORY-8.1-only.md': story(1, 'Only story', 'No UI') }

/** An epic folder: stories and mockup files (name to bytes or text). */
function epic({ brief = BRIEF, batches = BATCHES, stories = OTHER, mockups = {} } = {}) {
  const dir = join(temp(), 'epic')
  mkdirSync(dir)
  if (brief !== null) put(join(dir, 'BRIEF.md'), brief)
  put(join(dir, 'BATCHES.md'), batches)
  for (const [name, text] of Object.entries(stories)) put(join(dir, 'stories', name), text)
  for (const [name, data] of Object.entries(mockups)) put(join(dir, '_evidence', 'mockups', name), data)
  return dir
}
function page(dir) {
  const r = run(dir)
  expect(r.stderr).toBe('')
  expect(r.status).toBe(0)
  return readFileSync(join(dir, '_evidence', 'plan.html'), 'utf8')
}
const LINKED = {
  'STORY-8.1-orders.md': story(1, 'Order list', '- [Empty list](../_evidence/mockups/a.png)\n- [The list](../_evidence/mockups/b.html)'),
}
const unescape = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')

describe('DW-1: a picture and a framed page, under the story that links them, directly after the brief', () => {
  it('puts the section after the brief and before the batch plan, with an img and a sandboxed iframe', () => {
    const html = page(epic({ stories: LINKED, mockups: { 'a.png': PNG, 'b.html': '<!DOCTYPE html><html><body><p>List</p></body></html>' } }))
    const at = (text) => html.indexOf(text)
    expect(at('<h2>Brief</h2>')).toBeGreaterThan(-1)
    expect(at('<h2 id="mockups">Mockups</h2>')).toBeGreaterThan(at('<h2>Brief</h2>'))
    expect(at('<h2>Batch plan</h2>')).toBeGreaterThan(at('<h2 id="mockups">Mockups</h2>'))
    const section = html.slice(at('<h2 id="mockups">'), at('<h2>Batch plan</h2>'))
    expect(section).toMatch(/<h3 class="grp"><a href="#s-8-1" class="sid">8\.1<\/a>Order list /)
    expect(section).toMatch(/<img src="data:image\/png;base64,[A-Za-z0-9+/=]+" alt="Empty list">/)
    expect(section).toMatch(/<iframe sandbox="" title="The list" srcdoc="/)
    expect(section).toContain('<strong>Empty list</strong><a href="mockups/a.png">Open full size</a></div><div class="fname">a.png</div>')
    expect(section).toContain('<strong>The list</strong><a href="mockups/b.html">Open full size</a></div><div class="fname">b.html</div>')
    expect(section).toContain('2 mockup files, all shown.')
  })
})

describe('DW-2: the framed page runs no script and loads nothing from outside', () => {
  it('puts the policy first and gives the frame no allow- token', () => {
    const bad = '<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0;url=https://example.com/"><base href="https://example.com/"></head>' +
      '<body onload="x()"><script>alert(1)</script><img src="https://example.com/p.png"><form action="https://example.com/"><button>Go</button></form></body></html>'
    const html = page(epic({ stories: LINKED, mockups: { 'a.png': PNG, 'b.html': bad } }))
    const frame = /<iframe ([^>]*)><\/iframe>/.exec(html)
    expect(frame[1]).toMatch(/^sandbox="" title="The list" srcdoc="/)
    expect(frame[1]).not.toContain('allow-')
    const doc = unescape(/srcdoc="([^"]*)"/.exec(frame[1])[1])
    expect(doc.startsWith(`<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">`)).toBe(true)
    expect(doc.toLowerCase()).not.toContain('refresh')
    expect(doc).not.toContain('<base')
    expect(doc.match(/<!DOCTYPE/gi)).toHaveLength(1)
  })
})

describe('DW-3: a file no story links, and a file two stories link', () => {
  it('shows an unlinked file under "Not linked by a story"', () => {
    const html = page(epic({ stories: LINKED, mockups: { 'a.png': PNG, 'b.html': '<p>x</p>', 'loose.png': PNG } }))
    const tail = html.slice(html.indexOf('Not linked by a story'))
    expect(tail).toMatch(/^Not linked by a story <span class="mut">\(1 file\)<\/span>/)
    expect(tail).toContain('<div class="fname">loose.png</div>')
    expect(html).toContain('1 file belongs to no story yet.')
  })

  it('shows a twice-linked file under the first story and names it under the second', () => {
    const stories = { ...LINKED, 'STORY-8.2-again.md': story(2, 'Again', '- [Same list](../_evidence/mockups/b.html)') }
    const html = page(epic({ stories, mockups: { 'a.png': PNG, 'b.html': '<p>x</p>' } }))
    expect(html.match(/<div class="fname">b\.html<\/div>/g)).toHaveLength(1)
    const second = html.slice(html.indexOf('class="sid">8.2</a>Again'))
    expect(second).toContain('Also linked here: <a href="mockups/b.html">b.html</a> (shown under 8.1)')
  })
})

describe('DW-4: no mockup yet, files that cannot be shown, and no screens', () => {
  it('says no mockup file exists and names the stories with screens', () => {
    const html = page(epic({ stories: LINKED }))
    expect(html).toContain('<strong>No mockup file exists yet.</strong> This epic has screens, but the folder <code>_evidence/mockups/</code> holds no file.')
    expect(html).toContain('<li><a href="#s-8-1">8.1</a> Order list</li>')
    expect(html).toContain('Your approval of the screens does not count until each of these stories has a mockup.')
  })

  it('leaves the section out when there are no screens and no mockup file', () => {
    expect(page(epic())).not.toContain('id="mockups"')
  })

  it('names a file of another type and a file over 1 MiB with its reason and its link', () => {
    const stories = { 'STORY-8.1-o.md': story(1, 'Order list', '- [Flow](../_evidence/mockups/flow.pdf)\n- [Big](../_evidence/mockups/big.png)') }
    const html = page(epic({ stories, mockups: { 'flow.pdf': 'x', 'big.png': Buffer.alloc(1024 * 1024 + 1) } }))
    expect(html).toContain('<strong><a href="mockups/flow.pdf">flow.pdf</a></strong></p><p>Not shown: this kind of file (.pdf) is not one the page can show.</p>')
    expect(html).toMatch(/<a href="mockups\/big\.png">big\.png<\/a><\/strong><\/p><p>Not shown: the file is too large \(1\.0 MiB; the limit is 1 MiB\)\.<\/p>/)
    expect(html).toContain('0 of 2 files are shown. 2 cannot be shown on this page.')
    expect(html).not.toContain('<img')
  })

  it('never reads a symbolic link: it is named with no link', () => {
    const dir = epic({ stories: { 'STORY-8.1-o.md': story(1, 'Order list', '- [Out](../_evidence/mockups/out.png)') } })
    const outside = join(temp(), 'secret.png')
    put(outside, PNG)
    mkdirSync(join(dir, '_evidence', 'mockups'), { recursive: true })
    symlinkSync(outside, join(dir, '_evidence', 'mockups', 'out.png'))
    const html = page(dir)
    expect(html).toContain('<strong>out.png</strong> (no link)</p><p>Not shown and not linked: it is a link, not a regular file')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('href="mockups/out.png"')
  })

  it('does not read a mockups folder that is a link', () => {
    const dir = epic({ stories: LINKED })
    const other = join(temp(), 'elsewhere')
    put(join(other, 'a.png'), PNG)
    rmSync(join(dir, '_evidence'), { recursive: true, force: true })
    mkdirSync(join(dir, '_evidence'))
    symlinkSync(other, join(dir, '_evidence', 'mockups'))
    const html = page(dir)
    expect(html).toContain('The mockups folder is a link, so it was not read.')
    expect(html).not.toContain('<img')
  })

  it('does not read _evidence when it is a link', () => {
    const dir = epic({ stories: LINKED })
    const other = join(temp(), 'ev')
    put(join(other, 'mockups', 'a.png'), PNG)
    rmSync(join(dir, '_evidence'), { recursive: true, force: true })
    symlinkSync(other, join(dir, '_evidence'))
    const r = run(dir)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('plan-page:')
    expect(r.stderr).not.toContain('data:image')
  })

  it('never shows a file outside the mockups folder, though a story links it', () => {
    const stories = { 'STORY-8.1-o.md': story(1, 'Order list', '- [Up](../_evidence/mockups/../plan.png)\n- [Other](../_evidence/other.png)\n- [Abs](/etc/hostname)') }
    const dir = epic({ stories })
    put(join(dir, '_evidence', 'other.png'), PNG)
    const html = page(dir)
    expect(html).not.toContain('<img')
    expect(html).not.toContain('Open full size')
    expect(html).toContain('No mockup file exists yet.')
  })
})

describe('DW-5: the page stays under 4 MiB', () => {
  it('names each file it left out, with its link and the reason', () => {
    const big = Buffer.concat([PNG, Buffer.alloc(900 * 1024, 7)])
    const names = ['m1.png', 'm2.png', 'm3.png', 'm4.png', 'm5.png', 'm6.png']
    const mockups = Object.fromEntries(names.map((n) => [n, big]))
    const stories = { 'STORY-8.1-o.md': story(1, 'Order list', names.map((n) => `- [${n}](../_evidence/mockups/${n})`).join('\n')) }
    const dir = epic({ stories, mockups })
    const html = page(dir)
    expect(Buffer.byteLength(html)).toBeLessThanOrEqual(4 * 1024 * 1024)
    const shown = html.match(/<img /g).length
    expect(shown).toBeGreaterThan(0)
    expect(shown).toBeLessThan(6)
    const left = html.match(/Not shown: the page has no room left \(4 MiB limit\)\./g)
    expect(left).toHaveLength(6 - shown)
    for (const n of names.slice(shown)) expect(html).toContain(`<strong><a href="mockups/${n}">${n}</a></strong>`)
  })
})

describe('DW-6: an epic with no brief', () => {
  const fix = (n = 1) => ({ [`STORY-8.${n}-crash.md`]: story(n, 'Fix the crash on save', 'No UI', 'Fix the crash.') })
  it('writes the page for a bug-fix epic and says it needs no brief', () => {
    const dir = epic({ brief: null, stories: fix() })
    const r = run(dir)
    expect(r.status).toBe(0)
    expect(r.stderr).toBe('')
    const html = readFileSync(join(dir, '_evidence', 'plan.html'), 'utf8')
    expect(html).toContain('This epic is a bug fix, so it needs no brief.')
    expect(html).not.toContain('BRIEF.md</a>')
  })

  it('still refuses another epic with no brief', () => {
    for (const parts of [
      { stories: OTHER },
      { stories: fix(), batches: `${BATCHES}\n## Batch 2: more\n` },
      { stories: {} },
    ]) {
      const dir = epic({ brief: null, ...parts })
      const r = run(dir)
      expect(r.status).toBe(1)
      expect(r.stderr).toContain('plan-page: BRIEF.md is missing')
    }
  })
})

describe('DW-7: mockupLinks', () => {
  const load = async () => (await import(pathToFileURL(join(SAEN, 'mockup-links.mjs')).href)).mockupLinks
  const text = (body, other = '') => `# Story 1.1: x\n\n## Goal\n\ng\n\n## Screens and flow\n\n${body}\n\n## Done When\n\n${other}\n`

  it('counts Markdown links and backticked paths, relative to the story or the epic folder, sorted by path', async () => {
    const mockupLinks = await load()
    const got = mockupLinks(text('- [Zed](../_evidence/mockups/z.png)\n- see `_evidence/mockups/a b.html` and [](./_evidence/mockups/m.png)\n- [Dup](../_evidence/mockups/z.png)'), 'docs/epics/1-x')
    expect(got).toEqual([
      { path: '_evidence/mockups/a b.html', label: 'a b.html' },
      { path: '_evidence/mockups/m.png', label: 'm.png' },
      { path: '_evidence/mockups/z.png', label: 'Zed' },
    ])
  })

  it('does not count a path out of the folder, an absolute path, a URL or a link in another section', async () => {
    const mockupLinks = await load()
    const bad = [
      '[a](../../_evidence/mockups/a.png)', '[b](_evidence/mockups/../x.png)', '[c](/_evidence/mockups/c.png)',
      '[d](https://example.com/_evidence/mockups/d.png)', '`/abs/_evidence/mockups/e.png`', '[f](_evidence/mockups/f.png#x)',
      '[g](_evidence/other/g.png)', '[h](_evidence/mockups/)', '[i](_evidence/mockups/%20i.png)', '[j](stories/../_evidence/mockups/j.png)',
    ].join('\n')
    expect(mockupLinks(text(bad, '- [k](../_evidence/mockups/k.png)'), 'e')).toEqual([])
    expect(mockupLinks('# s\n\n## Goal\n\n[a](../_evidence/mockups/a.png)\n', 'e')).toEqual([])
  })
})

describe('DW-8: the limits', () => {
  const lines = (name) => readFileSync(join(SAEN, name), 'utf8').split('\n').length - 1
  it('keeps plan-page.mjs at 500 lines or fewer and each new module in the file limits', () => {
    expect(lines('plan-page.mjs')).toBeLessThanOrEqual(500)
    for (const name of ['plan-page-mockups.mjs', 'mockup-links.mjs']) {
      expect(lines(name), name).toBeLessThanOrEqual(500)
      expect(readFileSync(join(SAEN, name)).length, name).toBeLessThanOrEqual(40960)
    }
  })
})
