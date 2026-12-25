/**
 * story-owns.mjs — may a story own the judge file a write goes to (R13)? Moved out of agent-lock.mjs in kit 1.9.8
 * (story 119.12), which loads it in both its modes and passes its own git helpers and caches in (`lock` below).
 *
 * Part of the process kit (guard layer): identical in every repo, not edited in a repo. It imports session-roles.mjs
 * (core) for the epic tree, and no other kit file; importing it runs nothing. When it cannot be loaded, agent-lock.mjs
 * takes it that no story owns any judge file.
 *
 * storyOwns(rel, top, ctx, lock) is true only when ONE story, read as committed on its integration branch, lists `rel`
 * in its `## Files`, and the write goes to that story's own worktree `top`: a linked worktree of the repo whose branch
 * is `story/<id>-<slug>`. Anything it cannot read, or that does not match exactly one story, is false.
 *
 * THE STORY OF THE CALL. Either
 *   - (1.9.7) the payload's cwd is in `top`, and <id> is the id of `top`'s branch; or
 *   - (1.9.8) the cwd is in the epic tree of <id>'s epic (the part of <id> before its dot: session-roles.mjs
 *     integrationTree, THE EPIC TREE there), and the call is a subagent's: its brief names <id> and no other story.
 *     The brief is the subagent's first user message (the Agent call's prompt), read as agent-runs.mjs reads a story:
 *     outside code blocks, a `Story: <id>` line, a `STORY-<id>…md` name and `story <id>` (story-<id>, story/<id>)
 *     all count, and their ids must be one. No later line counts (a tool result, a second message). The subagent's log
 *     is the payload's transcript_path when that is `<dir>/<session>/subagents/agent-<x>.jsonl` (x the agent_id when
 *     one is given), else `<dir>/<session>/subagents/agent-<agent_id>.jsonl` beside the main session's log
 *     `<dir>/<session>.jsonl`; a plain file, never a link, of which the first 4 MiB are read. No agent_id with a main
 *     log: the main session, which this route never serves. The integration branch the story is found on must be the
 *     branch the epic tree is on.
 *
 * THE STORY'S FILES (H13: as committed on its integration branch, as 1.9.7 reads them; never at the story worktree's
 * HEAD, its story branch or its disk, so an agent's own commit or edit cannot widen them): exactly one epic folder
 * docs/epics/<NN>-<slug>/ on the local branches named by the repo's integrationBranch (read from the default ref's
 * committed settings; it must hold {NN} and {slug}, filled from the folder) holds stories/STORY-<id>-*.md, and exactly
 * one such file is on that folder's own integration branch; it is read from that local ref, and lists `rel` in
 * `## Files` (collision-check.mjs's rules: backticked spans outside parentheses; items starting `Read only` or `Not`
 * skipped).
 *
 * It is a mistake guard, as the lock is: a subagent's log is a file of the user's, which a process of the user can
 * write.
 *
 * Exports: storyOwns(rel, top, ctx, lock) -> boolean, where ctx is { cwd, transcript?, agent? } and lock is
 * { kit, git, lines, folderState, linkedWorktree, repoInfo, treeEntry, blobText, expandBraces } from agent-lock.mjs;
 * briefIds(text) -> the distinct story ids a brief names; filesPaths(text, expandBraces) -> the paths of `## Files`.
 */
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

/** session-roles.mjs, or null when it cannot be loaded: then only the cwd route stands. */
const ROLES = await import('./session-roles.mjs').catch(() => null)

const SETTINGS_FILE = '.saen/process.json'
const MAX_TRANSCRIPT = 4 * 1024 * 1024
const MAX_BRIEF = 200_000
const AGENT = /^[A-Za-z0-9_-]{1,128}$/
const SUBAGENT_LOG = /\/[^/]+\/subagents\/agent-([^/]+)\.jsonl$/
const STORY_BRANCH = /^story\/([A-Za-z0-9][A-Za-z0-9.]*)-[^\s]+$/
// A story id is `\d+\.\d+[a-z]?` (agent-runs.mjs's patterns); idOf drops a second letter.
const re = (source, flags) => new RegExp(source.replace('ID', '(\\d+\\.\\d+[a-z]*)'), flags)
const STORY = re('(?<![A-Za-z])story[-/ ]?ID', 'gi')
const STORY_LINE = re('^[ \\t]*Story:[ \\t]*(?:story[-/ ]?)?ID', 'gim')
const STORY_FILE = re('(?<![A-Za-z])STORY-ID[A-Za-z0-9._-]*\\.md(?![A-Za-z0-9])', 'gi')
const idOf = (id) => (/[a-z]{2}$/i.test(id) ? id.replace(/[a-z]+$/i, '') : id).toLowerCase()
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const realOf = (path) => {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

/** R13 (above): true only when the one story of the call, as committed on its integration branch, lists `rel`. */
export function storyOwns(rel, top, ctx, lock) {
  try {
    const cwdTop = lock.kit.findTop(ctx.cwd)
    if (!cwdTop.ok || !lock.linkedWorktree(top)) return false
    const id = STORY_BRANCH.exec(lock.folderState(top).branch ?? '')?.[1]
    if (!id) return false
    const epicBranch = cwdTop.top === top ? null : briefRoute(id, cwdTop.top, top, ctx, lock)
    if (epicBranch === false) return false
    const own = committedStory(id, top, lock)
    if (own === null || (epicBranch !== null && own.ref !== `refs/heads/${epicBranch}`)) return false
    const text = lock.blobText(top, own.entry)
    return text !== null && filesPaths(text, lock.expandBraces).some((p) => lock.kit.matchesPath(p, rel))
  } catch {
    return false
  }
}

/** The 1.9.8 route: the branch of the epic tree the cwd is in, when the subagent's brief names `id` alone; else false. */
function briefRoute(id, cwdTop, top, ctx, lock) {
  if (ROLES === null) return false
  const brief = briefOf(ctx)
  const ids = brief === null ? [] : briefIds(brief)
  if (ids.length !== 1 || ids[0] !== idOf(id)) return false
  const tree = ROLES.integrationTree(top, id.split('.')[0])
  if (tree === null || realOf(tree) === null || realOf(tree) !== realOf(cwdTop)) return false
  return lock.folderState(cwdTop).branch ?? false
}

/** The distinct story ids a brief names outside its code blocks (THE STORY OF THE CALL above). */
export function briefIds(text) {
  if (typeof text !== 'string' || text.length > MAX_BRIEF) return []
  let open = false
  const keep = (line) => (/^[ \t]*(```|~~~)/.test(line) ? ((open = !open), false) : !open)
  const kept = text.split('\n').filter(keep).join('\n')
  const ids = [STORY_LINE, STORY_FILE, STORY].flatMap((pattern) => [...kept.matchAll(pattern)].map((m) => idOf(m[1])))
  return [...new Set(ids)]
}

/** The subagent's log path (THE STORY OF THE CALL above), or null. */
function logOf(ctx) {
  const given = ctx.transcript
  const agent = ctx.agent === undefined || ctx.agent === null ? null : ctx.agent
  if (typeof given !== 'string' || !given.startsWith('/') || !given.endsWith('.jsonl')) return null
  if (agent !== null && (typeof agent !== 'string' || !AGENT.test(agent))) return null
  const own = SUBAGENT_LOG.exec(given)
  if (own !== null) return agent === null || own[1] === agent ? given : null
  return agent === null ? null : join(dirname(given), basename(given, '.jsonl'), 'subagents', `agent-${agent}.jsonl`)
}

/** The text of the subagent's first user message, or null when its log cannot be read. */
function briefOf(ctx) {
  const path = logOf(ctx)
  if (path === null) return null
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = fstatSync(fd)
    if (!info.isFile()) return null
    const bytes = Buffer.alloc(Math.min(info.size, MAX_TRANSCRIPT))
    const read = readSync(fd, bytes, 0, bytes.length, 0)
    for (const line of bytes.subarray(0, read).toString('utf8').split('\n')) {
      let value
      try {
        value = JSON.parse(line)
      } catch {
        continue // a line cut at the limit, or not JSON
      }
      if (!isObject(value) || value.type !== 'user') continue
      const content = isObject(value.message) ? value.message.content : undefined
      if (typeof content === 'string') return content
      if (!Array.isArray(content)) return ''
      return content.filter((part) => isObject(part) && part.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n')
    }
    return null
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** THE STORY'S FILES (above): { ref, entry } of story `id` on its own integration branch, or null. */
function committedStory(id, top, lock) {
  const info = lock.repoInfo(top)
  if (!info.ref) return null
  const settingsEntry = lock.treeEntry(top, info.ref.commit, SETTINGS_FILE)
  const settingsText = settingsEntry && lock.blobText(top, settingsEntry)
  const template = settingsText && JSON.parse(settingsText).integrationBranch
  if (typeof template !== 'string' || !template.includes('{NN}') || !template.includes('{slug}')) return null
  const branchName = new RegExp(
    `^${escapeRegExp(template).replace('\\{NN\\}', '(?<NN>[0-9]+)').replace('\\{slug\\}', '(?<slug>[^/]+)')}$`,
  )
  const storyName = new RegExp(`^docs/epics/([^/]+)/stories/STORY-${escapeRegExp(id)}-[^/]*\\.md$`)
  const holding = new Set()
  let own = null
  for (const ref of lock.lines(lock.git(top, ['for-each-ref', '--format=%(refname)', 'refs/heads/']).out)) {
    const m = branchName.exec(ref.slice('refs/heads/'.length))
    if (!m) continue
    const folder = `${m.groups.NN}-${m.groups.slug}`
    const listed = lock.git(top, ['ls-tree', '-r', '-z', '--full-tree', ref, '--', 'docs/epics/'])
    if (!listed.ok) return null
    const mine = []
    for (const line of listed.out.toString('utf8').split('\0')) {
      const e = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t(.*)$/s.exec(line)
      const s = e && storyName.exec(e[4])
      if (!s) continue
      holding.add(s[1])
      if (s[1] === folder) mine.push({ mode: e[1], id: e[3] })
    }
    if (mine.length > 1 || (mine.length && own)) return null
    if (mine.length) own = { ref, entry: mine[0] }
  }
  return holding.size === 1 && own ? own : null
}

/** The paths a story's `## Files` lists, read by collision-check.mjs's rules. */
export function filesPaths(text, expandBraces) {
  const all = text.split(/\r?\n/)
  const start = all.findIndex((l) => /^## Files\s*$/.test(l))
  if (start === -1) return []
  const items = []
  const paragraph = []
  let current = null
  for (const line of all.slice(start + 1)) {
    if (/^## /.test(line)) break
    if (line.startsWith('- ')) {
      current = { text: line.slice(2) }
      items.push(current)
    } else if (current && /^\s+\S/.test(line)) current.text += ` ${line.trim()}`
    else {
      current = null
      if (line.trim() !== '') paragraph.push({ text: line.trim() })
    }
  }
  const paths = []
  for (const item of items.length ? items : paragraph) {
    const itemText = item.text.trim()
    if (/^(Read only|Not)\b/i.test(itemText)) continue
    let depth = 0
    for (const part of itemText.split(/(`[^`]*`)/)) {
      if (part.length >= 2 && part.startsWith('`') && part.endsWith('`')) {
        const raw = part.slice(1, -1)
        if (depth > 0 || raw === '' || /\s/.test(raw)) continue
        const span = raw.replace(/:\d+(-\d+)?$/, '')
        if (span.includes('/') || span.includes('.')) paths.push(...expandBraces(span))
        continue
      }
      for (const c of part) {
        if (c === '(') depth++
        else if (c === ')' && depth > 0) depth--
      }
    }
  }
  return paths
}
