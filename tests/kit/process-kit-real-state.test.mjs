/**
 * process-kit-real-state.test.mjs — the check that four kit test files make of the real `~/.saen-kit`
 * (tests/fixtures/kit/real-state.mjs): nothing there may belong to the test's own temporary folders.
 *
 * The folder checked here is a real-looking one in a temporary folder, never the real one. A real check or story
 * can change the real folder while the tests run, so the old check, which compared the whole folder with how
 * it was, failed then. This one fails only when a test wrote there.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { REAL_STATE, tracesOf } from '../fixtures/kit/real-state.mjs'

const SCRIPT = join(__dirname, '..', '..', 'kit', 'core', '.saen', 'run-ledger.mjs')

const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
function temp(prefix = 'kit-real-state-') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(dir)
  return dir
}

const line = (value) => `${JSON.stringify(value)}\n`
const sha = (text) => createHash('sha256').update(text).digest('hex')

/** A state folder as a user's looks: a ledger line and a full-check run of another repo, `other`. */
function realLooking(other) {
  const state = join(temp(), '.saen-kit')
  mkdirSync(join(state, 'checks', sha(`${other}/.git`), 'run-1'), { recursive: true, mode: 0o700 })
  chmodSync(state, 0o700) // as the scripts require
  writeFileSync(join(state, 'run-ledger.jsonl'), line({ id: 'a', repo: `${other}/.git`, story: '1.1' }), { mode: 0o600 })
  writeFileSync(join(state, 'checks', sha(`${other}/.git`), 'run-1', 'record'), line({ top: other }), { mode: 0o600 })
  return state
}

describe('the real state folder: only what belongs to the test counts', () => {
  it('is the .saen-kit of the home in the user record, which this file never writes', () => {
    expect(REAL_STATE).toBe(join(userInfo().homedir, '.saen-kit'))
  })

  it('a missing folder, and a folder of other repos only, hold nothing of the test', () => {
    const own = temp()
    expect(tracesOf(join(temp(), '.saen-kit'), [own])).toEqual([])
    expect(tracesOf(realLooking(temp()), [own])).toEqual([])
  })

  it('a folder that another check or story changes while the tests run still passes', () => {
    const own = temp()
    const other = temp()
    const state = realLooking(other)
    const before = readFileSync(join(state, 'run-ledger.jsonl'))
    appendFileSync(join(state, 'run-ledger.jsonl'), line({ closed: 'a' }))
    mkdirSync(join(state, 'checks', sha('/elsewhere/.git'), 'run-2'), { recursive: true })
    writeFileSync(join(state, 'checks', sha('/elsewhere/.git'), 'run-2', 'record'), line({ top: '/elsewhere' }))
    rmSync(join(state, 'checks', sha(`${other}/.git`)), { recursive: true })
    expect(readFileSync(join(state, 'run-ledger.jsonl')), 'control: the folder changed').not.toEqual(before)
    expect(tracesOf(state, [own])).toEqual([])
  })

  it('a ledger line or a checks/ file that names one of the test folders is found, by place only', () => {
    const own = temp()
    const state = realLooking(temp())
    appendFileSync(join(state, 'run-ledger.jsonl'), line({ id: 'b', repo: join(own, 'repo', '.git'), story: '9.9' }))
    const run = join('checks', sha(join(own, 'repo', '.git')), 'run-3')
    mkdirSync(join(state, run), { recursive: true })
    writeFileSync(join(state, run, 'record'), line({ top: join(own, 'repo') }))
    expect(tracesOf(state, [own])).toEqual(['run-ledger.jsonl line 2', join(run, 'record')])
    // only the folders given count
    expect(tracesOf(state, [temp()])).toEqual([])
  })

  it('a link is not followed, and a name that JSON escapes is still found', () => {
    const own = temp('kit-real-state-"q"-')
    const state = realLooking(temp())
    const outside = join(temp(), 'outside')
    writeFileSync(outside, line({ top: own }))
    symlinkSync(outside, join(state, 'checks', 'link'))
    expect(tracesOf(state, [own])).toEqual([])
    appendFileSync(join(state, 'run-ledger.jsonl'), line({ repo: own }))
    expect(readFileSync(join(state, 'run-ledger.jsonl'), 'utf8'), 'control: JSON escapes the quote').toContain('\\"q\\"')
    expect(tracesOf(state, [own])).toEqual(['run-ledger.jsonl line 2'])
  })

  it('what run-ledger.mjs itself writes for a test repo is found', () => {
    const repo = temp()
    expect(spawnSync('git', ['init', '-q', repo]).status).toBe(0)
    mkdirSync(join(repo, '.saen'))
    writeFileSync(join(repo, '.saen', 'process.json'), JSON.stringify({ optIn: { runLedger: true } }))
    const state = realLooking(temp())
    const env = { PATH: process.env.PATH ?? '', HOME: repo, TMPDIR: tmpdir(), SAEN_STATE_DIR: state }
    const r = spawnSync(process.execPath, [SCRIPT, 'run', '--story', '1.1', '--kind', 'dev', '--', 'true'], { cwd: repo, env, encoding: 'utf8' })
    expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: '' })
    expect(tracesOf(state, [repo])).toEqual(['run-ledger.jsonl line 2'])
  })
})
