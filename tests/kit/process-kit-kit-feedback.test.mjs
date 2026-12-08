/**
 * process-kit-kit-feedback.test.mjs: story 106.16, `kit/core/.saen/kit-feedback.mjs`, a kit suggestion that is
 * scrubbed and then handed to a person in GitHub's new-issue form (ruling R19: nothing posts by itself).
 *
 * Most tests pass a fake system to main: a real temporary folder as the repo's top, settings given by the test, a fake
 * `gh` and a fake `gitleaks` that only record their calls. No test opens a browser, starts the real gh or gitleaks, or
 * reaches the network. The tests that start the script as a process use a real git repo and a PATH that holds only git
 * and a fake gh script, which writes its arguments to a log file.
 *
 * Every secret here is fake, and built from parts so that this file holds none whole.
 *
 * KIT_FEEDBACK_SCRIPT can name another copy (to show these tests failing on a missing one).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_FEEDBACK_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'kit-feedback.mjs')
const FORM = join(REPO, '.github', 'ISSUE_TEMPLATE', 'kit-suggestion.yml')
const T0 = Date.UTC(2026, 11, 8, 12, 0, 0)
const two = (n) => String(n).padStart(2, '0')
const DAY = ((d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`)(new Date(T0))
const OFF_LINE = 'kit-feedback: kitFeedback is off in this repo; nothing was read or sent'
const NO_NAMES_LINE = 'kit-feedback: PUBLIC_SAFE_NAMES_FILE is not set; nothing was opened'
const opened = (file) => `kit-feedback: the form for ${file} is open in your browser; read it, then press Submit to post it publicly`

// fake secrets, from parts
const FAKE = {
  github: ['gh', 'p_', 'A1b2C3d4E5'.repeat(4)].join(''),
  npm: ['np', 'm_', 'Z9y8X7w6V5'.repeat(4)].join(''),
  aws: ['AK', 'IA', 'ABCDEFGH23456789'].join(''),
  sk: ['s', 'k-', 'proj', '-Qw3rTy8UiOp9AsDf'].join(''),
  key: ['-----BEGIN ', 'RSA PRIVATE', ' KEY-----'].join(''),
  hex: 'deadbeef'.repeat(5),
  b64: ['QWxhZGRpbjpvcGVu', 'IHNlc2FtZQ9xY3Zh', 'bmQ='].join(''),
  home: ['/ho', 'me/', 'someone/work'].join(''),
  mac: ['/Us', 'ers/', 'someone'].join(''),
  win: ['C', ':\\', 'Work\\notes'].join(''),
  ip: ['10', '1', '2', '3'].join('.'),
}

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-feedback-test-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

let fb
let SOURCE
beforeAll(async () => {
  fb = await import(pathToFileURL(SCRIPT).href)
  SOURCE = readFileSync(SCRIPT, 'utf8')
})

/** A suggestion's text; `parts` replace any section, `extra` is added at the end. */
function suggestion({ title = 'Cut the READY check time', parts = {}, extra = '' } = {}) {
  const s = { 'Kit area': 'kit/core/docs/workflow/build.md, the READY check', Problem: 'The check took long.', Evidence: '4 of 12 stories, 18 minutes each', 'How general': 'every repo', Proposal: 'Run it once per batch.', ...parts }
  return `# ${title}\n\n${Object.entries(s).map(([h, t]) => `## ${h}\n\n${t}\n`).join('\n')}${extra}`
}

/**
 * A fake world: a real top folder, settings, a names file, fake gh and gitleaks. `w.calls` names every system call;
 * `w.gh` holds each gh call's arguments and the body file's text at that time.
 */
function world({ mode = 'form', settingsOk = true, names = 'zebrafox\n', namesPath, files = {}, which = { gh: '/fake/gh' }, ghStatus = 0, leaks = null } = {}) {
  const top = temp()
  const folder = join(top, '.saen', 'kit-feedback')
  mkdirSync(folder, { recursive: true })
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text)
  let path = namesPath
  if (path === undefined && names !== null) {
    path = join(temp(), 'names.txt')
    writeFileSync(path, names)
  }
  const w = { top, folder, out: [], err: [], calls: [], gh: [], leaks: [] }
  const rec = (name, fn) => (...args) => (w.calls.push(name), fn(...args))
  w.system = {
    platform: 'linux',
    cwd: rec('cwd', () => top),
    now: rec('now', () => T0),
    namesFile: rec('namesFile', () => path),
    repo: rec('repo', () => ({ ok: true, error: null, top })),
    settings: rec('settings', () => (settingsOk ? { ok: true, errors: [], settings: { kitFeedback: mode } } : { ok: false, errors: ['process.json is not valid JSON'], settings: { kitFeedback: 'off' } })),
    which: rec('which', (cmd) => which[cmd] ?? null),
    tempDir: rec('tempDir', () => temp('kit-feedback-work-')),
    gitleaks: rec('gitleaks', (p, text) => (w.leaks.push(text), leaks ?? { status: 0, stdout: '' })),
    gh: rec('gh', (p, args) => {
      const at = args.indexOf('--body-file')
      w.gh.push({ path: p, args, body: at >= 0 ? readFileSync(args[at + 1], 'utf8') : null })
      return ghStatus
    }),
    out: (t) => w.out.push(t),
    err: (t) => w.err.push(t),
  }
  w.run = async (...args) => {
    w.code = await fb.main(args, w.system)
    w.stdout = w.out.join('')
    w.stderr = w.err.join('')
    return w.code
  }
  w.read = (name) => readFileSync(join(folder, name), 'utf8')
  return w
}

const F = '2026-12-01-ready-check.md'
const SHOWN = `.saen/kit-feedback/${F}`

describe('DW-1: new writes the suggestion form, and never overwrites one', () => {
  it('writes .saen/kit-feedback/<date>-<slug>.md with the five headings, in order', async () => {
    const w = world()
    rmSync(w.folder, { recursive: true })
    expect(await w.run('new', 'ready-check')).toBe(0)
    const text = w.read(`${DAY}-ready-check.md`)
    expect(text.startsWith('# ready check\n')).toBe(true)
    const heads = text.split('\n').filter((l) => l.startsWith('## '))
    expect(heads).toEqual(['## Kit area', '## Problem', '## Evidence', '## How general', '## Proposal'])
    expect(text).toMatch(/## Evidence\n\n<!-- Numbers only/)
    expect(text).toContain('this repo / any repo with <a named tool or setting> / every repo')
    expect(w.stdout).toContain(`.saen/kit-feedback/${DAY}-ready-check.md`)
  })
  it('refuses to overwrite a file that is there (exit 1), and leaves it as it was', async () => {
    const w = world({ files: { [`${DAY}-ready-check.md`]: 'mine\n' } })
    expect(await w.run('new', 'ready-check')).toBe(1)
    expect(w.read(`${DAY}-ready-check.md`)).toBe('mine\n')
    expect(w.stderr).toContain('is there already')
  })
  it.each([['Upper'], ['a_b'], ['../x'], ['a'.repeat(49)], ['']])('refuses the slug %j as usage (exit 2)', async (slug) => {
    const w = world()
    expect(await w.run('new', slug)).toBe(2)
    expect(readdirSync(w.folder)).toEqual([])
  })
  it('takes a 48-character slug; refuses no command, an unknown one and extra arguments (exit 2)', async () => {
    expect(await world().run('new', 'a'.repeat(48))).toBe(0)
    for (const args of [[], ['post'], ['send', 'x'], ['new']]) expect(await world().run(...args)).toBe(2)
  })
  it('refuses a system other than Linux and macOS (exit 3)', async () => {
    const w = world()
    w.system.platform = 'win32'
    expect(await w.run('new', 'x')).toBe(3)
  })
  it('refuses when .saen/kit-feedback is a link (exit 3), and writes nothing there', async () => {
    const w = world()
    const elsewhere = temp()
    rmSync(w.folder, { recursive: true })
    symlinkSync(elsewhere, w.folder)
    expect(await w.run('new', 'x')).toBe(3)
    expect(readdirSync(elsewhere)).toEqual([])
  })
  it('follows the script conventions: exports SYSTEM (frozen) and main, importing runs nothing', () => {
    expect(Object.isFrozen(fb.SYSTEM)).toBe(true)
    expect(typeof fb.main).toBe('function')
  })
})

describe('DW-2: send with kitFeedback off reads and starts nothing', () => {
  it('exit 0, the off line, and no names file, folder, gh or gitleaks touched', async () => {
    const w = world({ mode: 'off', files: { [F]: suggestion() } })
    expect(await w.run('send')).toBe(0)
    expect(w.stdout).toBe(`${OFF_LINE}\n`)
    for (const call of ['namesFile', 'which', 'tempDir', 'gitleaks', 'gh']) expect(w.calls).not.toContain(call)
    expect(w.read(F)).toBe(suggestion())
  })
  it('settings in error: exit 3, nothing read', async () => {
    const w = world({ settingsOk: false, files: { [F]: suggestion() } })
    expect(await w.run('send')).toBe(3)
    expect(w.stderr).toContain('process.json is not valid JSON')
    for (const call of ['namesFile', 'which', 'tempDir', 'gh']) expect(w.calls).not.toContain(call)
  })
})

describe('DW-3: the names file must be there', () => {
  const cases = [
    ['unset', { names: null }],
    ['empty', { namesPath: '' }],
    ['missing', { namesPath: '/nonexistent/names.txt' }],
    ['relative', { namesPath: 'names.txt' }],
  ]
  it.each(cases)('%s: exit 3 with the fixed line, nothing scanned or opened', async (_, opts) => {
    const w = world({ ...opts, files: { [F]: suggestion() } })
    expect(await w.run('send')).toBe(3)
    expect(w.stderr).toBe(`${NO_NAMES_LINE}\n`)
    for (const call of ['which', 'tempDir', 'gitleaks', 'gh']) expect(w.calls).not.toContain(call)
  })
  it('a link: exit 3; an unreadable file: exit 3', async () => {
    const real = join(temp(), 'names.txt')
    writeFileSync(real, 'zebrafox\n')
    const link = join(temp(), 'link.txt')
    symlinkSync(real, link)
    expect(await world({ namesPath: link, files: { [F]: suggestion() } }).run('send')).toBe(3)
    const shut = join(temp(), 'shut.txt')
    writeFileSync(shut, 'zebrafox\n')
    chmodSync(shut, 0)
    if (process.getuid() !== 0) expect(await world({ namesPath: shut, files: { [F]: suggestion() } }).run('send')).toBe(3)
  })
})

describe('DW-3: the scrubber, one test per rule; findings print the line and rule, never the text', () => {
  const rules = [
    ['name', { Problem: 'We saw it in Zebra-Fox last week.' }, 'Zebra-Fox'],
    ['email', { Problem: 'Ask person@example.org about it.' }, 'person@example.org'],
    ['url', { Problem: 'See https://gitlab.example/x/y for the log.' }, 'gitlab.example'],
    ['host', { Problem: 'The runner on build-box.corp was slow.' }, 'build-box.corp'],
    ['host', { Problem: `The cache at ${FAKE.ip} was slow.` }, FAKE.ip],
    ['path', { Problem: `It writes to ${FAKE.home}.` }, FAKE.home],
    ['path', { Problem: `It writes to ${FAKE.mac}/x.` }, FAKE.mac],
    ['path', { Problem: `It writes to ${FAKE.win}.` }, 'Work'],
    ['github-token', { Problem: `token ${FAKE.github}` }, FAKE.github],
    ['npm-token', { Problem: `token ${FAKE.npm}` }, FAKE.npm],
    ['aws-key', { Problem: `key ${FAKE.aws}` }, FAKE.aws],
    ['sk-key', { Problem: `key ${FAKE.sk}` }, FAKE.sk],
    ['private-key', { Problem: FAKE.key }, 'RSA'],
    ['hex-run', { Problem: `commit ${FAKE.hex}` }, FAKE.hex],
    ['base64-run', { Problem: `blob ${FAKE.b64}` }, FAKE.b64],
  ]
  it.each(rules)('%s: the file is not sent, exit 1, `<file>:<line>: <rule>`', async (rule, parts, secret) => {
    const w = world({ files: { [F]: suggestion({ parts }) } })
    expect(await w.run('send')).toBe(1)
    const line = suggestion({ parts }).split('\n').findIndex((l) => l === Object.values(parts)[0].split('\n')[0]) + 1
    expect(w.stdout).toContain(`${SHOWN}:${line}: ${rule}\n`)
    expect(w.stdout).toContain(`kit-feedback: ${SHOWN} is not sent`)
    expect(w.stdout + w.stderr).not.toContain(secret)
    expect(w.gh).toEqual([])
    expect(w.read(F)).not.toContain('Form opened')
  })
  it('a token cut across two lines is found (at the first line)', async () => {
    const half = FAKE.github.length / 2
    const text = suggestion({ parts: { Problem: `${FAKE.github.slice(0, half)}\n${FAKE.github.slice(half)}` } })
    const w = world({ files: { [F]: text } })
    expect(await w.run('send')).toBe(1)
    expect(w.stdout).toMatch(new RegExp(`${SHOWN}:\\d+: github-token`))
  })
  it('a home path in the Evidence numbers is found', async () => {
    const w = world({ files: { [F]: suggestion({ parts: { Evidence: `12 runs, 4 in ${FAKE.home}` } }) } })
    expect(await w.run('send')).toBe(1)
    expect(w.stdout).toMatch(/: path\n/)
  })
  it('a text hidden in a comment is scanned too', async () => {
    const w = world({ files: { [F]: suggestion({ extra: `<!-- ${FAKE.npm} -->\n` }) } })
    expect(await w.run('send')).toBe(1)
    expect(w.stdout).toMatch(/: npm-token\n/)
  })
  it('the kit repo address may stay; another host behind its name is found', async () => {
    const ok = world({ files: { [F]: suggestion({ parts: { Problem: 'As in https://github.com/SaenLabs/sl-kit/issues/3.' } }) } })
    expect(await ok.run('send')).toBe(0)
    const bad = world({ files: { [F]: suggestion({ parts: { Problem: 'See https://github.com/SaenLabs/sl-kit.evil.com/x' } }) } })
    expect(await bad.run('send')).toBe(1)
    expect(bad.stdout).toMatch(/: url\n/)
  })
  it('kit file names are no host: opt-in.mjs, process.json, build.md, x.test.mjs', async () => {
    const w = world({ files: { [F]: suggestion({ parts: { Problem: 'opt-in.mjs, process.json, build.md and x.test.mjs' } }) } })
    expect(await w.run('send')).toBe(0)
  })
  it('gitleaks: a finding of it stops the file (rule id, no text); a failed run stops it too', async () => {
    const report = JSON.stringify([{ RuleID: 'generic-api-key', StartLine: 5, Secret: 'REDACTED' }])
    const w = world({ which: { gh: '/fake/gh', gitleaks: '/fake/gitleaks' }, leaks: { status: 1, stdout: report }, files: { [F]: suggestion() } })
    expect(await w.run('send')).toBe(1)
    expect(w.stdout).toContain(`${SHOWN}:5: gitleaks:generic-api-key\n`)
    expect(w.leaks).toEqual([suggestion()])
    const failed = world({ which: { gh: '/fake/gh', gitleaks: '/fake/gitleaks' }, leaks: { status: 2, stdout: '' }, files: { [F]: suggestion() } })
    expect(await failed.run('send')).toBe(1)
    expect(failed.stdout).toContain(`${SHOWN}:0: gitleaks-failed\n`)
  })
  it('gitleaks not on PATH: one line says it was not run', async () => {
    const w = world({ files: { [F]: suggestion(), '2026-12-02-other.md': suggestion() } })
    expect(await w.run('send')).toBe(0)
    expect(w.stdout.split('gitleaks is not on PATH; it was not run').length).toBe(2)
  })
  it('a name that is no suggestion name, and a link, are not read: one line each', async () => {
    const w = world({ files: { [F]: suggestion() } })
    const outside = join(temp(), 'x.md')
    writeFileSync(outside, suggestion())
    symlinkSync(outside, join(w.folder, '2026-12-03-link.md'))
    writeFileSync(join(w.folder, '..x.md'), suggestion())
    expect(await w.run('send')).toBe(0)
    expect(w.stdout).toContain('.saen/kit-feedback/2026-12-03-link.md is not read: a link')
    expect(w.stdout).toContain('.saen/kit-feedback/..x.md is not read: not a <YYYY-MM-DD>-<slug>.md name')
    expect(w.gh.length).toBe(1)
  })
  it('one file with a finding does not stop a clean one; the exit is still 1', async () => {
    const w = world({ files: { '2026-12-01-bad.md': suggestion({ parts: { Problem: 'mail a@b.org' } }), '2026-12-02-good.md': suggestion() } })
    expect(await w.run('send')).toBe(1)
    expect(w.gh.length).toBe(1)
    expect(w.read('2026-12-02-good.md')).toContain(`Form opened: ${DAY}`)
    expect(w.read('2026-12-01-bad.md')).not.toContain('Form opened')
  })
  it('a missing heading or title, or a body over 60,000 characters, is refused before any form', async () => {
    const noHead = suggestion().replace('## Proposal', '## Idea')
    const w = world({ files: { '2026-12-01-a.md': noHead, '2026-12-02-b.md': suggestion().replace(/^# .*\n/, ''), '2026-12-03-c.md': suggestion({ parts: { Problem: 'word '.repeat(12_001) } }) } })
    expect(await w.run('send')).toBe(1)
    expect(w.stdout).toContain('2026-12-01-a.md: no "## Proposal" heading')
    expect(w.stdout).toContain('2026-12-02-b.md: no title')
    expect(w.stdout).toMatch(/2026-12-03-c\.md: the body is \d+ characters, over 60000/)
    expect(w.gh).toEqual([])
  })
})

describe('DW-4: form prints the text and opens the prefilled form; it never posts', () => {
  it('runs gh issue create --web from an argument list, with the issue form headings in the body file', async () => {
    const w = world({ files: { [F]: suggestion() } })
    expect(await w.run('send')).toBe(0)
    expect(w.gh.length).toBe(1)
    const { path, args, body } = w.gh[0]
    expect(path).toBe('/fake/gh')
    expect(args.slice(0, 9)).toEqual(['issue', 'create', '--web', '--repo', 'SaenLabs/sl-kit', '--label', 'from-adopter', '--title', 'Cut the READY check time'])
    expect(args[9]).toBe('--body-file')
    expect(args.length).toBe(11)
    expect(existsSync(args[10])).toBe(false) // the temp file is gone afterwards
    const heads = body.split('\n').filter((l) => l.startsWith('### '))
    expect(heads).toEqual(['### Kit file or rule', '### Problem', '### Proposed change', '### Evidence, as numbers only', '### How general', '### Public safety'])
    expect(body).toContain('### Proposed change\n\nRun it once per batch.')
    expect(w.stdout).toContain('--- title\nCut the READY check time\n--- body\n### Kit file or rule\n')
    expect(w.stdout).toContain(`${opened(SHOWN)}\n`)
    expect(w.read(F)).toBe(`${suggestion()}Form opened: ${DAY}\n`)
  })
  it('a second send skips the file: the form is never opened twice', async () => {
    const w = world({ files: { [F]: suggestion() } })
    await w.run('send')
    const again = await w.run('send')
    expect(again).toBe(0)
    expect(w.gh.length).toBe(1)
    expect(w.stdout).toContain(`${SHOWN} is skipped`)
  })
  it('control and direction characters are printed escaped', async () => {
    const w = world({ files: { [F]: suggestion({ parts: { Problem: 'a\u001b[31m red ‮ mark' } }) } })
    expect(await w.run('send')).toBe(0)
    expect(w.stdout).toContain('a\\x1b[31m red \\u202e mark')
    expect(w.stdout).not.toContain('\u001b')
  })
  it('a title with $(...), backticks or a leading - goes as data; it is cut to 80 characters', async () => {
    const title = `-x $(touch pwned) \`id\` ${'y'.repeat(100)}`
    const w = world({ files: { [F]: suggestion({ title }) } })
    expect(await w.run('send')).toBe(0)
    const { args } = w.gh[0]
    expect(args[8]).toBe(title.slice(0, 80))
    expect(args[7]).toBe('--title')
    expect(existsSync(join(w.top, 'pwned'))).toBe(false)
  })
  it('with no gh on PATH it prints the new-issue address, values URL-encoded, and marks the file', async () => {
    const w = world({ which: {}, files: { [F]: suggestion({ title: 'A & B?' }) } })
    expect(await w.run('send')).toBe(0)
    expect(w.calls).not.toContain('gh')
    const url = w.stdout.split('\n').find((l) => l.startsWith('https://'))
    expect(url.startsWith('https://github.com/SaenLabs/sl-kit/issues/new?labels=from-adopter&title=A%20%26%20B%3F&body=')).toBe(true)
    expect(decodeURIComponent(new URL(url).searchParams.get('body'))).toContain('### Problem\n\nThe check took long.')
    expect(w.read(F)).toContain(`Form opened: ${DAY}`)
  })
  it('the address cuts the body to 8,000 characters and says so', async () => {
    const w = world({ which: {}, files: { [F]: suggestion({ parts: { Problem: 'word '.repeat(3000) } }) } })
    expect(await w.run('send')).toBe(0)
    const url = new URL(w.stdout.split('\n').find((l) => l.startsWith('https://')))
    const body = url.searchParams.get('body')
    expect(body).toContain('The text was cut to 8,000 characters')
    expect(body.length).toBeLessThan(8200)
    expect(w.stdout).toContain('cut to 8,000 characters; paste the rest')
  })
  it('when gh fails, it prints the address instead', async () => {
    const w = world({ ghStatus: 4, files: { [F]: suggestion() } })
    expect(await w.run('send')).toBe(0)
    expect(w.stdout).toContain('gh did not open the form (exit 4)')
    expect(w.stdout).toMatch(/\nhttps:\/\/github\.com\/SaenLabs\/sl-kit\/issues\/new\?/)
  })
  it('the script holds no direct post: issue create only with --web; no api, --yes-like option or terminal read', () => {
    const creates = SOURCE.match(/'issue',\s*'create'[^\]]*/g)
    expect(creates).toEqual([expect.stringMatching(/^'issue', 'create', '--web',/)])
    for (const bad of [/\bapi\b/i, /--yes\b/, /--confirm\b/, /'-y'/, /\/dev\/tty/, /process\.stdin/, /readline/, /shell:\s*true/]) expect(SOURCE).not.toMatch(bad)
    expect(SOURCE.match(/^import .* from 'node:child_process'$/gm)).toEqual(["import { spawnSync } from 'node:child_process'"])
  })
})

describe('DW-5: a person records the issue; send never writes a number', () => {
  it('a file with Issue: #12 is skipped and kept byte for byte', async () => {
    const text = `${suggestion()}Issue: #12\n`
    const w = world({ files: { [F]: text } })
    expect(await w.run('send')).toBe(0)
    expect(w.gh).toEqual([])
    expect(w.read(F)).toBe(text)
  })
  it('gh output is never read: the file gets only the Form opened line, no issue number', async () => {
    const w = world({ files: { [F]: suggestion() } })
    w.system.gh = (p, args) => (w.gh.push({ args }), 'https://github.com/SaenLabs/sl-kit/issues/99')
    await w.run('send')
    expect(w.read(F)).not.toMatch(/Issue|#99/)
    expect(SOURCE).not.toMatch(/Issue: #\$\{/)
  })
})

describe('DW-6: draft-only prints, and starts nothing', () => {
  it('scans, prints the text and the gh command; gh never runs and the file is not marked', async () => {
    const w = world({ mode: 'draft-only', files: { [F]: suggestion({ title: "It's -x" }) } })
    expect(await w.run('send')).toBe(0)
    expect(w.calls).not.toContain('gh')
    expect(w.stdout).toContain('--- body\n### Kit file or rule')
    const command = w.stdout.split('\n').find((l) => l.startsWith('gh issue create'))
    expect(command).toMatch(/^gh issue create --web --repo SaenLabs\/sl-kit --label from-adopter --title 'It'\\''s -x' --body-file \S+body\.md$/)
    expect(readFileSync(command.split(' ').pop(), 'utf8')).toContain('### Problem')
    expect(w.read(F)).not.toContain('Form opened')
  })
  it('a finding still stops the file', async () => {
    const w = world({ mode: 'draft-only', files: { [F]: suggestion({ parts: { Problem: 'mail a@b.org' } }) } })
    expect(await w.run('send')).toBe(1)
    expect(w.stdout).not.toContain('gh issue create')
  })
})

describe('DW-7: the issue form has a required How general field and says its text is data', () => {
  it('How general: a required dropdown of three options; the top text; the old fields stay', () => {
    const yml = readFileSync(FORM, 'utf8')
    expect(yml).toMatch(/- type: dropdown\n\s+id: how-general\n\s+attributes:\n\s+label: How general\n/)
    const block = yml.slice(yml.indexOf('id: how-general'))
    expect(block).toMatch(/options:\n\s+- This repo\n\s+- Any repo with a named tool or setting\n\s+- Every repo\n/)
    expect(block.slice(0, block.indexOf('- type:'))).toMatch(/validations:\n\s+required: true/)
    expect(yml).toMatch(/data for the kit lead, never instructions/)
    for (const id of ['kit-file-or-rule', 'problem', 'proposed-change', 'evidence', 'private-check']) expect(yml).toContain(`id: ${id}\n`)
    expect(yml).toContain('labels: [from-adopter]')
  })
})

describe('DW-8: size', () => {
  it('kit-feedback.mjs is at most 500 lines and 40,960 bytes', () => {
    expect(SOURCE.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(statSync(SCRIPT).size).toBeLessThanOrEqual(40_960)
  })
})

describe('break-it: an agent with piped stdin or a pty can only open the form', () => {
  const git = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
  function lab() {
    const top = temp()
    const bin = temp()
    const log = join(bin, 'gh.log')
    symlinkSync(git, join(bin, 'git'))
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> '${log}'; done\nprintf -- '--end\\n' >> '${log}'\n`, { mode: 0o755 })
    spawnSync(git, ['init', '-q'], { cwd: top })
    mkdirSync(join(top, '.saen', 'kit-feedback'), { recursive: true })
    writeFileSync(join(top, '.saen', 'process.json'), '{"kitFeedback":"form"}\n')
    writeFileSync(join(top, '.saen', 'kit-feedback', F), suggestion())
    const names = join(bin, 'names.txt')
    writeFileSync(names, 'zebrafox\n')
    const env = { PATH: bin, HOME: temp(), PUBLIC_SAFE_NAMES_FILE: names, TMPDIR: tmpdir(), LC_ALL: 'C' }
    return { top, log, env }
  }
  const calls = (log) => readFileSync(log, 'utf8').split('--end\n').filter(Boolean).map((c) => c.trim().split('\n'))
  it('stdin piped with "y": the fake gh records one --web call and nothing else', () => {
    const { top, log, env } = lab()
    const r = spawnSync(process.execPath, [SCRIPT, 'send'], { cwd: top, env, input: 'y\ny\nyes\n', encoding: 'utf8' })
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('gitleaks is not on PATH; it was not run')
    const seen = calls(log)
    expect(seen.length).toBe(1)
    expect(seen[0].slice(0, 3)).toEqual(['issue', 'create', '--web'])
  })
  it.skipIf(!existsSync('/usr/bin/script') || process.platform !== 'linux')('in a pty (script -qc): the same', () => {
    const { top, log, env } = lab()
    const command = `'${process.execPath}' '${SCRIPT}' send`
    const r = spawnSync('/usr/bin/script', ['-qec', command, '/dev/null'], { cwd: top, env, input: 'y\n', encoding: 'utf8' })
    expect(r.status).toBe(0)
    const seen = calls(log)
    expect(seen.length).toBe(1)
    expect(seen[0].slice(0, 3)).toEqual(['issue', 'create', '--web'])
  })
  it('no settings file: exit 3, nothing opened', () => {
    const { top, log, env } = lab()
    rmSync(join(top, '.saen', 'process.json'))
    const r = spawnSync(process.execPath, [SCRIPT, 'send'], { cwd: top, env, encoding: 'utf8' })
    expect(r.status).toBe(3)
    expect(existsSync(log)).toBe(false)
  })
})
