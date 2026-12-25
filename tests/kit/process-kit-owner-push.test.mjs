/**
 * process-kit-owner-push.test.mjs — story 112.38: the guard's kill line names the safe stop, and a refusal only the
 * owner can pass asks the session to send the owner one push (alerts.ownerPush). The kit sends nothing itself.
 * The hook cases run the real command guard from a throwaway repo that holds the core and guard layers.
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const KIT = join(__dirname, '..', '..', 'kit')
const LAYERS = [join(KIT, 'core', '.saen'), join(KIT, 'guard', '.saen')]
const PUSH = 'Send the owner one push notification now if this session has a tool for it, naming what waits, once for each wait, with no private text.'
const AWAY = 'Only the owner can pass this. Tell the owner in your next message with this line, then go on with the stories that are not blocked. Do not set SAEN_GUARD_OVERRIDE for the owner.'
const MAIN = 'command-guard: pushing to main or master is not allowed. Push a feature branch and open a PR.'

let root
let lease
beforeAll(async () => {
  lease = await import(join(KIT, 'core', '.saen', 'require-lease.mjs'))
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-owner-push-')))
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** A repo with the two layers; settings: the alerts group of .saen/process.json, or none. */
function repoWith(name, alerts) {
  const repo = join(root, name)
  mkdirSync(join(repo, '.saen'), { recursive: true })
  for (const dir of LAYERS) for (const file of readdirSync(dir).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(dir, file), join(repo, '.saen', file))
  writeFileSync(join(repo, '.saen', 'process.json'), JSON.stringify({ schemaVersion: 1, layers: ['core', 'guard'], ...(alerts ? { alerts } : {}) }))
  spawnSync('git', ['init', '-q'], { cwd: repo })
  return repo
}
const guard = (repo, command) => {
  const env = { ...process.env, SAEN_STATE_DIR: join(root, 'state') }
  for (const name of ['SAEN_GUARD_OVERRIDE', 'SAEN_LEASE', 'CLAUDE_PROJECT_DIR']) delete env[name]
  return spawnSync(process.execPath, [join(repo, '.saen', 'command-guard.mjs')], { cwd: repo, env, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: repo }) })
}

describe('DW-1: the kill line', () => {
  it('names the kit\'s stop script and kill <pid>, not lsof; a kill by name is still refused', () => {
    const got = guard(repoWith('kill'), 'killall node')
    expect(got.status).toBe(2)
    expect(got.stderr).toBe('command-guard: stop processes by PID or port: node .saen/stop-server.mjs <port>, kill <pid> or pkill -P <pid>. A name or pattern also matches other sessions. An alert is not permission to stop a process: stop only what you started.\n')
  })
})

describe('DW-2: the push ask on a refusal only the owner can pass', () => {
  it.each([['no alerts group', undefined], ['ownerPush true', { ownerPush: true }]])('a push to main asks once (%s)', (name, alerts) => {
    const got = guard(repoWith(name.replace(/ /g, '-'), alerts), 'git push origin main')
    expect([got.status, got.stderr]).toEqual([2, `${MAIN}\n${PUSH}\n${AWAY}\n`])
    expect(got.stderr.split('\n')[0]).toBe(MAIN) // the ask never moves the line that says why
  })

  it('ownerPush false: no ask', () => {
    const got = guard(repoWith('off', { ownerPush: false }), 'git push origin main')
    expect([got.status, got.stderr]).toEqual([2, `${MAIN}\n${AWAY}\n`])
  })

  it('a refusal anyone may pass has no ask', () => {
    expect(guard(repoWith('force'), 'git push --force origin story/1-a').stderr).not.toContain(PUSH)
  })

  it('ownerAway puts the ask before the owner-away words, by the setting of the folder given', () => {
    const [on, off] = [repoWith('away-on'), repoWith('away-off', { ownerPush: false })]
    expect(lease.ownerAway('not approved.', on)).toBe(`not approved.\n${PUSH}\n${AWAY}`)
    expect(lease.ownerAway('not approved.', off)).toBe(`not approved.\n${AWAY}`)
    expect(lease.ownerAwayIn(lease.ownerAway('', on))).toBe(true)
  })
})

describe('DW-3 and DW-4: nothing is sent, and the files keep their size', () => {
  const read = (...path) => readFileSync(join(KIT, ...path), 'utf8')
  it('no network module or call in the two files that hold the words', () => {
    for (const text of [read('core', '.saen', 'require-lease.mjs'), read('guard', '.saen', 'guard-timing.mjs')]) {
      expect(text).not.toMatch(/node:(http|https|net|dgram|tls|dns)|\bfetch\(|https?:\/\//)
    }
  })

  it('command-guard.mjs 1695 lines; require-lease.mjs and approvals-guard.mjs at most 500', () => {
    const lines = (...path) => read(...path).split('\n').length - 1
    expect(lines('guard', '.saen', 'command-guard.mjs')).toBe(1695)
    expect(lines('core', '.saen', 'require-lease.mjs')).toBeLessThanOrEqual(500)
    expect(lines('guard', '.saen', 'approvals-guard.mjs')).toBeLessThanOrEqual(500)
  })
})
