/**
 * process-kit-epic-compare.test.mjs: story 110.9, `epic-compare.mjs` and `epic-compare-page.mjs`.
 * The script runs with node as a person runs it, over fixture repos in temporary folders.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SAEN = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const SCRIPT = join(SAEN, 'epic-compare.mjs')
const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
const temp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-compare-'))); scratch.push(d); return d }

const row = (stage, model, k, agents = 1) => ({ stage, model, agents, in: k * 600, out: k * 300, cacheWrite: k * 100, cacheRead: k * 9000, minutes: 3 })
const data = (repo, epic, o = {}) => ({
  v: 1, kit: '1.8.4', repo, epic, made: '2026-12-10T10:00:00Z',
  tokens: o.tokens ?? [row('plan', 'claude-opus-4', 250), row('build', 'claude-sonnet-5', 750, 4), row('review', 'claude-fable', 100, 2)],
  runs: o.runs ?? [{ kind: 'build', runs: 5, failed: 1, ranS: 6000, waitedS: 1800 }],
  stages: o.stages ?? [{ stage: 'plan', failures: 0, loops: 0 }, { stage: 'build', failures: 3, loops: 1 }, { stage: 'review', failures: 1, loops: 0 }],
  questions: { approvals: 2, escalationsOwner: 1, escalationsLead: 0, open: 0 },
  lessons: o.lessons ?? [{ lesson: 'Wrong test path.', source: 'retro', action: 'Set the test commands at plan time', answer: 'Open' }],
})
const put = (repo, d, name = d.epic) => {
  const dir = join(repo, 'docs', 'epics', name, '_evidence')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'epic-data.json'), typeof d === 'string' ? d : JSON.stringify(d))
}
const repo = (root, name) => { const d = join(root, name); mkdirSync(d, { recursive: true }); return d }
const run = (args, state) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, SAEN_STATE_DIR: state } })
  const m = /page: (.*)\n/.exec(r.stdout)
  return { ...r, page: m ? readFileSync(m[1], 'utf8') : null, path: m?.[1] }
}
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&middot;/g, '.').replace(/&ldquo;|&rdquo;/g, '"').replace(/\s+/g, ' ')
const two = () => {
  const root = temp()
  const a = repo(root, 'shop')
  const b = repo(root, 'bookings')
  put(a, data('shop', '12-checkout'))
  put(b, data('bookings', '7-sync', { lessons: [{ lesson: 'Same.', source: 'retro', action: 'set the test commands at plan time', answer: 'Adopted' }] }))
  return { root, a, b, state: temp() }
}
const snapshot = (dir) => readdirSync(dir, { recursive: true }).sort().map((f) => {
  const s = statSync(join(dir, f))
  return `${f}:${s.isFile() ? readFileSync(join(dir, f)).toString('hex') : 'd'}`
}).join('\n')

describe('epic-compare', () => {
  it('DW-1 writes one page and one JSON file for two repos to the state folder and prints both paths', () => {
    const { a, b, state } = two()
    const r = run([a, b], state)
    expect(r.status).toBe(0)
    expect(r.path).toBe(join(state, 'compare', 'compare.html'))
    expect(r.stdout).toContain(`data: ${join(state, 'compare', 'compare.json')}`)
    const json = JSON.parse(readFileSync(join(state, 'compare', 'compare.json'), 'utf8'))
    expect(json.v).toBe(1)
    expect(json.epics.map((e) => e.epic)).toEqual(['12-checkout', '7-sync'])
    const out = temp()
    const o = run(['--out', out, a, b], state)
    expect(o.status).toBe(0)
    expect(existsSync(join(out, 'compare.html')) && existsSync(join(out, 'compare.json'))).toBe(true)
  })

  it('DW-2 several epics: the page reads as the mockup', () => {
    const { a, b, state } = two()
    const t = text(run([a, b], state).page)
    for (const s of ['At a glance', 'Epics side by side', 'Tokens by stage', 'Tokens by model', 'Which model ran each stage',
      'Failures by stage', 'Lessons that name the same action', '2 of 2 epics', 'Total', 'without cached reads',
      'Set the test commands at plan time', '2 of 2 epics']) expect(t).toContain(s)
    expect(t).toContain('2,200 k tokens')
    expect(t).toContain('Sonnet')
  })

  it('DW-2 one epic: says there is nothing to compare it with', () => {
    const { a, state } = two()
    const t = text(run([a], state).page)
    expect(t).toContain('This epic')
    expect(t).toContain('Nothing to compare this epic with yet')
    expect(t).toContain('1 epic only')
  })

  it('DW-2 and DW-3 missing data: shown as missing with a reason, in no total, no bar', () => {
    const root = temp()
    const a = repo(root, 'shop')
    put(a, data('shop', '12-x'))
    put(a, data('shop', '13-y', { tokens: { missing: 'The token hook was off.' }, runs: [{ kind: 'build', runs: 1, failed: 0, ranS: 60, waitedS: { missing: 'No story named.' } }] }))
    const r = run([a], temp())
    const t = text(r.page)
    expect(r.page).toContain('<td class="ms">missing<sup>1</sup></td>')
    expect(t).toContain('The token hook was off.')
    expect(t).toContain('No story named.')
    expect(t).toContain('1 of 2 epics')
    expect(t).toContain('This covers 1 of 2 epics')
    expect(t).toContain('It has no bar')
    expect((r.page.match(/class="fill"/g) ?? []).length).toBeGreaterThan(0)
    expect(t).toContain('100% of 1,100 k tokens')
    expect(t).toContain('0 failures (measured: none)')
  })

  it('DW-2 nothing found: one line a folder, the command, the page is written and the exit is 1', () => {
    const root = temp()
    const a = repo(root, 'shop')
    mkdirSync(join(a, 'docs', 'epics', 'one', '_evidence'), { recursive: true })
    put(repo(root, 'old'), '{"v":2}', 'x')
    const r = run([a, join(root, 'old'), join(root, 'gone')], temp())
    expect(r.status).toBe(1)
    const t = text(r.page)
    expect(t).toContain('No epic data found')
    expect(t).toContain('has 1 epic under')
    expect(t).toContain('The folder was not found.')
    expect(t).toContain('is version 2, and this page reads version 1')
    expect(t).toContain('node .saen/epic-data.mjs')
    expect(r.page).not.toContain('class="fill"')
  })

  it('DW-4 a file of another version, not JSON, over 1 MiB or a link is named and skipped; the rest is compared', () => {
    const { a, b, state } = two()
    put(a, '{"v":2}', 'v2')
    put(a, 'not json', 'bad')
    put(a, ' '.repeat(1024 * 1024 + 1), 'big')
    const real = join(b, 'real.json')
    writeFileSync(real, JSON.stringify(data('x', 'link')))
    const dir = join(a, 'docs', 'epics', 'lnk', '_evidence')
    mkdirSync(dir, { recursive: true })
    symlinkSync(real, join(dir, 'epic-data.json'))
    const r = run([a, b], state)
    expect(r.status).toBe(0)
    const t = text(r.page)
    for (const why of ['version 2', 'not JSON', 'over 1 MiB', 'a link']) expect(t).toContain(why)
    expect(t).toContain('Files skipped')
    const json = JSON.parse(readFileSync(join(state, 'compare', 'compare.json'), 'utf8'))
    expect(json.epics).toHaveLength(2)
    expect(json.skipped).toHaveLength(4)
  })

  it('DW-5 text from a data file is escaped; the page has no script, outside resource or open policy', () => {
    const root = temp()
    const a = repo(root, '<b>shop</b>')
    put(a, data('<b>shop</b>', '1-x', { lessons: [{ lesson: '<script>alert(1)</script>', source: 's', action: '<script>alert(2)</script>', answer: '"><img src=x>' }] }))
    const html = run([a], temp()).page
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<b>shop')
    expect(html).toContain('&lt;script&gt;alert(2)&lt;/script&gt;')
    expect(html).toContain("default-src 'none'")
    expect(html).not.toMatch(/<[^>]*\s(src|href)\s*=|@import|url\(|<link|<iframe/i)
  })

  it('DW-6 changes nothing in the repos it reads and imports no network module', () => {
    const { root, a, b, state } = two()
    const before = snapshot(root)
    run([a, b], state)
    expect(snapshot(root)).toBe(before)
    for (const f of ['epic-compare.mjs', 'epic-compare-page.mjs']) {
      const src = readFileSync(join(SAEN, f), 'utf8')
      expect(src).not.toMatch(/from 'node:(net|http|https|http2|dgram|dns|tls|child_process|worker_threads)'|fetch\(|WebSocket/)
    }
  })

  it('a reason without a full stop gets one, so "It has no bar." is a sentence of its own', () => {
    const root = temp()
    const a = repo(root, 'shop')
    put(a, data('shop', '12-x'))
    put(a, data('shop', '13-y', { tokens: { missing: 'the token log is not there' } }))
    const t = text(run([a], temp()).page)
    expect(t).toContain('the token log is not there. It has no bar.')
    expect(t).not.toContain('the token log is not there It has no bar')
  })

  it('Questions to owner: the approval records count without ESCALATIONS.md; missing only when neither is there', () => {
    const root = temp()
    const a = repo(root, 'shop')
    const gone = { missing: 'ESCALATIONS.md is not there' }
    put(a, { ...data('shop', '12-x'), questions: { approvals: 3, escalationsOwner: gone, escalationsLead: gone, open: gone } })
    put(a, { ...data('shop', '13-y'), questions: { missing: 'README.md is not there; ESCALATIONS.md is not there' } })
    const page = run([a], temp()).page
    const rowOf = (epic) => new RegExp(`<td class="e">${epic}</td>(.*?)</tr>`).exec(page)[1]
    expect(rowOf('12-x').match(/<td[^>]*>.*?<\/td>/g).at(-1)).toBe('<td class="n">3</td>')
    expect(rowOf('13-y').match(/<td[^>]*>.*?<\/td>/g).at(-1)).toMatch(/^<td class="ms">missing<sup>\d+<\/sup><\/td>$/)
    expect(text(page)).toContain('13-y, questions to the owner: missing. README.md is not there')
    expect(text(page)).not.toContain('12-x, questions to the owner')
  })

  it('usage and settings errors', () => {
    expect(run([], temp()).status).toBe(2)
    expect(run(['--out'], temp()).status).toBe(2)
    expect(spawnSync(process.execPath, [SCRIPT, '.'], { env: { PATH: process.env.PATH, SAEN_STATE_DIR: 'relative' }, encoding: 'utf8' }).status).toBe(3)
  })
})
