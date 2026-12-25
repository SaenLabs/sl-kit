/**
 * process-kit-tool-check.test.mjs — story 119.15: the tools line and the Python check (`kit/core/.saen/tool-check.mjs`):
 * what the repo asks (DW-4), the tools line, the notes and the one refusal (DW-5), and break-it B-4.
 *
 * Each case has its own folder; the Pythons are stub scripts printing a version, on a PATH of their own: the machine's
 * own python3 is never asked. The settings are the default refs' as readDefaultChecks gives them (one case reads a
 * real repo).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as TC from '../../kit/core/.saen/tool-check.mjs'
import { childEnv } from '../setup/no-real-home.mjs'

const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
const temp = (prefix) => { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); scratch.push(d); return d }
const NODE = `tools: node ${process.versions.node} (${process.execPath})`

/** A stub Python at dir/name printing `Python <version>` (or sleeping `sleep` s first). */
function stub(dir, name, version, sleep = 0) {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, name)
  writeFileSync(path, `#!/bin/sh\n${sleep ? `exec sleep ${sleep}\n` : ''}echo "Python ${version}"\n`)
  chmodSync(path, 0o755)
  return path
}
/** A folder with `files`, and a system whose PATH is `path` and whose default-ref settings are `settings`. */
function lab(files, settings = { checks: {} }, path = []) {
  const top = temp('kit-tool-check-')
  for (const [name, text] of Object.entries(files)) writeFileSync(join(top, name), text)
  const system = { ...TC.SYSTEM, env: () => ({ PATH: path.join(':') }), settings: () => settings }
  return { top, check: () => TC.toolCheck(top, system) }
}
const ON = (python) => ({ checks: { worktreeReady: true }, tools: { python } })

describe('DW-4: what the repo asks, and the Python found', () => {
  it.each([
    ['3.12', '3.12.0', true], ['3.12', '3.12.9', true], ['3.12', '3.13.0', false], ['3.12', '3.11.9', false],
    ['3.12.1', '3.12.1', true], ['3.12.1', '3.12.5', true], ['3.12.1', '3.12.0', false], ['3.12.1', '3.13.0', false],
    ['3', '3.9.6', true], ['3', '2.7.18', false],
    ['system', '3.12.0', null], ['pypy3.10', '3.10.0', null], ['3.12-dev', '3.12.0', null],
  ])('.python-version %s and Python %s: %s', (text, version, fits) => {
    const top = temp('kit-tool-asks-')
    writeFileSync(join(top, '.python-version'), `${text}\nignored second line\n`)
    expect(TC.pythonFits(version, TC.pythonAsks(top))).toBe(fits)
  })
  it.each([
    ['>=3.10', '3.12.1', true], ['>=3.10,<3.13', '3.13.0', false], ['>3.9, <=3.12', '3.12.0', true], ['==3.11.4', '3.11.4', true],
    ['==3.11.4', '3.11.5', false], ['~=3.10', '3.12.0', true], ['~=3.10', '4.0.0', false], ['~=3.10.2', '3.10.9', true],
    ['~=3.10.2', '3.11.0', false], ['<3', '3.0.0', false], ['==3.12.*', '3.12.0', null], ['>=3.10 || <2', '3.12.0', null], ['', '3.12.0', null],
  ])('pyproject.toml requires-python %s and Python %s: %s', (range, version, fits) => {
    const top = temp('kit-tool-asks-')
    writeFileSync(join(top, 'pyproject.toml'), `[project]\nname = "x"\nrequires-python = "${range}"\n`)
    const asks = TC.pythonAsks(top)
    expect(asks.from).toBe('pyproject.toml')
    expect(TC.pythonFits(version, asks)).toBe(fits)
  })
  it('.python-version wins over pyproject.toml; with neither, or no requires-python, nothing is asked and no Python is run', () => {
    const top = temp('kit-tool-asks-')
    writeFileSync(join(top, '.python-version'), '3.11\n')
    writeFileSync(join(top, 'pyproject.toml'), 'requires-python = ">=3.12"\n')
    expect(TC.pythonAsks(top)).toMatchObject({ from: '.python-version', text: '3.11' })
    const asked = []
    const system = { ...TC.SYSTEM, version: (p) => (asked.push(p), '3.12.0'), runnable: () => true, settings: () => ({ checks: {} }) }
    for (const files of [{}, { 'pyproject.toml': '[project]\nname = "x"\n' }]) {
      const l = temp('kit-tool-none-')
      for (const [n, t] of Object.entries(files)) writeFileSync(join(l, n), t)
      expect(TC.toolCheck(l, system)).toEqual({ notes: [`${NODE}, python: not asked`] })
    }
    expect(asked).toEqual([])
  })
  it('the Python found: tools.python (a path, or a word looked up on PATH), else python3 on PATH; asked --version as a list of arguments', () => {
    const bin = temp('kit-tool-bin-')
    stub(bin, 'python3', '3.12.4')
    stub(bin, 'python3.11', '3.11.2')
    const own = stub(join(temp('kit-tool-opt-'), 'bin'), 'python3', '3.12.9')
    expect(lab({ '.python-version': '3.12' }, { checks: {} }, [bin]).check().notes[0]).toBe(`${NODE}, python 3.12.4 (${join(bin, 'python3')})`)
    expect(lab({ '.python-version': '3.11' }, { checks: {}, tools: { python: 'python3.11' } }, [bin]).check().notes[0]).toBe(`${NODE}, python 3.11.2 (${join(bin, 'python3.11')})`)
    expect(lab({ '.python-version': '3.12' }, { checks: {}, tools: { python: own } }, [bin]).check().notes[0]).toBe(`${NODE}, python 3.12.9 (${own})`)
    const args = []
    const system = { ...TC.SYSTEM, env: () => ({ PATH: bin }), settings: () => ({ checks: {} }), version: (path) => (args.push(path), TC.SYSTEM.version(path)) }
    const top = lab({ '.python-version': '3.12' }).top
    TC.toolCheck(top, system)
    expect(args).toEqual([join(bin, 'python3')])
  })
  it('the probe has a 5 s limit: a Python that does not answer in time is a note, not a hang', () => {
    const bin = temp('kit-tool-slow-')
    stub(bin, 'python3', '3.12.0', 30)
    const t0 = Date.now()
    const { notes } = lab({ '.python-version': '3.12' }, { checks: {} }, [bin]).check()
    expect(Date.now() - t0).toBeLessThan(15_000)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(4_900)
    expect(notes).toEqual([`${NODE}, python: not found (${join(bin, 'python3')} did not answer --version)`])
  }, 30_000)
})

describe('DW-5: the tools line, the notes and the one refusal', () => {
  it('the refusal: only with checks.worktreeReady true and tools.python set, one line naming the Python and the file', () => {
    const bin = temp('kit-tool-bin-')
    const old = stub(bin, 'python3', '3.9.6')
    expect(lab({ '.python-version': '3.12' }, ON(old), [bin]).check()).toEqual({ refuse: `this is Python 3.9.6 (${old}), and .python-version asks for 3.12: ` +
      'put a Python in that range first on PATH, or set tools.python, then run again. Nothing ran' })
    expect(lab({ 'pyproject.toml': 'requires-python = ">=3.10"\n' }, ON(old), [bin]).check().refuse).toContain(`this is Python 3.9.6 (${old}), and pyproject.toml asks for >=3.10: put a Python`)
    expect(lab({ '.python-version': '3.12' }, ON(join(bin, 'nothing-here')), [bin]).check().refuse).toContain('did not answer --version, and .python-version asks for 3.12')
  })
  it('without the key, or without tools.python, a Python outside the range is a note; a text it cannot judge is a note', () => {
    const bin = temp('kit-tool-bin-')
    const old = stub(bin, 'python3', '3.9.6')
    for (const settings of [{ checks: { worktreeReady: false }, tools: { python: old } }, { checks: { worktreeReady: true } }, { checks: {} }]) {
      expect(lab({ '.python-version': '3.12' }, settings, [bin]).check(), JSON.stringify(settings)).toEqual({ notes: [`${NODE}, python 3.9.6 (${old})`,
        `this is Python 3.9.6 (${old}), and .python-version asks for 3.12; the run goes on`] })
    }
    for (const text of ['system', 'pypy3.10']) {
      expect(lab({ '.python-version': text }, ON(old), [bin]).check()).toEqual({ notes: [`${NODE}, python 3.9.6 (${old})`,
        `.python-version holds ${text}, which cannot be judged here; the run goes on with Python 3.9.6`] })
    }
    expect(lab({ '.python-version': '3.12' }, { checks: {} }, []).check()).toEqual({ notes: [`${NODE}, python: not found (no python3 on PATH)`] })
  })
  it('B-4: .python-version 3.12, tools.python a 3.12 at /opt-like path, python3 on PATH a 3.9: passes naming the tools.python one; unset: a note, it runs', () => {
    const path = temp('kit-tool-path-')
    stub(path, 'python3', '3.9.18')
    const py312 = stub(join(temp('kit-tool-opt-'), 'py312', 'bin'), 'python3', '3.12.3')
    expect(lab({ '.python-version': '3.12' }, ON(py312), [path]).check()).toEqual({ notes: [`${NODE}, python 3.12.3 (${py312})`] })
    const unset = lab({ '.python-version': '3.12' }, { checks: { worktreeReady: true } }, [path]).check()
    expect(unset.refuse).toBeUndefined()
    expect(unset.notes[1]).toBe(`this is Python 3.9.18 (${join(path, 'python3')}), and .python-version asks for 3.12; the run goes on`)
  })
  it('the settings come from the default refs (readDefaultChecks), never the work tree', () => {
    const top = temp('kit-tool-repo-')
    const git = (...args) => expect(spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: top, env: childEnv({}) }).status).toBe(0)
    const bin = temp('kit-tool-bin-')
    const old = stub(bin, 'python3', '3.9.6')
    git('init', '-q', '-b', 'main')
    mkdirSync(join(top, '.saen'))
    writeFileSync(join(top, '.saen', 'process.json'), JSON.stringify({ checks: { worktreeReady: true }, tools: { python: old } }))
    writeFileSync(join(top, '.python-version'), '3.12\n')
    git('add', '-A')
    git('commit', '-qm', 'on')
    writeFileSync(join(top, '.saen', 'process.json'), JSON.stringify({}))
    expect(TC.toolCheck(top, { ...TC.SYSTEM, env: () => ({ PATH: bin }) }).refuse).toContain('this is Python 3.9.6')
  })
})
