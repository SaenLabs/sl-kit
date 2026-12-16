/**
 * process-kit-screen-collision.test.mjs — story 112.19, DW-1 to DW-6: the `**Screens**:` line, the `screens` check,
 * `collision-check.mjs --screens` (SCREEN, READS, NOT READ), the `none` check and checksForScreens
 * (`kit/core/.saen/screen-collision.mjs`). DW-7: collision-check.mjs grows by at most 25 lines.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const SCREENS = join(CORE, 'screen-collision.mjs')
const COLLISION = join(CORE, 'collision-check.mjs')
const mod = await import(SCREENS)
const maps = await import(join(CORE, 'change-map.mjs'))
const scratch = []
afterAll(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })))
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-screens-')))
  scratch.push(d)
  return d
}
const run = (script, args, cwd, env = {}) => {
  const r = spawnSync('node', [script, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } })
  return { code: r.status, out: r.stdout + r.stderr }
}

/** An epic folder: stories = [{ id, batch, screens (undefined: no line), files, depends }]. */
function epic(stories) {
  const dir = temp()
  mkdirSync(join(dir, 'stories'))
  for (const s of stories) {
    const text = [
      `# Story ${s.id}: fixture`, '', ...(s.batch === undefined ? [] : [`**Batch**: ${s.batch}`]),
      `**Depends on**: ${s.depends ?? 'none'}`, ...(s.screens === undefined ? [] : [`**Screens**: ${s.screens}`]),
      '', '## Files', '', s.files ?? `- Create: \`src/s${s.id}.js\``, '', '## Test Evidence', '',
    ].join('\n')
    writeFileSync(join(dir, 'stories', `STORY-${s.id}-x.md`), text)
  }
  return dir
}

describe('DW-1: the Screens line', () => {
  it('reads none, routes, a trailing slash and refuses what is not a route', () => {
    expect(mod.parseScreens(['**Screens**: none']).state).toBe('none')
    expect(mod.parseScreens(['**Screens**: /a, /b/c/, /a/']).routes).toEqual(['/a', '/b/c'])
    expect(mod.parseScreens(['**Screens**: /[slug]/x.y:z_1-2']).state).toBe('routes')
    expect(mod.parseScreens(['**Screens**: Settings page']).state).toBe('bad')
    expect(mod.parseScreens(['**Screens**: /a‮b']).state).toBe('bad')
    expect(mod.parseScreens(['**Screens**: /' + 'a'.repeat(120)]).state).toBe('bad')
    expect(mod.parseScreens(['**Screens**: /' + 'a'.repeat(119)]).state).toBe('routes')
    expect(mod.parseScreens(['**Screens**:']).state).toBe('empty')
    expect(mod.parseScreens(['nothing']).state).toBe('missing')
  })
  it('matches a route as a whole word', () => {
    expect(mod.holdsRoute("goto('/settings')", '/settings')).toBe(true)
    expect(mod.holdsRoute("goto('/settings/')", '/settings')).toBe(true)
    expect(mod.holdsRoute("goto('/settings/profile')", '/settings')).toBe(true) // 112.35: a page under it
    expect(mod.holdsRoute("goto('/settings2')", '/settings')).toBe(false)
    expect(mod.holdsRoute("goto('/app/settings')", '/settings')).toBe(false)
  })
})

describe('DW-2: the screens check', () => {
  it('names a missing, empty and bad line, and passes a clean epic', () => {
    const bad = epic([
      { id: '1.1', batch: '1' }, { id: '1.2', batch: '1', screens: '' }, { id: '1.3', batch: '1', screens: 'Settings page' },
      { id: '1.4', batch: '1', screens: 'none' }, { id: '1.5', batch: '1', screens: '/a, /b' }, { id: '1.6' },
    ])
    const r = run(SCREENS, ['screens', bad], bad)
    expect(r.code).toBe(1)
    expect(r.out).toContain('NO SCREENS 1.1')
    expect(r.out).toContain('EMPTY SCREENS 1.2')
    expect(r.out).toContain('NOT A ROUTE 1.3')
    expect(r.out).not.toMatch(/1\.[456]:/)
    const good = epic([{ id: '1.4', batch: '1', screens: 'none' }, { id: '1.5', batch: '1', screens: '/a' }])
    expect(run(SCREENS, ['screens', good], good).code).toBe(0)
  })
})

describe('DW-3 and DW-4: collision-check --screens', () => {
  const two = (a, b, extra = {}) => epic([{ id: '2.1', batch: '2', screens: a, ...extra.a }, { id: '2.2', batch: '2', screens: b, ...extra.b }])
  it('prints SCREEN for one route in one batch, with a trailing slash too, and exits 1', () => {
    const dir = two('/settings', '/settings/, /other')
    const r = run(COLLISION, [dir, '--screens'], dir)
    expect(r.code).toBe(1)
    expect(r.out).toContain('SCREEN /settings: 2.1 and 2.2 in batch 2')
  })
  it('is no clash across batches, or with a follows-the-tip link', () => {
    const across = epic([{ id: '2.1', batch: '2', screens: '/a' }, { id: '3.1', batch: '3', screens: '/a' }])
    expect(run(COLLISION, [across, '--screens'], across).code).toBe(0)
    const tip = two('/a', '/a', { b: { depends: '2.1 (follows the tip)' } })
    expect(run(COLLISION, [tip, '--screens'], tip).code).toBe(0)
  })
  it('without --screens prints and exits as before', () => {
    const dir = two('/settings', '/settings')
    const r = run(COLLISION, [dir], dir)
    expect(r.code).toBe(0)
    expect(r.out).not.toContain('SCREEN')
  })
  it('prints READS for a test file that holds another story route, and NOT READ for a missing one', () => {
    const dir = two('/a', '/b', { a: { files: '- Create: `tests/a.test.js`, `tests/missing.test.js`, `tests/link.test.js`' } })
    const wt = temp()
    mkdirSync(join(wt, 'tests'))
    writeFileSync(join(wt, 'tests', 'a.test.js'), "await page.goto('/b')\nawait page.goto('/a')")
    symlinkSync(join(wt, 'tests', 'a.test.js'), join(wt, 'tests', 'link.test.js'))
    const r = run(COLLISION, [dir, '--screens', '--worktree', wt], dir)
    expect(r.code).toBe(1)
    expect(r.out).toContain('READS 2.1 checks /b, a screen of 2.2 in batch 2')
    expect(r.out).not.toContain('checks /a')
    expect(r.out).toContain('NOT READ tests/missing.test.js (2.1): not there yet')
    expect(r.out).toContain('NOT READ tests/link.test.js (2.1): a link')
  })
  it('names a test file over 4 MiB as NOT READ', () => {
    const dir = two('/a', '/b', { a: { files: '- Create: `tests/big.test.js`' } })
    const wt = temp()
    mkdirSync(join(wt, 'tests'))
    writeFileSync(join(wt, 'tests', 'big.test.js'), Buffer.alloc(4 * 1024 * 1024 + 1, 'x'))
    const r = run(COLLISION, [dir, '--screens', '--worktree', wt], dir)
    expect(r.out).toContain('NOT READ tests/big.test.js (2.1): over 4 MiB')
    expect(r.code).toBe(0)
  })
  it('finishes a 40-story epic with 200 screens quickly', () => {
    const stories = Array.from({ length: 40 }, (_, i) => ({
      id: `9.${i + 1}`, batch: String(10 + Math.floor(i / 2)), screens: Array.from({ length: 5 }, (_, j) => `/s${i}/p${j}`).join(', '),
    }))
    const dir = epic(stories)
    const t = Date.now()
    const r = run(COLLISION, [dir, '--screens'], dir)
    expect(r.code).toBe(0)
    expect(Date.now() - t).toBeLessThan(2000)
  })
})

describe('112.35: a screen and the pages under it', () => {
  const pair = (a, b, extra = {}) => epic([{ id: '2.1', batch: '2', screens: a, ...extra.a }, { id: '2.2', batch: '2', screens: b, ...extra.b }])
  const check = (dir, ...more) => run(COLLISION, [dir, '--screens', ...more], dir)

  it('collides a route with a page under it, both ways, naming both routes and stories', () => {
    const r = check(pair('/study/[skill]', '/study'))
    expect(r.code).toBe(1)
    expect(r.out).toContain('SCREEN /study/[skill] and /study: 2.1 and 2.2 in batch 2')
    expect(check(pair('/study', '/study/maths/one')).out).toContain('SCREEN /study and /study/maths/one:')
  })
  it('matches a dynamic segment to any one segment, by whole segments only', () => {
    expect(check(pair('/study/[skill]/end', '/study/maths')).code).toBe(1)
    expect(check(pair('/study', '/studying')).code).toBe(0)
    expect(check(pair('/study/[skill]', '/studying/maths')).code).toBe(0)
    expect(check(pair('/a/[x]/b', '/a/one/c')).code).toBe(0)
  })
  it('keeps the follows-the-tip way of accepting it', () => {
    expect(check(pair('/study', '/study/[skill]', { b: { depends: '2.1 (follows the tip)' } })).code).toBe(0)
  })
  it('relates / only to itself and prints no READS line for it', () => {
    const dir = pair('/a', '/', { a: { files: '- Create: `tests/a.test.js`' } })
    const wt = temp()
    mkdirSync(join(wt, 'tests'))
    writeFileSync(join(wt, 'tests', 'a.test.js'), "goto('/')")
    const r = check(dir, '--worktree', wt)
    expect(r.code).toBe(0)
    expect(r.out).not.toContain('READS')
    expect(check(pair('/', '/')).out).toContain('SCREEN /: 2.1 and 2.2')
  })
  it('prints READS for a test file that holds a page under another story route', () => {
    const dir = pair('/a', '/study', { a: { files: '- Create: `tests/a.test.js`' } })
    const wt = temp()
    mkdirSync(join(wt, 'tests'))
    writeFileSync(join(wt, 'tests', 'a.test.js'), "goto('/study/maths')")
    expect(check(dir, '--worktree', wt).out).toContain('READS 2.1 checks /study, a screen of 2.2')
  })
  it('finds the checks of the pages under a route, and leaves file paths exact', () => {
    expect(mod.holdsRoute("goto('/study/maths')", '/study/[skill]')).toBe(true)
    expect(mod.holdsRoute('goto(`/study/${skill}`)', '/study/maths')).toBe(true)
    expect(mod.holdsRoute("goto('/study/maths/end')", '/study/[skill]')).toBe(true)
    expect(mod.holdsRoute("goto('/study')", '/study/[skill]')).toBe(false)
    expect(mod.holdsRoute("goto('/studying/maths')", '/study')).toBe(false)
    expect(mod.holdsRoute("goto('/login')", '/[slug]')).toBe(false)
    expect(mod.holdsRoute("goto('/a')", '/')).toBe(false)
    expect(mod.holdsRoute("goto('/')", '/')).toBe(true)
    expect(mod.holdsRoute("import 'app/other/page.tsx'", 'app/[slug]/page.tsx')).toBe(false)
  })
  it('finds / only as a quoted address, not in a comment, a division or a separator', () => {
    const not = ['// a comment', '/* a / b */', "// open '/' first", "/*\n goto('/')\n*/", 'const half = total / 2', "path.split('/')", 'parts.join("/")']
    for (const text of not) expect([text, mod.holdsRoute(text, '/')]).toEqual([text, false])
    const opens = ["await page.goto('/') // home", 'goto("/?tab=1")', 'goto(`${BASE}/`)', "// don't\nconst HOME = '/'"]
    for (const text of opens) expect([text, mod.holdsRoute(text, '/')]).toEqual([text, true])
  })
})

describe('DW-7: the size of collision-check.mjs', () => {
  it('grows by at most 25 lines over the base', () => {
    const base = spawnSync('git', ['show', 'a9df871:kit/core/.saen/collision-check.mjs'], { cwd: CORE, encoding: 'utf8' })
    if (base.status !== 0) return // a checkout without that commit: the line budget is kept by the diff review
    const lines = (t) => t.split('\n').length
    expect(lines(readFileSync(COLLISION, 'utf8')) - lines(base.stdout)).toBeLessThanOrEqual(25)
  })
})

describe('DW-5: screens-none', () => {
  function lab(screens, mapText) {
    const dir = temp()
    const top = join(dir, 'repo')
    const state = join(dir, 'state')
    const source = join(dir, 'source')
    mkdirSync(top)
    mkdirSync(source)
    const git = (...a) => {
      const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: top, encoding: 'utf8' })
      if (r.status !== 0) throw new Error(r.stderr)
      return r.stdout.trim()
    }
    git('init', '-q', '-b', 'main')
    writeFileSync(join(top, 'a.txt'), 'x')
    git('add', '-A')
    git('commit', '-q', '-m', 'a')
    const commit = git('rev-parse', 'HEAD')
    const system = { ...maps.SYSTEM, stateDir: () => state, cwd: () => top }
    if (mapText !== null) {
      writeFileSync(join(source, 'login.spec.js'), mapText)
      expect(maps.saveMap(source, commit, system).dir).toBeTruthy()
    }
    const e = epic([{ id: '5.1', batch: '5', screens, files: '- Modify: `src/layout.tsx`' }])
    return { e, top, system }
  }
  it('refuses none when a check reads a changed file', () => {
    const l = lab('none', "import '../src/layout.tsx'")
    const r = mod.screensNone({ epic: l.e, story: '5.1', top: l.top }, l.system)
    expect(r.problems).toBe(1)
    expect(r.lines[0]).toContain('SCREENS NONE 5.1')
    expect(r.lines[0]).toContain('src/layout.tsx')
  })
  it('passes none when no check reads a changed file', () => {
    const l = lab('none', "goto('/login')")
    expect(mod.screensNone({ epic: l.e, story: '5.1', top: l.top }, l.system).problems).toBe(0)
  })
  it('is not checked, and red, with no map', () => {
    const l = lab('none', null)
    const r = mod.screensNone({ epic: l.e, story: '5.1', top: l.top }, l.system)
    expect(r).toEqual({ lines: ['screens-none: no change map: not checked'], problems: 1 })
  })
  it('exits 3 (not checked, H5) on the command line with no map', () => {
    const l = lab('none', null)
    const r = run(SCREENS, ['none', '--epic', l.e, '--story', '5.1'], l.top, { SAEN_STATE_DIR: join(temp(), 'nostate') })
    expect(r.code).toBe(3)
    expect(r.out).toContain('screens-none: no change map: not checked')
  })
  it('has nothing to check for a story that names routes', () => {
    const l = lab('/login', null)
    expect(mod.screensNone({ epic: l.e, story: '5.1', top: l.top }, l.system).problems).toBe(0)
  })
})

describe('DW-6: checksForScreens', () => {
  it('returns the check files that hold a route as a whole word, and skips links and outside paths', () => {
    const top = temp()
    mkdirSync(join(top, 'e2e'))
    writeFileSync(join(top, 'e2e', 'a.spec.js'), "goto('/settings')")
    writeFileSync(join(top, 'e2e', 'b.spec.js'), "goto('/settings/profile')")
    writeFileSync(join(top, 'e2e', 'c.spec.js'), "goto('/billing')")
    symlinkSync(join(top, 'e2e', 'a.spec.js'), join(top, 'e2e', 'd.spec.js'))
    const files = ['e2e/a.spec.js', 'e2e/b.spec.js', 'e2e/c.spec.js', 'e2e/d.spec.js', '../x.spec.js', 'e2e/none.spec.js']
    expect(mod.checksForScreens(top, ['/settings', '/billing'], files)).toEqual(['e2e/a.spec.js', 'e2e/b.spec.js', 'e2e/c.spec.js'])
    expect(mod.checksForScreens(top, ['/nowhere'], files)).toEqual([])
    expect(dirname(top)).toBeTruthy()
  })
})
