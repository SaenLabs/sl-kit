// make-budget-fixture.mjs: builds, in a temporary folder, the large fixture the speed-budget tests time the
// approvals check on: a git repo whose epic links many mockups, and a session log of a given size.
//
// Nothing it makes is ever committed. Each call makes a new folder under the system temp folder named with the
// fixed prefix PREFIX, and the caller removes it with `fixture.remove()`. A call first removes the folders of that
// prefix an earlier, stopped run left. The log is written as a few repeated blocks of real log lines; the owner's
// records (typed messages shaped as approvals-transcript.mjs reads them) are real lines in its last 5 MB.
// Node built-ins only. Importing this file runs nothing.
import { spawnSync } from 'node:child_process'
import { closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync, statfsSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const PREFIX = 'saen-budget-fixture-'
export const DEFAULT_MOCKUPS = 500
export const DEFAULT_LOG_BYTES = 500 * 1024 * 1024
export const OWNER_TAIL = 5 * 1024 * 1024
export const EPIC = '900-budget'
export const SESSION = '00000000-0000-4000-8000-000000000b0d'
const T0 = Date.UTC(2026, 11, 1, 9, 0, 0)

const line = (value) => `${JSON.stringify(value)}\n`
const owner = (text, minute) => line({
  type: 'user', origin: { kind: 'human' }, timestamp: new Date(T0 + minute * 60000).toISOString(),
  message: { role: 'user', content: text },
})
const filler = (kind, size) => line(kind === 'user'
  ? { type: 'user', isMeta: true, message: { role: 'user', content: 'x'.repeat(size) } }
  : { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'y'.repeat(size) }] } })

/** Removes the folders an earlier run left (same prefix). */
export function cleanOld(base = tmpdir()) {
  for (const name of readdirSync(base)) if (name.startsWith(PREFIX)) rmSync(join(base, name), { recursive: true, force: true })
}

/** Throws with the reason when `base` has less than `need` bytes free (a disk with no room fails, never skips). */
export function checkRoom(base, need) {
  const s = statfsSync(base)
  const free = s.bavail * s.bsize
  if (free < need * 1.2) throw new Error(`no room for the budget fixture in ${base}: ${free} bytes free, ${need} needed`)
}

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`)
}

/** Writes `bytes` of filler lines (about 8 KiB each, whole lines) then the owner's records, to `path`. */
function writeLog(path, bytes) {
  const tail = Math.min(OWNER_TAIL, Math.floor(bytes / 2))
  const records = [
    owner('Approve plan, mockups, build all', 1),
    owner('Ready to implement', 2),
  ].join('')
  const blocks = [filler('assistant', 8000), filler('user', 8000), filler('assistant', 4000)]
  const block = Buffer.from(blocks.join(''))
  const fd = openSync(path, 'w')
  try {
    let written = 0
    const head = bytes - tail
    while (written < head) { writeSync(fd, block); written += block.length }
    // The last 5 MB: filler, with the owner's records inside it, the last one before the end.
    writeSync(fd, owner('Hello, start the epic', 0))
    const rest = tail // the tail is filler too, so a read must reach back to find the records
    const small = Buffer.from(filler('assistant', 2000))
    const half = Math.floor(rest / 2 / small.length)
    for (let i = 0; i < half; i++) writeSync(fd, small)
    writeSync(fd, records)
    for (let i = 0; i < half; i++) writeSync(fd, small)
  } finally { closeSync(fd) }
}

/**
 * makeBudgetFixture({ mockups, logBytes, base }) -> { root, repo, log, epic, mockups, logBytes, remove() }
 * `repo` holds one commit with epic `900-budget` (README, 1 story linking every mockup, `mockups` HTML files).
 */
export function makeBudgetFixture({ mockups = DEFAULT_MOCKUPS, logBytes = DEFAULT_LOG_BYTES, base = tmpdir() } = {}) {
  cleanOld(base)
  checkRoom(base, logBytes)
  const root = mkdtempSync(join(base, PREFIX))
  try {
    const repo = join(root, 'repo')
    const epic = join(repo, 'docs', 'epics', EPIC)
    const shots = join(epic, '_evidence', 'mockups')
    mkdirSync(shots, { recursive: true })
    mkdirSync(join(epic, 'stories'), { recursive: true })
    const names = Array.from({ length: mockups }, (_, i) => `screen-${String(i).padStart(4, '0')}.html`)
    for (const n of names) writeFileSync(join(shots, n), `<!doctype html><title>${n}</title><p>${n}</p>\n`)
    writeFileSync(join(epic, 'README.md'), `# Epic 900: budget fixture\n\nA generated epic for speed budgets.\n`)
    const links = names.map((n) => `- [${n}](../_evidence/mockups/${n})`).join('\n')
    writeFileSync(join(epic, 'stories', 'STORY-900.1-screens.md'),
      `# Story 900.1: screens\n\n## Goal\n\nShows screens.\n\n## Screens and flow\n\n${links}\n\n## Done When\n\n- [ ] done\n`)
    git(repo, 'init', '-q', '-b', 'main')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'fixture epic')
    const log = join(root, `${SESSION}.jsonl`)
    writeLog(log, logBytes)
    return { root, repo, log, epic: join('docs', 'epics', EPIC), mockups, logBytes, remove: () => rmSync(root, { recursive: true, force: true }) }
  } catch (error) {
    rmSync(root, { recursive: true, force: true })
    throw error
  }
}
