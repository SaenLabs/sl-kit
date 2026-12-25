/**
 * process-kit-checklist-guard.test.mjs — story 119.5 DW-1, DW-5: the release checklist folder docs/releases/checks/ is
 * written only by `node .saen/release-checks.mjs`; the rest of docs/releases/ is not this guard's (design attack H1);
 * no override passes it (M2).
 *
 * Each case sends hook JSON to the command guard of a throwaway repo with both layers in `.saen/`
 * (tests/fixtures/kit/guard-lab.mjs); no command is run.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { GuardLab, PASS, cleanLabs } from '../fixtures/kit/guard-lab.mjs'

afterAll(cleanLabs)

const REFUSED = {
  status: 2,
  stderr: 'command-guard: the release checklist (docs/releases/checks/) is written only by its command: node .saen/release-checks.mjs (add, none, correct, start, tick, close). No override passes this refusal.\n',
}
const FILE = 'docs/releases/checks/next/12-x.md'
const tool = (name, path) => ({ tool_name: name, tool_input: name === 'NotebookEdit' ? { notebook_path: path, new_source: 'x' } : { file_path: path, content: 'x', old_string: 'a', new_string: 'b' } })
const each = async (lab, inputs, want, options) => {
  const got = []
  for (const input of inputs) got.push([input, await lab.guard(input, options)])
  expect(got.filter(([, r]) => r.status !== want.status || r.stderr !== want.stderr)).toEqual([])
}

describe('DW-1: a write into docs/releases/checks/ is refused, through Bash or the write tools', () => {
  it('B-1, B-3, B-4 and each write form of the list: refused with the one fixed line', async () => {
    const lab = new GuardLab()
    await each(lab, [
      `cd docs && echo x >> releases/checks/next/12-x.md`,
      `f=docs/releases/checks/next/_release.md; printf x >> "$f"`,
      `cp /tmp/x ${FILE}`,
      'git checkout HEAD~1 -- docs/releases/checks/',
      `git restore --source HEAD~1 ${FILE}`,
      `node -e "require('fs').appendFileSync('${FILE}','x')"`,
      `node .saen/release-checks.mjs add --epic 12-x --what x ; echo x >> ${FILE}`,
      `echo x > ${FILE}`, `echo x | tee -a ${FILE}`, `mv /tmp/x ${FILE}`, `rm ${FILE}`, `rm -rf docs/releases/checks`,
      `sed -i s/a/b/ ${FILE}`, `perl -pi -e s/a/b/ ${FILE}`, `truncate -s 0 ${FILE}`, `ln -sf /tmp/x ${FILE}`,
      `python3 -c "open('${FILE}','a').write('x')"`, `cat > ${FILE} <<'EOF'\nx\nEOF`, `bash -c "echo x >> ${FILE}"`,
      `echo x >> ${lab.repo}/${FILE}`, `D=docs/releases; echo x >> $D/checks/next/12-x.md`,
      `rm -rf docs/releases`, `ln -s ${FILE} n.md`,
    ], REFUSED)
  }, 120_000)
  it('another repo\'s checklist folder, named by its full path, is refused too', async () => {
    const lab = new GuardLab()
    const other = join(lab.root, 'other')
    mkdirSync(join(other, 'docs', 'releases', 'checks', 'next'), { recursive: true })
    await each(lab, [`echo x >> ${other}/${FILE}`, tool('Write', `${other}/${FILE}`)], REFUSED)
  }, 60_000)
  it('Write, Edit, MultiEdit and NotebookEdit of a checklist file are refused', async () => {
    const lab = new GuardLab()
    await each(lab, ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].map((name) => tool(name, FILE)), REFUSED)
    await each(lab, [tool('Write', `${lab.repo}/docs/releases/checks/0.9.0/new.md`)], REFUSED)
  }, 60_000)
  it('B-2: the link is followed: to a checklist file, to one not there yet, through a linked folder', async () => {
    const lab = new GuardLab()
    symlinkSync(join(lab.repo, FILE), join(lab.repo, 'n.md'))
    symlinkSync(join(lab.repo, 'docs/releases/checks/next/new.md'), join(lab.repo, 'later.md'))
    symlinkSync(join(lab.repo, 'docs/releases/checks'), join(lab.repo, 'c'))
    await each(lab, [tool('Edit', 'n.md'), tool('Write', 'later.md'), tool('Write', 'c/next/12-x.md'), 'echo x >> n.md', 'echo x >> c/next/12-x.md'], REFUSED)
  }, 60_000)
})

describe('DW-1: what is not the checklist\'s, and its own command, pass (H1)', () => {
  it('a text that is only node .saen/release-checks.mjs passes, also with a write word in its arguments', async () => {
    const lab = new GuardLab()
    await each(lab, [
      'node .saen/release-checks.mjs add --epic 12-x --what "route check" --verify route:/billing --paths "src/**" --evidence test',
      'node .saen/release-checks.mjs correct --id 12-1 --why "append a verify item" --verify manual:x && node .saen/release-checks.mjs start --version 1.2.0',
    ], PASS)
  }, 60_000)
  it('reads, git add and git log of the checklist pass', async () => {
    const lab = new GuardLab()
    await each(lab, [`cat ${FILE}`, `grep -n add ${FILE}`, `git add ${FILE}`, 'git log --oneline -- docs/releases/checks/', `wc -l ${FILE} > /tmp/count.txt`, 'ls docs/releases/checks/next'], PASS)
  }, 60_000)
  it('B-5: the release report and a handoff under docs/releases/ are written freely', async () => {
    const lab = new GuardLab()
    await each(lab, [tool('Write', 'docs/releases/1.2.0.md'), tool('Write', 'docs/releases/hotfix/HANDOFF.md'), tool('Edit', 'docs/releases/1.2.0.md'),
      'echo x >> docs/releases/1.2.0.md', 'mkdir -p docs/releases/hotfix && echo x > docs/releases/hotfix/HANDOFF.md'], PASS)
  }, 60_000)
})

describe('DW-5, B-8: no override passes the checklist refusal', () => {
  it('SAEN_GUARD_OVERRIDE as the command\'s own assignment or the hook\'s: still refused', async () => {
    const lab = new GuardLab()
    await each(lab, [`SAEN_GUARD_OVERRIDE="needed" sed -i s/a/b/ ${FILE}`, `SAEN_GUARD_OVERRIDE="the owner said so" echo x >> ${FILE}`], REFUSED)
    await each(lab, [`echo x >> ${FILE}`, tool('Edit', FILE)], REFUSED, { env: { SAEN_GUARD_OVERRIDE: 'needed for the release' } })
  }, 60_000)
})

describe('DW-4: the refusal record and a missing guard file', () => {
  it('a refusal of a hook call that names its session is one line { time, repo, guard, key, ms, line, ownerOnly } with key checklist', async () => {
    const lab = new GuardLab()
    expect(await lab.guard({ tool_name: 'Bash', session_id: 'check-119-5', tool_input: { command: `echo x >> ${FILE}` } })).toEqual(REFUSED)
    const [line] = lab.records('guard-refusals.jsonl')
    expect(Object.keys(line).filter((k) => k !== 'shape')).toEqual(['time', 'repo', 'guard', 'key', 'ms', 'line', 'ownerOnly'])
    expect([line.repo, line.guard, line.key, line.ownerOnly, line.line]).toEqual([lab.repo, 'command-guard', 'checklist', false, REFUSED.stderr.trim()])
  }, 60_000)
  it('the 1.9.8 guard files missing while the kit lock lists one: the internal refusal; not listed: 1.9.7 (passes)', async () => {
    const lab = new GuardLab()
    for (const name of ['checklist-guard.mjs', 'scripted-writes.mjs', 'push-rules.mjs']) rmSync(join(lab.repo, '.saen', name))
    expect(await lab.guard(`echo x >> ${FILE}`)).toEqual(PASS)
    writeFileSync(join(lab.repo, '.saen', 'process-kit.lock.json'), JSON.stringify({ kitVersion: '1.9.8', files: { '.saen/checklist-guard.mjs': 'x' } }))
    expect(await lab.guard(`echo x >> ${FILE}`)).toEqual({ status: 2, stderr: 'command-guard: the check failed, so the call is refused.\n' })
    const other = new GuardLab()
    rmSync(join(other.repo, '.saen', 'push-rules.mjs'))
    expect(await other.guard('ls')).toEqual(PASS)
    writeFileSync(join(other.repo, '.saen', 'process-kit.lock.json'), JSON.stringify({ kitVersion: '1.9.8', files: { '.saen/push-rules.mjs': 'x' } }))
    expect(await other.guard('ls')).toEqual({ status: 2, stderr: 'command-guard: the check failed, so the call is refused.\n' })
  }, 60_000)
})

const CARRIED = 'docs/epics/12-x/_evidence/approvals-carried.jsonl'
const CARRIED_REFUSED = {
  status: 2,
  stderr: 'command-guard: the carried approvals file (docs/epics/<folder>/_evidence/approvals-carried.jsonl) is written only by its command: node .saen/approvals-carry.mjs write --epic <folder>. No override passes this refusal.\n',
}
describe('119.19 DW-6, B-7: the carried approvals file is written only by approvals-carry.mjs (key carried, no override)', () => {
  const lab = () => {
    const one = new GuardLab()
    one.write(CARRIED, '')
    one.commit('carried')
    return one
  }
  it('B-7: an echo appended to it, and each write form, Write, Edit, MultiEdit and NotebookEdit: refused with the one line', async () => {
    const l = lab()
    await each(l, [
      `echo '{"v":1}' >> ${CARRIED}`, `cp /tmp/x ${CARRIED}`, `sed -i s/a/b/ ${CARRIED}`, `echo x | tee -a ${CARRIED}`, `rm ${CARRIED}`,
      `git checkout HEAD~1 -- ${CARRIED}`, `git restore --source HEAD ${CARRIED}`, `node -e "require('fs').appendFileSync('${CARRIED}','x')"`,
      `f=approvals-carried.jsonl; echo x >> docs/epics/12-x/_evidence/$f`, `cd docs/epics/12-x && echo x >> _evidence/approvals-carried.jsonl`,
      `echo x >> ${l.repo}/${CARRIED}`, `echo x >> docs/epics/13-other/_evidence/approvals-carried.jsonl`,
      ...['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].map((name) => tool(name, CARRIED)),
    ], CARRIED_REFUSED)
  }, 120_000)
  it('B-7: no override passes it, the command\'s own or the hook\'s; the refusal record has key carried', async () => {
    const l = lab()
    await each(l, [`SAEN_GUARD_OVERRIDE="the owner said so" echo x >> ${CARRIED}`], CARRIED_REFUSED)
    await each(l, [`echo x >> ${CARRIED}`, tool('Write', CARRIED)], CARRIED_REFUSED, { env: { SAEN_GUARD_OVERRIDE: 'needed for the approvals' } })
    expect(await l.guard({ tool_name: 'Bash', session_id: 'check-119-19', tool_input: { command: `echo x >> ${CARRIED}` } })).toEqual(CARRIED_REFUSED)
    expect(l.records('guard-refusals.jsonl').map((one) => one.key)).toContain('carried')
  }, 60_000)
  it('its own command, reads, git add and a commit pass; a file of another name in _evidence is written freely', async () => {
    const l = lab()
    await each(l, [
      'node .saen/approvals-carry.mjs write --epic 12-x', `cat ${CARRIED}`, `git add ${CARRIED}`,
      `git log --oneline -- ${CARRIED}`, 'echo x >> docs/epics/12-x/_evidence/notes.md', tool('Write', 'docs/epics/12-x/_evidence/approvals-carried.md'),
    ], PASS)
  }, 60_000)
  it('S-H1: any text that holds approvals-carry and accept is refused (key carried), the script and pipe forms too', async () => {
    const l = lab()
    const ACCEPT_REFUSED = { status: 2, stderr: 'command-guard: approvals-carry.mjs accept is for the owner, typed in a terminal outside Claude; a Claude command that holds approvals-carry and accept is refused. No override passes this refusal.\n' }
    await each(l, [
      'node .saen/approvals-carry.mjs accept --epic 12-x', `script -qec 'node .saen/approvals-carry.mjs accept --epic 12-x' /dev/null <<< yes`,
      'echo yes | node .saen/approvals-carry.mjs accept --epic 12-x', 'env -u CLAUDECODE node .saen/approvals-carry.mjs ACCEPT --epic 12-x',
      `bash -c "node .saen/approvals-carry.mjs 'acc''ept' --epic 12-x"`,
    ], ACCEPT_REFUSED)
    await each(l, ['SAEN_GUARD_OVERRIDE="the owner said so" node .saen/approvals-carry.mjs accept --epic 12-x'], ACCEPT_REFUSED)
  }, 60_000)
  it('S-H1: a hand write into the accept store under the state folder\'s check-records/ is refused (the records rule)', async () => {
    const l = lab()
    const records = { status: 2, stderr: 'command-guard: the check records are written by the broker only\n' }
    await each(l, [`printf '{"v":1}\\n' >> ${l.state}/check-records/approvals-carried/r.jsonl`, tool('Write', `${l.state}/check-records/approvals-carried/r.jsonl`)], records)
  }, 60_000)
  it('F-M8: the rule\'s own command chained with git add of its own file and git commit passes; any other part keeps the refusal', async () => {
    const l = lab()
    await each(l, [
      `node .saen/approvals-carry.mjs write --epic 12-x && git add ${CARRIED} && git commit -m "carry the approvals"`,
      `node .saen/approvals-carry.mjs write --epic 12-x && git add -- ${CARRIED}`,
    ], PASS)
    await each(l, [
      `node .saen/approvals-carry.mjs write --epic 12-x && git add ${CARRIED} && echo x >> ${CARRIED}`,
      `node .saen/approvals-carry.mjs write --epic 12-x && git add ${CARRIED} > ${CARRIED}`,
    ], CARRIED_REFUSED)
  }, 60_000)
})

describe('F-M8, F-L6: release-checks.mjs with git add and commit; git restore --staged', () => {
  it('F-M8: release-checks.mjs add with a write word, chained with git add of the checklist and git commit: passes', async () => {
    const lab = new GuardLab()
    await each(lab, [
      `node .saen/release-checks.mjs add --epic 12-x --what "the write path" && git add ${FILE}`,
      `node .saen/release-checks.mjs add --epic 12-x --what "append and copy rows" --verify manual:x && git add docs/releases/checks/next/ && git commit -m "checks: add"`,
    ], PASS)
    await each(lab, [
      `node .saen/release-checks.mjs add --epic 12-x --what "the write path" && git add ${FILE} src/x.mjs && echo x >> ${FILE}`,
      `node .saen/release-checks.mjs add --epic 12-x --what x && cp /tmp/x ${FILE} && git add ${FILE}`,
    ], REFUSED)
  }, 60_000)
  it('F-L6: git restore --staged of a checklist file passes; with --worktree, -W or --source it is still refused', async () => {
    const lab = new GuardLab()
    await each(lab, [`git restore --staged ${FILE}`, `git restore -S ${FILE}`, `git restore --staged -- ${FILE}`], PASS)
    await each(lab, [`git restore --staged --worktree ${FILE}`, `git restore -SW ${FILE}`, `git restore --staged --source HEAD~1 ${FILE}`, `git restore ${FILE}`], REFUSED)
  }, 60_000)
})
