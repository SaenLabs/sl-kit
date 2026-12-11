/**
 * process-kit-plan-page.test.mjs — story 107.4: the plan page, `kit/core/.saen/plan-page.mjs`.
 *
 * The script runs with node as a person runs it: `node .saen/plan-page.mjs <epic folder> [--out <file>]`. Most cases
 * make an epic folder in a temporary folder (a brief, BATCHES, stories, and where a case needs them a README and
 * mockups); the fixture `tests/fixtures/kit/plan-page/9-demo` is the small one. DW-6 imports `main` and passes its
 * own clock.
 *
 * KIT_PLAN_PAGE_SCRIPT can name another copy of the script (to show these tests failing on a missing or broken one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_PLAN_PAGE_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'plan-page.mjs')
const DEMO = 'tests/fixtures/kit/plan-page/9-demo'
const USAGE = 'usage: node .saen/plan-page.mjs <epic folder> [--out <file>]'

// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-plan-page-')))
  scratch.push(d)
  return d
}
const ENV = { PATH: process.env.PATH ?? '', HOME: tmpdir(), LC_ALL: 'C' }
const run = (args, cwd = REPO) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', env: ENV })
const put = (path, text) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const sha12 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 12)
const lines = (text) => text.split('\n').filter((line) => line !== '')

const BRIEF = '# Epic 8 brief: a test epic\n\n## Goal\n\nOne goal.\n'
const BATCHES = '# Epic 8: batches\n\n## Batch 1: all\n\n| Story | Model |\n|---|---|\n| 8.1 Only | sonnet |\n'
const story = (goal = 'A goal.') =>
  `# Story 8.1: Only story\n\n**Batch**: 1\n**Model**: sonnet\n**Risk**: none\n\n## Goal\n\n${goal}\n\n## Done When\n\n- [ ] done\n`

/** An epic folder (a copy of the demo, or one made from `parts`), and the folder path. */
function epic({ brief = BRIEF, batches = BATCHES, stories = { 'STORY-8.1-only.md': story() }, readme, mockups = {} } = {}) {
  const dir = join(temp(), 'epic')
  mkdirSync(dir)
  if (brief !== null) put(join(dir, 'BRIEF.md'), brief)
  if (batches !== null) put(join(dir, 'BATCHES.md'), batches)
  for (const [name, text] of Object.entries(stories)) put(join(dir, 'stories', name), text)
  if (readme !== undefined) put(join(dir, 'README.md'), readme)
  for (const [name, text] of Object.entries(mockups)) put(join(dir, '_evidence', 'mockups', name), text)
  return dir
}
const demo = () => {
  const dir = join(temp(), '9-demo')
  cpSync(join(REPO, DEMO), dir, { recursive: true })
  return dir
}
/** Builds `dir`'s page to the default place and returns its text. */
function page(dir) {
  const r = run([dir])
  expect(r.stderr).toBe('')
  expect(r.status).toBe(0)
  return readFileSync(join(dir, '_evidence', 'plan.html'), 'utf8')
}
const TAGS = new Set(['html', 'head', 'meta', 'title', 'style', 'body', 'main', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'div', 'pre', 'code', 'strong', 'a', 'span', 'section', 'dl', 'dt', 'dd', 'details', 'summary', 'footer'])
const ATTRS = new Set(['lang', 'charset', 'name', 'content', 'href', 'rel', 'id', 'class', 'start'])
/** Every `<` of the page starts a tag of the fixed set, with attributes of the fixed set; every link is https:, in the page or relative. */
function assertSafeMarkup(html) {
  const body = html.replace(/<!DOCTYPE html>\n<!-- [^<>]*-->\n/, '').replace(/<style>[^<]*<\/style>/, '<style></style>')
  let count = 0
  for (const m of body.matchAll(/<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z-]+(?:="[^"<>]*")?)*)\s*>/g)) {
    count++
    expect(TAGS.has(m[2]), `tag ${m[2]}`).toBe(true)
    for (const attr of m[3].matchAll(/\s+([a-z-]+)(?:="([^"]*)")?/g)) {
      expect(ATTRS.has(attr[1]), `attribute ${attr[1]}`).toBe(true)
      if (attr[1] === 'href' && /^[a-z][a-z0-9+.-]*:/i.test(attr[2])) expect(attr[2].startsWith('https://'), attr[2]).toBe(true)
    }
  }
  expect((body.match(/</g) ?? []).length, 'a < that starts no tag of the set').toBe(count)
}
const hrefsOf = (html) => [...html.matchAll(/ href="([^"]*)"/g)].map((m) => m[1])

/** The page of a one-story epic whose brief is `brief`. */
const briefPage = (brief) => page(epic({ brief: `# Epic 8 brief\n\n${brief}\n` }))

// ── DW-1: the page ───────────────────────────────────────────────────────────

describe('DW-1: the page holds the stories, the brief and the batch tables', () => {
  it('builds the fixture to --out, prints one line, and holds ids, titles, brief headings and batch tables', () => {
    const out = join(temp(), 'p.html')
    const r = run([DEMO, '--out', out])
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(r.stdout).toBe(`plan-page: wrote ${out} (2 stories)\n`)
    const html = readFileSync(out, 'utf8')
    for (const text of ['9.1', 'First story', '9.2', 'Second story', '<h3>Goal</h3>', '<h3>Users</h3>', '<h3>Scope</h3>', '<h3>Out of scope</h3>'])
      expect(html).toContain(text)
    expect(html).toContain('<h1>Epic 9 brief: the demo epic</h1>')
    // the batch tables, each under its batch's heading
    expect(html).toContain('<h3>Batch 1: the first story</h3>')
    expect(html).toContain('<h3>Batch 2: the second story</h3>')
    expect(html).toContain('<th>Story</th><th>Model</th><th>Owns</th><th>Depends on</th>')
    expect(html).toContain('<td>9.1 First story</td><td>sonnet</td><td><code>first.mjs</code></td><td>none</td>')
    expect(html).toContain('<td>9.2 Second story</td><td>opus: a guard</td><td><code>second.mjs</code></td><td>9.1</td>')
  })

  it('shows each story with its model, risk and the sections the owner reads, and leaves the others out', () => {
    const html = page(demo())
    expect(html).toContain('<section class="story" id="s-9-2">')
    expect(html).toContain('<h4>Goal</h4>')
    expect(html).toContain('<h4>Screens and flow</h4>')
    expect(html).toContain('<h4>Done When</h4>')
    expect(html).toContain('<h4>Files</h4>')
    expect(html).toContain('<h4>Break-it list</h4>')
    expect(html).toContain('a guard that refuses a command')
    expect(html).toContain('A table of results with an empty state and an error state.')
    expect(html).not.toContain('NOT-ON-THE-PAGE')
  })

  it('lists the stories with their models in a table, by batch', () => {
    const html = page(demo())
    const table = html.slice(html.indexOf('<h3>Stories and models</h3>'))
    expect(table).toMatch(/<a href="#s-9-1">9\.1<\/a><\/td><td>First story<\/td><td>1<\/td><td><span class="pill so">sonnet<\/span><\/td>/)
    expect(table).toMatch(/<a href="#s-9-2">9\.2<\/a><\/td><td>Second story<\/td><td>2<\/td><td><span class="pill op">opus: a guard<\/span><\/td>/)
  })

  it('writes _evidence/plan.html in the epic folder by default, creating _evidence', () => {
    const dir = demo()
    const r = run([dir])
    expect(r.status).toBe(0)
    expect(r.stdout).toBe(`plan-page: wrote ${join(dir, '_evidence', 'plan.html')} (2 stories)\n`)
    expect(existsSync(join(dir, '_evidence', 'plan.html'))).toBe(true)
  })

  it('puts the stories in order of batch, then id, whatever the file names sort as', () => {
    const dir = epic({
      stories: {
        'STORY-8.10-late.md': story().replace('# Story 8.1: Only story', '# Story 8.10: Late story'),
        'STORY-8.2-mid.md': story().replace('# Story 8.1: Only story', '# Story 8.2: Mid story'),
        'STORY-8.1-only.md': story().replace('**Batch**: 1', '**Batch**: 2'),
      },
    })
    const html = page(dir)
    const at = (id) => html.indexOf(`<section class="story" id="s-8-${id}">`)
    expect(at(2)).toBeGreaterThan(0)
    expect(at(2)).toBeLessThan(at(10))
    expect(at(10)).toBeLessThan(at(1))
  })

  it('keeps the rest of BATCHES.md (rulings, contracts) in a closed section after the batches', () => {
    const html = page(demo())
    const rest = html.indexOf('<details>')
    expect(rest).toBeGreaterThan(html.indexOf('<h3>Batch 2: the second story</h3>'))
    expect(html.slice(rest)).toContain('<h3>Rulings</h3>')
    expect(html.slice(rest)).toContain('<strong>R1</strong> (owner). Ask at most three times.')
  })
})

// ── DW-2: light only, nothing from the network ──────────────────────────────

describe('DW-2: light mode, no script, nothing from the network', () => {
  const hostile = () => epic({ brief: `# Epic 8 brief\n\n## Goal\n\n<script>alert(1)</script> and [x](https://example.com/a)\n`, stories: { 'STORY-8.1-only.md': story('<img src=x onerror=alert(1)>') } })
  for (const [name, make] of [['the fixture', demo], ['a hostile epic', hostile]]) {
    it(`holds color-scheme: light and nothing else it must not hold: ${name}`, () => {
      const html = page(make())
      expect(html).toContain('color-scheme: light')
      for (const banned of ['<script', 'prefers-color-scheme', 'light-dark(', '[data-theme', 'http://', '<link', '<img', '<iframe', '@import', 'url('])
        expect(html.toLowerCase(), banned).not.toContain(banned.toLowerCase())
      assertSafeMarkup(html)
    })
  }
})

// ── DW-3: the markdown subset ───────────────────────────────────────────────

describe('DW-3: a fixed markdown subset, everything else escaped', () => {
  it('renders headings, paragraphs, lists, tables, code spans, fenced code, bold and links', () => {
    const html = briefPage(
      [
        '## Heading two',
        '### Heading three',
        '',
        'A paragraph with **bold**, `a code span` and a [link](https://example.com/x?a=1&b=2).',
        'It goes on a second line.',
        '',
        '- one',
        '- two',
        '  - nested',
        '',
        '3. third',
        '4. fourth',
        '',
        '| A | B |',
        '|---|:-:|',
        '| `x\\|y` | **z** |',
        '| only |',
        '',
        '```js',
        'const x = "<b>&</b>"',
        '```',
      ].join('\n'),
    )
    expect(html).toContain('<h3>Heading two</h3>')
    expect(html).toContain('<h4>Heading three</h4>')
    expect(html).toContain('<p>A paragraph with <strong>bold</strong>, <code>a code span</code> and a <a href="https://example.com/x?a=1&amp;b=2" rel="noopener noreferrer">link</a>.\nIt goes on a second line.</p>')
    expect(html).toContain('<ul><li>one</li><li>two<ul><li>nested</li></ul></li></ul>')
    expect(html).toContain('<ol start="3"><li>third</li><li>fourth</li></ol>')
    expect(html).toContain('<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td><code>x|y</code></td><td><strong>z</strong></td></tr><tr><td>only</td><td></td></tr></tbody></table>')
    expect(html).toContain('<pre><code>const x = &quot;&lt;b&gt;&amp;&lt;/b&gt;&quot;</code></pre>')
  })

  it('shows what is not in the subset as text: italics, quotes, rules, raw html, comments, autolinks', () => {
    const html = briefPage('*not italic* _nor this_\n\n> quoted\n\n---\n\n<b>raw</b> <!-- note --> <https://example.com> &amp; &lt;')
    expect(html).toContain('<p>*not italic* _nor this_</p>')
    expect(html).toContain('<p>&gt; quoted</p>')
    expect(html).toContain('<p>---</p>')
    expect(html).toContain('<p>&lt;b&gt;raw&lt;/b&gt; &lt;!-- note --&gt; &lt;https://example.com&gt; &amp;amp; &amp;lt;</p>')
    expect(html).not.toContain('<b>')
    expect(html).not.toContain('<em>')
  })

  it('keeps a link only when it is https: or a relative path inside the epic folder', () => {
    const html = briefPage(
      [
        '[ok1](https://example.com/a) [ok2](README.md) [ok3](stories/STORY-8.1-only.md#goal) [ok4](_evidence/mockups/a.png)',
        '',
        '[b1](javascript:alert(1)) [b2](http://example.com) [b3](data:text/html,x) [b4](//example.com/x) [b5](/etc/passwd)',
        '[b6](../../../../etc/passwd) [b7](stories/../../x) [b8](%2e%2e/x) [b9](file:///etc/passwd) [b10](JaVaScRiPt:x) [b11](#frag)',
        '[b12](https://user:pw@example.com/) [b13](a\\b) [b14](a b)',
      ].join('\n'),
    )
    for (const ok of ['ok1', 'ok2', 'ok3', 'ok4']) expect(html).toContain(`>${ok}</a>`)
    expect(html).toContain('<a href="../README.md">ok2</a>')
    expect(html).toContain('<a href="../stories/STORY-8.1-only.md#goal">ok3</a>')
    expect(html).toContain('<a href="mockups/a.png">ok4</a>')
    for (let n = 1; n <= 14; n++) expect(html, `b${n}`).not.toContain(`>b${n}</a>`)
    // an unlinked link is shown as the text that was written
    expect(html).toContain('[b1](javascript:alert(1))')
    expect(html).toContain('[b6](../../../../etc/passwd)')
    expect(hrefsOf(html).sort()).toEqual(
      ['#s-8-1', '../BATCHES.md', '../BRIEF.md', '../README.md', '../stories/STORY-8.1-only.md', '../stories/STORY-8.1-only.md#goal', 'https://example.com/a', 'mockups/a.png'].sort(),
    )
    assertSafeMarkup(html)
  })

  it('escapes every character that could open a tag or leave an attribute, in every place a text is shown', () => {
    const evil = '<script>alert(1)</script> "x" \'y\' <img src=x onerror=alert(1)> [x](javascript:alert(1))'
    const dir = epic({
      brief: `# ${evil}\n\n## ${evil}\n\n- ${evil}\n\n| ${evil} |\n|---|\n| ${evil} |\n`,
      batches: `# ${evil}\n\n## Batch 1: ${evil}\n\n${evil}\n\n## ${evil}\n\n${evil}\n`,
      stories: { 'STORY-8.1-only.md': `# Story 8.1: ${evil}\n\n**Batch**: ${evil}\n**Model**: ${evil}\n**Risk**: ${evil}\n\n## Goal\n\n${evil}\n\n## Break-it list\n\n- ${evil}\n` },
    })
    const html = page(dir)
    assertSafeMarkup(html)
    expect(hrefsOf(html).filter((h) => /javascript/i.test(h))).toEqual([])
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('[x](javascript:alert(1))')
    // a title that holds markup is still one title
    expect(html.match(/<title>[^<]*<\/title>/)[0]).toContain('&lt;script&gt;')
  })

  it('shows control and direction characters as escapes, not as themselves', () => {
    const html = briefPage('a\u0000b\u202ec\u200bd\u001be')
    expect(html).toContain('a\\x00b\\u202ec\\u200bd\\x1be')
    expect(html).not.toMatch(/[\u0000\u202e\u200b\u001b]/)
  })

  it('does not stop on unclosed fences, brackets, backticks or bold, or on a table with no body', () => {
    const html = briefPage('```\nopen fence <b>\n\n**open bold\n\n[open link](x\n\n`open code\n\n| a | b |\n|---|---|')
    expect(html).toContain('<pre><code>open fence &lt;b&gt;\n\n**open bold\n\n[open link](x\n\n`open code\n\n| a | b |\n|---|---|</code></pre>')
    const rest = briefPage('**open bold\n\n[open link](x\n\n`open code\n\n| a | b |\n|---|---|')
    expect(rest).toContain('<p>**open bold</p>')
    expect(rest).toContain('<p>[open link](x</p>')
    expect(rest).toContain('<p>`open code</p>')
    expect(rest).toContain('<thead><tr><th>a</th><th>b</th></tr></thead>')
  })

  it('does not read a glob in text as bold, or a code span as markup', () => {
    const html = briefPage('Files `src/**/*.js` and src/**/*.ts and **/x and `**not bold**`.')
    expect(html).not.toContain('<strong>')
    expect(html).toContain('<code>src/**/*.js</code>')
    expect(html).toContain('<code>**not bold**</code>')
  })

  it('shows a link to a place outside the epic folder, written two ways, as text; a mockup link out of the folder is not linked', () => {
    const dir = epic({ stories: { 'STORY-8.1-only.md': story('[m](../../../../etc/passwd) [n](../../BRIEF.md)') } })
    const outside = join(temp(), 'secret.png')
    put(outside, 'secret')
    mkdirSync(join(dir, '_evidence', 'mockups'), { recursive: true })
    symlinkSync(outside, join(dir, '_evidence', 'mockups', 'out.png'))
    put(join(dir, '_evidence', 'mockups', 'in.png'), 'png')
    const html = page(dir)
    expect(html).toContain('[m](../../../../etc/passwd)')
    expect(html).toContain('[n](../../BRIEF.md)')
    expect(html).not.toContain('>m</a>')
    expect(html).not.toContain('href="mockups/out.png"')
    expect(html).toContain('<a href="mockups/in.png">in.png</a>')
  })

  it('shows a link through a link inside the epic folder as text; a plain path inside it stays linked (PR review B, L4)', () => {
    const dir = epic({ brief: '# Epic 8 brief\n\n[m](evil/passwd) [d](deep/x/passwd) [r](README.md)\n' })
    const outside = temp()
    put(join(outside, 'passwd'), 'secret')
    symlinkSync(outside, join(dir, 'evil'))
    mkdirSync(join(dir, 'deep'))
    symlinkSync(outside, join(dir, 'deep', 'x'))
    const html = page(dir)
    expect(html).toContain('[m](evil/passwd)')
    expect(html).toContain('[d](deep/x/passwd)')
    expect(html).not.toContain('passwd"')
    expect(html).toContain('<a href="../README.md">r</a>')
  })
})

// ── DW-4: the footer ────────────────────────────────────────────────────────

describe('DW-4: the footer lists the inputs with their hashes and the build time, and links the README and the mockups', () => {
  it('lists each input with the first 12 hex digits of its SHA-256', () => {
    const dir = demo()
    const html = page(dir)
    for (const name of ['BRIEF.md', 'BATCHES.md', 'stories/STORY-9.1-first-story.md', 'stories/STORY-9.2-second-story.md']) {
      const hash = sha12(join(dir, name))
      expect(html, name).toMatch(new RegExp(`<tr><td><a href="\\.\\./${name.replace(/[./]/g, '\\$&')}">${name.replace(/[./]/g, '\\$&')}</a></td><td><code>${hash}</code></td></tr>`))
    }
  })

  it('prints the build time on one line of its own', () => {
    const html = page(demo())
    expect(html.match(/^<p class="mut">Built \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ<\/p>$/gm)).toHaveLength(1)
  })

  it('links the README and each mockup by a relative path from the page, when present', () => {
    const dir = epic({ readme: '# r\n', mockups: { 'a screen.png': 'x', 'list.html': 'y' } })
    const html = page(dir)
    expect(html).toContain('<a href="../README.md">README.md</a>')
    expect(html).toContain('<a href="mockups/a%20screen.png">a screen.png</a>')
    expect(html).toContain('<a href="mockups/list.html">list.html</a>')
  })

  it('writes the links relative to the page when --out is elsewhere', () => {
    const dir = epic({ readme: '# r\n', mockups: { 'a.png': 'x' } })
    const out = join(temp(), 'sub', 'p.html')
    mkdirSync(dirname(out))
    expect(run([dir, '--out', out]).status).toBe(0)
    const html = readFileSync(out, 'utf8')
    expect(html).toContain(`<a href="${relative(dirname(out), join(dir, 'README.md'))}">README.md</a>`)
    expect(html).toContain(`<a href="${relative(dirname(out), join(dir, '_evidence', 'mockups', 'a.png'))}">a.png</a>`)
  })

  it('links nothing when the README and the mockups are absent, or when they are links', () => {
    const none = page(epic())
    expect(none).not.toContain('README.md')
    expect(none).not.toContain('mockups/')
    const dir = epic()
    const target = join(temp(), 'readme-elsewhere.md')
    put(target, 'x')
    symlinkSync(target, join(dir, 'README.md'))
    expect(page(dir)).not.toContain('README.md')
  })
})

// ── DW-5: refusals ──────────────────────────────────────────────────────────

describe('DW-5: refusals write nothing', () => {
  /** The run refused with one line holding `naming`, and left no _evidence folder and no output behind. */
  function refused(dir, args, naming) {
    const r = run(args)
    expect(r.status).toBe(1)
    expect(r.stdout).toBe('')
    expect(lines(r.stderr)).toHaveLength(1)
    expect(r.stderr.endsWith('\n')).toBe(true)
    expect(r.stderr).toContain(naming)
    expect(existsSync(join(dir, '_evidence'))).toBe(false)
  }

  it('a missing BRIEF.md or BATCHES.md', () => {
    const noBrief = epic({ brief: null })
    refused(noBrief, [noBrief], 'BRIEF.md')
    const noBatches = epic({ batches: null })
    refused(noBatches, [noBatches], 'BATCHES.md')
  })

  it('no story file: no stories folder, an empty one, or files that are not story files', () => {
    const none = epic({ stories: {} })
    refused(none, [none], 'story')
    const empty = epic({ stories: {} })
    mkdirSync(join(empty, 'stories'))
    refused(empty, [empty], 'story')
    const other = epic({ stories: { 'notes.md': 'x', 'STORY-x.md': 'x', 'story-8.1.md': 'x' } })
    refused(other, [other], 'story')
  })

  it('a file over 256 KiB, but not one of exactly 256 KiB', () => {
    const exact = `# T\n\n${'y'.repeat(262144 - 6)}\n`
    expect(Buffer.byteLength(exact)).toBe(262144)
    const brief = epic({ brief: `${exact}z` })
    refused(brief, [brief], 'BRIEF.md')
    const batches = epic({ batches: `${exact}z` })
    refused(batches, [batches], 'BATCHES.md')
    const one = epic({ stories: { 'STORY-8.1-only.md': `${story()}${exact}z` } })
    refused(one, [one], 'stories/STORY-8.1-only.md')
    const ok = epic({ brief: exact, batches: exact, stories: { 'STORY-8.1-only.md': `${story()}${exact.slice(0, 200000)}` } })
    expect(run([ok]).status).toBe(0)
  })

  it('more than 200 story files, but not exactly 200', () => {
    const make = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`STORY-8.${i + 1}-s.md`, story()]))
    const over = epic({ stories: make(201) })
    refused(over, [over], '201')
    const exact = epic({ stories: make(200) })
    const r = run([exact])
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('(200 stories)')
  })

  it('a page over 4 MiB', () => {
    const body = `${'a line of words that fills a page\n'.repeat(7000)}`
    const stories = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`STORY-8.${i + 1}-s.md`, story(body)]))
    const dir = epic({ stories })
    refused(dir, [dir], '4 MiB')
    const out = join(temp(), 'p.html')
    expect(run([dir, '--out', out]).status).toBe(1)
    expect(existsSync(out)).toBe(false)
  })

  it('a folder that is not there, or a BRIEF.md that is a link', () => {
    const r = run([join(temp(), 'nothing-here')])
    expect(r.status).toBe(1)
    expect(lines(r.stderr)).toHaveLength(1)
    const dir = epic({ brief: null })
    const target = join(temp(), 'b.md')
    put(target, BRIEF)
    symlinkSync(target, join(dir, 'BRIEF.md'))
    refused(dir, [dir], 'BRIEF.md')
  })

  it('a story that is a pipe is refused, not waited on', () => {
    const dir = epic()
    expect(spawnSync('mkfifo', [join(dir, 'stories', 'STORY-8.2-pipe.md')]).status).toBe(0)
    const r = spawnSync(process.execPath, [SCRIPT, dir], { cwd: REPO, encoding: 'utf8', env: ENV, timeout: 10000 })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('stories/STORY-8.2-pipe.md is not a regular file')
    expect(existsSync(join(dir, '_evidence'))).toBe(false)
  })

  it('bad arguments are exit 2 with the usage line, and write nothing', () => {
    const dir = epic()
    const out = join(temp(), 'p.html')
    for (const args of [[], [dir, dir], ['--out', out], [dir, '--out'], [dir, '--out', out, '--out', out], [dir, '--out', '-x.html'], [dir, '--unknown'], ['-x'], [dir, '--out', '']]) {
      const r = run(args)
      expect(r.status, args.join(' ')).toBe(2)
      expect(r.stdout).toBe('')
      expect(r.stderr).toContain(USAGE)
    }
    expect(existsSync(out)).toBe(false)
    expect(existsSync(join(dir, '_evidence'))).toBe(false)
  })

  it('is not started from a folder or through stdin', () => {
    const r = spawnSync(process.execPath, ['-'], { cwd: REPO, encoding: 'utf8', env: ENV, input: readFileSync(SCRIPT, 'utf8') })
    expect(r.status).toBe(2)
    expect(r.stderr).toContain(USAGE)
  })
})

describe('long runs of line breaks or spaces build in linear time (PR review B, M1)', () => {
  // Each brief is about 250 KB, under the 256 KiB cap; before the fix each took 16 to 40 s (a regex over the end of
  // a heading, a table rule row or the text backtracked once per character of the run).
  const N = 250000
  const shapes = {
    'line breaks inside the text': `# T\n\na${'\n'.repeat(N)}b\n`,
    'spaces inside a ## heading': `# T\n\n## a${' '.repeat(N)}b\n`,
    'spaces inside a ### heading': `# T\n\n### a${' '.repeat(N)}b\n`,
    'spaces inside the # title': `# a${' '.repeat(N)}b\n`,
    'spaces inside a table rule row': `# T\n\n| a |\n| -${' '.repeat(N)}x\n`,
    'code spans of 8,000 characters': `# T\n\n${`\` ${'a'.repeat(7990)}\`\n\n`.repeat(31)}`,
  }
  it.each(Object.entries(shapes))('%s: a 250 KB brief builds in under 2 s', (_, brief) => {
    expect(Buffer.byteLength(brief)).toBeLessThanOrEqual(262144)
    const dir = epic({ brief })
    const start = Date.now()
    const r = run([dir])
    const took = Date.now() - start
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(took).toBeLessThan(2000)
  }, 120000)

  it('still reads a heading\'s closing #s, a rule row\'s spaces and trailing line breaks as before', () => {
    const html = briefPage('### Three ##   \n\n### ###\n\n### a # b #\n\n|  a  |  b |\n| :-- | --: |\n| 1 | 2 |\n\n\n\n')
    expect(html).toContain('<h4>Three</h4>')
    expect(html).toContain('<h4>###</h4>')
    expect(html).toContain('<h4>a # b</h4>')
    expect(html).toContain('<thead><tr><th>a</th><th>b</th></tr></thead>')
    const page2 = page(epic({ brief: '# Title ##  \n\n## Part #\n\ntext\n\n\n' }))
    expect(page2).toContain('Title')
    expect(page2).not.toContain('Title #')
    expect(page2).not.toContain('Part #')
  })
})

describe('--out is a plain new file path, or a page this script wrote', () => {
  const refusedOut = (dir, out, naming = 'plan-page:') => {
    const r = run([dir, '--out', out])
    expect(r.status).toBe(1)
    expect(lines(r.stderr)).toHaveLength(1)
    expect(r.stderr).toContain(naming)
    expect(existsSync(join(dir, '_evidence'))).toBe(false)
  }

  it('refuses a link, a link as the folder above it, a folder, a file that is not a page, a missing folder and another extension', () => {
    const dir = epic()
    const area = temp()
    put(join(area, 'victim.html'), 'keep me')
    symlinkSync(join(area, 'victim.html'), join(area, 'link.html'))
    refusedOut(dir, join(area, 'link.html'))
    expect(readFileSync(join(area, 'victim.html'), 'utf8')).toBe('keep me')
    mkdirSync(join(area, 'real'))
    symlinkSync(join(area, 'real'), join(area, 'dirlink'))
    refusedOut(dir, join(area, 'dirlink', 'p.html'))
    expect(existsSync(join(area, 'real', 'p.html'))).toBe(false)
    mkdirSync(join(area, 'folder.html'))
    refusedOut(dir, join(area, 'folder.html'))
    refusedOut(dir, join(area, 'victim.html'))
    expect(readFileSync(join(area, 'victim.html'), 'utf8')).toBe('keep me')
    refusedOut(dir, join(area, 'missing', 'p.html'))
    refusedOut(dir, join(area, 'p.md'))
    refusedOut(dir, join(dir, 'BRIEF.md'))
    expect(readFileSync(join(dir, 'BRIEF.md'), 'utf8')).toBe(BRIEF)
  })

  it('replaces a page it wrote before, and a new path in an existing folder', () => {
    const dir = epic()
    const out = join(temp(), 'p.html')
    expect(run([dir, '--out', out]).status).toBe(0)
    expect(run([dir, '--out', out]).status).toBe(0)
    expect(readFileSync(out, 'utf8')).toContain('Epic 8 brief')
  })

  it('refuses a default _evidence folder that is a link, and a default plan.html that is a link', () => {
    const dir = epic()
    const elsewhere = temp()
    symlinkSync(elsewhere, join(dir, '_evidence'))
    const r = run([dir])
    expect(r.status).toBe(1)
    expect(lines(r.stderr)).toHaveLength(1)
    expect(existsSync(join(elsewhere, 'plan.html'))).toBe(false)
    const dir2 = epic()
    const target = join(temp(), 'victim.html')
    put(target, 'keep me')
    mkdirSync(join(dir2, '_evidence'))
    symlinkSync(target, join(dir2, '_evidence', 'plan.html'))
    expect(run([dir2]).status).toBe(1)
    expect(readFileSync(target, 'utf8')).toBe('keep me')
  })

  it('leaves no temporary file behind', () => {
    const dir = epic()
    const area = temp()
    expect(run([dir, '--out', join(area, 'p.html')]).status).toBe(0)
    expect(readdirSync(area)).toEqual(['p.html'])
  })
})

// ── DW-6: the same inputs, the same page ────────────────────────────────────

describe('DW-6: two runs on the same inputs differ only in the build time line', () => {
  const TIME = /^<p class="mut">Built .*<\/p>$/m
  it('the command line, twice', () => {
    const dir = demo()
    const a = page(dir)
    const b = page(dir)
    expect(a.replace(TIME, '')).toBe(b.replace(TIME, ''))
  })

  it('main with two clocks: one line differs, and it is the build time', async () => {
    const { main } = await import(pathToFileURL(SCRIPT).href)
    const dir = demo()
    const build = async (iso) => {
      const out = join(temp(), 'p.html')
      const said = []
      const code = await main([dir, '--out', out], { platform: 'linux', cwd: () => REPO, now: () => new Date(iso), out: (t) => said.push(t), err: (t) => said.push(t) })
      expect(code).toBe(0)
      return readFileSync(out, 'utf8').split('\n')
    }
    const a = await build('2026-12-08T10:00:00Z')
    const b = await build('2027-01-02T03:04:05Z')
    expect(a).toHaveLength(b.length)
    const differing = a.map((line, i) => [line, b[i]]).filter(([x, y]) => x !== y)
    expect(differing).toEqual([['<p class="mut">Built 2026-12-08T10:00:00Z</p>', '<p class="mut">Built 2027-01-02T03:04:05Z</p>']])
  })

  it('importing runs nothing, and a system that is not Linux or macOS is refused', async () => {
    const said = []
    const mod = await import(pathToFileURL(SCRIPT).href)
    expect(said).toEqual([])
    expect(Object.isFrozen(mod.SYSTEM)).toBe(true)
    const code = await mod.main([DEMO], { platform: 'win32', cwd: () => REPO, now: () => new Date(), out: (t) => said.push(t), err: (t) => said.push(t) })
    expect(code).toBe(3)
    expect(said.join('')).toContain('Linux and macOS')
  })
})

// ── DW-7: size ──────────────────────────────────────────────────────────────

describe('DW-7: the script is at most 500 lines and 40,960 bytes', () => {
  it('holds the limits', () => {
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40960)
  })
})
