// The only way process-kit-full-check.test.ts runs full-check.mjs as a program. It calls the script's `main` with
// the script's own system and a few changes from the test's config file, and so it can never reach the real state
// folder: the test always sets SAEN_STATE_DIR, and the script's own check refuses a relative one.
//
//   node wrapper.mjs <config.json> <token> <command> [args]
//
// The config (written by the test, in the test's own folder): script (the path of full-check.mjs), token, and,
// all optional:
//   minuteMs, gib           smaller units, so a test can pass a short time limit or a small memory limit
//   files                   { path: text | null }: what readFile gives for these paths; null throws EACCES. A
//                           list instead: this process's nth read gives the nth entry, and the last one after
//   failStatm               true: reading another process's statm throws EACCES; 'gone': ENOENT, as for a
//                           process that ended between the listing and the read; 'alternate': EACCES on
//                           every second read only; 'then-gone': EACCES, and the next read of that process's
//                           stat, before /proc is listed again, throws ENOENT, as for a process that ended
//                           while its file was read (a new listing finds it again)
//   pssKb                   a number: every smaps_rollup gives this PSS in kB (each read is still written down)
//   failPss                 true: every smaps_rollup throws EACCES (each read is still written down)
//   tools                   { "<file> <args>": text | null }: what a macOS tool gives; a list, as for files
//   failDir                 a regular expression: readDir throws EACCES for a path that matches it
//   killAt                  'record' | 'started' | 'after-started' | 'running' | 'result': the runner sends
//                           itself SIGKILL there ('running': killDelayMs after the check starts)
//   gitFailAfterStart       true: once `started` is saved, every git status fails
//   lingerMs                a number: the runner stays alive this long after main has saved the result
//   fastStart               true: start's 30-second wait passes ten times as fast
//   allowKill               true: SIGKILL may be sent (only over the memory limit)
//   inMemory                a list of paths: inMemory (tmpfs or ramfs) is true for these and false for any other
//   machine                 the text of the computer's machine file (prod-guard.mjs), as the root-owned one; the
//                           home is then the test's folder, so the remembered file never reaches the real home
//   cpus, loadavg, memory   the broker's view of the computer: its CPUs, the load averages ([1, 5, 15] minutes) and
//                           { totalGb, availableGb }, so what a lease can be granted does not follow the machine's load
// THE RECORD STORE: the full run's check record (check-records.mjs append) goes to full-run-records.jsonl instead.
// THE SIGNAL GUARD: the script's `signal` reaches a process only when its command line holds the token, it is
// not this process, and it is SIGTERM (or SIGKILL with allowKill). Every call is written to signals.jsonl,
// sent or not. A refused one throws, as a failed signal does.
// The runner that `start` starts is this wrapper again, with the same config and token.
import nodeFs, { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { performance } from 'node:perf_hooks'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import process from 'node:process'

if (!process.env.SAEN_STATE_DIR?.startsWith('/')) throw new Error('SAEN_STATE_DIR must be set, to a full path')
const [configPath, token, ...args] = process.argv.slice(2)
const config = JSON.parse(readFileSync(configPath, 'utf8'))
if (config.token !== token) throw new Error('the token is not the config file’s')
const dir = dirname(configPath)
const note = (file, value) => appendFileSync(join(dir, file), `${JSON.stringify(value)}\n`, { mode: 0o600 })
const { main, SYSTEM } = await import(pathToFileURL(config.script).href)
const runner = args[0] === '_runner'

const selfKill = () => process.kill(process.pid, 'SIGKILL') // this process only
let started = false
const realLink = nodeFs.linkSync
const realUnlink = nodeFs.unlinkSync
let killAfterUnlink = false
Object.assign(nodeFs, {
  linkSync: (from, to) => {
    const name = String(to).split('/').pop()
    if (runner && config.killAt === name) selfKill()
    if (runner && config.killAt === 'result' && name === 'result') selfKill()
    realLink(from, to)
    if (name === 'started') started = true
    if (runner && config.killAt === 'after-started' && name === 'started') killAfterUnlink = true
  },
  // saveOnce removes its draft last: only then is `started` saved
  unlinkSync: (path) => {
    realUnlink(path)
    if (killAfterUnlink) selfKill()
  },
})
syncBuiltinESMExports()

function commandLine(pid) {
  try {
    if (process.platform !== 'darwin') return readFileSync(`/proc/${pid}/cmdline`, 'latin1').split('\0').join(' ')
    const ran = spawnSync('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command='], { encoding: 'latin1', env: {} })
    return ran.status === 0 ? ran.stdout : ''
  } catch {
    return ''
  }
}

let statmReads = 0
const reads = new Map()
/** A config answer: a list gives its nth entry on this process's nth read of `key`, and its last one after. */
const nth = (key, value) => {
  if (!Array.isArray(value)) return value
  const count = (reads.get(key) ?? 0) + 1
  reads.set(key, count)
  return value[Math.min(count, value.length) - 1]
}
const vanished = new Set()
const fault = (code) => Object.assign(new Error(code), { code })
const system = {
  ...SYSTEM,
  ...(config.minuteMs && { minuteMs: config.minuteMs }),
  ...(config.gib && { gib: config.gib }),
  ...(config.fastStart && args[0] === 'start' && { now: () => performance.now() * 10 }),
  ...(config.machine && {
    machinePaths: () => ['/fake/etc/saen-kit/machine.json'],
    statMachine: () => ({ link: false, file: true, uid: 0, mode: 0o100644, size: Buffer.byteLength(config.machine) }),
    readMachine: () => Buffer.from(config.machine),
    home: () => dir, // the remembered machine file goes to the test's own folder, never the real ~/.saen-kit
  }),
  ...(config.cpus && { cpus: () => config.cpus }),
  ...(config.loadavg && { loadavg: () => config.loadavg, busyCores: () => null }), // busy cores unread: the load stands (R13e)
  ...(config.inMemory && { inMemory: (path) => config.inMemory.includes(path) }),
  ...(config.memory && { memory: () => ({ total: config.memory.totalGb * 1024 ** 3, available: config.memory.availableGb * 1024 ** 3 }) }),
  readFile: (path) => {
    if (/\/smaps_rollup$/.test(path)) {
      note('pss-reads.jsonl', { path })
      if (typeof config.pssKb === 'number') return Buffer.from(`Rss:              999999 kB\nPss:              ${config.pssKb} kB\n`)
      if (config.failPss) throw fault('EACCES')
    }
    if (config.files && Object.hasOwn(config.files, path)) {
      const value = nth(path, config.files[path])
      if (value === null) throw fault('EACCES')
      return Buffer.from(value)
    }
    if (vanished.delete(path)) throw fault('ENOENT')
    if (config.failStatm && /^\/proc\/\d+\/statm$/.test(path) && path !== `/proc/${process.pid}/statm`) {
      statmReads += 1
      const code = config.failStatm === 'gone' ? 'ENOENT' : 'EACCES'
      if (config.failStatm === 'then-gone') vanished.add(path.slice(0, -1))
      if (config.failStatm !== 'alternate' || statmReads % 2 === 0) throw fault(code)
    }
    return SYSTEM.readFile(path)
  },
  readDir: (path) => {
    if (path === '/proc') vanished.clear()
    if (config.failDir && new RegExp(config.failDir).test(path)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    return SYSTEM.readDir(path)
  },
  tool: (file, list, timeout) => {
    const key = `${file} ${list.join(' ')}`
    if (config.tools && Object.hasOwn(config.tools, key)) {
      const value = nth(key, config.tools[key])
      return value === null ? null : { pid: 0, text: value }
    }
    return SYSTEM.tool(file, list, timeout)
  },
  git: (top, list) => {
    if (config.gitFailAfterStart && started && list.includes('status')) return { ok: false, status: 128, stdout: Buffer.alloc(0), stderr: Buffer.from('made to fail') }
    return SYSTEM.git(top, list)
  },
  signal: (pid, name) => {
    const line = commandLine(pid)
    const why =
      pid === process.pid ? 'this process' :
      !line.includes(token) ? 'not the test’s own process' :
      name === 'SIGKILL' && !config.allowKill ? 'SIGKILL is not allowed in this test' : null
    note('signals.jsonl', { pid, name, sent: why === null, why, by: args[0] })
    if (why !== null) throw new Error(`the guard refused: ${why}`)
    SYSTEM.signal(pid, name)
  },
  // the check-record store stands in as full-run-records.jsonl beside the config: never the real store
  appendRecord: (record) => note('full-run-records.jsonl', record),
  startRunner: (list, cwd) => {
    try {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), configPath, token, '_runner', ...list], { cwd, detached: true, stdio: 'ignore' })
      child.on('error', () => {})
      child.unref()
      note('runners.jsonl', { pid: child.pid })
      return child.pid
    } catch {
      return undefined
    }
  },
  startCheck: (...given) => {
    const check = SYSTEM.startCheck(...given)
    if (runner && config.killAt === 'running') setTimeout(selfKill, config.killDelayMs ?? 500)
    return check
  },
}

if (!existsSync(config.script)) throw new Error('no script')
const code = await main(args, system)
if (runner && config.lingerMs) await new Promise((done) => setTimeout(done, config.lingerMs))
process.exit(code)
