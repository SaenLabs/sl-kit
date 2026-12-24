/**
 * row18-plan-page.mjs — proof row 18, P2 of kit 1.9.7: the plan page shows every story (story 118.1). The page the
 * owner approves an epic from listed only `STORY-<epic>.<n>-<name>.md`; a split story (`STORY-1.2a-...`) was dropped
 * with no word, so the owner approved a plan whose page did not show it.
 *
 *   1. An epic folder in the scene's repo (BRIEF.md, BATCHES.md naming 1.1, 1.2a and 1.2b, three story files): the
 *      copy's real `plan-page.mjs <epic folder>`. Its line `wrote <path> (<n> stories)` and the page's story sections
 *      (`<section class="story" id="s-1-...">`) are counted.
 *   2. The same folder with `stories/STORY-1.3.md` the page cannot read (mode 000): the page must fail (exit not 0) and
 *      name the file, and write no page.
 *   3. The same folder with `stories/STORY-1.4 draft.md` (a STORY-*.md whose name is not a story file name): the page
 *      must fail and name it.
 *
 * PASS: step 1 lists 3 stories (1.1, 1.2a, 1.2b, in that order), steps 2 and 3 each exit non-zero naming the file and
 * leave no new page. On 1.9.6 step 1 lists 1 and step 3 drops the file with no word (FAIL).
 *
 * Floors: none (no load, no broker). Everything is in the scene's own temp folders.
 */
import { chmodSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { put } from './full-repo.mjs'
import { runKit, runScene, say } from './scene.mjs'

const EPIC = 'docs/epics/1-split'
const storyFile = (id, title) => [`# STORY-${id}: ${title}`, '', '**Batch**: 1', '**Model**: sonnet', '', '## Goal', '', `The goal of ${id}.`, '',
  '## Done When', '', `- [ ] ${id} is done`, '', '## Files', '', `- \`src/${id}.js\``, ''].join('\n')
const BATCHES = ['# Batches', '', '## Batch 1', '', '| Story | Model |', '|---|---|', '| 1.1 | sonnet |', '| 1.2a | sonnet |', '| 1.2b | sonnet |', ''].join('\n')
const STORIES = { '1.1': 'STORY-1.1-first.md', '1.2a': 'STORY-1.2a-split-one.md', '1.2b': 'STORY-1.2b-split-two.md' }

await runScene('row 18: the plan page shows every story, and fails on a story file it cannot read', 3 * 60_000, async (ctx) => {
  const s = ctx.scene({})
  put(s, `${EPIC}/BRIEF.md`, '# Epic 1: split stories\n\nThe brief.\n')
  put(s, `${EPIC}/BATCHES.md`, BATCHES)
  for (const [id, name] of Object.entries(STORIES)) put(s, `${EPIC}/stories/${name}`, storyFile(id, `story ${id}`))
  const folder = join(s.dir, EPIC)
  const page = join(folder, '_evidence', 'plan.html')
  const build = (what) => {
    const ran = runKit(s, 'plan-page.mjs', [folder], 60_000)
    const text = `${ran.stdout ?? ''}${ran.stderr ?? ''}`.trim()
    say(`plan-page (${what}): exit ${ran.status}: ${text}`)
    return { status: ran.status, text }
  }

  // 1. the three stories
  const first = build('1.1, 1.2a, 1.2b')
  const count = Number(/\((\d+) stories?\)/.exec(first.text)?.[1] ?? -1)
  const html = existsSync(page) ? readFileSync(page, 'utf8') : ''
  const ids = [...html.matchAll(/<section class="story" id="s-1-([0-9a-z]+)">/g)].map((m) => `1.${m[1]}`)
  say(`the page lists ${ids.length} story sections: ${ids.join(', ') || 'none'}`)
  const listed = first.status === 0 && count === 3 && ids.join(',') === '1.1,1.2a,1.2b'
  rmSync(page, { force: true })

  // 2. a story file it cannot read
  put(s, `${EPIC}/stories/STORY-1.3.md`, storyFile('1.3', 'unreadable'))
  chmodSync(join(folder, 'stories', 'STORY-1.3.md'), 0o000)
  const unreadable = build('with STORY-1.3.md at mode 000')
  chmodSync(join(folder, 'stories', 'STORY-1.3.md'), 0o644)
  rmSync(join(folder, 'stories', 'STORY-1.3.md'))
  const unreadableOk = unreadable.status !== 0 && unreadable.text.includes('STORY-1.3.md') && !existsSync(page)
  rmSync(page, { force: true })

  // 3. a STORY-*.md that is not a story file name
  put(s, `${EPIC}/stories/STORY-1.4 draft.md`, storyFile('1.4', 'misnamed'))
  const misnamed = build("with 'STORY-1.4 draft.md'")
  const misnamedOk = misnamed.status !== 0 && misnamed.text.includes('STORY-1.4 draft.md') && !existsSync(page)

  const figures = `three stories: exit ${first.status}, '${/\(\d+ stor[a-z]+\)/.exec(first.text)?.[0] ?? 'no count'}', sections ${ids.join(',') || 'none'}; ` +
    `STORY-1.3.md unreadable: exit ${unreadable.status}${unreadable.text.includes('STORY-1.3.md') ? ', named' : ', not named'}; ` +
    `'STORY-1.4 draft.md': exit ${misnamed.status}${misnamed.text.includes('STORY-1.4 draft.md') ? ', named' : ', not named'}${existsSync(page) ? ', a page written' : ', no page'}`
  return { pass: listed && unreadableOk && misnamedOk, figures }
})
