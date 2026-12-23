/**
 * process-kit-review-gate-absent.test.mjs — 118 fix pass: the review rule fails closed. With review-gate.mjs missing
 * beside broker.mjs, or there but not loadable, `broker.mjs run -- bash -c <HEAD's commands.verifyPr>` is refused on an
 * epic's integration branch (exit 2, the command never runs); off such a branch it runs as before, with one line.
 * local-gate.mjs verify and nightly.mjs load the gate with a plain import, so they refuse without it anywhere.
 *
 * Each test copies kit/core/.saen to a temporary folder and runs the copy's scripts from their files in a git repo of
 * its own (main, then the epic's integration branch), with SAEN_STATE_DIR and the broker off.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const EPIC = '7-demo'
const BRANCH = `feature/epic-${EPIC}`
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const temp = (prefix) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(dir)
  return dir
}
const q = (text) => `'${text.replaceAll("'", "'\\''")}'`

/** A repo on the epic's integration branch and a copy of the kit: `gate` 'missing', 'broken' or 'real'. */
function lab(gate = 'missing') {
  const dir = temp('kit-gate-absent-')
  const [top, kit, state, ran] = [join(dir, 'repo'), join(dir, 'kit'), join(dir, 'state'), join(dir, 'ran.log')]
  cpSync(CORE, kit, { recursive: true })
  if (gate === 'missing') rmSync(join(kit, 'review-gate.mjs'))
  if (gate === 'broken') writeFileSync(join(kit, 'review-gate.mjs'), "throw new Error('not loadable')\n")
  mkdirSync(top)
  mkdirSync(state, { mode: 0o700 })
  const git = (...args) => {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: top, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  const write = (path, text) => {
    mkdirSync(dirname(join(top, path)), { recursive: true })
    writeFileSync(join(top, path), text)
  }
  const verifyPr = `printf 'verifyPr\\n' >> ${q(ran)}`
  git('init', '-q', '-b', 'main')
  write(`docs/epics/${EPIC}/README.md`, '# epic\n')
  write('.saen/process.json', `${JSON.stringify({ schemaVersion: 1, optIn: { agentLimits: true, localGate: true }, commands: { verifyCommit: 'true', verifyPr } }, null, 2)}\n`)
  write('app.js', 'one\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'one')
  git('checkout', '-q', '-b', BRANCH)
  write('app.js', 'two\n')
  git('commit', '-q', '-am', 'two')
  const script = (name, args) => spawnSync(process.execPath, [join(kit, name), ...args], { cwd: top, encoding: 'utf8', timeout: 60_000,
    env: { PATH: process.env.PATH, HOME: dir, SAEN_STATE_DIR: state, SAEN_BROKER: 'off' } })
  const runs = () => (existsSync(ran) ? readFileSync(ran, 'utf8').split('\n').filter(Boolean) : [])
  return { git, verifyPr, script, runs, broker: (text = verifyPr) => script('broker.mjs', ['run', '--', 'bash', '-c', text]) }
}

describe('118 fix: a missing or unloadable review-gate.mjs refuses the verifyPr run on an epic\'s integration branch', () => {
  it.each(['missing', 'broken'])('review-gate.mjs %s: broker.mjs run of the verifyPr text is refused (exit 2), nothing ran', (gate) => {
    const l = lab(gate)
    const r = l.broker()
    expect(r.status, r.stderr).toBe(2)
    expect(r.stderr).toContain(`broker: review-gate.mjs is missing beside broker.mjs or cannot be loaded, so the review rule cannot be judged on ${EPIC}'s integration branch: commands.verifyPr is refused`)
    expect(l.runs()).toEqual([])
  })
  it('off the branch, or another bash -c text: it runs as before, with one line that there is no review rule', () => {
    const l = lab('missing')
    const other = l.broker(`${l.verifyPr} `)
    expect(other.status, other.stderr).toBe(0)
    expect(other.stderr).toContain('broker: review-gate.mjs is not beside broker.mjs: no review rule\n')
    l.git('checkout', '-q', 'main')
    const main = l.broker()
    expect(main.status, main.stderr).toBe(0)
    expect(main.stderr).toContain('broker: review-gate.mjs is not beside broker.mjs: no review rule\n')
    expect(l.runs()).toEqual(['verifyPr', 'verifyPr'])
  })
  it('with the real review-gate.mjs the review rule itself refuses, as before', () => {
    const l = lab('real')
    const r = l.broker()
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/^broker: .*the final review comes before the full check on 7-demo's integration branch/m)
    expect(l.runs()).toEqual([])
  })
  it('local-gate.mjs verify and nightly.mjs load the gate with a plain import: without it they refuse, nothing ran', () => {
    for (const gate of ['missing', 'broken']) {
      const l = lab(gate)
      const verify = l.script('local-gate.mjs', ['verify'])
      expect(verify.status, `${gate}: ${verify.stderr}`).not.toBe(0)
      expect(verify.stderr).toMatch(gate === 'missing' ? /^local-gate: an error: Cannot find module '.*review-gate\.mjs'/m : /^local-gate: an error: not loadable$/m)
      const nightly = l.script('nightly.mjs', ['run'])
      expect(nightly.status, `${gate}: ${nightly.stderr}`).not.toBe(0)
      expect(nightly.stderr).toMatch(/review-gate\.mjs/) // its import graph cannot load: missing, or not the gate's exports
      expect(nightly.stderr).toMatch(gate === 'missing' ? /ERR_MODULE_NOT_FOUND/ : /SyntaxError: The requested module '\.\/review-gate\.mjs' does not provide an export/)
      expect(l.runs()).toEqual([])
    }
  })
  it('broker-run.mjs integrationName is review-gate.mjs integrationName', async () => {
    const [run, gate] = [await import(join(CORE, 'broker-run.mjs')), await import(join(CORE, 'review-gate.mjs'))]
    for (const [text, epic] of [['{}', '7-demo'], ['{"integrationBranch":"epic/{NN}"}', '12-x'], ['not json', 'nodash'], ['{"integrationBranch":"x"}', '3-a-b']]) {
      expect(run.integrationName(text, epic)).toBe(gate.integrationName(text, epic))
    }
  })
})
