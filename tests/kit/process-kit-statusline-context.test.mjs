/**
 * process-kit-statusline-context.test.mjs — story 112.8, DW-1: `kit/checkpoint/.saen/statusline-context.mjs` writes the
 * context file (C4) from the status line JSON.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lineOf, main, parseInput, writeContext } from '../../kit/checkpoint/.saen/statusline-context.mjs'

const SCRIPT = join(import.meta.dirname, '../../kit/checkpoint/.saen/statusline-context.mjs')
let dirs = []
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'kit-sl-ctx-')); dirs.push(d); return d }
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = [] })
const input = (over = {}) => JSON.stringify({
  session_id: 's1', context_window: { used_percentage: 41.2, total_input_tokens: 412000, ...over },
})

describe('statusline-context.mjs (DW-1)', () => {
  let base
  beforeEach(() => { base = join(temp(), 'state') })

  it('writes { time, tokens, percent } to context/<session>.json, mode 0600', async () => {
    const out = []
    expect(await main([], async () => input(), (t) => out.push(t), { SAEN_STATE_DIR: base })).toBe(0)
    const file = join(base, 'context', 's1.json')
    const got = JSON.parse(readFileSync(file, 'utf8'))
    expect(got.tokens).toBe(412000)
    expect(got.percent).toBe(41.2)
    expect(Math.abs(got.time - Date.now())).toBeLessThan(60_000)
    expect(lstatSync(file).mode & 0o777).toBe(0o600)
    expect(lstatSync(join(base, 'context')).mode & 0o777).toBe(0o700)
    expect(out).toEqual(['context 412k (41%)\n'])
  })

  it('--quiet prints nothing but still writes', async () => {
    const out = []
    await main(['--quiet'], async () => input(), (t) => out.push(t), { SAEN_STATE_DIR: base })
    expect(out).toEqual([])
    expect(readdirSync(join(base, 'context'))).toEqual(['s1.json'])
  })

  it('refuses a link as the file or the folder, and writes nothing through it', () => {
    const elsewhere = join(temp(), 'target.json')
    writeFileSync(elsewhere, 'keep')
    mkdirSync(join(base, 'context'), { recursive: true })
    symlinkSync(elsewhere, join(base, 'context', 's1.json'))
    expect(writeContext(base, { session: 's1', tokens: 1, percent: null })).toBe(false)
    expect(readFileSync(elsewhere, 'utf8')).toBe('keep')
    const other = join(temp(), 'state2')
    const real = temp()
    mkdirSync(other)
    symlinkSync(real, join(other, 'context'))
    expect(writeContext(other, { session: 's1', tokens: 1, percent: null })).toBe(false)
    expect(readdirSync(real)).toEqual([])
  })

  it('writes nothing for a bad session id, tokens or text, and still exits 0', async () => {
    for (const text of [
      input({ total_input_tokens: 1e12 }), input({ total_input_tokens: 'many' }), input({ total_input_tokens: -1 }),
      JSON.stringify({ session_id: '../x', context_window: { total_input_tokens: 5 } }), 'not json', '{}', '[]',
    ]) {
      expect(parseInput(text)).toBeNull()
      expect(await main([], async () => text, () => {}, { SAEN_STATE_DIR: base })).toBe(0)
    }
    expect(lstatSync(join(base, 'context'), { throwIfNoEntry: false })).toBeUndefined()
  })

  it('a missing or out-of-range percent is null', () => {
    expect(parseInput(input({ used_percentage: 400 })).percent).toBeNull()
    expect(lineOf({ tokens: 900, percent: null })).toBe('context 900')
  })

  it('runs as a script: stdin in, line out, exit 0', () => {
    const r = spawnSync('node', [SCRIPT], { input: input(), env: { ...process.env, SAEN_STATE_DIR: base }, encoding: 'utf8' })
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('context 412k (41%)\n')
    expect(JSON.parse(readFileSync(join(base, 'context', 's1.json'), 'utf8')).tokens).toBe(412000)
  })
})
