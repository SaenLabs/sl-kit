#!/usr/bin/env node
// test-db.mjs: runs a unit-test command on a test database of its own worktree, so two worktrees never queue for one.
//   node .saen/test-db.mjs run [--story <id>] -- <command> [args]
// The key is --story, else the story id of the branch story/<id>-..., else the worktree folder's name; characters
// outside A-Z a-z 0-9 . _ - become -, it is cut to 64 characters, and it starts with a letter or digit. With
// commands.storyDbUp set, it runs `run-ledger.mjs db-up --story <key>` (a second call says "up already"), then the
// command with SAEN_TEST_DB=<key> in the environment; the repo's test setup reads that to pick its database.
// `run-ledger.mjs finish --story <key>` drops the database. With the hook not set, the command runs as it would
// without this wrapper, on the repo's shared database; so it does with the hook set and optIn.runLedger off (db-up
// and finish keep their record in the run ledger), saying so; under `broker.mjs run --needs stack` with a stack pool
// (SAEN_STACK_ID set) that line names the run's own pool stack instead. When the hook holds {port}, the port comes from SAEN_PORT
// (broker.mjs run --ports 1). It takes no broker lease and holds no broker name. Exit: the command's, 1 when db-up
// failed, 2 for a wrong call or a missing port. Importing it runs nothing; Node built-ins only.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const STORY_BRANCH = /^story\/(\d+(?:\.\d+)*[a-z]?)-/
const HERE = dirname(fileURLToPath(import.meta.url))

function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : ''
}

export const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  env: () => process.env,
  top: (cwd) => git(['rev-parse', '--show-toplevel'], cwd) || cwd,
  branch: (cwd) => git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd),
  spawn: (file, args, options) => spawnSync(file, args, { stdio: 'inherit', ...options }),
  out: (line) => console.log(line),
  err: (line) => console.error(line),
})

/** The database key: a story id, a branch's story id or the folder name, made of A-Za-z0-9._- only; '' when none. */
export function keyOf(story, branch, folder) {
  const raw = story ?? STORY_BRANCH.exec(branch ?? '')?.[1] ?? folder
  return String(raw).replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 64)
}

/** { hook, ledger }: commands.storyDbUp (null when not set) and whether optIn.runLedger is true. */
function hookOf(top) {
  try {
    const path = join(top, '.saen', 'process.json')
    if (!existsSync(path)) return { hook: null, ledger: false }
    const file = JSON.parse(readFileSync(path, 'utf8'))
    const hook = file?.commands?.storyDbUp
    return { hook: typeof hook === 'string' && hook.trim() !== '' ? hook : null, ledger: file?.optIn?.runLedger === true }
  } catch {
    return { hook: null, ledger: false }
  }
}

function parse(args) {
  if (args[0] !== 'run') return null
  const cut = args.indexOf('--')
  if (cut < 0 || cut === args.length - 1) return null
  const head = args.slice(1, cut)
  if (head.length === 0) return { story: null, command: args.slice(cut + 1) }
  if (head.length === 2 && head[0] === '--story') return { story: head[1], command: args.slice(cut + 1) }
  return null
}

export function main(args, system = SYSTEM) {
  const asked = parse(args)
  if (!asked) {
    system.err('usage: node .saen/test-db.mjs run [--story <id>] -- <command> [args]')
    return 2
  }
  const cwd = system.cwd()
  const top = system.top(cwd)
  const env = { ...system.env() }
  const [file, ...rest] = asked.command
  const { hook, ledger: on } = hookOf(top)
  if (hook === null || !on) {
    const why = hook === null ? 'commands.storyDbUp is not set' : 'optIn.runLedger is off (db-up needs the run ledger)'
    const stack = /^[1-9]\d{0,3}$/.test(env.SAEN_STACK_ID ?? '') ? env.SAEN_STACK_ID : null // a pool stack the run holds
    system.out(`test-db: ${why}, so this runs on ${stack ? `pool stack ${stack} (SAEN_STACK_ID), the run's own` : "the repo's shared test database"}`)
    return finish(system.spawn(file, rest, { cwd, env }))
  }
  const key = keyOf(asked.story, system.branch(cwd), basename(top))
  if (key === '') {
    system.err('test-db: no usable story key; give --story <id>')
    return 2
  }
  const up = ['db-up', '--story', key]
  if (hook.includes('{port}')) {
    if (!/^[1-9]\d{0,4}$/.test(env.SAEN_PORT ?? '')) {
      system.err('test-db: commands.storyDbUp holds {port}: run this under node .saen/broker.mjs run --ports 1 -- ...')
      return 2
    }
    up.push('--port', env.SAEN_PORT)
  }
  const ledger = system.spawn(process.execPath, [join(HERE, 'run-ledger.mjs'), ...up], { cwd: top, env })
  if (ledger.status !== 0) {
    system.err(`test-db: db-up for story ${key} failed; finish --story ${key} drops it`)
    return 1
  }
  env.SAEN_TEST_DB = key
  return finish(system.spawn(file, rest, { cwd, env }))
}

function finish(result) {
  return typeof result?.status === 'number' ? result.status : 1
}

function startedFrom() {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (startedFrom()) process.exitCode = main(process.argv.slice(2))
