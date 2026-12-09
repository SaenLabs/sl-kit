// The stand-in check for process-kit-full-check.test.ts. It ends by itself: no plan can make it live longer
// than LIMIT_MS, whatever happens to its parent and whatever signal it ignores. It never signals another process.
//
//   node stand-in.cjs <token> <plan.json>
//
// The plan, all optional: life (ms), exit (its code), ignores (SIGTERM), self (a signal it sends itself once it
// has reported), says (text for stdout), grow (MB to hold, at most 512, in steps of `step` MB), child (the file
// name of another plan, in the same folder, for a child it starts), churn (ms: it starts short-lived children
// for that long), listen (a port on 127.0.0.1), edit (a file to change), untracked (a file to make), commit
// (true: it commits the change), detach (true: the child starts its own session).
// It saves report-<pid>.json once it is going (with its TMPDIR and whether that folder exists), and end-<pid>.json
// when it ends: { why: 'life' | 'term' | 'exit' }.
'use strict'
const LIMIT_MS = 40_000
setTimeout(() => process.exit(0), LIMIT_MS).unref()
const { spawn, spawnSync } = require('node:child_process')
const { existsSync, readFileSync, renameSync, writeFileSync, appendFileSync } = require('node:fs')
const { createServer } = require('node:net')
const { dirname, join } = require('node:path')

const [token, planPath] = process.argv.slice(2)
const dir = dirname(planPath)
const plan = JSON.parse(readFileSync(planPath, 'utf8'))
const save = (what, value) => {
  const file = join(dir, `${what}-${process.pid}.json`)
  writeFileSync(`${file}.new`, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
  renameSync(`${file}.new`, file)
}
let ended = false
const end = (why, code) => {
  if (ended) return
  ended = true
  try {
    save('end', { why })
  } finally {
    process.exit(code)
  }
}
setTimeout(() => end('life', plan.exit ?? 0), Math.min(plan.life ?? 1000, LIMIT_MS))
process.on('SIGTERM', () => {
  if (!plan.ignores) end('term', 143)
})
const start = (name, detached = false) => {
  const child = spawn(process.execPath, [__filename, token, join(dir, name)], { stdio: 'ignore', detached })
  child.unref()
  return child.pid
}

let cgroup = ''
try {
  cgroup = readFileSync('/proc/self/cgroup', 'utf8')
} catch {
  // macOS
}
const kept = []
const grow = () => {
  const cap = Math.min(plan.grow, 512)
  const step = plan.step ?? 16
  const timer = setInterval(() => {
    if (kept.length * step >= cap) return clearInterval(timer)
    kept.push(Buffer.alloc(step * 1024 * 1024, 1))
  }, 100)
}

const go = () => {
  if (plan.says) process.stdout.write(plan.says)
  if (plan.edit) appendFileSync(plan.edit, 'changed\n')
  if (plan.untracked) writeFileSync(plan.untracked, 'new\n')
  if (plan.commit) {
    const git = (...args) => spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'core.hooksPath=/dev/null', ...args])
    git('commit', '-qam', 'by the stand-in')
  }
  if (plan.child) start(plan.child, plan.detach === true)
  if (plan.grow) grow()
  if (plan.churn) {
    const until = Date.now() + plan.churn
    const timer = setInterval(() => {
      if (Date.now() > until) return clearInterval(timer)
      spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30)'], { stdio: 'ignore' }).unref()
    }, 50)
  }
  const tmpdir = process.env.TMPDIR ?? null
  const tmpReady = tmpdir !== null && existsSync(tmpdir)
  const env = process.env.KIT_TEST_ENV ?? null
  const argv = process.argv.slice(2)
  const [pid, parent, cwd] = [process.pid, process.ppid, process.cwd()]
  save('report', { token, pid, parent, argv, env, cgroup, cwd, tmpdir, tmpReady })
  if (plan.self) setTimeout(() => process.kill(process.pid, plan.self), 50)
}
if (plan.listen) {
  const server = createServer((socket) => socket.destroy())
  server.listen(plan.listen, '127.0.0.1', go)
} else go()
