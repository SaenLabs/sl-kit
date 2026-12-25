/**
 * process-kit-mac-proof.test.mjs — kit 1.9.6, story 117.5: what of the Mac proof can be checked on any machine.
 * The readers of macOS output (mac-measure.mjs) on sample text in macOS's own format; the Mac proof script's arguments,
 * scrub, names check, private-target check and proof branch (mac-proof.mjs, with a stand-in git and gh); M5's rule
 * (mac5-epic-unattended.mjs judge); prove.mjs's Mac rows (listed, never run by default off macOS); and each Mac scene's
 * `RESULT: SKIP not a Mac` off macOS.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { assertionsOf, busyBetween, busyVerdict, caffeinateFor, lastPassOf, launchdOf, LOOP, plistValue, PROOF_LABEL, psTable, statusFree, topBusy, vmAvailableGb, LABEL_FORM } from '../live/mac-measure.mjs'
import { argsOf, baseRowsOf, diagnose, leaks, leaksOfFolder, macUnits, privateTarget, pushProof, rowsSaid, scrub, scrubFolder, secretLike, stageProof, stamp, stateDirOf, summaryLines, unreadableRepos,
  BASE_TAG, BRANCH, DEFAULT_ROWS, KIT, MAC_ROWS, REPO_URL } from '../live/mac-proof.mjs'
import { judge } from '../live/mac5-epic-unattended.mjs'
import { ROWS, rowIds, rowsOf, homeRow } from '../live/prove.mjs'

const LIVE = join(dirname(fileURLToPath(import.meta.url)), '..', 'live')
const scratch = []
const temp = () => { const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-mac-proof-test-'))); scratch.push(dir); return dir }
afterAll(() => { for (const dir of scratch) rmSync(dir, { recursive: true, force: true }) })
const U = ['', 'Users', ''].join('/') // built from parts: the public-safe check refuses a home path written out
const WHO = { homes: [`${U}jdoe`], tmps: ['/private/var/folders/x1/abc_0000gn/T', '/var/folders/x1/abc_0000gn/T'], user: 'jdoe', hosts: ['jdoes-mbp.local', 'jdoes-mbp'] }

describe('mac-measure.mjs: the readers of macOS output', () => {
  it('reads BSD ps lines: pid, pgid, nice, %cpu, command', () => {
    const rows = psTable('  101   100   10  99.5 /usr/local/bin/node -e loop\n  102   100    0   0.0 /usr/bin/caffeinate -is -w 4242\nPID header\n')
    expect(rows).toEqual([{ pid: 101, pgid: 100, nice: 10, cpu: 99.5, command: '/usr/local/bin/node -e loop' },
      { pid: 102, pgid: 100, nice: 0, cpu: 0, command: '/usr/bin/caffeinate -is -w 4242' }])
    expect(caffeinateFor(rows, 4242).map((one) => one.pid)).toEqual([102])
    expect(caffeinateFor(rows, 424)).toEqual([])
    expect(caffeinateFor(psTable('  7 7 0 0.0 /usr/bin/caffeinate -w 4242 -is\n'), 4242)).toHaveLength(1)
  })
  it("takes top's SECOND CPU usage sample, as busy CPUs of the count; null under two samples", () => {
    const text = 'Processes: 500 total\nCPU usage: 9.00% user, 4.00% sys, 87.00% idle\nProcesses: 501 total\nCPU usage: 50.00% user, 12.50% sys, 37.50% idle\n'
    expect(topBusy(text, 10)).toEqual({ user: 50, sys: 12.5, idle: 37.5, busy: 6.25, samples: 2 })
    expect(topBusy('CPU usage: 9.00% user, 4.00% sys, 87.00% idle\n', 10)).toBeNull()
  })
  it("reads status's free line and the source it names (none on 1.9.5)", () => {
    const base = 'caps: off (macOS)\nfree: 8 CPUs and 20.0 GB (of 10 CPUs and 32.0 GB; reserve 2 CPUs and 2.0 GB; load 0.40 per CPU)\nleases: 0\n'
    expect(statusFree(base)).toMatchObject({ free: 8, cpus: 10, reserve: 2, source: null })
    expect(statusFree(base.replace('per CPU)', 'per CPU; busy cores, measured)')).source).toBe('measured')
    expect(statusFree(`${base}free CPUs from: load average\n`).source).toBe('load')
  })
  it('ties an assertion to its pid only, and keeps its detail lines', () => {
    const text = ['Assertion status system-wide:', '   PreventUserIdleSystemSleep     1', 'Listed by owning process:',
      '   pid 333(caffeinate): [0x0001] 00:00:12 PreventUserIdleSystemSleep named: "caffeinate command-line tool"',
      '\tDetails: caffeinate asserting for pid 4242', '\tLocalized=THE CAFFEINATE TOOL IS PREVENTING SLEEP.',
      '   pid 333(caffeinate): [0x0002] 00:00:12 PreventSystemSleep named: "caffeinate command-line tool"',
      '   pid 90(OtherApp): [0x0003] 01:00:00 PreventUserIdleSystemSleep named: "playing"', ''].join('\n')
    const own = assertionsOf(text, 333)
    expect(own.types).toEqual(['PreventUserIdleSystemSleep', 'PreventSystemSleep'])
    expect(own.names).toEqual(['caffeinate'])
    expect(own.lines).toContain('Details: caffeinate asserting for pid 4242')
    expect(assertionsOf(text, 33).types).toEqual([])
  })
  it("reads launchctl print's runs and last exit code, a plist's values, and vm_stat's free pages", () => {
    expect(launchdOf('gui/501/x = {\n\tstate = not running\n\truns = 3\n\tlast exit code = 0\n}')).toEqual({ runs: 3, lastExit: '0', state: 'not running' })
    expect(launchdOf('nothing')).toEqual({ runs: null, lastExit: null, state: null })
    const xml = '<dict><key>Label</key><string>a</string><key>StartInterval</key>\n<integer>60</integer><key>StandardOutPath</key><string>/s/w.log</string></dict>'
    expect([plistValue(xml, 'StartInterval'), plistValue(xml, 'StandardOutPath'), plistValue(xml, 'Missing')]).toEqual([60, '/s/w.log', null])
    const vm = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                               65536.\nPages active:  1.\nPages inactive:                           65536.\nPages speculative:                        0.\n'
    expect(vmAvailableGb(vm)).toBe(2)
    expect(vmAvailableGb('')).toBeNull()
  })
  it("M2's rule on integers, with the first real Mac run's figures (16 CPUs, reserve 2, another session busy)", () => {
    // That run logged no own os.cpus() figure; top's figure stands in for it here.
    const head = busyVerdict({ free: 5, cpus: 16, reserve: 2, source: 'measured', topBusy: 7.88, ownBusy: 7.88, before: 3.6 })
    expect(head).toEqual({ pass: true, expected: 6, off: 1, cap: 7, busyBefore: '' })
    const base = busyVerdict({ free: 7, cpus: 16, reserve: 2, source: null, topBusy: 9.44, ownBusy: 9.44, before: 3.78 })
    expect([base.pass, base.expected, base.off]).toEqual([false, 4, 3])
    expect(busyVerdict({ free: 7, cpus: 16, reserve: 2, source: 'measured', topBusy: 9.44, ownBusy: 9.44 }).pass).toBe(false)
    expect(busyVerdict({ free: 9, cpus: 16, reserve: 2, source: 'measured', topBusy: 7.88, ownBusy: 7.88 }).pass).toBe(false)
    expect(busyVerdict({ free: 6, cpus: 16, reserve: 2, source: 'measured', topBusy: 6.5, ownBusy: 10 })).toMatchObject({ pass: false, off: 1, cap: 5 })
    expect(busyVerdict({ free: 5, cpus: 16, reserve: 2, source: 'measured', topBusy: 7.88, ownBusy: null }).pass).toBe(false)
    expect(busyVerdict({ free: 0, cpus: 16, reserve: 2, source: 'measured', topBusy: 15.2, ownBusy: 15 })).toMatchObject({ pass: true, expected: 0 })
    expect(busyVerdict({ free: 5, cpus: 16, reserve: 2, source: 'measured', topBusy: 7.88, ownBusy: 7.88, before: 4.5 }).busyBefore).toMatch(/over 25 percent/)
  })
  it('counts busy CPUs between two os.cpus() readings', () => {
    const at = (busy, idle) => [{ times: { user: busy, nice: 0, sys: 0, irq: 0, idle } }, { times: { user: 0, nice: 0, sys: busy, irq: 0, idle } }]
    expect(busyBetween(at(1000, 1000), at(4000, 2000), 2)).toBe(1.5)
    expect(busyBetween(at(1, 1), at(1, 1), 2)).toBeNull()
  })
  it("reads the last pass time of watchman status: the first real Mac run's `last run <time>` line", () => {
    expect(lastPassOf('kit-live-repo-5cs0uB  x  lead  open\nwatchman: timer installed, every 1 min, loaded, last run 2026-12-18T18:54:12.111Z\n')).toBe('2026-12-18T18:54:12.111Z')
    expect(lastPassOf('watchman: LaunchAgent loaded, every 1 min, kit 1.9.6 copy; last pass 2026-12-18T18:54:12.111Z; x')).toBe('2026-12-18T18:54:12.111Z')
    expect(lastPassOf('watchman: timer not installed')).toBeNull()
  })
  it('makes only test labels of the kit form, and busy loops that end by themselves', () => {
    expect(LABEL_FORM.test('io.saenlabs.kit.watchman')).toBe(true)
    expect(PROOF_LABEL.test('io.saenlabs.kit.watchman')).toBe(false)
    expect(PROOF_LABEL.test('io.saenlabs.kit.watchman.proof-a1b2c3') && LABEL_FORM.test('io.saenlabs.kit.watchman.proof-a1b2c3')).toBe(true)
    const ran = spawnSync(process.execPath, ['-e', LOOP(200)], { timeout: 10_000 })
    expect(ran.status).toBe(0)
  })
})

describe('mac-proof.mjs: arguments, scrub and the names check', () => {
  it('reads its arguments; --no-push wins; a bad target or option is refused', () => {
    const now = new Date('2026-12-18T10:15:00.123Z')
    expect(stamp(now)).toBe('20261218T101500Z')
    const plain = argsOf([], now)
    expect(plain).toMatchObject({ repo: REPO_URL, branch: BRANCH, m5: false, pushTo: null, keep: false, diagnose: null })
    expect([BRANCH, BASE_TAG, KIT]).toEqual(['feature/epic-119-kit-1.9.8', 'v1.9.7', '1.9.8'])
    expect(plain.out.endsWith('mac-proof-logs-20261218T101500Z')).toBe(true)
    expect(argsOf(['--no-m5', '--push-to', 'someone/proofs', '--branch', 'x/y'], now)).toMatchObject({ m5: false, pushTo: 'someone/proofs', branch: 'x/y' })
    expect(argsOf(['--push-to', 'someone/proofs', '--no-push'], now).pushTo).toBeNull()
    expect(() => argsOf(['--push-to', 'not a repo'])).toThrow(/bad option/)
    expect(() => argsOf(['--push-to'])).toThrow(/needs a value/)
    expect(() => argsOf(['--wat', '1'])).toThrow(/unknown/)
    expect(argsOf(['--help']).help).toBe(true)
  })
  it('takes --rows (head: the list; base: the list but m5), --no-units, and a tag as --branch', () => {
    const plain = argsOf([])
    expect([plain.rows, plain.units, plain.m5]).toEqual([['m6', 'm7', 'm8', 'm9'], true, false])
    expect(baseRowsOf(plain.rows)).toEqual(['m6', 'm7', 'm8', 'm9'])
    expect(MAC_ROWS).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9'])
    expect(DEFAULT_ROWS).toEqual(['m6', 'm7', 'm8', 'm9'])
    expect(argsOf(['--rows', 'm1,m9,m5']).rows).toEqual(['m1', 'm5', 'm9'])
    expect(baseRowsOf(argsOf(['--rows', 'm1,m9,m5']).rows)).toEqual(['m1', 'm9'])
    const some = argsOf(['--rows', 'm2,m3,m5'])
    expect([some.rows, some.m5, some.units, baseRowsOf(some.rows)]).toEqual([['m2', 'm3', 'm5'], true, true, ['m2', 'm3']])
    expect(argsOf(['--rows', 'm5,m2', '--no-units'])).toMatchObject({ rows: ['m2', 'm5'], units: false })
    expect(argsOf(['--rows', 'm2,m3,m5', '--no-m5'])).toMatchObject({ rows: ['m2', 'm3'], m5: false })
    expect(argsOf(['--no-m5']).rows).toEqual(['m6', 'm7', 'm8', 'm9'])
    expect(baseRowsOf(argsOf(['--rows', 'm5']).rows)).toEqual([])
    expect(() => argsOf(['--rows', 'm5', '--no-m5'])).toThrow(/no row left/)
    expect(() => argsOf(['--rows', 'm2,m10'])).toThrow(/bad option --rows/)
    expect(() => argsOf(['--rows', '1,2'])).toThrow(/bad option --rows/)
    expect(argsOf(['--branch', 'v1.9.6']).branch).toBe('v1.9.6')
    expect(() => argsOf(['--branch', '-upload-pack=x'])).toThrow(/bad option --branch/)
  })
  it('scrubs the home, the temporary folder, the user and the host; leaves words that only hold them', () => {
    const text = `cwd ${U}jdoe/x; tmp /private/var/folders/x1/abc_0000gn/T/kit-1 and /var/folders/x1/abc_0000gn/T/k; user jdoe on JDOES-MBP.local, jdoes-mbp; jdoesmith stays`
    expect(scrub(text, WHO)).toBe('cwd <HOME>/x; tmp <TMP>/kit-1 and <TMP>/k; user <USER> on <HOST>, <HOST>; jdoesmith stays')
  })
  it('finds what must not leave the Mac, never in an id, a commit or a scene address', () => {
    const rule = (line) => leaks(line, WHO).map((one) => one.rule)
    expect(rule(`at ${U}jdoe/x`)).toEqual(['home-path', 'user-name'])
    expect(rule(`at ${U}someone-else/x`)).toEqual(['home-path'])
    expect(rule('by jdoe')).toEqual(['user-name'])
    expect(rule('on jdoes-mbp')).toEqual(['host-name'])
    expect(rule('mail a.person@mail.example.net.uk')).toEqual(['e-mail'])
    expect(rule('key ghx_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6')).toEqual(['token-like'])
    expect(rule(`lease 0f8e2a3c-1b2d-4e5f-8a9b-0c1d2e3f4a5b commit 4f2a9c0d1e2b3a4f5c6d7e8f9a0b1c2d3e4f5a6b scene@example.invalid <HOME>/x ${U}Shared`)).toEqual([])
  })
  // The first real Mac run's own names and lines: its token check flagged these, so it made no tarball and no push.
  const OWN = ['mac-proof-logs-20261218T185255Z', 'mac-proof-logs-20261218T185255Z/row-m1-head.log', '<HOME>/kit-proof/mac-proof-logs-20261218T185255Z/row-m2-head.log',
    'kit-live-repo-5cs0uB', 'kit-live-state-ZI6gog', 'kit-live-wt-C6Olia', 'kit-mac-proof-BoTajH', 'kit-live-repo-xYcy03-0a0091270aff',
    'head b25bacd3c73f13f230cc15e6a540f23e5d74a25c (feature/epic-117-kit-1.9.6); base v1.9.5 in <TMP>/kit-mac-proof-BoTajH/base',
    'repos.json after the passes: {"kit-live-repo-5cs0uB":["<TMP>/kit-live-wt-C6Olia/wt","<TMP>/kit-live-repo-5cs0uB"]}',
    'pass log (<TMP>/kit-live-state-ZI6gog/watchman/launchd.log), last lines:',
    'kit-live-repo-5cs0uB  guard-layer-missing-8269055193c5  owner  guard-layer-missing  open  2026-12-18T18:53:04.721Z  guard layer',
    '$ <TMP>/kit-mac-proof-BoTajH/sl-kit/node_modules/.bin/vitest run tests/kit/process-kit-broker-mac-busy.test.mjs tests/kit/process-kit-watchman-launchd.test.mjs',
    'lease 24fa6053-d2f8-4e98-9123-1e726c0bb043: group 17210', 'branch proof/kit-1.9.6-mac-20261218T185255Z', `sha256 ${'0123456789abcdef'.repeat(4)}`]
  // Fake secrets, built from parts so this file holds no token-shaped string.
  const MIX = ['Q7vK2pX9mL4tR8wZ3n', 'B6yH1cF5jD0sGaE4uT'].join('')
  const FAKE = {
    'GitHub token': ['gh', 'p_', MIX].join(''), 'GitHub server token': ['gh', 's_', MIX].join(''), 'fine-grained GitHub token': ['github', '_pat_', MIX.slice(0, 22)].join(''),
    'sk- key': ['s', 'k-', MIX.slice(0, 24)].join(''), 'sk-ant- key': ['sk', '-ant-', MIX.slice(0, 24)].join(''), 'Slack token': ['xo', 'xb-', '1234567890-', MIX.slice(0, 12)].join(''),
    'AWS key id': ['AK', 'IA', MIX.toUpperCase().slice(0, 16)].join(''), 'AWS session key id': ['AS', 'IA', MIX.toUpperCase().slice(2, 18)].join(''),
    'private key': ['-----BEGIN', ' RSA PRIVATE', ' KEY-----'].join(''), 'npm token': ['np', 'm_', MIX].join(''), 'Google API key': ['AI', 'za', MIX.slice(0, 35)].join(''),
    JWT: ['ey', 'J', MIX.slice(0, 12), '.ey', 'J', MIX.slice(12, 24), '.', MIX.slice(24)].join(''), 'bearer header': ['Authorization: Bear', 'er ', MIX.slice(0, 24)].join(''),
    'token assignment': ['tok', 'en=', MIX.slice(0, 14)].join(''), 'password assignment': ['pass', 'word=', MIX.slice(3, 17)].join(''), 'secret assignment': ['sec', 'ret=', MIX.slice(5, 19)].join(''),
    'random 40 base62': [MIX, 'Wq8Z'].join(''),
  }
  it.each(OWN)("passes the script's own name clean: %s", (line) => {
    expect(secretLike(line)).toBe(false)
    expect(leaks(line, WHO)).toEqual([])
  })
  it.each(Object.entries(FAKE))('flags a %s', (_, secret) => {
    expect(secretLike(`said ${secret} here`)).toBe(true)
    expect(leaks(`said ${secret} here`, WHO).map((one) => one.rule)).toEqual(['token-like'])
  })
  it.each(Object.entries(FAKE))('flags a %s inside a path and inside an identifier-like word', (_, secret) => {
    for (const line of [`read docs/epics/${secret}/notes.md`, `read <TMP>/x/${secret}`, `set deploy_${secret}_value`, `set cache-${secret}-InputTokens`]) {
      expect(secretLike(line), line).toBe(true)
      expect(leaks(line, WHO).map((one) => one.rule), line).toEqual(['token-like'])
    }
  })
  // The second real Mac run's scrubbed logs: its token check flagged these shapes, so it made no tarball and no push.
  // Ids and the UUID are built from parts so this file holds no token-shaped string.
  const MSG = ['msg', '_011Ci9prpWeVBf', 'P4wHNsUM7z'].join('')
  const TOOLU = ['toolu', '_01Re3dunrj1hMFo', '7SHM56J3J'].join('')
  const UUID = ['0AC36FA6', '506E', '4132', '9659', 'E68D149BF22C'].join('-')
  const SECOND = [
    MSG, TOOLU, ['req', '_011CTx9a8b7C6d5E4f3G2h1J'].join(''), ['srv', '_01AbCdEfGh2IjKlMnOp3QrStUv4Wx'].join(''),
    ['tool_use', '_01Re3dunrj1hMFo7SHM56J3J'].join(''), ['run', '_8f7E6d5C4b3A2z1Y0x9W8v7U'].join(''), ['chat', 'cmpl-', '9Zx8Yw7Vu6Ts5Rq4Po3Nm2Lk1Ji'].join(''),
    `${UUID}/Fri Dec 18 20:31:06 2026`, UUID.toLowerCase(), 'docs/epics/12-live/stories/STORY-12.1-sum.md', 'ndocs/epics/12-live/stories/STORY-12.2-product.md:21',
    'a/docs/epics/12-live/stories/STORY-12.2-product.md b/docs/epics/12-live/stories/STORY-12.2-product.md',
    '<TMP>/kit-live-state-9oOoSF/batch-logs/64be4e25d51f-12-live/20261218T203511465Z-dbevrb', 'kit-live-state-9oOoSF/batch-logs/64be4e25d51f-12-live/20261218T203511',
    'test/product.test.mjs', 'cacheCreationInputTokens', 'cacheCreationEphemeral5mInputTokens', 'cacheCreationEphemeral1hInputTokens', 'cache_creation_input_tokens',
    'ephemeral-five-minute-input-tokens-total', 'noreply@anthropic.com', 'author <no-reply@example.org>', '<HOME> <TMP> <USER> <HOST> <PROJECT>',
    'mac-proof-logs-20261218T202928Z', '20261218T202928Z', 'Fri Dec 18 20:31:06 2026',
  ]
  it.each(SECOND)('passes a shape of the second real Mac run clean: %s', (line) => {
    expect(secretLike(line)).toBe(false)
    expect(leaks(line, WHO)).toEqual([])
  })
  it("scrubs the value of a JSON signature field (plain and escaped), keeping the key", () => {
    const blob = ['CAQS4wUKEAgkGA', MIX, '/', MIX.slice(3), '+', MIX.slice(7), '=='].join('')
    const plain = `{"type":"thinking","thinking":"","signature":"${blob}"}`
    const escaped = `"text":"{\\"type\\":\\"thinking\\",\\"signature\\":\\"${blob}\\"}"`
    expect(scrub(plain, WHO)).toBe('{"type":"thinking","thinking":"","signature":"<SIGNATURE>"}')
    expect(scrub(escaped, WHO)).toBe('"text":"{\\"type\\":\\"thinking\\",\\"signature\\":\\"<SIGNATURE>\\"}"')
    for (const line of [plain, escaped]) expect(leaks(scrub(line, WHO), WHO)).toEqual([])
    expect(scrub('{"signature":"short-value"}', WHO)).toBe('{"signature":"short-value"}')
  })
  it('scrubs the dashed form of the temporary folder and of the home in a project folder name', () => {
    const tmp = ['-private', '-var-folders', '-x8', '-py3psn311-n4zy6xq5hpg79m0000gn', '-T'].join('')
    const slug = `<HOME>/.claude/projects/${tmp}-kit-live-epic-xUjfxA-repo/memory/`
    expect(scrub(slug, WHO)).toBe('<HOME>/.claude/projects/<TMP>-kit-live-epic-xUjfxA-repo/memory/')
    expect(scrub(`${tmp.replace('-private', '')}-kit-live-epic-HXY83q-repo/x`, WHO)).toBe('<TMP>-kit-live-epic-HXY83q-repo/x')
    expect(scrub(['-private', '-var-folders', '-x1', '-abc-0000gn', '-T-kit-live-repo'].join(''), WHO)).toBe('<TMP>-kit-live-repo')
    const home = ['-Users', '-jdoe', '-work-proj'].join('')
    expect(scrub(`projects/${home}/a.jsonl`, WHO)).toBe('projects/<HOME>-work-proj/a.jsonl')
    for (const line of [slug, `projects/${home}/a.jsonl`]) expect(leaks(scrub(line, WHO), WHO)).toEqual([])
  })
  it('finds nothing in sample log lines built from the shapes of the second real Mac run', () => {
    const lines = [
      `{"type":"assistant","message":{"id":"${MSG}","content":[{"type":"tool_use","id":"${TOOLU}","name":"Read","input":{"file_path":"<TMP>/kit-live-epic-xUjfxA/wt/12.1/docs/epics/12-live/stories/STORY-12.1-sum.md"}}]}}`,
      `{"type":"user","message":{"content":[{"tool_use_id":"${TOOLU}","type":"tool_result","content":"docs/epics/12-live/stories/STORY-12.1-sum.md\\ndocs/epics/12-live/stories/STORY-12.2-product.md"}]}}`,
      '"usage":{"cache_creation_input_tokens":1234,"cacheCreationInputTokens":1234,"cacheCreationEphemeral5mInputTokens":0,"cacheCreationEphemeral1hInputTokens":0}',
      `session ${UUID}/Fri Dec 18 20:31:06 2026 lease ${UUID.toLowerCase()}`,
      'diff --git a/docs/epics/12-live/stories/STORY-12.1-sum.md b/docs/epics/12-live/stories/STORY-12.1-sum.md',
      'batch log <TMP>/kit-live-state-9oOoSF/batch-logs/64be4e25d51f-12-live/20261218T203511465Z-dbevrb; ran test/product.test.mjs',
      'author <noreply@anthropic.com> as <USER> on <HOST> in <PROJECT> under <HOME>; logs in mac-proof-logs-20261218T202928Z',
    ]
    expect(lines.filter((line) => secretLike(line))).toEqual([])
    expect(leaks(lines.join('\n'), WHO)).toEqual([])
  })
  it('scrubs a folder in place, then finds nothing in it; a leak is named by file and line only', () => {
    const dir = temp()
    mkdirSync(join(dir, 'steps'))
    writeFileSync(join(dir, 'row-m1-head.log'), `ran in ${U}jdoe/repo by jdoe\nRESULT: PASS ok\n`)
    writeFileSync(join(dir, 'steps', 'a.txt'), 'host jdoes-mbp\n')
    expect(scrubFolder(dir, WHO)).toBe(2)
    expect(readFileSync(join(dir, 'row-m1-head.log'), 'utf8')).toBe('ran in <HOME>/repo by <USER>\nRESULT: PASS ok\n')
    expect(leaksOfFolder(dir, WHO)).toEqual([])
    writeFileSync(join(dir, 'late.log'), 'one\ntwo a.person@mail.test.org\n')
    expect(leaksOfFolder(dir, WHO)).toEqual(['late.log:2: e-mail'])
  })
  it('lists the macOS-only unit tests by name', () => {
    expect(macUnits(['process-kit-watchman-launchd.test.mjs', 'process-kit-drive-mac.test.mjs', 'process-kit-broker-soft.test.mjs', 'process-kit-broker-mac-busy.test.mjs',
      'process-kit-broker.test.mjs', 'process-kit-drive.test.mjs', 'notes.md'])).toEqual(['process-kit-broker-mac-busy.test.mjs', 'process-kit-broker-soft.test.mjs',
      'process-kit-drive-mac.test.mjs', 'process-kit-watchman-launchd.test.mjs'])
  })
})

describe('mac-proof.mjs --diagnose (story 119.14 DW-7, A2-H9, A2-L8)', () => {
  /** A repo whose self-check prints a home path and a problem, and whose hooks check says 2 missing. */
  const repoOf = () => {
    const repo = temp()
    mkdirSync(join(repo, '.saen'))
    writeFileSync(join(repo, '.saen', 'process-kit-check.mjs'), `process.stdout.write('process kit: ${U}jdoe/code/app/.saen/hooks.mjs differs from the lock\\n\\nprocess kit: 1 problem\\n'); process.exitCode = 1\n`)
    writeFileSync(join(repo, '.saen', 'hooks.mjs'), "if (process.argv[2] !== 'check') process.exit(2)\nprocess.stdout.write('hooks: missing SessionStart, matcher startup|resume, .saen/agent-lock-launch.mjs, in ~/.claude/settings.json\\nhooks: missing PreToolUse, .saen/agent-lock.mjs, in .claude/settings.json\\nhooks: 2 missing; the owner adds them: node .saen/hooks.mjs add, in a terminal\\n'); process.exitCode = 1\n")
    return repo
  }
  it('reads --diagnose; the state folder is SAEN_STATE_DIR, else ~/.saen-kit', () => {
    expect(argsOf(['--diagnose', '/somewhere/app']).diagnose).toBe('/somewhere/app')
    expect(() => argsOf(['--diagnose'])).toThrow(/needs a value/)
    expect(stateDirOf({ SAEN_STATE_DIR: '/s/state' }, '/h')).toBe('/s/state')
    expect(stateDirOf({ SAEN_STATE_DIR: 'relative' }, '/h')).toBe('/h/.saen-kit')
    expect(stateDirOf({}, '/h')).toBe('/h/.saen-kit')
  })
  it('counts the folders of the watchman list whose settings cannot be read', () => {
    const state = temp()
    expect(unreadableRepos(state)).toEqual({ listed: 0, unreadable: 0 })
    const good = repoOf()
    writeFileSync(join(good, '.saen', 'process.json'), '{}')
    mkdirSync(join(state, 'watchman'))
    writeFileSync(join(state, 'watchman', 'repos.json'), JSON.stringify({ app: [good, join(state, 'gone')], other: [join(state, 'gone'), join(state, 'also-gone')] }))
    expect(unreadableRepos(state)).toEqual({ listed: 3, unreadable: 2 })
  })
  it('writes the whole output to a 0600 file in <state>/mac-proof, outside the logs; the logs get one line and stay clean (B-6)', () => {
    const [repo, state, logs] = [repoOf(), temp(), temp()]
    mkdirSync(join(state, 'watchman'))
    writeFileSync(join(state, 'watchman', 'repos.json'), JSON.stringify({ app: [repo] })) // its process.json is not there: unreadable
    const got = diagnose(repo, { stateDir: state, out: logs, now: new Date('2026-12-25T08:00:00Z') })
    expect(got.file).toBe(join(state, 'mac-proof', 'diagnose-20261225T080000Z.txt'))
    expect(got.line).toBe("diagnose: 2 self-check lines, 2 hook lines missing, 1 unreadable repos in the watchman's list; full output in diagnose-20261225T080000Z.txt")
    expect(statSync(got.file).mode & 0o777).toBe(0o600)
    const full = readFileSync(got.file, 'utf8')
    expect(full).toContain(`${U}jdoe/code/app/.saen/hooks.mjs differs`) // the home path is in the local file only
    expect(full).toMatch(/## node \.saen\/hooks\.mjs check \(exit 1\)\nhooks: missing SessionStart/)
    writeFileSync(join(logs, 'mac-proof.log'), `== 1. checks ==\n${got.line}\n`)
    expect(leaksOfFolder(logs, WHO)).toEqual([])
    expect(readdirSync(logs)).toEqual(['mac-proof.log'])
    expect(leaks(full, WHO).map((one) => one.rule)).toContain('home-path') // what the names step would refuse
  })
  it('refuses a state folder inside the log folder, and runs each program in the repo from a list of arguments', () => {
    const [repo, logs] = [repoOf(), temp()]
    expect(() => diagnose(repo, { stateDir: join(logs, 'state'), out: logs })).toThrow(/inside the log folder/)
    const calls = []
    const run = (file, args, options) => (calls.push([file, args, options.cwd]), { status: 0, out: 'hooks: all entries present\n', err: '' })
    expect(diagnose(repo, { stateDir: temp(), out: logs, run }).line).toMatch(/^diagnose: 1 self-check lines, 0 hook lines missing, 0 unreadable repos/)
    expect(calls).toEqual([[process.execPath, ['.saen/process-kit-check.mjs'], repo], [process.execPath, ['.saen/hooks.mjs', 'check'], repo]])
  })
})

describe('mac-proof.mjs: the logs go only to a PRIVATE repository the caller names', () => {
  const gh = (answer) => { const calls = []; return { calls, run: (file, args) => (calls.push([file, ...args]), file === 'gh' ? answer : { status: 0, out: '', err: '' }) } }
  it('accepts PRIVATE, refuses PUBLIC and INTERNAL, and says so when gh is missing or not signed in', () => {
    expect(privateTarget('someone/proofs', gh({ status: 0, out: 'PRIVATE\n', err: '' }).run).ok).toBe(true)
    expect(privateTarget('someone/proofs', gh({ status: 0, out: 'private\n', err: '' }).run).ok).toBe(true)
    for (const seen of ['PUBLIC', 'INTERNAL']) {
      const got = privateTarget('someone/proofs', gh({ status: 0, out: `${seen}\n`, err: '' }).run)
      expect(got).toEqual({ ok: false, why: `refused: someone/proofs is ${seen}, not PRIVATE: nothing pushed` })
    }
    expect(privateTarget('someone/proofs', gh({ status: null, out: '', err: '', missing: true }).run).why).toMatch(/gh is not installed/)
    expect(privateTarget('someone/proofs', gh({ status: 4, out: '', err: 'To get started with GitHub CLI, please run:  gh auth login\n' }).run).why).toMatch(/not signed in/)
    expect(privateTarget('bad target', gh({ status: 0, out: 'PRIVATE', err: '' }).run).ok).toBe(false)
    const asked = gh({ status: 0, out: 'PRIVATE', err: '' })
    privateTarget('someone/proofs', asked.run)
    expect(asked.calls).toEqual([['gh', 'repo', 'view', 'someone/proofs', '--json', 'visibility', '--jq', '.visibility']])
  })
  it('pushes a fresh repo holding only the log folder and the tarball, as the proof branch', () => {
    const top = temp()
    const logs = join(top, 'mac-proof-logs-20261218T101500Z')
    mkdirSync(logs), writeFileSync(join(logs, 'README.md'), '# proof\n')
    writeFileSync(`${logs}.tgz`, 'tar bytes')
    const dir = join(top, 'proof')
    const world = gh({ status: 0, out: 'PRIVATE\n', err: '' })
    const checked = []
    expect(stageProof({ logs, dir, run: world.run, check: (at) => (checked.push(at), { status: 0, out: 'clean', err: '' }) })).toEqual({ ok: true, said: 'clean' })
    expect(checked).toEqual([dir])
    const branch = 'proof/kit-1.9.6-mac-20261218T101500Z'
    expect(pushProof({ dir, tarball: `${logs}.tgz`, target: 'someone/proofs', branch, run: world.run })).toEqual({ pushed: true, why: `pushed ${branch} to someone/proofs` })
    expect(readdirSync(dir).sort()).toEqual(['mac-proof-logs-20261218T101500Z', 'mac-proof-logs-20261218T101500Z.tgz'])
    const git = world.calls.filter((one) => one[0] === 'git').map((one) => one.slice(3).join(' '))
    expect(git[0]).toBe('init -q -b proof')
    expect(git.at(-1)).toBe(`push https://github.com/someone/proofs.git HEAD:refs/heads/${branch}`)
    expect(world.calls.some((one) => one.join(' ').includes('clone') || one.join(' ').includes('--force'))).toBe(false)
  })
  it('keeps the tarball and pushes nothing to a target that is not private, or when the push fails', () => {
    const top = temp()
    const logs = join(top, 'logs')
    mkdirSync(logs), writeFileSync(`${logs}.tgz`, 'x')
    const publicOne = gh({ status: 0, out: 'PUBLIC\n', err: '' })
    expect(pushProof({ dir: join(top, 'p'), tarball: `${logs}.tgz`, target: 'someone/open', branch: 'proof/b', run: publicOne.run }).pushed).toBe(false)
    expect(publicOne.calls.some((one) => one[0] === 'git')).toBe(false)
    expect(existsSync(`${logs}.tgz`)).toBe(true)
    const dir = join(top, 'q')
    mkdirSync(dir)
    const failing = (file, args) => (file === 'gh' ? { status: 0, out: 'PRIVATE', err: '' } : args.includes('push') ? { status: 128, out: '', err: 'fatal: denied' } : { status: 0, out: '', err: '' })
    expect(pushProof({ dir, tarball: `${logs}.tgz`, target: 'someone/proofs', branch: 'proof/b', run: failing })).toEqual({ pushed: false, why: 'git push failed (exit 128): fatal: denied; the tarball stays' })
  })
  it('reads prove.mjs rows and prints one screen', () => {
    const head = rowsSaid('prove: head\nROW m1: PASS install ok (log: /x/row-m1-head.log)\nROW m2: FAIL off by 4\nROW m3: NOT MEASURED skipped: hooks\n')
    expect([...head.keys()]).toEqual(['m1', 'm2', 'm3'])
    expect(head.get('m1')).toEqual({ word: 'PASS', figures: 'install ok' })
    const lines = summaryLines({ rows: ['m1', 'm2', 'm5'], head, base: rowsSaid('ROW m1: FAIL install refused\n'), units: '4 files: PASS', tarball: '/t.tgz', pushed: 'not asked' })
    expect(lines.join('\n')).toMatch(/m1 {3}PASS {13}FAIL/)
    expect(lines.join('\n')).toMatch(/m5 {3}not run {10}no claim/)
  })
})

describe('the release files of 1.9.9 and 1.9.8 (stories 119.14 DW-4, DW-5 and 120.2)', () => {
  const REPO = join(LIVE, '..', '..')
  const json = (rel) => JSON.parse(readFileSync(join(REPO, rel), 'utf8'))
  const log = readFileSync(join(REPO, 'CHANGELOG.md'), 'utf8')
  const entry = log.slice(log.indexOf('\n## 1.9.8\n'), log.indexOf('\n## 1.9.7\n'))
  it('the version is 1.9.9 in package.json, package-lock.json, kit/kit.json and the root kit lock', () => {
    expect([json('package.json').version, json('package-lock.json').version, json('kit/kit.json').kitVersion, json('.saen/process-kit.lock.json').kitVersion]).toEqual(['1.9.9', '1.9.9', '1.9.9', '1.9.9'])
  })
  it("README.md names package.json's version, on line 4 and in the K= line of the install steps", () => {
    const readme = readFileSync(join(REPO, 'README.md'), 'utf8')
    const version = json('package.json').version
    expect(readme.split('\n')[3]).toContain(`This README describes kit ${version}.`)
    expect([...readme.matchAll(/K="saenlabs-kit@([^"]*)"/g)].map((m) => m[1])).toEqual([version])
  })
  it('one 1.9.9 entry, the newest; it names no story, epic, ruling or attack id and gives the tarball with its sha256', () => {
    expect(log.match(/^## 1\.9\.9$/gm)).toHaveLength(1)
    expect(/^## (\d+\.\d+\.\d+)$/m.exec(log)?.[1]).toBe('1.9.9')
    const newest = log.slice(log.indexOf('\n## 1.9.9\n'), log.indexOf('\n## 1.9.8\n'))
    expect(newest).not.toMatch(/\b1(?:19|20)\.\d+|STORY-|\bEpic 1\d\d\b|\b[Rr]uling R\d|\bA2?-[HML]\d/)
    expect(newest).toMatch(/`saenlabs-kit-1\.9\.9\.tgz`, sha256\s+`[0-9a-f]{64}`, \d+ files\./)
    expect(newest.split('\n').filter((line) => !line.startsWith('|') && line.length > 120)).toEqual([])
  })
  it('one 1.9.8 entry, with the known limits the rulings name', () => {
    expect(log.match(/^## 1\.9\.8$/gm)).toHaveLength(1)
    const limits = entry.slice(entry.indexOf('Known limits:'), entry.indexOf('Proof ('))
    for (const text of ['mistake guard, not a security boundary', 'as broken lines', '<run id> rel <v> rv <8 hex>', '`checks.worktreeReady: true`', 'Not in this release:']) expect(limits).toContain(text)
  })
  it('names no story, epic, ruling or attack id', () => {
    expect(entry).not.toMatch(/\b119\.\d+|STORY-|\bEpic 1\d\d\b|\b[Rr]uling R\d|\bA2-[HML]\d/)
  })
  it('the proof table: R1 to R16 filled; m6 to m9 filled or still their exact placeholder (the PR waits for the Mac table); the tarball with its sha256', () => {
    for (let r = 1; r <= 16; r += 1) expect(entry).toMatch(new RegExp(`^\\| R${r} \\| [^|]+ \\| PASS: [^<|][^|]* \\| FAIL: [^<|][^|]* \\|$`, 'm'))
    for (const id of ['m6', 'm7', 'm8', 'm9']) expect(entry).toMatch(new RegExp(`^\\| ${id} \\| [^|]+ \\| PASS: (?:<ROW-${id}-HEAD>|[^<|][^|]*) \\| FAIL: (?:<ROW-${id}-BASE>|[^<|][^|]*) \\|$`, 'm'))
    expect(entry.replace(/<ROW-m\d-(?:HEAD|BASE)>/g, '')).not.toMatch(/<ROW-|<SHA256>|<FILES>/)
    expect(entry).toMatch(/`saenlabs-kit-1\.9\.8\.tgz`, sha256\s+`[0-9a-f]{64}`, \d+ files\./)
  })
  it('no prose line of the entry is over 120 characters', () => {
    expect(entry.split('\n').filter((line) => !line.startsWith('|') && line.length > 120)).toEqual([])
  })
})

describe("M5's rule: PR ready with 0 owner asks, read from row 12's RESULT", () => {
  it('passes a PR-ready run with no owner asks, fails one with asks, passes a skip through', () => {
    const figures = (end, open, owner) => `end "${end}"; cap $10 hit (E1), the lead set maxUsd=60; 10/10 steps ok; 9 claude sessions, all on sonnet; 1 escalations, ${open} open, ${owner} by the owner; drive log x`
    expect(judge(`x\nRESULT: PASS ${figures('PR ready (not pushed: --no-push)', 0, 0)}\n`).word).toBe('PASS')
    expect(judge(`RESULT: FAIL the report has no owner's end list | ${figures('PR ready (not pushed: --no-push)', 0, 0)}\n`).word).toBe('PASS')
    expect(judge(`RESULT: FAIL owner prompts | ${figures('PR ready', 1, 0)}\n`).word).toBe('FAIL')
    expect(judge(`RESULT: FAIL ${figures('stopped: the budget', 0, 0)}\n`).word).toBe('FAIL')
    expect(judge('RESULT: FAIL owner prompts: 0 open escalations, 0 answered by the owner, a line that asks the owner | end "PR ready"; 0 open, 0 by the owner\n').word).toBe('FAIL')
    expect(judge('RESULT: SKIP no claude on PATH\n')).toEqual({ word: 'SKIP', figures: 'no claude on PATH' })
    expect(judge('no line').word).toBe('FAIL')
  })
})

describe('prove.mjs: the Mac rows', () => {
  it('lists m1 to m9; all but m5 must fail on the base, m5 makes no claim there and is paid', () => {
    const mac = ROWS.filter((row) => row.mac)
    expect(mac.map((row) => row.n)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9'])
    expect(mac.map((row) => row.baseFails)).toEqual([true, true, true, true, false, true, true, true, true])
    expect(mac.filter((row) => row.paid).map((row) => row.n)).toEqual(['m5'])
    for (const row of mac) expect(existsSync(join(LIVE, row.file)), row.file).toBe(true)
  })
  it("the 1.9.8 rows and later: 26 to 42 and m6 to m9 (R11, R12, R14 and R15's mac parts), each baseFails, each with its scene; ids stay one digit (DW-1, DW-6)", () => {
    const rows = ROWS.filter((row) => homeRow(row.n))
    expect(rows.map((row) => row.n)).toEqual([26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 'm6', 'm7', 'm8', 'm9'])
    for (const row of rows) expect([row.baseFails, row.paid ?? false, existsSync(join(LIVE, row.file))], row.file).toEqual([true, false, true])
    expect(rows.filter((row) => row.mac).map((row) => [row.n, row.file])).toEqual([['m6', 'mac6-python-first.mjs'], ['m7', 'mac7-platform-skips.mjs'], ['m8', 'mac8-watchman-alive.mjs'], ['m9', 'mac9-zsh-stop-server.mjs']])
    expect([rowIds('m9'), rowIds('m10'), rowIds('26,41,m6')]).toEqual([['m9'], null, [26, 41, 'm6']])
  })
  it('never runs a Mac row by default off macOS; on macOS a default run takes m1 to m4 and m6 to m9', () => {
    expect(rowsOf(null, 'linux').some((row) => row.mac)).toBe(false)
    expect(rowsOf(null, 'linux').map((row) => row.n)).toEqual(ROWS.filter((row) => !row.mac && !row.paid).map((row) => row.n))
    expect(rowsOf(null, 'darwin').map((row) => row.n)).toEqual(['m1', 'm2', 'm3', 'm4', 'm6', 'm7', 'm8', 'm9'])
    expect(rowsOf(rowIds('m1,m5,12'), 'linux').map((row) => row.n)).toEqual([12, 'm1', 'm5'])
    expect([rowIds('1,2'), rowIds('m1,m2'), rowIds('m'), rowIds('x1')]).toEqual([[1, 2], ['m1', 'm2'], null, null])
  })
  it.skipIf(process.platform === 'darwin')('a Mac row run off macOS is NOT MEASURED, never a PASS: the head rule is not met and the run exits 1 (DW-6, B-4)', () => {
    const out = temp()
    const ran = spawnSync(process.execPath, [join(LIVE, 'prove.mjs'), '--rows', 'm6,m7,m8,m9', '--out', out], { encoding: 'utf8', timeout: 120_000 })
    for (const id of ['m6', 'm7', 'm8', 'm9']) expect(ran.stdout).toMatch(new RegExp(`^ROW ${id}: NOT MEASURED skipped: not a Mac`, 'm'))
    expect(ran.stdout).not.toMatch(/^ROW m\d: PASS/m)
    expect(ran.stdout).toMatch(/^prove: head: every row PASS: NOT met for rows m6 \(NOT MEASURED\), m7 \(NOT MEASURED\), m8 \(NOT MEASURED\), m9 \(NOT MEASURED\)$/m)
    expect(ran.status).toBe(1)
  })
  it('--list shows the Mac rows', () => {
    const ran = spawnSync(process.execPath, [join(LIVE, 'prove.mjs'), '--list'], { encoding: 'utf8', timeout: 30_000 })
    expect(ran.status).toBe(0)
    for (const id of ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9']) expect(ran.stdout).toMatch(new RegExp(`^row ${id}: tests/live/mac`, 'm'))
    if (process.platform !== 'darwin') expect(ran.stdout).toMatch(/row m1: .*never run by default here/)
  })
  it.skipIf(process.platform === 'darwin')("each Mac scene off macOS ends 'RESULT: SKIP not a Mac' (exit 3), before reading its arguments", () => {
    for (const file of ROWS.filter((row) => row.mac).map((row) => row.file)) {
      const ran = spawnSync(process.execPath, [join(LIVE, file), '--kit', '/nowhere', ...(file.startsWith('mac4') ? ['--full'] : [])], { encoding: 'utf8', timeout: 30_000 })
      expect(ran.stdout.trim().split('\n').at(-1), file).toBe('RESULT: SKIP not a Mac')
      expect(ran.status, file).toBe(3)
    }
  })
})
