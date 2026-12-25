// approvals-story-edit.mjs: the commit guard's check of an approved story edited after the Ready answer (kit 1.9.8,
// story 119.9, design attack M6). approvals-guard.mjs gate point (b) calls storyEdit for every `git commit` on a story
// branch, in a story worktree or on the epic's integration branch, docs-only commits included.
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git, and the core layer's approvals-spec.mjs, rules-198.mjs, approvals-records.mjs,
// approvals-transcript.mjs and opt-in.mjs beside it (read only). It changes nothing. Importing it loads those files
// and runs nothing else; without the core layer there is no gate to call it.
//
// GATE POINT (b), HOW A COMMIT'S PATHS ARE READ (moved here from approvals-guard.mjs's header):
//   R5: the index is read before the command runs, so a staging step earlier in the same text (`git add`, `rm`,
//   `mv`, `checkout <paths>`, `restore --staged`) adds the paths it names; one whose paths can't be known (`.` and
//   other folders outside the epic's, globs, `-A`, `-u`, no path, a variable; `reset`, `stash pop|apply`, `apply
//   --cached|--index`, `update-index`, `read-tree`; `commit -a|--all`) makes the commit count as code.
//   H1: a `git switch` or `git checkout <branch>` earlier in the text is the branch the commit is judged on (an
//   ambiguous `checkout <name>` keeps the branch before too); one that can't be known (`-`, a variable) refuses.
//   H2: a commit word that can't be known (a glob, a variable) is code unless it is a value glued to its flag.
//
// storyEdit({ cwd, staged }) -> [] or [{ lines: [one line], pattern: 'approvals <folder>' }] (owner-only, as every
// approvals refusal). `cwd` is the top of the repo the commit runs in; `staged` is { on (the commit is on a story
// branch, a story worktree or an integration branch), point (approvals-git.mjs's commit point: all, include, amend,
// unknown, pathspecs), here (the folder git runs in, for the pathspecs), stages (how many staging steps the text holds),
// transcript (the hook's session log, or null) }.
//   THE COMMIT'S TEXTS. Read before the command runs: the index (every commit); and, when the commit may take work-tree
//   copies (`-a`, `--interactive`, `--patch`, a word that can't be known, a staging step in the text: every file; a
//   pathspec: the files under it), the work tree too, untracked files included when a staging step or an unknown word
//   may add them. Each of those two is judged on its own; `--amend` adds the paths of the commit it replaces.
//   THE RULE. For each epic folder whose `stories/STORY-*.md` or `BATCHES.md` the commit changes (against HEAD), under
//   rules198 at HEAD, with a Ready line in HEAD's README: the texts are compared with the approved plan at the Ready
//   record's first commit (approvals-spec.mjs readyBase, specChanges: THE SPEC). A row that needs a new answer, of a
//   file the commit changes, refuses with one line naming the story, the section and the `git diff` that shows it.
//   Rows of a file the commit does not change are left to the core gate.
//   THE LIFT. The commit's README holds a Ready line HEAD's README does not, and its `Ready to implement` record's words
//   are in an owner message (approvals-transcript.mjs wordsFit, dateFits, keyFits, no refusal start, names no other
//   epic) of the hook's session log, or of the log beside it that the record names, later than the approved commit:
//   the owner answered again, and that text is not refused. The core gate checks the record again at the next commit.
//   A RULING an added story names counts only as THE SPEC says (BATCHES.md at the approved commit, or a "quote" of an
//   owner message of the hook's session log later than the approved commit).
//   ANY DOUBT REFUSES: git that cannot answer, a core file that cannot be loaded, a HEAD that cannot be read.
//   NOT SEEN HERE: an edit that arrives by merge, cherry-pick, rebase or a commit made with the guard layer off; the
//   core gate (approvals-after-ready.mjs afterReadyPlan, THE SPEC) says not approved at the next code commit and at READY.
//
// Exports: storyEdit.
import { spawnSync } from 'node:child_process'
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { relative, resolve } from 'node:path'

const GIT_MS = 5000
const MAX_FILE = 1024 * 1024
const EPIC_FILE = /^docs\/epics\/(\d{1,4}-[^/\n]+)\/(?:stories\/STORY-(\d{1,4}\.\d{1,3}[a-z]?)-[^/\n]*\.md|BATCHES\.md)$/
const STORY_FILE = /^STORY-(\d{1,4}\.\d{1,3}[a-z]?)-[^/\n]*\.md$/

async function load(name) {
  const url = new URL(name, import.meta.url)
  try {
    return await import(url.href)
  } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND' && (error.url === url.href || String(error.message).includes(decodeURIComponent(url.pathname)))) return null
    throw error
  }
}
const [S, R, REC, T, O] = await Promise.all(['approvals-spec', 'rules-198', 'approvals-records', 'approvals-transcript', 'opt-in'].map((n) => load(`./${n}.mjs`)))

function git(top, args, input) {
  const r = spawnSync('git', ['--no-replace-objects', '--literal-pathspecs', ...O.SAFE_GIT, ...args], {
    cwd: top, env: O.gitEnv({ LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }), input,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'], timeout: GIT_MS, maxBuffer: 64 * 1024 * 1024,
  })
  return { ok: r.status === 0 && !r.error, status: r.error ? null : r.status, bytes: r.stdout ?? Buffer.alloc(0), out: r.stdout ? r.stdout.toString('utf8') : '' }
}
const names = (top, args) => {
  const r = git(top, args)
  return r.ok ? r.out.split('\0').filter(Boolean) : null
}

/** The texts of `<rev>:<path>` specs (`:<path>` is the index), through one cat-file --batch: [text or null], or null. */
function blobs(top, specs) {
  if (specs.length === 0) return []
  const r = git(top, ['cat-file', '--batch'], specs.map((s) => `${s}\n`).join(''))
  if (!r.ok) return null
  const out = []
  let at = 0
  for (let i = 0; i < specs.length; i++) {
    const end = r.bytes.indexOf(0x0a, at)
    if (end === -1) return null
    const head = /^\S+ (\w+) (\d+)$/.exec(r.bytes.subarray(at, end).toString('utf8'))
    const size = head ? Number(head[2]) : 0
    out.push(head?.[1] === 'blob' ? r.bytes.subarray(end + 1, end + 1 + size).toString('utf8') : null)
    at = head ? end + 1 + size + 1 : end + 1
  }
  return out
}

/** A work-tree file's text: null when it is not there; a link or other non-file reads as '' (a change). */
function diskText(top, path) {
  const full = resolve(top, path)
  const info = lstatSync(full, { throwIfNoEntry: false })
  if (info === undefined) return null
  if (!info.isFile() || info.size > MAX_FILE) return ''
  const fd = openSync(full, 'r')
  try {
    const buffer = Buffer.alloc(fstatSync(fd).size)
    const got = readSync(fd, buffer, 0, buffer.length, 0)
    return buffer.subarray(0, got).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

const realOf = (dir) => { try { return realpathSync(dir) } catch { return null } }
const refusal = (folder, line) => ({ lines: [`command-guard: ${line}`], pattern: `approvals ${folder}` })

/** Which work-tree copies the commit may take: (path) -> boolean (THE COMMIT'S TEXTS). */
function treeTaken(top, staged) {
  const { point } = staged
  if (point.all || point.unknown || staged.stages > 0) return () => true
  const here = realOf(staged.here ?? top)
  const specs = point.pathspecs.map((spec) => (/^:|[*?[\]]/.test(spec) || here === null ? null : relative(top, resolve(here, spec)).replace(/\/+$/, '')))
  if (specs.includes(null)) return () => true
  return (path) => specs.some((spec) => spec === '' || spec === '.' || path === spec || path.startsWith(`${spec}/`))
}

/** The texts the commit would hold for epic `folder` (THE COMMIT'S TEXTS): { stories, batches, readme }, or null. */
function textsOf(top, folder, taken, untracked) {
  const dir = `docs/epics/${folder}/`
  const listed = names(top, ['ls-files', '-z', '--', `${dir}stories/`])
  if (listed === null) return null
  const tracked = listed.filter((p) => STORY_FILE.test(p.slice(`${dir}stories/`.length)))
  const paths = [...new Set([...tracked, ...untracked.filter((p) => p.startsWith(`${dir}stories/`) && STORY_FILE.test(p.slice(`${dir}stories/`.length)))])]
  const extra = [`${dir}BATCHES.md`, `${dir}README.md`]
  const indexed = blobs(top, [...paths, ...extra].map((p) => `:${p}`))
  if (indexed === null) return null
  const text = (p, i) => (taken === null || !taken(p) ? indexed[i] : diskText(top, p))
  const stories = new Map()
  paths.forEach((p, i) => {
    const t = text(p, i)
    if (t !== null) stories.set(STORY_FILE.exec(p.slice(`${dir}stories/`.length))[1], t)
  })
  return { stories, batches: text(extra[0], paths.length) ?? '', readme: text(extra[1], paths.length + 1) ?? '' }
}

/** The owner's messages of the hook's log, or of the log beside it that `session` names: [] when none. */
function messagesOf(transcript, session) {
  if (typeof transcript !== 'string' || transcript === '') return []
  const path = session === null || session === undefined || session === T.sessionOf(transcript) ? transcript : T.sessionPath(transcript, session)
  const read = path === null ? null : T.ownerMessages(path)
  return read?.ok ? read.messages : []
}

/** THE LIFT: true when the commit's README records a new Ready answer the owner gave after the approved commit. */
function lifted(readme, before, base, epic, transcript) {
  const had = new Set(S.readyLines(before))
  if (!S.readyLines(readme).some((line) => !had.has(line))) return false
  const record = REC.parseRecords(readme).ready
  if (!record?.words || !record.date) return false
  return messagesOf(transcript, record.session ?? null).some((m) => T.wordsFit(record.words, m) && T.dateFits(record.date, m.time) &&
    T.keyFits(m, 'ready') && !T.refusalStart(m) && !T.namesOtherEpic(m, epic) && m.time > base.time)
}

/** The commit guard's check (see the top of this file). */
export function storyEdit({ cwd, staged }) {
  if (!staged?.on || !staged.point) return []
  if ([S, R, REC, T, O].includes(null)) return [refusal('?', 'the approvals files of the core layer cannot be loaded, so a story edited after Ready cannot be checked')]
  const top = cwd
  const unread = (what) => [refusal(what, `the commit cannot be read for story edits after Ready (${what}): git did not answer`)]
  const head = git(top, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])
  if (!head.ok) return head.status === 1 && git(top, ['symbolic-ref', '-q', 'HEAD']).ok ? [] : unread('HEAD') // a branch with no commit yet
  const tip = head.out.trim()
  const taken = treeTaken(top, staged)
  const { point } = staged
  const fromTree = point.all || point.unknown || staged.stages > 0 || point.pathspecs.length > 0
  const wide = point.unknown || staged.stages > 0
  const scope = ['--', 'docs/epics/']
  const lists = [
    names(top, ['diff', '--cached', '--name-only', '-z', '--no-renames', tip, ...scope]),
    fromTree ? names(top, ['diff', '--name-only', '-z', '--no-renames', tip, ...scope])?.filter(taken) ?? null : [],
    wide ? names(top, ['ls-files', '-z', '--others', '--exclude-standard', ...scope]) : [],
    point.amend ? names(top, ['diff-tree', '-r', '--root', '--no-commit-id', '--name-only', '-z', '--no-renames', tip, ...scope]) : [],
  ]
  if (lists.includes(null)) return unread('the changed paths')
  const touched = new Set(lists.flat())
  const folders = [...new Set([...touched].map((p) => EPIC_FILE.exec(p)?.[1]).filter(Boolean))]
  for (const folder of folders) {
    if (!R.rules198(top, folder, tip)) continue // H11: 1.9.7's rule, docs commits pass
    const base = S.readyBase(top, tip, folder)
    if (base === null) return unread(folder)
    if (base.none) continue // no Ready answer yet: the plan may still change
    const before = blobs(top, [`${tip}:docs/epics/${folder}/README.md`])
    if (before === null) return unread(folder)
    const epic = Number(/^\d+/.exec(folder)[0])
    let quotes = null
    const quoted = (quote) => S.byQuote((quotes ??= messagesOf(staged.transcript, null)), base.time)(quote)
    const changed = (row) => [...touched].some((p) => (row.id === 'BATCHES.md' ? p === `docs/epics/${folder}/BATCHES.md` : EPIC_FILE.exec(p)?.[2] === row.id && p.startsWith(`docs/epics/${folder}/`)))
    for (const [where, from] of [['--cached ', null], ['', fromTree ? taken : undefined]]) {
      if (from === undefined) continue
      const now = textsOf(top, folder, from, wide ? lists[2] : [])
      if (now === null) return unread(folder)
      if (lifted(now.readme, before[0] ?? '', base, epic, staged.transcript)) continue
      const rows = S.specChanges(base.stories, now.stories, S.rulingsOf(base.batches), { batches: [base.batches, now.batches], quoted })
      const bad = rows.find((row) => row.why === null && changed(row))
      if (!bad) continue
      const path = bad.id === 'BATCHES.md' ? `docs/epics/${folder}/BATCHES.md` : [...touched].find((p) => p.startsWith(`docs/epics/${folder}/`) && EPIC_FILE.exec(p)?.[2] === bad.id)
      return [refusal(folder, `${S.changeText(bad)} (epic ${folder}): the approved plan changes only with a new Ready answer; ` +
        `show the owner the plan page, record the answer in the README and commit it with the change; see it: git diff ${where}${base.commit.slice(0, 12)} -- ${path}`)]
    }
  }
  return []
}
