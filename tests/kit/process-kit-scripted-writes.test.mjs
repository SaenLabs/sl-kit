/**
 * process-kit-scripted-writes.test.mjs — story 119.5 DW-2, DW-5: in a story worktree (a linked worktree on a story/*
 * branch) a Bash text does not write a file that fits guard.editToolOnly, as the default refs commit it (.saen/** by
 * default; the kit's own repo sets kit/**); reads pass; outside a story worktree nothing changes; no override passes.
 *
 * Each case sends hook JSON to the command guard of a throwaway repo with both layers in `.saen/`
 * (tests/fixtures/kit/guard-lab.mjs); no command is run.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { join } from 'node:path'
import { GuardLab, PASS, cleanLabs } from '../fixtures/kit/guard-lab.mjs'

afterAll(cleanLabs)

const REFUSED = {
  status: 2,
  stderr: 'command-guard: in a story worktree the files of guard.editToolOnly (.saen/** by default) are written with the Edit and Write tools, not by a Bash text (a redirect, a here-document, sed -i, perl -i, tee, cp, mv or an inline program). No override passes this refusal.\n',
}
const each = async (lab, commands, want, options) => {
  const got = []
  for (const command of commands) got.push([command, await lab.guard(command, options)])
  expect(got.filter(([, r]) => r.status !== want.status || r.stderr !== want.stderr)).toEqual([])
}
const KIT_SETTINGS = { layers: ['core', 'guard'], guard: { editToolOnly: ['kit/**'] } }

describe('DW-2, B-6: in a story worktree a Bash text does not write .saen/** (the default)', () => {
  it('sed -i, a here-document into a file, inline programs, a variable target, git checkout --: refused', async () => {
    const lab = new GuardLab()
    const cwd = lab.worktree('wt', 'story/12.1-a')
    await each(lab, [
      "sed -i 's/a/b/' .saen/broker.mjs", 'cat > .saen/x.mjs <<EOF\nx\nEOF', 'echo x >> .saen/broker.mjs', 'echo x | tee .saen/x.mjs',
      'cp /tmp/x .saen/x.mjs', 'mv .saen/broker.mjs /tmp/b.mjs', 'rm .saen/broker.mjs', 'rm -rf .saen',
      `node -e "require('fs').writeFileSync('.saen/x.mjs','')"`, `python3 -c "open('.saen/x.mjs','w').write('x')"`,
      'node <<EOF\nrequire("fs").appendFileSync(".saen/x.mjs", "x")\nEOF', 'f=.saen/x.mjs; echo x > "$f"', 'git checkout -- .saen/broker.mjs',
      `cd ${cwd}/.saen && echo x >> broker.mjs`, `bash -c "sed -i s/a/b/ .saen/broker.mjs"`,
    ], REFUSED, { cwd })
  }, 120_000)
  it('reads pass, other files pass, and a broker run whose test file is named "writes" passes', async () => {
    const lab = new GuardLab()
    const cwd = lab.worktree('wt', 'story/12.1-a')
    await each(lab, [
      'sed -n 1,5p .saen/broker.mjs', 'cat .saen/broker.mjs', 'grep -n run .saen/broker.mjs', 'wc -l .saen/broker.mjs > /tmp/n.txt',
      'echo x > src/a.js', 'sed -i s/a/b/ src/a.js', "node -e \"console.log(require('fs').readFileSync('.saen/process.json', 'utf8'))\"",
      'node .saen/broker.mjs run --class builder --what x -- npx vitest run tests/kit/process-kit-scripted-writes.test.mjs',
    ], PASS, { cwd })
  }, 120_000)
  it('F-M5: cd <worktree> && a broker run of a test named "copy" passes; the script word written in the same text is still refused', async () => {
    const lab = new GuardLab()
    const cwd = lab.worktree('wt', 'story/12.1-a')
    await each(lab, [
      `cd ${cwd} && node .saen/broker.mjs run --class builder --what x -- npx vitest run tests/copy.test.mjs`,
      `cd ${cwd} && node .saen/broker.mjs run --class builder --cpu 4-8 --what x -- npx vitest run tests/kit/process-kit-copy.test.mjs tests/rename.test.mjs`,
    ], PASS, { cwd })
    await each(lab, [`cd ${cwd} && node .saen/broker.mjs run --what x -- cp $F .saen/broker.mjs`], REFUSED, { cwd })
  }, 60_000)
  it('a full path into the story worktree from another folder is refused; the link is followed', async () => {
    const lab = new GuardLab()
    const wt = lab.worktree('wt', 'story/12.1-a')
    await each(lab, [`sed -i s/a/b/ ${wt}/.saen/broker.mjs`, `echo x >> ${join(lab.root, 'wt', 'src', '..', '.saen', 'x.mjs')}`], REFUSED, { cwd: lab.root })
  }, 60_000)
})

describe('DW-2: outside a story worktree nothing changes', () => {
  it('the main work tree (also on a story branch) and a linked worktree on another branch: the same writes pass', async () => {
    const lab = new GuardLab()
    const epic = lab.worktree('epic', 'feature/epic-12-x')
    const writes = ["sed -i 's/a/b/' .saen/broker.mjs", 'cat > .saen/x.mjs <<EOF\nx\nEOF']
    await each(lab, writes, PASS)
    await each(lab, writes, PASS, { cwd: epic })
    lab.git('checkout', '-q', '-b', 'story/12.9-main')
    await each(lab, writes, PASS)
  }, 60_000)
})

describe('DW-2: the patterns are the default refs\', never the work tree\'s', () => {
  it('the kit\'s own repo sets kit/**: kit/core/.saen/x.mjs is refused (B-6 perl -pi), .saen/** is then not guarded', async () => {
    const lab = new GuardLab({ settings: KIT_SETTINGS })
    const cwd = lab.worktree('wt', 'story/12.1-a')
    await each(lab, ['perl -pi -e s/a/b/ kit/core/.saen/x.mjs', 'echo x > kit/guard/.saen/y.mjs'], REFUSED, { cwd })
    await each(lab, ['echo x >> .saen/broker.mjs'], PASS, { cwd })
  }, 60_000)
  it('a branch that loosens its own copy of the setting is still refused', async () => {
    const lab = new GuardLab()
    const cwd = lab.worktree('wt', 'story/12.1-a')
    lab.write('.saen/process.json', JSON.stringify({ layers: ['core', 'guard'], guard: { editToolOnly: ['docs/**'] } }), cwd)
    lab.commit('loosen', undefined, cwd)
    await each(lab, ['echo x >> .saen/broker.mjs'], REFUSED, { cwd })
  }, 60_000)
  it('no default ref to read: the defaults (.saen/**), not the branch\'s kit/**', async () => {
    const lab = new GuardLab({ settings: KIT_SETTINGS })
    lab.git('branch', '-m', 'main', 'trunk')
    const cwd = lab.worktree('wt', 'story/12.1-a')
    await each(lab, ['echo x >> .saen/broker.mjs'], REFUSED, { cwd })
    await each(lab, ['echo x >> kit/core/.saen/x.mjs'], PASS, { cwd })
  }, 60_000)
})

describe('DW-4, DW-5, B-8: the record, and no override passes edit-tool-only', () => {
  it('SAEN_GUARD_OVERRIDE (the command\'s or the hook\'s) is still refused; the record has key edit-tool-only', async () => {
    const lab = new GuardLab()
    const cwd = lab.worktree('wt', 'story/12.1-a')
    await each(lab, ['SAEN_GUARD_OVERRIDE="needed" sed -i s/a/b/ .saen/broker.mjs'], REFUSED, { cwd })
    await each(lab, ['sed -i s/a/b/ .saen/broker.mjs'], REFUSED, { cwd, env: { SAEN_GUARD_OVERRIDE: 'needed for the fix' } })
    expect(await lab.guard({ tool_name: 'Bash', session_id: 'check-119-5', tool_input: { command: 'echo x >> .saen/broker.mjs' } }, { cwd })).toEqual(REFUSED)
    const [line] = lab.records('guard-refusals.jsonl')
    expect([line.guard, line.key, line.ownerOnly, line.line]).toEqual(['command-guard', 'edit-tool-only', false, REFUSED.stderr.trim()])
  }, 60_000)
})
