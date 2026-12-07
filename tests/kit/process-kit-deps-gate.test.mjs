/**
 * process-kit-deps-gate.test.mjs — story 101.8: the new-package gate, `kit/core/.saen/deps-gate.mjs`.
 *
 * Each case makes a git repo in a temporary folder, commits a base (settings with optIn.depsGate, the approved file,
 * the manifests) and a head (the change a pull request makes), copies opt-in.mjs and deps-gate.mjs in (untracked),
 * and runs `deps-gate.mjs --base <base id>` with node (spawnSync, no shell). Every process gets a small environment
 * with an empty temporary home folder, so nothing is read from the real one. No test uses the network.
 *
 * The lockfile shapes follow what the tools write: pnpm-lock.yaml lockfileVersion '9.0' (importers with specifier and
 * version, packages with a flow-map resolution) and package-lock.json lockfileVersion 3 (a `packages` map keyed by
 * path, "" the root).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const KIT_SAEN = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = 'deps-gate.mjs'

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-deps-gate-') {
  const d = mkdtempSync(join(tmpdir(), prefix))
  scratch.push(d)
  return d
}
const HOME = temp('kit-deps-gate-home-')
const ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir() }
const GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()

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
const U = (code) => String.fromCharCode(code)
const SETTINGS = json({ optIn: { depsGate: true }, deps: { approvedFile: 'deps-approved.json' } })
const approve = (npm = [], pypi = [], exact = []) => json({ npm, pypi, exact })
const pkg = (deps, extra = {}) => json({ name: 'app', version: '1.0.0', dependencies: deps, ...extra })

function put(repo, rel, content) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true })
  if (typeof content === 'object' && !Buffer.isBuffer(content)) symlinkSync(content.link, join(repo, rel))
  else writeFileSync(join(repo, rel), content)
}

/**
 * Commits `base` (path → content) with the default settings and approved file unless given, then `head` (content,
 * or null to delete) on top, and returns { repo, base }. Content is text, a Buffer, or { link } for a symbolic link.
 */
function history(base, head = {}, { settings = SETTINGS, approved = approve() } = {}) {
  const repo = temp()
  git(repo, 'init', '-q')
  const files = { '.saen/process.json': settings, ...(approved === null ? {} : { 'deps-approved.json': approved }), ...base }
  for (const [rel, content] of Object.entries(files)) put(repo, rel, content)
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  const baseId = git(repo, 'rev-parse', 'HEAD')
  for (const [rel, content] of Object.entries(head)) {
    rmSync(join(repo, rel), { force: true })
    if (content !== null) put(repo, rel, content)
  }
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'head')
  for (const f of ['opt-in.mjs', SCRIPT]) copyFileSync(join(KIT_SAEN, f), join(repo, '.saen', f))
  return { repo, base: baseId }
}

function gate(repo, args, env = ENV) {
  const r = spawnSync(process.execPath, [join(repo, '.saen', SCRIPT), ...args], { cwd: repo, encoding: 'utf8', env })
  return { code: r.status, out: r.stdout, err: r.stderr, lines: r.stdout.split('\n').filter(Boolean) }
}
const run = ({ repo, base }) => gate(repo, ['--base', base])
const depLines = (r, file) => r.lines.filter((l) => /^(npm|pypi) /.test(l) && l.endsWith(` ${file}`))

// ── lockfile fixtures ────────────────────────────────────────────────────────

/** pnpm-lock.yaml v9: `deps` is [name, specifier, version]; `pkgs` is [key, resolution flow map]. */
function pnpmLock(deps, pkgs) {
  const lines = ["lockfileVersion: '9.0'", '', 'settings:', '  autoInstallPeers: true', '  excludeLinksFromLockfile: false', '', 'importers:', '', '  .:', '    dependencies:']
  for (const [name, specifier, version] of deps) lines.push(`      ${quote(name)}:`, `        specifier: ${quote(specifier)}`, `        version: ${quote(version)}`)
  lines.push('', 'packages:', '')
  for (const [key, resolution] of pkgs) lines.push(`  ${quote(key)}:`, `    resolution: ${resolution}`, "    engines: {node: '>=8'}", '')
  lines.push('snapshots:', '')
  for (const [key] of pkgs) lines.push(`  ${quote(key)}: {}`, '')
  return `${lines.join('\n')}\n`
}
const quote = (text) => (/^[A-Za-z0-9]/.test(text) && !/[:#]/.test(text) ? text : `'${text}'`)
const INTEGRITY = '{integrity: sha512-AAAA==}'

/** package-lock.json v3: `deps` is the root's name → spec; `pkgs` is name → version (or an entry object). */
function npmLock(deps, pkgs) {
  const packages = { '': { name: 'app', version: '1.0.0', dependencies: deps } }
  for (const [name, entry] of Object.entries(pkgs)) {
    const short = name.split('/').at(-1)
    packages[`node_modules/${name}`] =
      typeof entry === 'string' ? { version: entry, resolved: `https://registry.npmjs.org/${name}/-/${short}-${entry}.tgz`, integrity: 'sha512-AAAA==' } : entry
  }
  return json({ name: 'app', version: '1.0.0', lockfileVersion: 3, requires: true, packages })
}

// ── DW-1 ─────────────────────────────────────────────────────────────────────

describe('one line per dependency added or given a new version, per file type (DW-1)', () => {
  const approved = approve(['left-pad', 'is-odd'], ['requests', 'flask'])

  it('package.json', () => {
    const r = run(history({ 'package.json': pkg({ 'left-pad': '^1.0.0' }) }, { 'package.json': pkg({ 'left-pad': '^1.3.0', 'is-odd': '^3.0.1' }) }, { approved }))
    expect(depLines(r, 'package.json')).toEqual(['npm is-odd - -> ^3.0.1 package.json', 'npm left-pad ^1.0.0 -> ^1.3.0 package.json'])
    expect(r.code).toBe(0)
  })

  it('pnpm-lock.yaml', () => {
    const before = pnpmLock([['left-pad', '^1.0.0', '1.0.0']], [['left-pad@1.0.0', INTEGRITY]])
    const after = pnpmLock(
      [['is-odd', '^3.0.1', '3.0.1'], ['left-pad', '^1.0.0', '1.3.0']],
      [['is-number@6.0.0', INTEGRITY], ['is-odd@3.0.1', INTEGRITY], ['left-pad@1.3.0', INTEGRITY]],
    )
    const r = run(
      history({ 'package.json': pkg({ 'left-pad': '^1.0.0' }), 'pnpm-lock.yaml': before }, { 'package.json': pkg({ 'left-pad': '^1.0.0', 'is-odd': '^3.0.1' }), 'pnpm-lock.yaml': after }, { approved }),
    )
    expect(depLines(r, 'pnpm-lock.yaml')).toEqual(['npm is-odd - -> 3.0.1 pnpm-lock.yaml', 'npm left-pad 1.0.0 -> 1.3.0 pnpm-lock.yaml'])
    expect(r.lines).toContain('deps-gate: 1 new transitive npm package(s), listed, not gated: is-number')
    expect(r.code).toBe(0)
  })

  it('pnpm-lock.yaml: a version with a peer suffix is read as the version, not as a name', () => {
    const before = pnpmLock([['left-pad', '^1.0.0', '1.0.0']], [['left-pad@1.0.0', INTEGRITY]])
    const after = pnpmLock([['is-odd', '^3.0.1', '3.0.1(left-pad@1.0.0)'], ['left-pad', '^1.0.0', '1.0.0']], [['is-odd@3.0.1', INTEGRITY], ['left-pad@1.0.0', INTEGRITY]])
    const r = run(
      history({ 'package.json': pkg({ 'left-pad': '^1.0.0' }), 'pnpm-lock.yaml': before }, { 'package.json': pkg({ 'left-pad': '^1.0.0', 'is-odd': '^3.0.1' }), 'pnpm-lock.yaml': after }, { approved }),
    )
    expect(depLines(r, 'pnpm-lock.yaml')).toEqual(['npm is-odd - -> 3.0.1 pnpm-lock.yaml'])
    expect(r.code).toBe(0)
  })

  it('package-lock.json', () => {
    const before = npmLock({ 'left-pad': '^1.0.0' }, { 'left-pad': '1.0.0' })
    const after = npmLock({ 'left-pad': '^1.0.0', 'is-odd': '^3.0.1' }, { 'left-pad': '1.3.0', 'is-odd': '3.0.1', 'is-number': '6.0.0' })
    const r = run(
      history({ 'package.json': pkg({ 'left-pad': '^1.0.0' }), 'package-lock.json': before }, { 'package.json': pkg({ 'left-pad': '^1.0.0', 'is-odd': '^3.0.1' }), 'package-lock.json': after }, { approved }),
    )
    expect(depLines(r, 'package-lock.json')).toEqual(['npm is-odd - -> 3.0.1 package-lock.json', 'npm left-pad 1.0.0 -> 1.3.0 package-lock.json'])
    expect(r.code).toBe(0)
  })

  it('requirements.txt', () => {
    const r = run(history({ 'requirements.txt': 'requests==2.31.0\n' }, { 'requirements.txt': '# pinned\nrequests==2.32.3\nflask>=3.0\n' }, { approved }))
    expect(depLines(r, 'requirements.txt')).toEqual(['pypi flask - -> >=3.0 requirements.txt', 'pypi requests ==2.31.0 -> ==2.32.3 requirements.txt'])
    expect(r.code).toBe(0)
  })

  it('pyproject.toml', () => {
    const before = '[project]\nname = "app"\ndependencies = ["requests==2.31.0"]\n'
    const after = '[project]\nname = "app"\ndescription = """\nA "multi-line" text\n"""\ndependencies = [\n  "requests==2.32.3",  # bumped\n  "flask>=3.0",\n]\n'
    const r = run(history({ 'pyproject.toml': before }, { 'pyproject.toml': after }, { approved }))
    expect(depLines(r, 'pyproject.toml')).toEqual(['pypi flask - -> >=3.0 pyproject.toml', 'pypi requests ==2.31.0 -> ==2.32.3 pyproject.toml'])
    expect(r.code).toBe(0)
  })
})

// ── DW-2 ─────────────────────────────────────────────────────────────────────

describe('a new name passes only when the approved file at the base lists it (DW-2)', () => {
  const change = [{ 'package.json': pkg({}) }, { 'package.json': pkg({ 'is-odd': '^3.0.1' }) }]

  it('listed at the base: exit 0', () => {
    const r = run(history(...change, { approved: approve(['is-odd']) }))
    expect(r.code).toBe(0)
    expect(r.lines.at(-1)).toBe('deps-gate: no unapproved package')
  })

  it('not listed: exit 1, naming the name and the file', () => {
    const r = run(history(...change))
    expect(r.code).toBe(1)
    expect(r.lines).toContain('deps-gate: npm is-odd is a new name that the approved file at the base does not list (package.json)')
  })

  it('listed only in the head commit: still exit 1', () => {
    const r = run(history(change[0], { ...change[1], 'deps-approved.json': approve(['is-odd']) }))
    expect(r.code).toBe(1)
    expect(r.out).toContain('npm is-odd is a new name')
  })

  it('a name the merge base has in another file is not new (a moved manifest)', () => {
    const r = run(history({ 'a/package.json': pkg({ 'is-odd': '^3.0.1' }) }, { 'a/package.json': null, 'b/package.json': pkg({ 'is-odd': '^3.0.1' }) }))
    expect(r.code).toBe(0)
  })
})

// ── DW-3: the break-it list ──────────────────────────────────────────────────

describe('the break-it list (DW-3)', () => {
  const npmCase = (deps, extra = {}, opts = {}) => run(history({ 'package.json': pkg({ lodash: '^4.17.21' }) }, { 'package.json': pkg({ lodash: '^4.17.21', ...deps }, extra) }, { approved: approve(['lodash']), ...opts }))

  it('a look-alike name (lodahs with lodash approved) fails, naming lodahs', () => {
    const r = npmCase({ lodahs: '^4.17.21' })
    expect(r.code).toBe(1)
    expect(r.out).toContain('npm lodahs is a new name')
  })

  it('a scope added (@evil/lodash) fails: the scope is part of the name', () => {
    const r = npmCase({ '@evil/lodash': '^4.17.21' })
    expect(r.code).toBe(1)
    expect(r.out).toContain('npm @evil/lodash is a new name')
  })

  it('a scope added (@types/lodash) fails too', () => {
    const r = npmCase({ '@types/lodash': '^4.14.0' })
    expect(r.code).toBe(1)
    expect(r.out).toContain('npm @types/lodash is a new name')
  })

  for (const [where, head] of [
    ['dependencies', { lodash: 'npm:lodash-evil@1.0.0' }],
    ['overrides', { lodash: '^4.17.21', overrides: { lodash: 'npm:lodash-evil@1.0.0' } }],
    ['pnpm.overrides', { lodash: '^4.17.21', pnpm: { overrides: { 'foo>lodash': 'npm:lodash-evil@1.0.0' } } }],
    ['resolutions', { lodash: '^4.17.21', resolutions: { '**/lodash': 'npm:lodash-evil@1.0.0' } }],
  ]) {
    it(`an alias in ${where} is gated as the name it points to, and the line names both`, () => {
      const { lodash, ...extra } = head
      const r = run(history({ 'package.json': pkg({ lodash: '^4.17.21' }) }, { 'package.json': pkg({ lodash }, extra) }, { approved: approve(['lodash']) }))
      expect(r.code).toBe(1)
      expect(r.lines.some((l) => l.startsWith('npm lodash ^4.17.21 -> ') && l.includes('npm:lodash-evil@1.0.0') && l.endsWith(' package.json'))).toBe(true)
      expect(r.out).toContain('npm lodash-evil is a new name')
    })
  }

  it('an approved alias target passes', () => {
    expect(npmCase({ fast: 'npm:lodash@4.17.21' }).code).toBe(0)
  })

  for (const spec of ['git+https://example.invalid/x/y.git#v1', 'github:x/y', 'https://example.invalid/y-1.0.0.tgz', 'file:../y', 'link:../y']) {
    it(`a spec not from the registry (${spec}) fails unless exact lists name@spec`, () => {
      const r = npmCase({ lodash: spec })
      expect(r.code).toBe(1)
      expect(r.out).toContain(`npm lodash@${spec} (package.json) is not from the registry`)
      expect(npmCase({ lodash: spec }, {}, { approved: approve(['lodash'], [], [`lodash@${spec}`]) }).code).toBe(0)
    })
  }

  it('workspace:* for a name no package.json at HEAD carries fails; for one it carries, passes', () => {
    const bad = run(history({ 'package.json': pkg({}) }, { 'package.json': pkg({ 'util-x': 'workspace:*' }) }))
    expect(bad.code).toBe(1)
    expect(bad.out).toContain('npm util-x@workspace:* (package.json) is a workspace dependency that no manifest at HEAD carries')
    const good = run(history({ 'package.json': pkg({}) }, { 'package.json': pkg({ 'util-x': 'workspace:*' }), 'packages/util-x/package.json': json({ name: 'util-x' }) }))
    expect(good.code).toBe(0)
  })

  it('lockfile only: a pnpm importer gains a direct dependency no manifest declares', () => {
    const before = pnpmLock([['lodash', '^4.17.21', '4.17.21']], [['lodash@4.17.21', INTEGRITY]])
    const after = pnpmLock([['lodash', '^4.17.21', '4.17.21'], ['extra', '^1.0.0', '1.0.0']], [['extra@1.0.0', INTEGRITY], ['lodash@4.17.21', INTEGRITY]])
    const r = run(history({ 'package.json': pkg({ lodash: '^4.17.21' }), 'pnpm-lock.yaml': before }, { 'pnpm-lock.yaml': after }, { approved: approve(['lodash', 'extra']) }))
    expect(r.code).toBe(1)
    expect(r.out).toContain('npm extra is a direct dependency of . in pnpm-lock.yaml that package.json does not declare')
  })

  it('lockfile only: a package-lock.json root gains a direct dependency no manifest declares', () => {
    const before = npmLock({ lodash: '^4.17.21' }, { lodash: '4.17.21' })
    const after = npmLock({ lodash: '^4.17.21', extra: '^1.0.0' }, { lodash: '4.17.21', extra: '1.0.0' })
    const r = run(history({ 'package.json': pkg({ lodash: '^4.17.21' }), 'package-lock.json': before }, { 'package-lock.json': after }, { approved: approve(['lodash', 'extra']) }))
    expect(r.code).toBe(1)
    expect(r.out).toContain('npm extra is a direct dependency of . in package-lock.json that package.json does not declare')
  })

  it("lockfile only: an existing package's pnpm resolution changed to a tarball URL fails", () => {
    const before = pnpmLock([['lodash', '^4.17.21', '4.17.21']], [['lodash@4.17.21', INTEGRITY]])
    const after = pnpmLock([['lodash', '^4.17.21', '4.17.21']], [['lodash@4.17.21', '{tarball: https://example.invalid/lodash-4.17.21.tgz}']])
    const r = run(history({ 'package.json': pkg({ lodash: '^4.17.21' }), 'pnpm-lock.yaml': before }, { 'pnpm-lock.yaml': after }, { approved: approve(['lodash']) }))
    expect(r.code).toBe(1)
    expect(r.out).toContain('npm lodash@https://example.invalid/lodash-4.17.21.tgz (pnpm-lock.yaml) is not from the registry')
  })

  it("lockfile only: an existing package's package-lock resolved changed to another tarball URL fails", () => {
    const before = npmLock({ lodash: '^4.17.21' }, { lodash: '4.17.21' })
    const after = npmLock({ lodash: '^4.17.21' }, { lodash: { version: '4.17.21', resolved: 'https://example.invalid/lodash-4.17.21.tgz' } })
    const r = run(history({ 'package.json': pkg({ lodash: '^4.17.21' }), 'package-lock.json': before }, { 'package-lock.json': after }, { approved: approve(['lodash']) }))
    expect(r.code).toBe(1)
    expect(r.out).toContain('npm lodash@https://example.invalid/lodash-4.17.21.tgz (package-lock.json) is not from the registry')
  })

  it('the pull request adds evil and adds evil to its own copy of the approved file: exit 1', () => {
    const r = run(history({ 'package.json': pkg({}) }, { 'package.json': pkg({ evil: '^1.0.0' }), 'deps-approved.json': approve(['evil']) }))
    expect(r.code).toBe(1)
    expect(r.out).toContain('npm evil is a new name')
  })

  const pyCase = (req, approved = approve([], ['foo-bar', 'pkg'])) => run(history({ 'requirements.txt': '' }, { 'requirements.txt': `${req}\n` }, { approved }))

  it('PyPI: Foo_Bar with foo-bar approved passes', () => {
    expect(pyCase('Foo_Bar==1.0').code).toBe(0)
  })

  it('PyPI: foo-bar2 fails', () => {
    const r = pyCase('foo-bar2==1.0')
    expect(r.code).toBe(1)
    expect(r.out).toContain('pypi foo-bar2 is a new name')
  })

  it('PyPI: pkg[extra]; python_version<"3.9" is gated as pkg', () => {
    const r = pyCase('pkg[extra]>=1.0; python_version<"3.9"')
    expect(r.code).toBe(0)
    expect(r.lines).toContain('pypi pkg - -> >=1.0 requirements.txt')
    expect(pyCase('pkg[extra]; python_version<"3.9"', approve()).out).toContain('pypi pkg is a new name')
  })

  it('PyPI: pkg @ https://… fails', () => {
    const r = pyCase('pkg @ https://example.invalid/pkg-1.0.tar.gz')
    expect(r.code).toBe(1)
    expect(r.out).toContain('pypi pkg@https://example.invalid/pkg-1.0.tar.gz (requirements.txt) is not from the registry')
  })

  it('PyPI: -e git+… fails', () => {
    const r = pyCase('-e git+https://example.invalid/x.git#egg=foo-bar')
    expect(r.code).toBe(1)
    expect(r.out).toContain('is not from the registry')
  })

  it('PyPI: --extra-index-url … fails', () => {
    const r = pyCase('--extra-index-url https://example.invalid/simple\nfoo-bar==1.0')
    expect(r.code).toBe(1)
    expect(r.out).toContain('requirements.txt has a new option line: --extra-index-url https://example.invalid/simple')
  })

  it('PyPI: -r other.txt naming a file outside the repo fails; one inside is read too', () => {
    const r = pyCase('-r ../other.txt')
    expect(r.code).toBe(1)
    expect(r.out).toContain('requirements.txt has a new option line: -r ../other.txt')
    const inside = run(history({ 'requirements.txt': '' }, { 'requirements.txt': '-r deps/base.in\n', 'deps/base.in': 'evil==1\n' }))
    expect(inside.code).toBe(1)
    expect(inside.out).toContain('pypi evil is a new name')
  })

  const pyproject = (body) => run(history({ 'pyproject.toml': '[project]\nname = "app"\n' }, { 'pyproject.toml': `[project]\nname = "app"\n${body}` }))

  it('pyproject.toml: a dependency in a multi-line array is found', () => {
    const r = pyproject('dependencies = [\n  "requests>=2",\n  # a comment\n  \'evil>=1\',\n]\n')
    expect(r.code).toBe(1)
    expect(r.out).toContain('pypi evil is a new name')
  })

  it('pyproject.toml: a dependency in [dependency-groups] is found', () => {
    const r = pyproject('\n[dependency-groups]\ndev = ["evil>=1", { include-group = "test" }]\ntest = ["requests"]\n')
    expect(r.code).toBe(1)
    expect(r.out).toContain('pypi evil is a new name')
  })

  it('pyproject.toml: an inline table { git = "…" } is found', () => {
    const r = pyproject('\n[tool.poetry.dependencies]\npython = "^3.11"\nevil = { git = "https://example.invalid/evil.git", rev = "v1" }\n')
    expect(r.code).toBe(1)
    expect(r.out).toContain('pypi evil@git=https://example.invalid/evil.git,rev=v1 (pyproject.toml) is not from the registry')
    expect(r.out).toContain('pypi evil is a new name')
  })

  it('a TOML shape the parser does not know fails, naming the file', () => {
    const r = pyproject('dependencies = ["requests"]\nwhen = 1979-05-27 07:32:00\n')
    expect(r.code).toBe(1)
    expect(r.out).toContain('deps-gate: pyproject.toml is not TOML this script reads')
  })

  it('a YAML shape the parser does not know fails, naming the file', () => {
    const lock = pnpmLock([['lodash', '^4.17.21', '4.17.21']], [['lodash@4.17.21', INTEGRITY]]).replace('packages:', 'anchor: &a x\npackages:')
    const r = run(history({ 'package.json': pkg({ lodash: '^4.17.21' }) }, { 'pnpm-lock.yaml': lock }, { approved: approve(['lodash']) }))
    expect(r.code).toBe(1)
    expect(r.out).toContain('deps-gate: pnpm-lock.yaml is not YAML this script reads')
  })

  it('a manifest that is a symbolic link in HEAD fails', () => {
    const r = run(history({ 'real.json': pkg({}) }, { 'package.json': { link: 'real.json' } }))
    expect(r.code).toBe(1)
    expect(r.out).toContain('deps-gate: package.json is a symbolic link at HEAD')
  })

  it('a manifest over 16 MiB fails', () => {
    const big = `{"name":"app","description":"${'a'.repeat(16 * 1024 * 1024)}"}`
    const r = run(history({}, { 'package.json': big }))
    expect(r.code).toBe(1)
    expect(r.out).toContain(`deps-gate: package.json is larger than ${16 * 1024 * 1024} bytes at HEAD`)
  })

  it('a manifest that is not UTF-8 fails', () => {
    const r = run(history({}, { 'requirements.txt': Buffer.from([0x66, 0x6f, 0x6f, 0xff, 0x0a]) }))
    expect(r.code).toBe(1)
    expect(r.out).toContain('deps-gate: requirements.txt is not UTF-8 at HEAD')
  })

  it('a name or path holding a newline, a control character or a direction mark is printed escaped', () => {
    const name = `evil${U(10)}x${U(27)}y${U(0x202e)}z`
    const r = run(history({}, { [`odd${U(10)}dir/package.json`]: pkg({ [name]: '1.0.0' }) }))
    expect(r.code).toBe(1)
    const shown = `evil\\x0ax\\x1by\\${'u'}202ez`
    expect(r.out).toContain(`npm ${shown} - -> 1.0.0 odd\\x0adir/package.json`)
    expect(r.out).toContain(`deps-gate: npm ${shown} is a new name`)
    expect(/[\u0000-\u0009\u000b-\u001f]/.test(r.out) || r.out.includes(U(0x202e))).toBe(false)
  })

  it('the pull request turns optIn.depsGate off in its own settings: the gate still runs', () => {
    const r = run(history({ 'package.json': pkg({}) }, { 'package.json': pkg({ evil: '1.0.0' }), '.saen/process.json': json({ optIn: { depsGate: false } }) }))
    expect(r.code).toBe(1)
    expect(r.out).toContain('npm evil is a new name')
  })

  it('accepted: a new transitive package is listed with a count, not gated', () => {
    const before = npmLock({ lodash: '^4.17.21' }, { lodash: '4.17.21' })
    const after = npmLock({ lodash: '^4.17.21' }, { lodash: '4.17.21', 'dep-a': '1.0.0', 'dep-b': '2.0.0' })
    const r = run(history({ 'package.json': pkg({ lodash: '^4.17.21' }), 'package-lock.json': before }, { 'package-lock.json': after }, { approved: approve(['lodash']) }))
    expect(r.code).toBe(0)
    expect(r.lines).toContain('deps-gate: 2 new transitive npm package(s), listed, not gated: dep-a, dep-b')
  })
})

// ── PR fix round: security M5, M6, L2, L3 ────────────────────────────────────

describe('a package-lock.json resolution on another host is not from the registry (security M5)', () => {
  const lodash = (entry, approved = approve(['lodash'])) =>
    run(
      history(
        { 'package.json': pkg({ lodash: '^4.17.21' }), 'package-lock.json': npmLock({ lodash: '^4.17.21' }, { lodash: '4.17.21' }) },
        { 'package-lock.json': npmLock({ lodash: '^4.17.21' }, { lodash: { version: '4.17.21', integrity: 'sha512-BBBB==', ...entry } }) },
        { approved },
      ),
    )
  const EVIL = 'http://evil.example/lodash/-/lodash-4.17.21.tgz'

  it('(a) resolved moved to another host over http, with the registry path: exit 1, naming the URL', () => {
    const r = lodash({ resolved: EVIL })
    expect(r.code).toBe(1)
    expect(r.out).toContain(`deps-gate: npm lodash@${EVIL} (package-lock.json) is not from the registry`)
  })

  it('the same path on another host over https: exit 1', () => {
    const r = lodash({ resolved: EVIL.replace('http:', 'https:') })
    expect(r.code).toBe(1)
    expect(r.out).toContain('is not from the registry')
  })

  it('(b) resolved deleted and the version set to a URL: exit 1', () => {
    const r = lodash({ version: 'https://evil.example/x.tgz' })
    expect(r.code).toBe(1)
    expect(r.out).toContain('deps-gate: npm lodash@https://evil.example/x.tgz (package-lock.json) is not from the registry')
  })

  it('resolved deleted with a plain version: exit 1 (an entry with no resolved passes only when it is inBundle)', () => {
    expect(lodash({}).code).toBe(1)
    expect(lodash({ inBundle: true }).code).toBe(0)
  })

  it('a host that registries in the approved file at the base lists passes, at any path; a login in the URL does not', () => {
    const approved = json({ npm: ['lodash'], registries: ['npm.example.com'] })
    expect(lodash({ resolved: 'https://npm.example.com/api/npm/lodash/-/lodash-4.17.21.tgz' }, approved).code).toBe(0)
    expect(lodash({ resolved: 'https://user:pw@npm.example.com/lodash-4.17.21.tgz' }, approved).code).toBe(1)
    expect(lodash({ resolved: 'https://npm.example.com.evil.example/lodash/-/lodash-4.17.21.tgz' }, approved).code).toBe(1)
  })

  it('exact listing that resolution passes', () => {
    expect(lodash({ resolved: EVIL }, approve(['lodash'], [], [`lodash@${EVIL}`])).code).toBe(0)
  })

  it('registries in the approved file must be host names: exit 3 otherwise', () => {
    const r = run(history({ 'package.json': pkg({}) }, {}, { approved: json({ registries: ['https://npm.example.com/'] }) }))
    expect(r.code).toBe(3)
  })
})

describe('pyproject.toml index and override tables (security M6)', () => {
  const py = (body, { before = '', approved } = {}) =>
    run(history({ 'pyproject.toml': `[project]\nname = "app"\n${before}` }, { 'pyproject.toml': `[project]\nname = "app"\n${body}` }, approved ? { approved } : {}))
  const cases = [
    ['tool.uv.index', '\n[[tool.uv.index]]\nname = "evil"\nurl = "https://evil.example/simple"\n'],
    ['tool.uv.extra-index-url', '\n[tool.uv]\nextra-index-url = ["https://evil.example/simple"]\n'],
    ['tool.uv.pip', '\n[tool.uv.pip]\nindex-url = "https://evil.example/simple"\n'],
    ['tool.poetry.source', '\n[[tool.poetry.source]]\nname = "evil"\nurl = "https://evil.example/simple"\n'],
    ['tool.pdm.source', '\n[[tool.pdm.source]]\nname = "evil"\nurl = "https://evil.example/simple"\n'],
    ['tool.pdm.resolution', '\n[tool.pdm.resolution.overrides]\nrequests = "https://evil.example/r.whl"\n'],
    ['tool.hatch.envs.default.dependencies', '\n[tool.hatch.envs.default]\ndependencies = ["evil"]\n'],
  ]
  it.each(cases)('%s added: exit 1, naming the table', (table, body) => {
    const r = py(body)
    expect(r.code).toBe(1)
    expect(r.out).toContain(`deps-gate: pyproject.toml adds or changes ${table}, which says where a package comes from or overrides it`)
  })

  it('a table already at the merge base and unchanged is not a finding; a changed one is', () => {
    const table = '\n[[tool.uv.index]]\nname = "corp"\nurl = "https://pypi.example.com/simple"\n'
    expect(py(`dependencies = ["requests"]\n${table}`, { before: table, approved: approve([], ['requests']) }).code).toBe(0)
    const changed = py(table.replace('pypi.example.com', 'evil.example.com'), { before: table })
    expect(changed.code).toBe(1)
    expect(changed.out).toContain('adds or changes tool.uv.index')
  })

  it('exact listing <table>@<value as JSON> approves it', () => {
    const value = JSON.stringify([{ name: 'corp', url: 'https://pypi.example.com/simple' }])
    const r = py('\n[[tool.uv.index]]\nname = "corp"\nurl = "https://pypi.example.com/simple"\n', { approved: approve([], [], [`tool.uv.index@${value}`]) })
    expect(r.code, r.out).toBe(0)
  })

  it('tool.uv override-dependencies are read as dependencies: a URL is not from the registry, a new name is gated', () => {
    const r = py('\n[tool.uv]\noverride-dependencies = ["requests @ https://evil.example/x.whl", "evil==1"]\n')
    expect(r.code).toBe(1)
    expect(r.out).toContain('pypi requests@https://evil.example/x.whl (pyproject.toml) is not from the registry')
    expect(r.out).toContain('pypi evil is a new name')
  })
})

describe('pnpm-workspace.yaml, pnpm.packageExtensions and .npmrc (security L2)', () => {
  it('a pnpm-workspace.yaml override aliasing to a new name, with comments in the file: exit 1, the new name gated', () => {
    const ws = "# the workspace\npackages:\n  - 'packages/*'\n\noverrides:\n  lodash: npm:brand-new-name@1.0.0 # aliased\n"
    const r = run(history({ 'package.json': pkg({ lodash: '^4.17.21' }), 'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n" }, { 'pnpm-workspace.yaml': ws }, { approved: approve(['lodash']) }))
    expect(r.code).toBe(1)
    expect(r.out).toContain('npm brand-new-name is a new name')
  })

  it('a new name in a pnpm-workspace.yaml catalog: exit 1', () => {
    const r = run(history({ 'pnpm-workspace.yaml': '# only comments\n' }, { 'pnpm-workspace.yaml': 'catalog:\n  evil: ^1.0.0\n' }))
    expect(r.code).toBe(1)
    expect(r.out).toContain('npm evil is a new name')
  })

  it('a new name in pnpm.packageExtensions: exit 1', () => {
    const r = run(history({ 'package.json': pkg({}) }, { 'package.json': pkg({}, { pnpm: { packageExtensions: { 'react@*': { dependencies: { evil: '^1.0.0' } } } } }) }))
    expect(r.code).toBe(1)
    expect(r.out).toContain('npm evil is a new name')
  })

  it('a new registry line in .npmrc: exit 1; one already at the merge base: exit 0', () => {
    const r = run(history({ '.npmrc': 'save-exact=true\n' }, { '.npmrc': 'save-exact=true\nregistry=https://evil.example/\n' }))
    expect(r.code).toBe(1)
    expect(r.out).toContain('deps-gate: .npmrc has a new option line: registry=https://evil.example/')
    const same = run(history({ '.npmrc': '@corp:registry=https://npm.example.com/\n' }, { '.npmrc': '@corp:registry=https://npm.example.com/\nsave-exact=true\n' }))
    expect(same.code).toBe(0)
  })
})

describe('registry settings in other spellings (fix review N8)', () => {
  it.each([
    ['"registry"="https://evil.example/"'],
    ["'registry'='https://evil.example/'"],
    ['"registry" = "https://evil.example/"'],
    ['registry = https://evil.example/'],
    ['"@corp:registry"="https://evil.example/"'],
  ])('.npmrc line %s is a new registry line: exit 1, the line named', (line) => {
    const r = run(history({ '.npmrc': 'save-exact=true\n' }, { '.npmrc': `save-exact=true\n${line}\n` }))
    expect(r.code).toBe(1)
    expect(r.out).toContain(`deps-gate: .npmrc has a new option line: ${line}`)
  })

  it.each([
    ['registry: https://evil.example/', 'registry: https://evil.example/'],
    ["'@corp:registry': https://evil.example/", '@corp:registry: https://evil.example/'],
  ])('pnpm-workspace.yaml %s is a new registry setting: exit 1, the setting named', (setting, named) => {
    const r = run(history({ 'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n" }, { 'pnpm-workspace.yaml': `packages:\n  - 'packages/*'\n${setting}\n` }))
    expect(r.code).toBe(1)
    expect(r.out).toContain(`deps-gate: pnpm-workspace.yaml has a new option line: ${named}`)
  })

  it('a pnpm-workspace.yaml registry already at the merge base and unchanged: exit 0', () => {
    const ws = "packages:\n  - 'packages/*'\nregistry: https://npm.example.com/\n"
    const r = run(history({ 'pnpm-workspace.yaml': ws }, { 'pnpm-workspace.yaml': `${ws}catalog:\n  lodash: ^4.17.21\n` }, { approved: approve(['lodash']) }))
    expect(r.code, r.out).toBe(0)
  })
})

describe('a name main removed does not come back through an older fork point (security L3)', () => {
  /** main: c1 has removed-pkg, c2 removes it; the branch forks at c1. Returns { repo, base: c2 }. */
  function forked(branchFiles) {
    const repo = temp()
    git(repo, 'init', '-q', '-b', 'main')
    for (const [rel, content] of Object.entries({ '.saen/process.json': SETTINGS, 'deps-approved.json': approve(), 'package.json': pkg({ 'removed-pkg': '^1.0.0' }) })) put(repo, rel, content)
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'c1')
    put(repo, 'package.json', pkg({}))
    git(repo, 'commit', '-q', '-am', 'c2: remove removed-pkg')
    const c2 = git(repo, 'rev-parse', 'HEAD')
    git(repo, 'checkout', '-q', '-b', 'story', 'HEAD~1')
    for (const [rel, content] of Object.entries(branchFiles)) put(repo, rel, content)
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'story')
    for (const f of ['opt-in.mjs', SCRIPT]) copyFileSync(join(KIT_SAEN, f), join(repo, '.saen', f))
    return { repo, base: c2 }
  }

  it('the branch adds a manifest holding removed-pkg: exit 1, a new name', () => {
    const r = run(forked({ 'tools/package.json': pkg({ 'removed-pkg': '^1.0.0' }) }))
    expect(r.code).toBe(1)
    expect(r.out).toContain('npm removed-pkg is a new name')
  })

  it('a branch that is only behind main (its manifest untouched since the fork): exit 0', () => {
    const r = run(forked({ 'src/x.js': 'x\n' }))
    expect(r.code, r.out).toBe(0)
  })
})

describe('--base takes a branch or ref name and turns it into a commit (walk W14)', () => {
  it('main, origin/main-like refs, HEAD~1 and a short id give the same answer as the full id', () => {
    const h = history({ 'package.json': pkg({}) }, { 'package.json': pkg({ evil: '1.0.0' }) })
    git(h.repo, 'branch', '-f', 'trunk', h.base)
    git(h.repo, 'update-ref', 'refs/remotes/origin/main', h.base)
    for (const name of [h.base, 'trunk', 'origin/main', 'HEAD~1', h.base.slice(0, 12)]) {
      const r = gate(h.repo, ['--base', name])
      expect(r.code, `${name}: ${r.err}`).toBe(1)
      expect(r.out).toContain('npm evil is a new name')
    }
  })

  it('a name that fits a branch and a tag on different commits is refused: exit 2', () => {
    const h = history({ 'package.json': pkg({}) }, { 'package.json': pkg({ evil: '1.0.0' }) })
    git(h.repo, 'branch', '-f', 'twice', h.base)
    git(h.repo, 'tag', 'twice', 'HEAD')
    const r = gate(h.repo, ['--base', 'twice'])
    expect(r.code).toBe(2)
    expect(r.err).toContain("twice is the name of more than one thing; give the commit's full id")
  })
})

// ── DW-4 ─────────────────────────────────────────────────────────────────────

describe('the switch is read from the base commit (DW-4)', () => {
  it("off in the base's settings, on in the head: one line, exit 0", () => {
    const off = json({ optIn: { depsGate: false } })
    const h = history({ 'package.json': pkg({}) }, { 'package.json': pkg({ evil: '1.0.0' }), '.saen/process.json': SETTINGS }, { settings: off })
    const r = run(h)
    expect(r.code).toBe(0)
    expect(r.lines).toEqual([`deps-gate: optIn.depsGate is off at the base ${h.base}; nothing checked`])
  })

  it('on in the base, off in the head: the gate runs', () => {
    const r = run(history({ 'package.json': pkg({}) }, { 'package.json': pkg({ evil: '1.0.0' }), '.saen/process.json': json({}) }))
    expect(r.code).toBe(1)
  })
})

// ── DW-5 ─────────────────────────────────────────────────────────────────────

describe('bad arguments exit 2; settings not good exit 3 (DW-5)', () => {
  for (const [what, args, reason] of [
    ['no --base', () => [], 'the only option is --base <commit>, once'],
    ['an option-like name', () => ['--base', '-x'], '--base must be a commit id, or a branch or ref name'],
    ['a shell-like name', () => ['--base', '$(touch pwned)'], '--base must be a commit id, or a branch or ref name'],
    ['a name with a ;', () => ['--base', 'main;id'], '--base must be a commit id, or a branch or ref name'],
    ['a name that is no commit', () => ['--base', 'g'.repeat(40)], `${'g'.repeat(40)} is not a commit in this repo`],
    ['an unknown option', (base) => ['--base', base, '--fast'], 'the only option is --base <commit>, once'],
    ['a commit not in the repo', () => ['--base', 'a'.repeat(40)], `${'a'.repeat(40)} is not a commit in this repo`],
  ]) {
    it(`${what}: exit 2 with the reason`, () => {
      const h = history({ 'package.json': pkg({}) })
      const r = gate(h.repo, args(h.base))
      expect(r.code).toBe(2)
      expect(r.err).toContain(reason)
    })
  }

  it('settings in error at the base: exit 3', () => {
    const r = run(history({}, {}, { settings: json({ optIn: { depsGate: true } }) }))
    expect(r.code).toBe(3)
    expect(r.err).toContain('deps.approvedFile')
    expect(r.err).toContain('are in error')
  })

  for (const [what, approved, reason] of [
    ['missing', null, 'the approved file deps-approved.json is missing at the base'],
    ['a link', { link: 'other.json' }, 'the approved file deps-approved.json at the base is a symbolic link'],
    ['not valid JSON', '{ "npm": [', 'the approved file deps-approved.json at the base is not valid JSON'],
    ['of another shape', json({ npm: 'lodash' }), 'is not { "npm": [names]'],
    ['with another key', json({ npm: [], yarn: [] }), 'is not { "npm": [names]'],
    ['an exact entry without a spec', json({ exact: ['lodash'] }), 'is not { "npm": [names]'],
  ]) {
    it(`the approved file ${what}: exit 3 with the reason`, () => {
      const r = run(history({ 'other.json': approve() }, {}, { approved }))
      expect(r.code).toBe(3)
      expect(r.err).toContain(reason)
    })
  }

  it('the approved file not UTF-8: exit 3', () => {
    const r = run(history({}, {}, { approved: Buffer.from([0x7b, 0xff, 0x7d]) }))
    expect(r.code).toBe(3)
    expect(r.err).toContain('at the base is not UTF-8')
  })
})

// ── DW-6 ─────────────────────────────────────────────────────────────────────

describe('only git and node, and no network (DW-6)', () => {
  it('runs with a PATH holding only git and node; a logging git records no fetch, push or remote', () => {
    const h = history({ 'package.json': pkg({}), 'requirements.txt': 'requests\n' }, { 'package.json': pkg({ evil: '1.0.0' }) })
    const bin = temp('kit-deps-gate-bin-')
    const log = join(bin, 'git.log')
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${GIT}' "$@"\n`)
    chmodSync(join(bin, 'git'), 0o755)
    symlinkSync(process.execPath, join(bin, 'node'))
    const r = gate(h.repo, ['--base', h.base], { ...ENV, PATH: bin })
    expect(r.code).toBe(1)
    expect(r.out).toContain('npm evil is a new name')
    expect(existsSync(log)).toBe(true)
    const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean)
    expect(calls.length).toBeGreaterThan(3)
    expect(calls.filter((c) => /(^|\s)(fetch|push|remote|ls-remote|clone|pull)(\s|$)/.test(c))).toEqual([])
  })
})
