/** process-kit-watchman-status.test.mjs — story 112.6 part b: the status file (DW-27, DW-28). */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const NOW = Date.parse('2026-12-10T10:00:00Z')
const MIN = 60_000
const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
const temp = (prefix) => { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); scratch.push(d); return d }

let A, S
beforeAll(async () => {
  const load = (name) => import(pathToFileURL(join(CORE, name)).href)
  ;[A, S] = await Promise.all([load('attention.mjs'), load('watchman-status.mjs')])
})

async function pass({ projects = true, broker = true, leases = [], queue = [] } = {}) {
  const state = temp('kit-ws-state-')
  const home = temp('kit-ws-home-')
  if (broker) mkdirSync(join(state, 'leases'), { mode: 0o700 })
  if (projects) {
    const folder = join(home, '.claude', 'projects', '-nowhere-app', 's', 'subagents')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'agent-abc.jsonl'), [{ type: 'user', timestamp: new Date(Date.now() - 20 * MIN).toISOString(), message: { content: 'Story: 112.6b' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Read', input: { file_path: `/x\u001b[31m${'y'.repeat(200)}` } }] } }].map((l) => JSON.stringify(l)).join('\n'))
  }
  const out = []
  const now = Date.now()
  const ctx = {
    now, flags: {}, findings: [], snap: { leases, queue, free: { cpu: 0 } }, mods: broker ? { broker: { snapshot: () => {} } } : {},
    repoSettings: () => ({}),
    system: { home: () => home, stateDir: () => state, uid: process.getuid(), out: (t) => out.push(t), err: (t) => out.push(t), listeners: () => [], git: () => ({ ok: false, text: '' }) },
    io: { ownDir: () => { mkdirSync(join(state, 'watchman'), { recursive: true }); return join(state, 'watchman') }, writeOwn: (d, n, t) => { writeFileSync(join(d, '.d'), t); renameSync(join(d, '.d'), join(d, n)) } },
  }
  await A.attention(ctx, new Map([['app', new Set(['/nowhere/app'])]]))
  const read = (epic) => readFileSync(join(state, 'check-records', 'attention', 'app', `${epic}-status.md`), 'utf8')
  return { state, read, now }
}

describe('DW-27 the status file', () => {
  it('lists the agent, the lease, the waiting run and the open items, escaped', async () => {
    const now = Date.now()
    const { read } = await pass({
      leases: [{ id: 'l', pid: 1, class: 'builder', what: 'unit tests', since: now - 9 * MIN, repo: 'app', worktree: '/nowhere/112.6b', cpu: { grant: 3 }, ends: new Date(now - MIN).toISOString() }],
      queue: [{ id: 'w', class: 'final', what: 'full run', repo: 'app', worktree: '/nowhere/112.6b', arrival: now - 4 * MIN }],
    })
    const text = read('112')
    expect(text).toMatch(/agent-abc \| 112\.6b \| Read /)
    expect(text).toMatch(/unit tests \| builder \| 3 \| 9 \|/)
    expect(text).toContain('full run | final | 4')
    expect(text).toContain('lease-overtime')
    expect(text).not.toContain('\u001b')
    expect(text).not.toContain('y'.repeat(81))
  })
  it('40 agents stay under 8 KB, and say how many rows were cut', () => {
    const agents = Array.from({ length: 40 }, (_, i) => ({ id: `agent-${i}`, story: '1.1', tool: 'Bash', target: 'z'.repeat(80), running: i, since: 1 }))
    const items = Array.from({ length: 40 }, (_, i) => ({ reason: 'agent-idle', story: '1.1', what: 'w'.repeat(80), recommend: 'r'.repeat(80), time: String(i) }))
    const text = S.statusText({ epic: '1', time: NOW, agents, leases: [], waits: [], items, unread: [] })
    expect(Buffer.byteLength(text)).toBeLessThan(8 * 1024)
    expect(text).toMatch(/\d+ older rows cut/)
    expect(text).toContain('## Agents (40)')
  })
})

describe('DW-28 a source that cannot be read', () => {
  it('no agent records: one not read line, no agent item', async () => {
    const { read } = await pass({ projects: false, leases: [{ id: 'l', class: 'builder', what: 't', since: Date.now(), repo: 'app', worktree: '/nowhere/112.6b', cpu: { grant: 1 } }] })
    expect(read('112').match(/not read: agent records/g)).toHaveLength(1)
  })
  it('no broker folder: one not read line and no broker item', async () => {
    const { read, state } = await pass({ broker: false })
    const text = read('112')
    expect(text).toContain('not read: broker folder')
    expect(text).toContain('## Open attention items (0)')
    expect(() => readFileSync(join(state, 'check-records', 'attention', 'app', '112.jsonl'))).toThrow()
  })
})
