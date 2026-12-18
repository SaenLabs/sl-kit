/** 117.3: the driver keeps the Mac awake (drive-mac.mjs) with a fake spawn: nothing real is started. */
import { describe, it, expect } from 'vitest'
import { EventEmitter } from 'node:events'
import { awake, MISSING } from '../../kit/core/.saen/drive-mac.mjs'

function rig(platform, { throws = false } = {}) {
  const calls = []
  const out = []
  const child = Object.assign(new EventEmitter(), { unref: () => calls.push('unref') })
  const spawn = (file, args, options) => {
    if (throws) throw new Error('spawn broke')
    calls.push({ file, args, options })
    return child
  }
  return { system: { platform, spawn, out: (line) => out.push(line) }, calls, out, child }
}

describe('drive-mac.mjs: caffeinate for the keeper', () => {
  it('on darwin it starts caffeinate with the keeper pid, list arguments, no shell, detached', () => {
    const r = rig('darwin')
    expect(awake(r.system, 4242)).toEqual({ started: true, line: null })
    expect(r.calls[0]).toEqual({ file: '/usr/bin/caffeinate', args: ['-is', '-w', '4242'], options: { detached: true, stdio: 'ignore' } })
    expect(r.calls[0].options.shell).toBeUndefined()
    expect(r.calls).toContain('unref')
    expect(r.out).toEqual([])
  })
  it('on linux it starts nothing and says nothing', () => {
    const r = rig('linux')
    expect(awake(r.system, 4242)).toEqual({ started: false, line: null })
    expect(r.calls).toEqual([])
    expect(r.out).toEqual([])
  })
  it('a missing caffeinate (spawn error event) prints one line and does not throw', () => {
    const r = rig('darwin')
    awake(r.system, 1)
    expect(() => { r.child.emit('error', new Error('ENOENT')); r.child.emit('error', new Error('ENOENT')) }).not.toThrow()
    expect(r.out).toEqual([MISSING])
    expect(MISSING).toMatch(/^drive: caffeinate is not available/)
  })
  it('a non-zero early exit prints the line once; a clean exit prints nothing', () => {
    const r = rig('darwin')
    awake(r.system, 1)
    r.child.emit('exit', 1)
    r.child.emit('error', new Error('late'))
    expect(r.out).toEqual([MISSING])
    const ok = rig('darwin')
    awake(ok.system, 1)
    ok.child.emit('exit', 0)
    expect(ok.out).toEqual([])
  })
  it('a spawn that throws returns the line and never throws', () => {
    const r = rig('darwin', { throws: true })
    expect(awake(r.system, 1)).toEqual({ started: false, line: MISSING })
    expect(r.out).toEqual([MISSING])
  })
})
