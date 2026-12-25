/**
 * process-kit-push-rules.test.mjs — story 119.5 DW-3, DW-5 (design attack M1, M2): a push of an epic's integration
 * branch, or of a releaseChecks.branch other than the default branch, whose commits not on the remote ref include a
 * subject that starts with wip, fixup!, squash! or amend! is refused, naming the commit; it is owner-only: the agent's
 * own SAEN_GUARD_OVERRIDE never passes it, the owner's own words do. A push to main keeps 1.9.7's refusal.
 *
 * Each case sends hook JSON to the command guard of a throwaway repo with both layers in `.saen/` and a bare origin
 * (tests/fixtures/kit/guard-lab.mjs); the pushes are never run by the guard; the lab's own pushes build the remote.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { GuardLab, KIT, PASS, cleanLabs } from '../fixtures/kit/guard-lab.mjs'

afterAll(cleanLabs)

const AWAY = 'Only the owner can pass this. Tell the owner in your next message with this line, then go on with the stories that are not blocked. Do not set SAEN_GUARD_OVERRIDE for the owner.'
const BRANCH = 'feature/epic-12-x'
/** The refusal naming `commit`: the rule's line, the push ask, the owner-away words. */
const refusedFor = (commit) => ({
  status: 2,
  stderr: `command-guard: a push of an integration or release branch carries the commit ${commit.slice(0, 12)}, whose subject starts with wip, fixup!, squash! or amend!: squash or reword it before this push.\n` +
    `Send the owner one push notification now if this session has a tool for it, naming what waits, once for each wait, with no private text.\n${AWAY}\n`,
})
/** A lab with origin, and BRANCH holding a clean commit then one with `subject`. */
function labWith(subject, settings) {
  const lab = new GuardLab(settings ? { settings } : undefined)
  lab.remote()
  lab.git('checkout', '-q', '-b', BRANCH)
  lab.commit('feat(12.1): a', 'src/a.js')
  const wip = lab.commit(subject, 'src/b.js')
  return { lab, wip }
}
const each = async (lab, commands, want, options) => {
  const got = []
  for (const command of commands) got.push([command, await lab.guard(command, options)])
  expect(got.filter(([, r]) => r.status !== want.status || r.stderr !== want.stderr)).toEqual([])
}

describe('DW-3, B-7: a wip commit on an integration branch push is refused, naming it', () => {
  it('each refspec form, -u, git -C and a cd: refused', async () => {
    const { lab, wip } = labWith('wip: half done')
    await each(lab, [`git push origin ${BRANCH}`, `git push origin HEAD:${BRANCH}`, `git push origin HEAD:refs/heads/${BRANCH}`,
      `git push -u origin ${BRANCH}`, `git push origin ${BRANCH}:${BRANCH}`, `git push origin -- ${BRANCH}`,
      `git push origin heads/${BRANCH}`, `git push origin HEAD:heads/${BRANCH}`], refusedFor(wip)) // S-M2: git reads heads/<name> too
    await each(lab, [`git -C ${lab.repo} push origin ${BRANCH}`, `cd ${lab.repo} && git push origin ${BRANCH}`], refusedFor(wip), { cwd: lab.root })
  }, 120_000)
  it('Wip, a leading space, fixup!, squash! and amend!: refused', async () => {
    for (const subject of ['Wip x', ' wip x', 'WIP', 'fixup! feat(12.1): a', 'squash! feat(12.1): a', 'amend! feat(12.1): a']) {
      const { lab, wip } = labWith(subject)
      expect(await lab.guard(`git push origin ${BRANCH}`), subject).toEqual(refusedFor(wip))
    }
  }, 120_000)
  it('a wip commit already on the remote ref passes; a clean push and another branch pass', async () => {
    const { lab } = labWith('wip: half done')
    lab.git('push', '-q', 'origin', BRANCH)
    lab.commit('feat(12.1): c', 'src/c.js')
    await each(lab, [`git push origin ${BRANCH}`], PASS)
    lab.git('checkout', '-q', '-b', 'story/12.2-y')
    lab.commit('wip: on a story branch', 'src/d.js')
    await each(lab, ['git push origin story/12.2-y', 'git push origin HEAD:story/12.2-y'], PASS)
  }, 120_000)
  it('a folder the guard cannot read is refused (doubt refuses)', async () => {
    const { lab } = labWith('feat(12.1): b')
    const got = await lab.guard(`cd "$X" && git push origin ${BRANCH}`)
    expect(got).toEqual({ status: 2, stderr: `command-guard: the folder or the text of this push cannot be read, so it is refused.\nSend the owner one push notification now if this session has a tool for it, naming what waits, once for each wait, with no private text.\n${AWAY}\n` })
  }, 60_000)
  it('a push to main keeps 1.9.7\'s refusal', async () => {
    const { lab } = labWith('wip: half done')
    const got = await lab.guard('git push origin main')
    expect(got.status).toBe(2)
    expect(got.stderr).toContain('command-guard: pushing to main or master is not allowed.')
  }, 60_000)
})

describe('DW-3: the release branch', () => {
  it('releaseChecks.branch release/* (not the default branch): a wip push of release/1.2 is refused; unset: it passes', async () => {
    const release = new GuardLab({ settings: { layers: ['core', 'guard'], releaseChecks: { branch: 'release/*' } } })
    release.remote()
    release.git('checkout', '-q', '-b', 'release/1.2')
    const wip = release.commit('wip: release notes', 'src/r.js')
    expect(await release.guard('git push origin release/1.2')).toEqual(refusedFor(wip))
    const plain = new GuardLab()
    plain.remote()
    plain.git('checkout', '-q', '-b', 'release/1.2')
    plain.commit('wip: release notes', 'src/r.js')
    expect(await plain.guard('git push origin release/1.2')).toEqual(PASS)
  }, 60_000)
})

describe('DW-4, DW-5, B-8: owner-only: the agent\'s override never passes; the owner\'s own words do', () => {
  it('SAEN_GUARD_OVERRIDE set by the agent (the command\'s or the hook\'s) is still refused', async () => {
    const { lab, wip } = labWith('wip: half done')
    await each(lab, [`SAEN_GUARD_OVERRIDE="needed" git push origin ${BRANCH}`], refusedFor(wip))
    await each(lab, [`git push origin ${BRANCH}`], refusedFor(wip), { env: { SAEN_GUARD_OVERRIDE: 'needed for the merge' } })
  }, 60_000)
  it('recorded with key wip-push and ownerOnly; a reason quoting the owner after that refusal passes, logged', async () => {
    const { lab, wip } = labWith('wip: half done')
    const transcript = join(lab.root, 'session.jsonl')
    writeFileSync(transcript, '', { mode: 0o600 })
    const hook = (command) => ({ tool_name: 'Bash', session_id: 'check-119-5', transcript_path: transcript, tool_input: { command } })
    expect(await lab.guard(hook(`git push origin ${BRANCH}`))).toEqual(refusedFor(wip))
    const [line] = lab.records('guard-refusals.jsonl')
    expect([line.repo, line.guard, line.key, line.ownerOnly]).toEqual([lab.repo, 'command-guard', 'wip-push', true])
    const said = new Date(Date.now() + 60_000).toISOString()
    const words = 'push the integration branch with that commit as it is'
    writeFileSync(transcript, `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, timestamp: said, message: { role: 'user', content: `Yes, ${words}.` } })}\n`)
    expect(await lab.guard(hook(`SAEN_GUARD_OVERRIDE="the owner wrote: something else entirely" git push origin ${BRANCH}`))).toEqual(refusedFor(wip))
    expect(await lab.guard(hook(`SAEN_GUARD_OVERRIDE="the owner wrote: ${words}" git push origin ${BRANCH}`))).toEqual(PASS)
    const logged = lab.records('guard-overrides.jsonl')
    expect(logged.map((l) => [l.pattern, l.ownerOnly, l.session])).toEqual([['wip-push', true, 'check-119-5']])
  }, 60_000)
})

// ── story 119.20 DW-8: a push of the integration branch waits for the fix pass's re-review, as the epic PR does ──

const REC = await import(join(KIT, 'core', '.saen', 'review-record.mjs'))
describe('119.20 DW-8, B-1: an integration push is refused while rereviewLines prints a refusing line', () => {
  const EPIC = '12-x'
  /** A lab under the 1.9.8 rules with riskyPaths src/api/**, epic 12-x, origin, BRANCH, and a done final review of its HEAD. */
  async function reviewed({ version = '1.9.8', without = [], lockFiles = {} } = {}) {
    const lab = new GuardLab({ settings: { layers: ['core', 'guard'], riskyPaths: { 'untrusted input': ['src/api/**'] } }, without })
    lab.write('.saen/process-kit.lock.json', JSON.stringify({ schemaVersion: 1, kitVersion: version, layers: ['core', 'guard'], files: lockFiles }))
    lab.write(`docs/epics/${EPIC}/README.md`, '# 12\n')
    lab.commit('the lock and the epic', 'src/api/form.mjs')
    lab.remote()
    lab.git('checkout', '-q', '-b', BRANCH)
    lab.final = lab.commit('feat(12.1): the form', 'src/app.js')
    lab.git('push', '-q', 'origin', BRANCH)
    let ids = 0
    lab.system = { ...REC.SYSTEM, stateDir: () => lab.state, cwd: () => lab.repo, out: () => {}, err: () => {}, newId: () => `r${String((ids += 1)).padStart(12, '0')}` }
    expect(await REC.main(['start', '--epic', EPIC, '--commit', lab.final, '--kind', 'final'], lab.system)).toBe(0)
    hookLine(lab, 'final-review', 'claude-opus-5')
    expect(await REC.main(['done', '--id', 'r000000000001', '--findings', 'none'], lab.system)).toBe(0)
    return lab
  }
  /** The token log line of the review agent's run (the guard layer is on in a GuardLab). */
  const hookLine = (lab, stage, model) => lab.write(`docs/epics/${EPIC}/_evidence/agent-runs.jsonl`, `${JSON.stringify({ time: new Date(Date.now() + 60_000).toISOString(),
    agentId: `a-${stage}`, agentType: 'sl-reviewer', stage, model, models: [model] })}\n`)
  const line = (lab, head) => `re-review: 1 new lines in untrusted-input paths (src/api/form.mjs) since the final review on ${lab.final.slice(0, 12)}: ` +
    `node .saen/review-record.mjs start --kind fix-review --epic ${EPIC} --base ${lab.final} --commit ${head}`

  it('B-1: a fix commit reading a request body under src/api/, no fix-review: the push is refused with the line; a done fix-review lets it go', async () => {
    const lab = await reviewed()
    const head = lab.commit('fix(12.1): const body = request.body', 'src/api/form.mjs')
    const got = await lab.guard(`git push origin ${BRANCH}`)
    expect(got.status).toBe(2)
    expect(got.stderr).toContain(`command-guard: ${line(lab, head)}\n(a push of the integration branch of ${EPIC} waits for this, as the epic PR does.)`)
    expect(got.stderr).toContain(AWAY) // the key wip-push: owner-only, as the wip rule
    expect(await REC.main(['start', '--kind', 'fix-review', '--epic', EPIC, '--base', lab.final, '--commit', head], lab.system)).toBe(0)
    hookLine(lab, 'fix-review', 'claude-fable-5')
    expect(await REC.main(['done', '--id', 'r000000000002', '--findings', 'none'], lab.system)).toBe(0)
    expect(await lab.guard(`git push origin ${BRANCH}`)).toEqual(PASS)
  }, 120_000)
  it('B-7: an epic under the 1.9.7 rules, a change outside the pattern, or another branch: the push passes', async () => {
    const old = await reviewed({ version: '1.9.7' })
    old.commit('fix(12.1): const body = request.body', 'src/api/form.mjs')
    expect(await old.guard(`git push origin ${BRANCH}`)).toEqual(PASS)
    const lab = await reviewed()
    lab.commit('fix(12.1): a plain change', 'src/app.js')
    expect(await lab.guard(`git push origin ${BRANCH}`)).toEqual(PASS)
    lab.git('checkout', '-q', '-b', 'story/12.2-y')
    lab.commit('feat(12.2): const q = request.query', 'src/api/form.mjs')
    expect(await lab.guard('git push origin story/12.2-y')).toEqual(PASS)
  }, 120_000)
  it('F-M3: untrusted-input paths set and no final review yet: a push of the integration branch passes (NO_FINAL is the PR gate\'s)', async () => {
    const lab = new GuardLab({ settings: { layers: ['core', 'guard'], riskyPaths: { 'untrusted input': ['src/api/**'] } } })
    lab.write('.saen/process-kit.lock.json', JSON.stringify({ schemaVersion: 1, kitVersion: '1.9.8', layers: ['core', 'guard'], files: {} }))
    lab.write(`docs/epics/${EPIC}/README.md`, '# 12\n')
    lab.commit('the lock and the epic', 'src/a.js')
    lab.remote()
    lab.git('checkout', '-q', '-b', BRANCH)
    lab.commit('feat(12.1): const body = request.body', 'src/api/form.mjs')
    expect(await lab.guard(`git push origin ${BRANCH}`)).toEqual(PASS)
  }, 60_000)
  it('a missing rereview-gate.mjs the kit lock lists refuses the push; one it does not list lets it go', async () => {
    const listed = await reviewed({ without: ['rereview-gate.mjs'], lockFiles: { '.saen/rereview-gate.mjs': '0'.repeat(64) } })
    listed.commit('fix(12.1): a plain change', 'src/app.js')
    const got = await listed.guard(`git push origin ${BRANCH}`)
    expect(got.status).toBe(2)
    expect(got.stderr).toContain('command-guard: rereview-gate.mjs is missing while the kit lock lists it, so the re-review of the fix pass cannot be judged and this push is refused.')
    const unlisted = await reviewed({ without: ['rereview-gate.mjs'] })
    unlisted.commit('fix(12.1): a plain change', 'src/app.js')
    expect(await unlisted.guard(`git push origin ${BRANCH}`)).toEqual(PASS)
  }, 120_000)
})
