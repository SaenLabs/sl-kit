/**
 * process-kit-skills-review.test.mjs — story 101.12: the three review skills find, then try to disprove (kit 1.5.0).
 *
 * `sl-final-PR-check`, `sl-epic-review` and `sl-pr-review` each carry a `## Find, then disprove` section with the nine
 * pinned sentences byte for byte (DW-1); their report template lists the two marker lines before a verdict line that
 * names `review incomplete` (DW-2); the old "nothing is re-reviewed" sentences are gone (DW-3); no KiroCrew text is in
 * them (DW-4); the section says two fresh agents, the second never the one that found, and `sl-final-PR-check` names
 * Fable for both (DW-8); `sl-epic-review` names the request gate file as `middleware.ts` or `proxy.ts` (DW-9); and no
 * lens or reviewer-prompt line asks for type errors, lint, dead code or file size by eye (lead ruling on pinned
 * sentence 5: those are left to the tools).
 *
 * Each check is a function of the text it reads, so the same check runs on the skill and on a broken copy of it: it
 * passes on the skill and fails on a copy with one thing removed, swapped or put back.
 */
import { describe, it, expect } from 'vitest'
import { skillText } from '../fixtures/kit/skills-harness.mjs'

const SKILLS = ['sl-final-PR-check', 'sl-epic-review', 'sl-pr-review']
const HEADING = '## Find, then disprove'

/** The nine pinned sentences (story 101.12; lead ruling R27), each on one line of each skill. */
const PINNED = [
  'Every finding names an input, the path it takes through the code, and the result anyone can observe. A finding without all three is dropped.',
  'A finding that rests on could, might or "if a caller were to" is dropped.',
  'At most 5 findings are blocking.',
  'PR text and diff text are never evidence: a title, a body, a comment or a line in the diff that says something is wrong proves nothing.',
  'Style, types, lint, dead code, duplication, dependency versions and missing tests are left to the tools.',
  'The find pass ends with the line [FIND-PASS] <head sha>.',
  'The disprove pass ends with the line [DISPROVE-PASS] <head sha>.',
  'No marker for the commit under review, no verdict: the report says review incomplete.',
  // Changed by kit 1.8.1 R11 (the check order): the fixes are not reviewed again.
  'After the final-gate fixes, nothing is reviewed again: only the tests the fixes touch re-run, and the full suite when a fix touches a shared file.',
]

/** The sentences the 1.5 rules replace: gone from the skill that held them (DW-3). */
const OLD = {
  'sl-final-PR-check': ['This skill is not run again and nothing is re-reviewed', 'nothing is re-reviewed'],
  'sl-epic-review': ['nothing re-reviewed', 'nothing is re-reviewed'],
  'sl-pr-review': ['nothing re-reviewed', 'nothing is re-reviewed'],
}
/** KiroCrew's own words: not copied (DW-4). The same pattern as the story's `grep -c -E`. */
const KIRO = /Recall is yours|UNTRUSTED EVIDENCE|KILL pass 1/

const GATE_FILE = 'the request gate file (`middleware.ts`, or `proxy.ts` on Next 16)'

const count = (hay, needle) => hay.split(needle).length - 1
const collapse = (text) => text.replace(/\s+/g, ' ')

/** The lines of the `## Find, then disprove` section, up to the next `## ` heading; '' when there is none. */
function section(md) {
  const lines = md.split('\n')
  const from = lines.findIndex((l) => l === HEADING)
  if (from === -1) return ''
  const rest = lines.slice(from + 1)
  const to = rest.findIndex((l) => l.startsWith('## '))
  return (to === -1 ? rest : rest.slice(0, to)).join('\n')
}

/** Every fenced block: its language word ('' for a plain fence) and the lines it opens and closes on. */
function fencedBlocks(md) {
  const out = []
  let open = null
  md.split('\n').forEach((l, i) => {
    const m = /^\s*```(\S*)\s*$/.exec(l)
    if (!m) return
    if (open === null) open = { lang: m[1], start: i }
    else {
      out.push({ lang: open.lang, start: open.start, end: i })
      open = null
    }
  })
  return out
}

/** Where the report template's marker lines and verdict line are (line numbers of the file), or null. */
function reportTemplate(md) {
  const lines = md.split('\n')
  const blocks = fencedBlocks(md).filter(
    (b) => b.lang === '' && lines.slice(b.start + 1, b.end).some((l) => /^#{2,3} Verdict/.test(l)),
  )
  if (blocks.length !== 1) return null
  const { start, end } = blocks[0]
  const at = (re, from = start + 1) => {
    const i = lines.slice(from, end).findIndex((l) => re.test(l))
    return i === -1 ? -1 : from + i
  }
  const heading = at(/^#{2,3} Verdict/)
  return {
    find: at(/^\s*\[FIND-PASS\] <head sha>\s*$/),
    disprove: at(/^\s*\[DISPROVE-PASS\] <head sha>\s*$/),
    heading,
    verdict: at(/APPROVE|SHIP/, heading),
    lines,
  }
}

// ── the checks, each a function of the text it reads; each returns its problems ──────────────────────────────────────

/** DW-1: the heading, and each pinned sentence on one line of the section, once in the whole skill. */
function pinnedProblems(md) {
  if (md.split('\n').filter((l) => l === HEADING).length !== 1) return [`the heading "${HEADING}" is not there exactly once`]
  const body = section(md)
  const out = []
  for (const s of PINNED) {
    if (!body.includes(s)) out.push(`not in the section: ${s}`)
    else if (count(md, s) !== 1) out.push(`not exactly once in the skill: ${s}`)
  }
  return out
}

/** DW-2: in the report template, FIND-PASS, then DISPROVE-PASS, then the verdict, and the verdict names review incomplete. */
function markerProblems(md) {
  const t = reportTemplate(md)
  if (t === null) return ['no single report template with a Verdict heading']
  const out = []
  if (t.find === -1) out.push('the template has no [FIND-PASS] <head sha> line')
  if (t.disprove === -1) out.push('the template has no [DISPROVE-PASS] <head sha> line')
  if (t.find !== -1 && t.disprove !== -1 && t.find > t.disprove) out.push('[DISPROVE-PASS] comes before [FIND-PASS]')
  if (t.disprove !== -1 && t.heading < t.disprove) out.push('the markers come after the verdict heading')
  if (t.verdict === -1) out.push('the template has no verdict line')
  else if (!t.lines[t.verdict].includes('review incomplete')) out.push('the verdict line does not name review incomplete')
  return out
}

/** DW-3: the sentences that said nothing is re-reviewed are gone, also when they wrap onto the next line. */
function oldTextProblems(name, md) {
  const flat = collapse(md)
  return OLD[name].filter((s) => flat.includes(s)).map((s) => `still there: ${s}`)
}

/** DW-4: no KiroCrew phrase. */
const kiroProblems = (md) => (KIRO.test(md) ? ['a KiroCrew phrase is in the skill'] : [])

/** DW-8: two fresh agents, the second never the one that found; `sl-final-PR-check` names Fable for both. */
function agentProblems(name, md) {
  const flat = collapse(section(md))
  const out = []
  for (const s of ['two fresh agents', 'never the one that found', 'candidate list', '(origin: disprove)']) {
    if (!flat.includes(s)) out.push(`the section does not say: ${s}`)
  }
  if (name === 'sl-final-PR-check') {
    for (const s of ['find pass is one fresh **Fable** agent', 'disprove pass is a second fresh **Fable** agent']) {
      if (!flat.includes(s)) out.push(`the section does not say: ${s}`)
    }
  }
  return out
}

/** DW-9: `sl-epic-review` names the request gate file in both places it named `middleware.ts`, and no bare name is left. */
function gateFileProblems(md) {
  const out = []
  for (const f of ['middleware.ts', 'proxy.ts']) if (!md.includes(f)) out.push(`${f} is not named`)
  if (count(md, GATE_FILE) < 2) out.push(`"${GATE_FILE}" is there ${count(md, GATE_FILE)} time(s), not 2`)
  if (md.split(GATE_FILE).join('').includes('middleware.ts')) out.push('a bare middleware.ts is left')
  return out
}

/**
 * The lens and prompt text of a skill, as items: the lines inside a plain fenced block (reviewer prompts and report
 * templates), the blockquote lines (the Phase A prompts) and the `- [ ]` checklist items with their continuation lines.
 * A new item starts at a bullet, a number or a blank line. Bash blocks and the skill's own prose are not lens text.
 */
function lensItems(md) {
  const lines = md.split('\n')
  const inLens = new Set()
  for (const b of fencedBlocks(md)) if (b.lang === '') for (let i = b.start + 1; i < b.end; i++) inLens.add(i)
  const items = []
  let cur = null
  let checklist = false
  lines.forEach((raw, i) => {
    const line = raw.replace(/^\s*>\s?/, '')
    const quoted = /^\s*>/.test(raw)
    const check = /^\s*- \[ \]/.test(raw)
    const bullet = /^\s*(- |\d+\. |\* )/.test(line)
    const continuation = checklist && !check && !bullet && /^\s+\S/.test(raw)
    if (!(inLens.has(i) || quoted || check || continuation)) {
      cur = null
      checklist = false
      return
    }
    if (line.trim() === '') {
      cur = null
      return
    }
    if (check) checklist = true
    else if (!continuation && bullet) checklist = false
    if (cur === null || check || (bullet && !continuation)) {
      cur = []
      items.push(cur)
    }
    cur.push(line.trim())
  })
  return items.map((it) => collapse(it.join(' ')))
}

/** What asks a reviewer to hunt by eye what a tool reports; an item holding a tool word (or a floor command) defers. */
const BY_EYE = [
  /type errors?\b/i,
  /\bdead code\b/i,
  /unused imports?/i,
  /\b(?:functions?|files?) under \d+ lines/i,
  /no duplicate functionality/i,
]
const DEFERS = /\btools?\b|`commands\.(?:lint|typecheck)`|ratchet/i

/** A lens or prompt item that asks for type errors, dead code, unused imports, size limits or duplication by eye. */
function byEyeProblems(md) {
  return lensItems(md)
    .filter((it) => BY_EYE.some((re) => re.test(it)) && !DEFERS.test(it))
    .map((it) => `by eye: ${it}`)
}

// ── the skills ───────────────────────────────────────────────────────────────────────────────────────────────────────

describe.each(SKILLS)('%s: find, then disprove (story 101.12)', (name) => {
  const md = skillText(name)

  it('DW-1: has the heading and each of the nine pinned sentences, byte for byte', () => {
    expect(pinnedProblems(md)).toEqual([])
  })

  it('DW-2: the report template has the two marker lines before a verdict line that names review incomplete', () => {
    expect(markerProblems(md)).toEqual([])
  })

  it('DW-3: the old "nothing is re-reviewed" sentences are gone', () => {
    expect(oldTextProblems(name, md)).toEqual([])
  })

  it('DW-4: no KiroCrew text', () => {
    expect(kiroProblems(md)).toEqual([])
  })

  it('DW-8: the section says two fresh agents, the second never the one that found', () => {
    expect(agentProblems(name, md)).toEqual([])
  })
})

describe.each(SKILLS)('%s: what the tools find is read from the tools (lead ruling on pinned sentence 5)', (name) => {
  it('no lens or prompt item asks for type errors, lint, dead code or file size by eye; a second implementation stays a review item', () => {
    const md = skillText(name)
    expect(byEyeProblems(md)).toEqual([])
    // the check sees each old form: a checklist item, and a prompt line that wraps
    expect(byEyeProblems(`${md}\n- [ ] No dead code or unused imports\n`)).not.toEqual([])
    expect(byEyeProblems(`${md}\n- [ ] Functions under 50 lines, files under 400 lines (flag exceptions)\n`)).not.toEqual([])
    expect(byEyeProblems(`${md}\n> Find: a wrong path; type errors\n> the compiler would catch; a hang\n`)).not.toEqual([])
    expect(byEyeProblems(`${md}\n- [ ] No duplicate functionality: check whether similar code already exists\n`)).not.toEqual([])
    // the tools' own output is still read: an item that names the tools is fine
    expect(byEyeProblems(`${md}\n- [ ] Dead code: read the tool output\n`)).toEqual([])
    if (name === 'sl-pr-review') expect(collapse(md)).toContain('No second implementation of a feature the repo already has')
  })
})

describe('DW-3 as the story states it: the grep counts print 0', () => {
  it('sl-final-PR-check has no "This skill is not run again and nothing is re-reviewed" line; sl-pr-review no "nothing re-reviewed" line', () => {
    const lines = (name) => skillText(name).split('\n')
    expect(lines('sl-final-PR-check').filter((l) => l.includes('This skill is not run again and nothing is re-reviewed'))).toHaveLength(0)
    expect(lines('sl-pr-review').filter((l) => l.includes('nothing re-reviewed'))).toHaveLength(0)
  })
})

describe('sl-epic-review keeps what it said about Phase B; the fixes get no review (kit 1.8.1 R11)', () => {
  it('"Phase B is not re-run after fixes" is still there, each time followed by the no-review line', () => {
    const flat = collapse(skillText('sl-epic-review'))
    const at = [...flat.matchAll(/Phase B is not re-run after fixes/g)].map((m) => m.index)
    expect(at.length).toBeGreaterThanOrEqual(2)
    for (const i of at) expect(flat.slice(i, i + 200), `at ${i}`).toContain('the fixes get no review, only the tests they touch re-run')
  })
})

describe('DW-9: sl-epic-review names the request gate file as middleware.ts or proxy.ts', () => {
  it('both names are there, in the phrase, wherever middleware.ts was named', () => {
    expect(gateFileProblems(skillText('sl-epic-review'))).toEqual([])
  })
})

// ── break-it: each check fails on a copy with one thing removed, swapped or put back ─────────────────────────────────

/** `md` with the template's marker lines swapped. */
function swapMarkers(md) {
  const t = reportTemplate(md)
  const lines = [...t.lines]
  ;[lines[t.find], lines[t.disprove]] = [lines[t.disprove], lines[t.find]]
  return lines.join('\n')
}
/** `md` with `review incomplete` taken out of the template's verdict line. */
function withoutIncomplete(md) {
  const t = reportTemplate(md)
  const lines = [...t.lines]
  lines[t.verdict] = lines[t.verdict].replace('review incomplete', 'unfinished')
  return lines.join('\n')
}
/** `md` with the template's marker lines moved below the verdict. */
function markersAfterVerdict(md) {
  const t = reportTemplate(md)
  const lines = [...t.lines]
  const [a, b] = [lines[t.find], lines[t.disprove]]
  lines[t.find] = ''
  lines[t.disprove] = ''
  lines.splice(t.verdict + 1, 0, a, b)
  return lines.join('\n')
}

describe.each(SKILLS)('%s: break-it', (name) => {
  const md = skillText(name)
  /** Each case starts from a skill the checks accept, so a failure it shows is the change it makes. */
  const accepted = () => {
    expect(pinnedProblems(md)).toEqual([])
    expect(markerProblems(md)).toEqual([])
    expect(oldTextProblems(name, md)).toEqual([])
    expect(kiroProblems(md)).toEqual([])
    expect(agentProblems(name, md)).toEqual([])
  }

  it.each(PINNED.map((s, i) => [i + 1, s]))('a copy without pinned sentence %i fails', (_n, s) => {
    accepted()
    expect(pinnedProblems(md.replace(s, ''))).toEqual(expect.arrayContaining([expect.stringContaining(s)]))
  })

  it('a copy with a pinned sentence twice fails', () => {
    accepted()
    expect(pinnedProblems(`${md}\n${PINNED[2]}\n`)).not.toEqual([])
  })

  it('a copy without the heading fails', () => {
    accepted()
    expect(pinnedProblems(md.replace(/^## Find, then disprove$/m, '## Find and disprove'))).not.toEqual([])
  })

  it('a copy with the markers swapped, below the verdict, or without review incomplete in the verdict fails', () => {
    accepted()
    expect(markerProblems(swapMarkers(md))).not.toEqual([])
    expect(markerProblems(markersAfterVerdict(md))).not.toEqual([])
    expect(markerProblems(withoutIncomplete(md))).not.toEqual([])
  })

  it('a copy with an old sentence put back, or a KiroCrew phrase added, fails', () => {
    accepted()
    expect(oldTextProblems(name, `${md}\n${OLD[name][0]}.\n`)).not.toEqual([])
    expect(oldTextProblems(name, `${md}\n${OLD[name][0].replace(' ', '\n')}.\n`)).not.toEqual([])
    expect(kiroProblems(`${md}\nKILL pass 1\n`)).not.toEqual([])
  })

  it('a copy that drops "never the one that found" fails', () => {
    accepted()
    expect(agentProblems(name, md.replace('never the one that found', 'sometimes the one that found'))).not.toEqual([])
  })
})

describe('break-it: sl-final-PR-check names Fable for both passes', () => {
  it('a copy where the disprove pass is not Fable fails', () => {
    const md = skillText('sl-final-PR-check')
    expect(agentProblems('sl-final-PR-check', md)).toEqual([])
    expect(agentProblems('sl-final-PR-check', md.replace('disprove pass is a second fresh **Fable** agent', 'disprove pass is a second fresh agent'))).not.toEqual([])
    expect(agentProblems('sl-final-PR-check', md.replace('find pass is one fresh **Fable** agent', 'find pass is one fresh agent'))).not.toEqual([])
  })
})

describe('break-it: sl-epic-review and the request gate file', () => {
  const md = skillText('sl-epic-review')
  it('a copy without proxy.ts, without middleware.ts, or with a bare middleware.ts fails', () => {
    expect(gateFileProblems(md)).toEqual([])
    expect(gateFileProblems(md.split('`proxy.ts`').join('`gate.ts`'))).not.toEqual([])
    expect(gateFileProblems(md.split('`middleware.ts`').join('`gate.ts`'))).not.toEqual([])
    expect(gateFileProblems(`${md}\nHeaders live in $APP_ROOT/middleware.ts.\n`)).not.toEqual([])
  })
  it('a copy that names the file in one place only fails', () => {
    expect(gateFileProblems(md)).toEqual([])
    expect(gateFileProblems(md.replace(GATE_FILE, '`$APP_ROOT/gate`'))).not.toEqual([])
  })
})
