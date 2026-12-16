// watchman-status.mjs: the watchman's one-page status file, and the reader of the live agents it and attention.mjs use.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by attention.mjs; it
// has no command line, and importing it runs nothing. It uses Node built-ins and run-ledger.mjs's safeText.
//
//   agentsOf(ctx, known, silent)  { agents, read }: the subagent transcripts (`agent-*.jsonl`) under
//                       <home>/.claude/projects for the known repos' folders, written in the last 60 minutes or named in
//                       `silent` (a set of ids); read: false when the projects folder cannot be read. Each agent:
//                       { id, repo, epic, story, tool, target, running, since }. Only the first 64 KiB (the brief, the
//                       first time) and the last 256 KiB (the last tool call) of a transcript are read.
//   epicOf(ctx, known, repo, story, worktree)  the epic folder name of a story or a worktree, else `unknown`.
//   storyOf(ctx, worktree)  the story id of a worktree: its folder name ends in one after a character that is no digit
//                       or dot (`12.1`, `wt-12.1`), else its branch is `story/<id>…` (git symbolic-ref, read only); null.
//   statusText(page)    the file's text, at most 8 KB: past that the oldest rows are cut and a line says how many.
//                       page: { epic, time, agents, leases, waits, items, unread }. All text is escaped.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { safeText } from './run-ledger.mjs'

const LIVE_MS = 60 * 60_000
const [HEAD, TAIL, LIMIT, ID] = [64 * 1024, 256 * 1024, 8 * 1024, String.raw`(\d+\.\d+[a-z]?)`]
const BRIEF = [new RegExp(`^[ \\t]*Story:[ \\t]*(?:story[-/ ]?)?${ID}`, 'im'), new RegExp(`STORY-${ID}`), new RegExp(`(?<![A-Za-z])story[-/ ]?${ID}`, 'i')]
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const clean = (text, max = 80) => safeText(String(text ?? '').replace(/\s+/g, ' ').slice(0, max)).replace(/\|/g, '/')

/** The first `HEAD` and the last `TAIL` bytes of a regular file, never through a link: { head, tail } or null. */
function ends(path) {
  const fd = attempt(() => openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK))
  if (fd === null) return null
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) return null
    const read = (from, length) => { const bytes = Buffer.alloc(length); readSync(fd, bytes, 0, length, from); return bytes.toString('utf8') }
    const n = Math.min(TAIL, stat.size)
    return { head: read(0, Math.min(HEAD, stat.size)), tail: read(stat.size - n, n) }
  } catch { return null } finally { closeSync(fd) }
}

const lines = (text) => text.split('\n').flatMap((line) => { const one = attempt(() => JSON.parse(line)); return one && typeof one === 'object' ? [one] : [] })

/** See the top of this file. */
export function storyOf(ctx, worktree) {
  if (typeof worktree !== 'string' || worktree === '') return null
  return new RegExp(`(?:^|[^0-9.])${ID}$`).exec(basename(worktree))?.[1]
    ?? new RegExp(`^story/${ID}(?![0-9.])`).exec(attempt(() => ctx.system.git(worktree, ['symbolic-ref', '--short', 'HEAD']))?.text ?? '')?.[1] ?? null
}

/** See the top of this file. */
export function epicOf(ctx, known, repo, story, worktree) {
  const number = story ? story.split('.')[0]
    : /^(\d{1,4})-/.exec(basename(String(worktree ?? '')))?.[1]
      ?? /epic-(\d+)(?!\d)/.exec(attempt(() => ctx.system.git(worktree, ['symbolic-ref', '--short', 'HEAD']))?.text ?? '')?.[1]
  if (number === undefined) return 'unknown'
  for (const path of [worktree, ...(known.get(repo) ?? [])].filter(Boolean)) {
    const found = attempt(() => readdirSync(join(path, 'docs', 'epics')), []).find((name) => name.startsWith(`${number}-`))
    if (found !== undefined) return found.replace(/[^A-Za-z0-9_.-]/g, '-')
  }
  return number
}

/** See the top of this file. */
export function agentsOf(ctx, known, silent = new Set()) {
  const { system, now } = ctx
  const projects = join(system.home(), '.claude', 'projects')
  if (attempt(() => readdirSync(projects)) === null) return { agents: [], read: false }
  const agents = []
  const seen = new Set()
  const walk = (dir, depth, repo, path) => {
    for (const name of attempt(() => readdirSync(dir), [])) {
      const file = join(dir, name)
      const stat = attempt(() => lstatSync(file))
      if (stat?.isDirectory() && depth < 3) walk(file, depth + 1, repo, path)
      if (!stat?.isFile() || !/^agent-.*\.jsonl$/.test(name) || seen.has(file)) continue
      const id = name.slice(0, -6)
      if (now - stat.mtimeMs > LIVE_MS && !silent.has(id)) continue
      seen.add(file)
      const text = ends(file)
      if (text === null) continue
      const [head, tail] = [lines(text.head), lines(text.tail)]
      const brief = head.find((one) => one.type === 'user')?.message?.content
      const said = typeof brief === 'string' ? brief : Array.isArray(brief) ? brief.map((part) => part?.text ?? '').join('\n') : ''
      const where = [...tail, ...head].find((one) => typeof one.cwd === 'string')?.cwd ?? path
      const story = BRIEF.map((pattern) => pattern.exec(said)?.[1]).find(Boolean) ?? new RegExp(`^${ID}$`).exec(basename(where))?.[1] ?? null
      const calls = tail.flatMap((one) => (Array.isArray(one.message?.content) ? one.message.content : [])).filter((part) => part?.type === 'tool_use')
      const last = calls.at(-1)
      const input = last?.input ?? {}
      const started = Date.parse(head.find((one) => typeof one.timestamp === 'string')?.timestamp)
      agents.push({ id, repo, story, epic: epicOf(ctx, known, repo, story, where), tool: last?.name ?? null,
        target: String(input.file_path ?? input.command ?? input.path ?? input.pattern ?? input.description ?? '').slice(0, 80),
        running: Number.isFinite(started) ? Math.floor((now - started) / 60_000) : null, since: Math.floor((now - stat.mtimeMs) / 60_000) })
    }
  }
  for (const [repo, paths] of known) for (const path of paths) walk(join(projects, path.replace(/[^A-Za-z0-9]/g, '-')), 0, repo, path)
  return { agents, read: true }
}

/** See the top of this file. */
export function statusText(page) {
  const sections = [
    ['Agents', 'id | story | last tool call | min running | min since last call', [...page.agents].sort((a, b) => (b.running ?? 0) - (a.running ?? 0))
      .map((a) => `${clean(a.id)} | ${clean(a.story ?? '-')} | ${clean(a.tool ?? '-')} ${clean(a.target)} | ${a.running ?? '?'} | ${a.since}`)],
    ['Leases', 'what | class | CPUs | minutes | ends', [...page.leases].sort((a, b) => a.since - b.since)
      .map((l) => `${clean(l.what)} | ${clean(l.class)} | ${l.cpu?.grant ?? '?'} | ${Math.floor((page.time - l.since) / 60_000)} | ${clean(l.ends ?? '-')}`)],
    ['Waiting runs', 'what | class | minutes', [...page.waits].sort((a, b) => a.arrival - b.arrival)
      .map((w) => `${clean(w.what)} | ${clean(w.class)} | ${Math.floor((page.time - (w.arrival ?? page.time)) / 60_000)}`)],
    ['Open attention items', 'reason | story | what | recommend', [...page.items].sort((a, b) => String(a.time).localeCompare(String(b.time)))
      .map((i) => `${clean(i.reason)} | ${clean(i.story ?? '-')} | ${clean(i.what)} | ${clean(i.recommend)}`)],
  ]
  const cut = sections.map(() => 0)
  const build = () => [`# ${clean(page.epic)} status, ${new Date(page.time).toISOString()}`,
    ...page.unread.map((source) => `not read: ${source}`),
    ...sections.flatMap(([title, head, rows], at) => ['', `## ${title} (${rows.length})`, head, ...(cut[at] ? [`${cut[at]} older rows cut`] : []), ...rows.slice(cut[at])]), ''].join('\n')
  let text = build()
  while (Buffer.byteLength(text) >= LIMIT) {
    const left = sections.map(([, , rows], at) => rows.length - cut[at])
    const at = left.indexOf(Math.max(...left))
    if (left[at] === 0) break
    cut[at] += Math.max(1, Math.ceil(left[at] / 20))
    text = build()
  }
  return text
}
