import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CHECK_MJS, KIT_A, PKG, baseConfig } from '../fixtures/cli/helpers.mjs'

// Story 100.4: the package as npm ships it. The tarball holds only the command
// (bin/, src/), the kit (kit/), README.md, LICENSE and package.json; the command
// has no dependency; and the tarball, run with npx in a throwaway git repo,
// installs the kit and passes its own check. The run uses a copy of this package
// whose kit/ is the fixture kit A, so it needs neither the network nor this repo's
// kit/. npm gets its own empty cache folder, so nothing of the user's is read or written.

const ALLOWED_TOP = new Set(['bin', 'src', 'kit', 'README.md', 'LICENSE', 'package.json'])
const VERSION = JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8')).version
const TARBALL = `saenlabs-kit-${VERSION}.tgz`

const made = []
const temp = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  made.push(dir)
  return dir
}
afterAll(() => {
  while (made.length) rmSync(made.pop(), { recursive: true, force: true })
})

let npmCache
const npmEnv = () => ({
  ...process.env,
  npm_config_cache: npmCache,
  npm_config_update_notifier: 'false',
  npm_config_fund: 'false',
  npm_config_audit: 'false',
  npm_config_yes: 'true',
})
const npm = (args, cwd) => spawnSync('npm', args, { cwd, env: npmEnv(), encoding: 'utf8', shell: process.platform === 'win32' })
const npx = (args, cwd) => spawnSync('npx', args, { cwd, env: npmEnv(), encoding: 'utf8', shell: process.platform === 'win32' })

/** The paths `npm pack` would put in the tarball of the package at `dir`. */
function packedPaths(dir) {
  const r = npm(['pack', '--dry-run', '--json', '--ignore-scripts'], dir)
  expect(r.status, r.stderr).toBe(0)
  const [info] = JSON.parse(r.stdout)
  return info.files.map((f) => f.path).sort()
}

beforeAll(() => {
  npmCache = temp('saenlabs-kit-npm-cache-')
})

describe('the package (DW-1, DW-4)', () => {
  it('npm pack lists only bin/, src/, kit/, README.md, LICENSE and package.json', () => {
    const paths = packedPaths(PKG)
    const outside = paths.filter((p) => !ALLOWED_TOP.has(p.split('/')[0]))
    expect(outside).toEqual([])
    for (const p of ['package.json', 'README.md', 'LICENSE', 'bin/saenlabs-kit.mjs', 'src/commands/process.mjs']) {
      expect(paths, p).toContain(p)
    }
    expect(paths.filter((p) => /(^|\/)(tests?|fixtures|scripts|\.github|node_modules)\//.test(p))).toEqual([])
  })

  it.skipIf(!existsSync(join(PKG, 'kit', 'kit.json')))("npm pack takes this repo's kit/ whole", () => {
    expect(packedPaths(PKG)).toContain('kit/kit.json')
  })

  // The CLI tests run the kit's dependency-free check script from a copy next to the
  // fixtures, so they do not need kit/; once kit/ is here the copy must equal it.
  const KIT_CHECK = join(PKG, 'kit', 'core', '.saen', 'process-kit-check.mjs')
  it.skipIf(!existsSync(KIT_CHECK))("the tests' copy of process-kit-check.mjs equals the kit's", () => {
    expect(readFileSync(CHECK_MJS, 'utf8')).toBe(readFileSync(KIT_CHECK, 'utf8'))
  })

  it('the command has no runtime dependency', () => {
    const pkg = JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8'))
    for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies']) {
      expect(pkg[key], key).toBeUndefined()
    }
    const r = npm(['ls', '--omit=dev', '--json'], PKG)
    expect(r.status, r.stderr).toBe(0)
    expect(JSON.parse(r.stdout).dependencies ?? {}).toEqual({})
    expect(pkg.bin).toEqual({ 'saenlabs-kit': 'bin/saenlabs-kit.mjs' })
  })
})

describe('the packed command, with fixture kit A as its kit (DW-2, DW-4)', () => {
  let pkgCopy
  let tarball
  const bin = (args, cwd) => spawnSync(process.execPath, [join(pkgCopy, 'bin', 'saenlabs-kit.mjs'), ...args], { cwd, encoding: 'utf8' })

  /** A throwaway git repo with a .saen/process.json taking `layers`. */
  function gitRepo(layers) {
    const repo = temp('saenlabs-kit-repo-')
    expect(spawnSync('git', ['init', '-q'], { cwd: repo }).status).toBe(0)
    mkdirSync(join(repo, '.saen'))
    writeFileSync(join(repo, '.saen', 'process.json'), `${JSON.stringify(baseConfig(layers), null, 2)}\n`)
    return repo
  }

  beforeAll(() => {
    pkgCopy = temp('saenlabs-kit-pkg-')
    for (const p of ['bin', 'src', 'package.json', 'README.md', 'LICENSE']) cpSync(join(PKG, p), join(pkgCopy, p), { recursive: true })
    cpSync(KIT_A, join(pkgCopy, 'kit'), { recursive: true })
    const out = temp('saenlabs-kit-tgz-')
    const r = npm(['pack', '--ignore-scripts', '--pack-destination', out], pkgCopy)
    expect(r.status, r.stderr).toBe(0)
    tarball = join(out, TARBALL)
    expect(existsSync(tarball), r.stdout).toBe(true)
  }, 120_000)

  it(`npx ./${TARBALL} sync installs the kit in a throwaway git repo, and check passes`, () => {
    const repo = gitRepo(['core', 'checkpoint'])
    cpSync(tarball, join(repo, TARBALL))
    const synced = npx([`./${TARBALL}`, 'sync'], repo)
    expect(synced.status, synced.stderr).toBe(0)
    expect(synced.stdout).toContain('add docs/WORKFLOW.md')
    expect(synced.stdout).toMatch(/^\d+ changed$/m)
    for (const p of ['docs/WORKFLOW.md', '.claude/skills/old-sync-it/SKILL.md', '.saen/process-kit.lock.json']) {
      expect(existsSync(join(repo, p)), p).toBe(true)
    }
    const checked = npx([`./${TARBALL}`, 'check'], repo)
    expect(checked.status, checked.stdout + checked.stderr).toBe(0)
    expect(checked.stdout).toMatch(/^ok: /m)
  }, 120_000)

  it('sync --dry-run, check, status, and the exit codes 1 and 2 with their messages', () => {
    const repo = gitRepo(['core'])
    const dry = bin(['sync', '--dry-run'], repo)
    expect(dry.status, dry.stderr).toBe(0)
    expect(dry.stdout).toMatch(/would change \(dry run, nothing written\)/)
    expect(existsSync(join(repo, 'docs'))).toBe(false)

    expect(bin(['sync'], repo).status).toBe(0)
    expect(bin(['check'], repo).status).toBe(0)
    const status = bin(['status'], repo)
    expect(status.status, status.stderr).toBe(0)
    expect(status.stdout).toMatch(/^\.  kit 1\.0\.0  layers core/)

    writeFileSync(join(repo, 'docs', 'WORKFLOW.md'), 'edited\n')
    const drift = bin(['check'], repo)
    expect(drift.status).toBe(1)
    expect(drift.stdout).toContain('docs/WORKFLOW.md')
    const refused = bin(['sync'], repo)
    expect(refused.status).toBe(1)
    expect(refused.stdout).toContain('refused: docs/WORKFLOW.md was edited locally; --force overwrites it')
    expect(bin(['sync', '--force'], repo).status).toBe(0)

    const unknown = bin(['sync', '--nope'], repo)
    expect(unknown.status).toBe(2)
    expect(unknown.stderr.trim()).toBe('error: unknown flag "--nope" (try: saenlabs-kit --help)')
    const sub = bin(['nope'], repo)
    expect(sub.status).toBe(2)
    expect(sub.stderr.trim()).toBe('error: unknown `saenlabs-kit` subcommand "nope" (try: saenlabs-kit --help)')
    const noSettings = bin(['sync'], temp('saenlabs-kit-empty-'))
    expect(noSettings.status).toBe(1)
    expect(noSettings.stderr).toContain('.saen/process.json')
  })

  it('a carried kit without .saen/hooks.mjs: sync, check and status run, and sync says the hooks were not checked', () => {
    expect(existsSync(join(pkgCopy, 'kit', 'core', '.saen', 'hooks.mjs'))).toBe(false)
    const repo = gitRepo(['core'])
    const synced = bin(['sync'], repo)
    expect(synced.status, synced.stderr).toBe(0)
    expect(synced.stdout.split('\n')).toContain('hooks: not checked (the kit has no .saen/hooks.mjs)')
    expect(synced.stderr).toBe('')
    const viaFlag = bin(['sync', '--kit', KIT_A], repo)
    expect(viaFlag.status, viaFlag.stderr).toBe(0)
    expect(viaFlag.stdout.split('\n')).toContain('hooks: not checked (the kit has no .saen/hooks.mjs)')
    for (const cmd of ['check', 'status']) {
      const r = bin([cmd], repo)
      expect(r.status, r.stderr).toBe(0)
      expect(r.stdout).not.toContain('hooks:')
    }
  })

  it('sync --kit <dir> takes the kit from that folder; a broken bundled kit is exit 2', () => {
    const repo = gitRepo(['core'])
    const viaFlag = bin(['sync', '--kit', KIT_A], repo)
    expect(viaFlag.status, viaFlag.stderr).toBe(0)
    rmSync(join(pkgCopy, 'kit', 'core', 'docs', 'WORKFLOW.md'))
    try {
      const broken = bin(['check'], repo)
      expect(broken.status).toBe(2)
      expect(broken.stderr).toContain('the process kit this saenlabs-kit carries cannot be used')
      expect(broken.stderr).toContain('reinstall saenlabs-kit')
    } finally {
      cpSync(join(KIT_A, 'core', 'docs', 'WORKFLOW.md'), join(pkgCopy, 'kit', 'core', 'docs', 'WORKFLOW.md'))
    }
  })
})
