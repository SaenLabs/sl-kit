/**
 * process-kit-stop-server.test.mjs — story 112.6 DW-29: stop-server.mjs. The listener and the connected client are real
 * child processes, found read-only; the signal is a fake, and the children end when their stdin closes.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

let S
const children = []
beforeAll(async () => { S = await import(pathToFileURL(join(__dirname, '..', '..', 'kit', 'core', '.saen', 'stop-server.mjs')).href) })
afterAll(() => { for (const child of children) child.stdin.end() })

const start = async (code) => {
  const child = spawn(process.execPath, ['-e', `${code};process.stdin.on('end',()=>process.exit(0)).resume()`], { stdio: ['pipe', 'pipe', 'inherit'] })
  children.push(child)
  const [line] = await once(child.stdout, 'data')
  return { child, said: String(line).trim() }
}

function fake(extra = {}) {
  const f = { killed: [], out: [], err: [] }
  f.system = { ...S.SYSTEM, kill: (pid) => f.killed.push(pid), out: (t) => f.out.push(t), err: (t) => f.err.push(t), ...extra }
  return f
}
const has = (cmd) => !spawnSync(cmd, ['-v']).error

describe('DW-29 stop-server', () => {
  it.skipIf(!has('lsof') && !has('ss'))('signals only the listener, never the connected client', async () => {
    const server = await start("const s=require('net').createServer(()=>{});s.listen(0,'127.0.0.1',()=>console.log(s.address().port))")
    await start(`require('net').connect(${server.said},'127.0.0.1',()=>console.log('on'))`)
    const f = fake()
    expect(S.main([server.said], f.system)).toBe(0)
    expect(f.killed).toEqual([server.child.pid])
  })
  it('a port that is no number, no listener, and another user: exit 1, one line, nothing signalled', () => {
    const none = fake({ run: () => ({ status: 1, stdout: '' }) })
    for (const args of [['abc'], ['0'], ['70000'], [], ['80', '81'], ['5000']]) expect(S.main(args, none.system)).toBe(1)
    expect(none.err).toHaveLength(6)
    const other = fake({ run: () => ({ status: 0, stdout: '321\n' }), uidOf: () => 0, uid: 1000 })
    expect(S.main(['5000'], other.system)).toBe(1)
    expect(other.err.join('')).toContain("another user's")
    expect([...none.killed, ...other.killed]).toEqual([])
  })
  it('falls back to ss where lsof is missing', () => {
    const run = (cmd) => (cmd === 'lsof' ? { error: new Error('ENOENT') } : { status: 0, stdout: 'LISTEN 0 5 127.0.0.1:5000 0.0.0.0:* users:(("node",pid=55,fd=3))\nLISTEN 0 5 *:15000 *:* users:(("x",pid=66,fd=3))\n' })
    expect(S.listenersOn(5000, run)).toEqual([55])
  })
})
