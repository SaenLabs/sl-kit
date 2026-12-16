#!/usr/bin/env node
/**
 * lock-sync.mjs — may the kit's sync command change the kit lock in this worktree? (kit 1.9.0, story 112.29)
 *
 * Part of the process kit (guard layer): identical in every repo, not edited in a repo.
 * It uses Node built-ins, git, the core layer's opt-in.mjs and approvals-records.mjs, and it changes nothing.
 *
 * agent-lock.mjs's judge-file watch runs it, only when a call changed `.saen/process-kit.lock.json`: it reads
 * { command, cwd, top, ref } as JSON on stdin (ref: the default ref's commit) and prints one word, or nothing:
 *   integration  `command` is the kit's sync command and `top` is the linked worktree on the integration branch of an
 *                epic whose README, as committed there, holds a `Plan approved` record: the change stands.
 *   story        it is the sync command and `top` is a story worktree of such an epic: the change is put back.
 *   (nothing)    anything else: the watch does what it did before (story 112.4).
 * A failure prints nothing.
 *
 * THE SYNC COMMAND is one command and nothing else, so no other write can come with it:
 *   [cd <folder> && ][nice [-n N] ]<sync>[ <plain words>][ 2>&1][ | tail|head [-n] [N]]
 *   <sync>: saenlabs-kit sync (also after npx), node <path>/saenlabs-kit.mjs sync, saen process sync (also after
 *           npx, pnpm or pnpm exec), node <path>/cli/dist/cli.js process sync
 * It reads the words, not the program they name: a mistake lock, as agent-lock.mjs's header says.
 */
import { spawnSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { findTop, gitEnv, readCommitSettings, SAFE_GIT } from './opt-in.mjs'
import { parseRecords } from './approvals-records.mjs'

const WORD = '[A-Za-z0-9._/=@:+-]+'
const SYNC = [
  '(?:npx (?:(?:--no-install|--no|-y|--yes) )?)?saenlabs-kit sync',
  `node (?:${WORD}/)?saenlabs-kit\\.mjs sync`,
  '(?:(?:npx|pnpm exec|pnpm) )?saen process sync',
  `node (?:${WORD}/)?cli/dist/cli\\.js process sync`,
].join('|')
const COMMAND = new RegExp(`^(?:cd (${WORD}) && )?(?:nice (?:-n \\d+ )?)?(?:${SYNC})(?: ${WORD})*(?: 2>&1)?(?: \\| (?:tail|head)(?: -n)?(?: -?\\d+)?)?$`)

function git(top, args) {
  const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], { cwd: top, env: gitEnv({ LC_ALL: 'C' }), encoding: 'utf8', timeout: 2000, maxBuffer: 4 * 1024 * 1024 })
  if (r.error || r.status !== 0) throw new Error('git failed')
  return r.stdout
}

/** `integration`, `story` or '' (see the header). */
function verdict({ command, cwd, top, ref }) {
  const match = COMMAND.exec(command.trim())
  if (!match) return ''
  const found = findTop(resolve(cwd, match[1] ?? '.'))
  if (!found.ok || realpathSync(found.top) !== realpathSync(top)) return ''
  if (!lstatSync(join(top, '.git')).isFile()) return '' // the main checkout is neither
  const branch = git(top, ['symbolic-ref', '-q', 'HEAD']).trim().replace(/^refs\/heads\//, '')
  const settings = readCommitSettings(ref, top)
  const template = settings.ok ? JSON.parse(git(top, ['show', `${ref}:.saen/process.json`])).integrationBranch : null
  if (typeof template !== 'string' || !template.includes('{NN}') || !template.includes('{slug}')) return ''
  const escaped = template.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const integration = new RegExp(`^${escaped.replace('\\{NN\\}', '(?<NN>[0-9]+)').replace('\\{slug\\}', '(?<slug>[^/]+)')}$`)
  /** The epic folder of an integration branch whose plan is approved there, else null. */
  const approved = (name) => {
    const m = integration.exec(name)
    if (!m) return null
    const folder = `docs/epics/${m.groups.NN}-${m.groups.slug}`
    try {
      return parseRecords(git(top, ['cat-file', 'blob', `refs/heads/${name}:${folder}/README.md`])).plan?.words ? folder : null
    } catch {
      return null // no README there
    }
  }
  if (approved(branch) !== null) return 'integration'
  const id = /^story\/([A-Za-z0-9][A-Za-z0-9.]*)-\S+$/.exec(branch)?.[1]
  if (!id) return ''
  const story = new RegExp(`/STORY-${id.replaceAll('.', '\\.')}-[^/]*\\.md$`)
  for (const name of git(top, ['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads/']).split('\n')) {
    const folder = approved(name)
    if (folder !== null && git(top, ['ls-tree', '-r', '--name-only', `refs/heads/${name}`, '--', `${folder}/stories/`]).split('\n').some((path) => story.test(path))) return 'story'
  }
  return ''
}

try {
  process.stdout.write(verdict(JSON.parse(readFileSync(0, 'utf8'))))
} catch {
  // nothing printed: the watch treats the change as any other
}
