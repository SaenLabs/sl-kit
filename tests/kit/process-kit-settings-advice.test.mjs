import { describe, it, expect, afterEach } from 'vitest'
import { symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { ADVICE, main, settingsAdvice } from '../../kit/core/.saen/settings-advice.mjs'
import { processCommand } from '../../src/commands/process.mjs'
import { cleanup, makeRepo, rewriteConfig, scratch } from '../fixtures/cli/helpers.mjs'

afterEach(cleanup)

const KEYS = ADVICE.map(([k]) => k)
const ALL_SET = () => ({
  commands: { unitAll: 'a', unitShared: 'b', checksForChange: 'c', runChecks: 'd', failureList: 'e', keyChecks: 'f', skipList: 'g', storyDbUp: 'i', ruleUnits: 'j' },
  optIn: { runLedger: true }, // the storyDbUp row needs the run ledger on
  fullCheck: { only: 'h' },
  watchman: { enabled: true }, // 112.6: the advice also names a watchman that is off
})
const REASON = 'this repo has no browser tests'

function repoWith(patch) {
  const repo = makeRepo(['core'])
  rewriteConfig(repo, patch)
  return repo
}

describe('settings advice', () => {
  it('DW-1: names each of the eight keys when it alone is missing, with its cost', () => {
    expect(KEYS).toEqual([
      'commands.unitAll', 'commands.unitShared', 'commands.checksForChange', 'commands.runChecks',
      'commands.failureList', 'commands.keyChecks', 'commands.skipList', 'fullCheck.only',
    ])
    for (const key of KEYS) {
      const [group, name] = key.split('.')
      const repo = repoWith((c) => Object.assign(c, ALL_SET(), { [group]: { ...ALL_SET()[group] } }) && delete c[group][name])
      const lines = settingsAdvice(repo)
      expect(lines).toHaveLength(1)
      expect(lines[0].startsWith(`${key} is not set: `)).toBe(true)
    }
    const repo = repoWith(() => {})
    expect(settingsAdvice(repo).find((l) => l.startsWith('commands.failureList'))).toBe(
      'commands.failureList is not set: one failed check costs a whole new full run',
    )
  })

  it('DW-2: sync prints the lines after its result and keeps exit 0', () => {
    const repo = repoWith(() => {})
    const lines = []
    const code = processCommand(['sync'], { cwd: repo, home: () => scratch('home-'), out: (l) => lines.push(l) })
    expect(code).toBe(0)
    const at = lines.findIndex((l) => / changed$/.test(l))
    expect(at).toBeGreaterThanOrEqual(0)
    expect(lines.slice(at + 1).filter((l) => l.includes(' is not set: '))).toHaveLength(8)
  })

  it('DW-3: a silenced setting is said once, in short form, with the reason in the file', () => {
    const repo = repoWith((c) => Object.assign(c, ALL_SET(), { settingsSilenced: { 'fullCheck.only': REASON } }) && delete c.fullCheck.only)
    expect(settingsAdvice(repo)).toEqual(['settings silenced: fullCheck.only'])
    const short = repoWith((c) => Object.assign(c, ALL_SET(), { settingsSilenced: { 'fullCheck.only': 'short' } }) && delete c.fullCheck.only)
    expect(settingsAdvice(short)).toHaveLength(1)
    expect(settingsAdvice(short)[0]).toContain('fullCheck.only is not set')
  })

  it('DW-4: all set prints no line', () => {
    const repo = repoWith((c) => Object.assign(c, ALL_SET()))
    expect(settingsAdvice(repo)).toEqual([])
    const lines = []
    expect(main([], { cwd: () => repo, out: (l) => lines.push(l) })).toBe(0)
    expect(lines).toEqual([])
  })

  it('break-it: a settings file in error or missing gives no advice', () => {
    const repo = makeRepo(['core'])
    writeFileSync(join(repo, '.saen/process.json'), '{ not json')
    expect(settingsAdvice(repo)).toEqual([])
    expect(settingsAdvice(scratch())).toEqual([])
  })

  it('F3: commands.ruleUnits not set is named by the sync advice, and can be silenced', () => {
    const repo = repoWith((c) => Object.assign(c, ALL_SET()) && delete c.commands.ruleUnits)
    const lines = settingsAdvice(repo)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^commands\.ruleUnits is not set, so /)
    const quiet = repoWith((c) => Object.assign(c, ALL_SET(), { settingsSilenced: { 'commands.ruleUnits': REASON } }) && delete c.commands.ruleUnits)
    expect(settingsAdvice(quiet)).toEqual(['settings silenced: commands.ruleUnits'])
  })

  it('F1: commands.storyDbUp set with optIn.runLedger off says the database is the shared one', () => {
    const repo = repoWith((c) => Object.assign(c, ALL_SET(), { optIn: { ...c.optIn, runLedger: false } }))
    const lines = settingsAdvice(repo)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^optIn\.runLedger is off, so commands\.storyDbUp makes no database/)
  })

  it('H4: started through a linked folder it still runs and prints the advice', () => {
    const repo = repoWith(() => {})
    const link = join(scratch('link-'), 'kit')
    symlinkSync(join(import.meta.dirname, '../../kit/core/.saen'), link)
    const r = spawnSync(process.execPath, [join(link, 'settings-advice.mjs')], { cwd: repo, encoding: 'utf8' })
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('commands.failureList is not set')
  })
})
