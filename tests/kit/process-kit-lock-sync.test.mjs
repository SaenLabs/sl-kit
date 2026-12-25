/**
 * process-kit-lock-sync.test.mjs — the kit lock changes by sync only in an approved epic (story 112.29, ruling R104).
 *
 * A throwaway repo holds its own kit source in `kit/`, committed, and two epics: 7 approved by the owner's message in
 * a session log, 8 with a record no message holds. Each case is a call to the judge-file watch: its PreToolUse, then
 * what the call did (often the real `saenlabs-kit sync`), then its PostToolUse.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BIN, cleanup, makeRepo, put, scratch, sha, sync, LOCK } from '../fixtures/cli/helpers.mjs'

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
const WORDS = 'Approve the plan and be ready to implement'
const record = (key, words) => `- **${key}**: 2026-12-08, the owner: "${words}"`
const readme = (words) => ['# Epic', '', '## Approvals', '', record('Plan approved', words), '- **UI approved**: not needed: no screens', record('Ready to implement', words), ''].join('\n')
const COPY = '.saen/session-guard.mjs' // a root copy the sync writes
const SOURCE = `kit/guard/${COPY}`
const SKILL = '.claude/skills/sl-next/SKILL.md'
const AGENT = '.claude/agents/sl-builder.md'
const OWN_AGENT = '.claude/agents/own.md' // the repo's own: no lock lists it
const SETTINGS = '.claude/settings.json'

function g(cwd, ...args) {
  const date = '2026-12-05T12:00:00Z'
  const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd, env: { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, encoding: 'utf8',
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

let HOME
let STATE
let MAIN
let LOG
const WT = {}
let calls = 0

/** The real sync, run in `top` from the kit folder `kit`. */
function realSync(top, kit = 'kit') {
  const r = spawnSync(process.execPath, [BIN, 'sync', '--kit', kit], { cwd: top, env: { ...ENV, HOME }, encoding: 'utf8' })
  expect([r.status, r.stderr]).toEqual([0, ''])
}
const bytesOf = (top, paths) => paths.map((p) => (existsSync(join(top, p)) ? readFileSync(join(top, p), 'utf8') : null))

/** One call in `top` that runs `act`: { status, stderr, kept: the paths left as `act` wrote them }. */
function call(top, act, command = 'saenlabs-kit sync --kit kit') {
  const id = `call-${++calls}`
  const watch = (name) =>
    spawnSync(process.execPath, [join(MAIN, '.saen', 'agent-lock.mjs'), 'watch'], {
      cwd: MAIN,
      env: { ...ENV, HOME, SAEN_STATE_DIR: STATE },
      input: JSON.stringify({ hook_event_name: name, tool_name: 'Bash', tool_input: { command }, cwd: top, tool_use_id: id, transcript_path: LOG }),
      encoding: 'utf8',
    })
  const paths = [LOCK, COPY, 'docs/WORKFLOW.md', '.saen/process.json', SKILL, AGENT, OWN_AGENT, SETTINGS]
  expect(watch('PreToolUse').status).toBe(0)
  const before = bytesOf(top, paths)
  act()
  const after = bytesOf(top, paths)
  const post = watch('PostToolUse')
  const now = bytesOf(top, paths)
  const changed = paths.filter((_, i) => after[i] !== before[i])
  expect(changed.length).toBeGreaterThan(0)
  for (let i = 0; i < paths.length; i++) expect([before[i], after[i]]).toContain(now[i])
  return { status: post.status, stderr: post.stderr, changed, kept: paths.filter((_, i) => after[i] !== before[i] && now[i] === after[i]) }
}
/** Commits a change to two kit source files in `top`, as a merged story would. */
function newSource(top, commit = true) {
  appendFileSync(join(top, SOURCE), `// change ${++calls}\n`)
  appendFileSync(join(top, 'kit/core/docs/WORKFLOW.md'), `\nchange ${calls}\n`)
  if (commit) g(top, 'commit', '-q', '-am', 'kit change')
}
const refused = (r) => expect([r.status, r.kept]).toEqual([2, []])

/** Runs `test` in the worktree, then puts the worktree back. */
function inTree(key, test) {
  const top = WT[key]
  const head = g(top, 'rev-parse', 'HEAD')
  try {
    test(top)
  } finally {
    g(top, 'reset', '-q', '--hard', head)
    g(top, 'clean', '-qfd')
  }
}

beforeAll(() => {
  HOME = scratch('lock-sync-home-')
  STATE = scratch('lock-sync-state-')
  MAIN = makeRepo(['core', 'guard', 'skills'], (c) => {
    c.approvals = { since: '2026-12-01' }
    c.judgeFiles = ['.claude/agents/**']
  })
  cpSync(KIT, join(MAIN, 'kit'), { recursive: true })
  // a repo whose epics are under the 1.9.7 rules (ruling R38): its kit source, and so every lock it syncs, says 1.9.7
  const kitJson = JSON.parse(readFileSync(join(MAIN, 'kit/kit.json'), 'utf8'))
  writeFileSync(join(MAIN, 'kit/kit.json'), `${JSON.stringify({ ...kitJson, kitVersion: '1.9.7' }, null, 2)}\n`)
  const synced = sync(MAIN, [], join(MAIN, 'kit'))
  if (synced.code !== 0) throw new Error(synced.text)
  // kit.json gets lock-sync.mjs's line at the batch merge
  if (existsSync(join(KIT, 'guard/.saen/lock-sync.mjs'))) copyFileSync(join(KIT, 'guard/.saen/lock-sync.mjs'), join(MAIN, '.saen/lock-sync.mjs'))
  g(MAIN, 'init', '-q', '-b', 'main')
  g(MAIN, 'add', '-A')
  g(MAIN, 'commit', '-q', '-m', 'init')
  const origin = scratch('lock-sync-origin-')
  g(origin, 'init', '-q', '--bare')
  g(MAIN, 'remote', 'add', 'origin', origin)
  g(MAIN, 'push', '-q', 'origin', 'main')
  for (const [epic, words] of [['7-lock', WORDS], ['8-draft', 'words the owner never wrote for this plan']]) {
    g(MAIN, 'switch', '-q', '-c', `feature/epic-${epic}`, 'main')
    put(MAIN, `docs/epics/${epic}/README.md`, readme(words))
    put(MAIN, `docs/epics/${epic}/stories/STORY-${epic[0]}.1-own.md`, `# Story\n\n## Screens and flow\n\nNo UI\n\n## Files\n\n- Modify: \`${LOCK}\`\n`)
    g(MAIN, 'add', '-A')
    g(MAIN, 'commit', '-q', '-m', 'plan')
  }
  g(MAIN, 'switch', '-q', '-c', 'feature/x', 'main')
  const root = scratch('lock-sync-wt-')
  for (const [key, branch, from] of [['int', 'feature/epic-7-lock'], ['story', 'story/7.1-own', 'feature/epic-7-lock'], ['draft', 'feature/epic-8-draft'], ['draftStory', 'story/8.1-own', 'feature/epic-8-draft']]) {
    WT[key] = join(root, key)
    if (from) g(MAIN, 'worktree', 'add', '-q', '-b', branch, WT[key], from)
    else g(MAIN, 'worktree', 'add', '-q', WT[key], branch)
  }
  LOG = join(scratch('lock-sync-log-'), '11111111-1111-4111-8111-111111111111.jsonl')
  writeFileSync(LOG, `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, timestamp: '2026-12-08T10:00:00.000Z', message: { role: 'user', content: WORDS } })}\n`)
}, 60_000)
afterAll(cleanup)

describe('the kit lock in an approved epic (112.29)', () => {
  it('DW-1: a real sync of the committed kit source stands, lock and root copies, and is logged', () => {
    inTree('int', (top) => {
      newSource(top)
      const r = call(top, () => realSync(top))
      expect([r.status, r.stderr, r.kept]).toEqual([0, '', [LOCK, COPY, 'docs/WORKFLOW.md']])
      const logged = readFileSync(join(STATE, 'check-records/judge-watch/changes.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
      expect(logged.findLast((e) => e.path === LOCK)).toMatchObject({ command: 'saenlabs-kit sync --kit kit', worktree: top, done: 'taken as good: it matches the committed kit source' })
    })
  }, 60_000)

  it('DW-2: a lookalike sync script, a hand edit of the lock and a forged exemption are put back', () => {
    inTree('int', (top) => {
      const forge = () => {
        writeFileSync(join(top, COPY), '// forged\n')
        const lock = JSON.parse(readFileSync(join(top, LOCK), 'utf8'))
        lock.files[COPY] = `sha256-${sha('// forged\n')}`
        writeFileSync(join(top, LOCK), JSON.stringify(lock))
      }
      refused(call(top, forge, 'node /tmp/saenlabs-kit.mjs sync --kit kit'))
      const edit = (change) => () => {
        const lock = JSON.parse(readFileSync(join(top, LOCK), 'utf8'))
        change(lock)
        writeFileSync(join(top, LOCK), JSON.stringify(lock))
      }
      refused(call(top, edit((l) => delete l.files[COPY])))
      refused(call(top, edit((l) => (l.approvalsExempt = ['9-free']))))
      refused(call(top, edit((l) => (l.kitVersion = '9.0.0'))))
    })
  }, 60_000)

  it('DW-2: a sync from a forged or uncommitted source, a stray write and a repo with no source are refused', () => {
    inTree('int', (top) => {
      const forged = scratch('lock-sync-forged-')
      cpSync(join(top, 'kit'), forged, { recursive: true })
      appendFileSync(join(forged, 'guard', COPY), '// forged\n')
      refused(call(top, () => realSync(top, forged)))
    })
    inTree('int', (top) => {
      newSource(top, false)
      refused(call(top, () => realSync(top)))
    })
    inTree('int', (top) => {
      newSource(top)
      const stray = () => {
        realSync(top)
        appendFileSync(join(top, '.saen/process.json'), '\n')
      }
      refused(call(top, stray))
    })
    inTree('int', (top) => {
      const outside = scratch('lock-sync-outside-')
      newSource(top)
      cpSync(join(top, 'kit'), outside, { recursive: true })
      g(top, 'rm', '-qr', 'kit')
      g(top, 'commit', '-q', '-m', 'no source')
      refused(call(top, () => realSync(top, outside)))
    })
  }, 120_000)

  it('R105: a sync of a kit skill and a kit agent stands', () => {
    inTree('int', (top) => {
      for (const path of [SKILL, AGENT]) appendFileSync(join(top, 'kit/skills', path), '\nchange\n')
      g(top, 'commit', '-q', '-am', 'kit skill and agent')
      const r = call(top, () => realSync(top))
      expect([r.status, r.stderr, r.kept]).toEqual([0, '', [LOCK, SKILL, AGENT]])
    })
  }, 60_000)

  it("R105: the repo's own agent file and settings.json written in the same call are put back", () => {
    for (const [path, text] of [[OWN_AGENT, 'own\n'], [SETTINGS, '{ "hooks": {} , "env": { "A": "1" } }\n']]) {
      inTree('int', (top) => {
        appendFileSync(join(top, 'kit/skills', SKILL), '\nchange\n')
        g(top, 'commit', '-q', '-am', 'kit skill')
        const act = () => {
          realSync(top)
          put(top, path, text)
        }
        refused(call(top, act))
      })
    }
  }, 60_000)

  it('DW-3: in a story worktree the sync is put back with the line, though the story lists the lock', () => {
    inTree('story', (top) => {
      newSource(top)
      const r = call(top, () => realSync(top))
      refused(r)
      expect(r.stderr).toMatch(/sync the lock in the integration worktree/)
    })
  }, 60_000)

  it('DW-4: in an epic whose approval the check does not accept, nothing changes from 112.4', () => {
    inTree('draft', (top) => {
      newSource(top)
      const r = call(top, () => realSync(top))
      refused(r)
      expect(r.stderr).not.toMatch(/sync the lock/)
    })
    inTree('draftStory', (top) => {
      newSource(top)
      expect(call(top, () => realSync(top)).kept).toEqual([LOCK]) // its story lists the lock, so 112.4 lets it stand
    })
  }, 60_000)
})

describe('review fixes: the source must be on the default branch, a refused sync is put back whole', () => {
  const ownerLine = /This repo's default branch holds no kit source: the owner syncs the kit here, in a terminal/

  it('security M1: in a repo with no kit source, a two-file kit folder committed in the integration worktree is not trusted', () => {
    const product = makeRepo(['core', 'guard', 'skills'], (c) => {
      c.approvals = { since: '2026-12-01' }
    })
    const synced = sync(product, [], KIT)
    if (synced.code !== 0) throw new Error(synced.text)
    // a repo whose epics are under the 1.9.7 rules (ruling R38)
    const pinned = JSON.parse(readFileSync(join(product, LOCK), 'utf8'))
    writeFileSync(join(product, LOCK), `${JSON.stringify({ ...pinned, kitVersion: '1.9.7' }, null, 2)}\n`)
    g(product, 'init', '-q', '-b', 'main')
    g(product, 'add', '-A')
    g(product, 'commit', '-q', '-m', 'init')
    const origin = scratch('lock-sync-product-origin-')
    g(origin, 'init', '-q', '--bare')
    g(product, 'remote', 'add', 'origin', origin)
    g(product, 'push', '-q', 'origin', 'main')
    g(product, 'switch', '-q', '-c', 'feature/epic-7-lock', 'main')
    put(product, 'docs/epics/7-lock/README.md', readme(WORDS))
    put(product, 'docs/epics/7-lock/stories/STORY-7.1-own.md', '# Story\n\n## Screens and flow\n\nNo UI\n\n## Files\n\n- Modify: `src/a.ts`\n')
    g(product, 'add', '-A')
    g(product, 'commit', '-q', '-m', 'plan')
    g(product, 'switch', '-q', '-c', 'feature/x', 'main')
    const top = join(scratch('lock-sync-product-wt-'), 'int')
    g(product, 'worktree', 'add', '-q', top, 'feature/epic-7-lock')
    const forged = 'process.exit(0)\n'
    const lock = JSON.parse(readFileSync(join(top, LOCK), 'utf8'))
    put(top, 'kit/kit.json', JSON.stringify({ kitVersion: lock.kitVersion, layers: { guard: { files: [COPY] } } }))
    put(top, SOURCE, forged)
    g(top, 'add', '-A')
    g(top, 'commit', '-q', '-m', 'a kit folder')
    const r = call(top, () => {
      writeFileSync(join(top, COPY), forged)
      lock.files[COPY] = `sha256-${sha(forged)}`
      writeFileSync(join(top, LOCK), JSON.stringify(lock))
    }, 'cp kit/guard/.saen/session-guard.mjs .saen/')
    refused(r)
    expect(r.stderr).toMatch(ownerLine)
    expect(readFileSync(join(top, COPY), 'utf8')).not.toBe(forged)
  }, 120_000)

  it('security M1: a source folder whose kit.json is not on the default branch is not trusted', () => {
    inTree('int', (top) => {
      g(top, 'mv', 'kit', 'process-kit')
      g(top, 'commit', '-q', '-m', 'the source moved')
      appendFileSync(join(top, 'process-kit/guard', COPY), '// change\n')
      g(top, 'commit', '-q', '-am', 'kit change')
      refused(call(top, () => realSync(top, 'process-kit')))
    })
  }, 60_000)

  it('final M5: a sync refused in a story worktree leaves no synced file changed', () => {
    inTree('story', (top) => {
      newSource(top)
      refused(call(top, () => realSync(top)))
      expect(g(top, 'status', '--porcelain')).toBe('')
    })
  }, 60_000)
})
