import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { keyOf, main } from '../../kit/core/.saen/test-db.mjs'
import { settingsAdvice } from '../../kit/core/.saen/settings-advice.mjs'
import { cleanup, makeRepo, rewriteConfig, scratch } from '../fixtures/cli/helpers.mjs'

afterEach(cleanup)

const LEDGER_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/

function rig({ hook = 'make-db {story}', branch = 'story/112.28-test-db', env = {}, dbStatus = 0, cmdStatus = 0, ledger = true } = {}) {
  const top = scratch('testdb-')
  mkdirSync(join(top, '.saen'), { recursive: true })
  const commands = hook === null ? {} : { storyDbUp: hook }
  writeFileSync(join(top, '.saen', 'process.json'), JSON.stringify({ commands, optIn: { runLedger: ledger } }))
  const calls = []
  const lines = []
  const errs = []
  const system = {
    cwd: () => top,
    env: () => env,
    top: () => top,
    branch: () => branch,
    spawn: (file, args, options) => {
      calls.push({ file, args, options })
      return { status: args[0]?.endsWith('run-ledger.mjs') ? dbStatus : cmdStatus }
    },
    out: (l) => lines.push(l),
    err: (l) => errs.push(l),
  }
  return { top, calls, lines, errs, system }
}

describe('test-db wrapper', () => {
  it('DW-1: key from --story, then the story branch, then the folder; always a legal ledger id', () => {
    expect(keyOf('7.2', 'story/1.1-x', 'dir')).toBe('7.2')
    expect(keyOf(null, 'story/112.28-test-db', 'dir')).toBe('112.28')
    expect(keyOf(null, 'story/12.3a-x', 'dir')).toBe('12.3a')
    expect(keyOf(null, 'main', 'my dir')).toBe('my-dir')
    expect(keyOf(null, '', '../x')).toBe('x')
    expect(keyOf(null, '', 'a'.repeat(100))).toHaveLength(64)
    for (const folder of ['../x', 'a b/c', '--odd', 'ok.name_1']) expect(keyOf(null, '', folder)).toMatch(LEDGER_ID)
  })

  it('DW-2: db-up from an argument list, then the command with SAEN_TEST_DB; exit code is the command', () => {
    const r = rig({ cmdStatus: 3 })
    expect(main(['run', '--', 'npx', 'vitest', 'run'], r.system)).toBe(3)
    expect(r.calls).toHaveLength(2)
    expect(r.calls[0].args.slice(1)).toEqual(['db-up', '--story', '112.28'])
    expect(r.calls[0].args[0].endsWith('run-ledger.mjs')).toBe(true)
    expect(r.calls[1]).toMatchObject({ file: 'npx', args: ['vitest', 'run'] })
    expect(r.calls[1].options.env.SAEN_TEST_DB).toBe('112.28')
    expect(r.lines).toEqual([])
  })

  it('DW-2: a failed db-up runs no command, exits 1 and says how to drop it', () => {
    const r = rig({ dbStatus: 1 })
    expect(main(['run', '--story', 'abc', '--', 'npm', 'test'], r.system)).toBe(1)
    expect(r.calls).toHaveLength(1)
    expect(r.errs.join('\n')).toContain('finish --story abc drops it')
  })

  it('DW-3: no storyDbUp: one line, the command runs without SAEN_TEST_DB', () => {
    const r = rig({ hook: null, cmdStatus: 0 })
    expect(main(['run', '--', 'npm', 'test'], r.system)).toBe(0)
    expect(r.lines).toEqual(["test-db: commands.storyDbUp is not set, so this runs on the repo's shared test database"])
    expect(r.calls).toHaveLength(1)
    expect(r.calls[0].file).toBe('npm')
    expect(r.calls[0].options.env.SAEN_TEST_DB).toBeUndefined()
  })

  it('F1: storyDbUp set and optIn.runLedger off: one line, the command runs on the shared database, no db-up', () => {
    const r = rig({ ledger: false, cmdStatus: 4 })
    expect(main(['run', '--', 'npm', 'test'], r.system)).toBe(4)
    expect(r.lines).toEqual(["test-db: optIn.runLedger is off (db-up needs the run ledger), so this runs on the repo's shared test database"])
    expect(r.calls).toHaveLength(1)
    expect(r.calls[0].file).toBe('npm')
    expect(r.calls[0].options.env.SAEN_TEST_DB).toBeUndefined()
  })

  it('H4: started through a linked folder it runs the command and keeps its exit code', () => {
    const top = scratch('testdb-link-')
    const link = join(scratch('link-'), 'kit')
    symlinkSync(join(import.meta.dirname, '../../kit/core/.saen'), link)
    const r = spawnSync(process.execPath, [join(link, 'test-db.mjs'), 'run', '--', 'sh', '-c', 'exit 7'], { cwd: top, encoding: 'utf8' })
    expect(r.status).toBe(7)
  })

  it('DW-4: {port} comes from SAEN_PORT, else exit 2 naming --ports 1', () => {
    const ok = rig({ hook: 'up {story} {port}', env: { SAEN_PORT: '4411' } })
    expect(main(['run', '--', 'true'], ok.system)).toBe(0)
    expect(ok.calls[0].args.slice(1)).toEqual(['db-up', '--story', '112.28', '--port', '4411'])
    const none = rig({ hook: 'up {story} {port}' })
    expect(main(['run', '--', 'true'], none.system)).toBe(2)
    expect(none.calls).toHaveLength(0)
    expect(none.errs.join('\n')).toContain('--ports 1')
  })

  it('DW-5: inside a broker lease it only uses the lease environment; it names no lease or broker name', () => {
    const r = rig({ env: { SAEN_PORT: '4411', SAEN_PORTS: '4411' } })
    expect(main(['run', '--', 'true'], r.system)).toBe(0)
    expect(r.calls[1].options.env.SAEN_PORT).toBe('4411')
    const source = readFileSync(join(import.meta.dirname, '../../kit/core/.saen/test-db.mjs'), 'utf8')
    expect(source).not.toMatch(/broker\.mjs['"]|--needs/)
  })

  it('wrong calls exit 2', () => {
    const r = rig()
    expect(main([], r.system)).toBe(2)
    expect(main(['run', 'npm'], r.system)).toBe(2)
    expect(main(['run', '--'], r.system)).toBe(2)
    expect(main(['run', '--story', '--', 'x'], r.system)).toBe(2)
  })

  it('DW-7: stays under 200 lines and copies no ledger code', () => {
    const source = readFileSync(join(import.meta.dirname, '../../kit/core/.saen/test-db.mjs'), 'utf8')
    expect(source.split('\n').length).toBeLessThan(200)
    expect(source).not.toMatch(/story-db\.jsonl|appendLine|randomUUID/)
  })
})

describe('settings advice row for the test database', () => {
  const row = (lines) => lines.filter((l) => l.startsWith('commands.storyDbUp'))
  it('DW-6: unit commands set and storyDbUp not set says the database is shared', () => {
    const repo = makeRepo(['core'])
    rewriteConfig(repo, (c) => { c.commands = { ...c.commands, unitShared: 'x' } })
    expect(row(settingsAdvice(repo))).toHaveLength(1)
    expect(row(settingsAdvice(repo))[0]).toContain('share one test database')
    rewriteConfig(repo, (c) => { c.commands.storyDbUp = 'make-db {story}' })
    expect(row(settingsAdvice(repo))).toHaveLength(0)
  })

  it('DW-6: no unit commands gives no row; settingsSilenced silences it', () => {
    const repo = makeRepo(['core'])
    expect(row(settingsAdvice(repo))).toHaveLength(0)
    rewriteConfig(repo, (c) => {
      c.commands = { ...c.commands, unitAll: 'x' }
      c.settingsSilenced = { 'commands.storyDbUp': 'this repo has no database' }
    })
    const lines = settingsAdvice(repo)
    expect(row(lines)).toHaveLength(0)
    expect(lines.some((l) => l.startsWith('settings silenced:') && l.includes('commands.storyDbUp'))).toBe(true)
  })
})
