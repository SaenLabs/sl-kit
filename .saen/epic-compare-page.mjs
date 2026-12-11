// epic-compare-page.mjs: the figures and the page of `epic-compare.mjs` (kit 1.8.4).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins only; it opens
// no file and no connection, and importing it runs nothing. It turns the epic data files (the contract in the
// epic's BATCHES.md, "The epic data file") into one light-mode page. Every text from a data file is escaped, and the
// page holds no script, no outside font or picture, and a content policy that allows none.
//
// RULES. A part or a figure that is `{ "missing": "<why>" }` shows as "missing" with its reason below the table; it
// is never 0, never in a total and never a bar. A measured 0 says "0 (measured: none)" and has no bar. A bar's
// length is the share its label states. Tokens are in + out + cacheWrite; cached reads are not counted.

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const clip = (text, max = 300) => String(text).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, max)
/** A reason with any absolute path in it as `[path]` (a data file written before 1.8.4's last fixes may hold one). */
const noPath = (text) => clip(text).replace(/(?<![\w./~-])\/[^/\s"'`)\]|]+\/[^\s"'`)\]|]*/g, '[path]')
export const esc = (text) => clip(text, 2000)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/** A reason as a sentence: a capital first, a full stop last, so the next sentence does not run into it. */
const full = (text, t = String(text).trim()) => (/[.!?]$/.test(t) ? t : `${t}.`).replace(/^[a-z]/, (c) => c.toUpperCase())
const fmt = (n) => (Math.round(n * 10) / 10).toLocaleString('en-US', { maximumFractionDigits: 1 })
const big = (n) => fmt(n >= 10 ? Math.round(n) : n)
const kk = (n) => big(n / 1000)
const mins = (s) => big(s / 60)
const pct = (n, t) => Math.round((n / t) * 100)
const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many}`
const ORDER = ['plan', 'build', 'merge', 'review', 'walk']
const MODELS = ['Fable', 'Opus', 'Sonnet']
const family = (model) => MODELS.find((m) => String(model).toLowerCase().includes(m.toLowerCase())) ?? 'Other'
const cap = (text) => (text ? text[0].toUpperCase() + text.slice(1) : text)
const stageSort = (a, b) => {
  const ia = ORDER.indexOf(a.toLowerCase())
  const ib = ORDER.indexOf(b.toLowerCase())
  return ia < 0 && ib < 0 ? a.localeCompare(b) : ia < 0 ? 1 : ib < 0 ? -1 : ia - ib
}

const fig = (v) => (Number.isFinite(v) && v >= 0 ? { ok: true, n: v }
  : isObj(v) && typeof v.missing === 'string' ? { ok: false, why: noPath(v.missing) } : { ok: false, why: 'not a number' })
const partRows = (part) => {
  if (isObj(part) && typeof part.missing === 'string') return { why: noPath(part.missing) }
  const rows = Array.isArray(part) ? part : isObj(part) && Array.isArray(part.rows) ? part.rows : null
  if (!rows) return { why: 'The part is absent or cannot be read.' }
  if (rows.length > 5000 || !rows.every(isObj)) return { why: 'A row cannot be read.' }
  return { rows, skipped: isObj(part) && Number.isFinite(part.skipped) ? part.skipped : 0 }
}
const sumKey = (rows, key) => {
  let n = 0
  for (const row of rows) {
    const f = fig(row[key])
    if (!f.ok) return { ok: false, why: f.why }
    n += f.n
  }
  return { ok: true, n }
}
const bad = (why) => ({ ok: false, why })

/** The figures of one epic's data. Each is `{ ok: true, n }` or `{ ok: false, why }`. */
export function figuresOf(data) {
  const skipped = []
  const read = (name) => {
    const part = partRows(data[name])
    if (part.rows && part.skipped > 0) skipped.push({ part: name, n: part.skipped })
    return part
  }
  const t = read('tokens')
  let tokens = bad(t.why)
  if (t.rows) {
    const stages = new Map()
    const models = new Map()
    const cells = new Map()
    let n = 0
    let why = null
    for (const row of t.rows) {
      const f = ['in', 'out', 'cacheWrite'].map((k) => fig(row[k]))
      const lost = f.find((x) => !x.ok)
      if (typeof row.stage !== 'string' || typeof row.model !== 'string') why = 'A row has no stage or model.'
      else if (lost) why = lost.why
      if (why) break
      const sum = f[0].n + f[1].n + f[2].n
      const fam = family(row.model)
      const a = fig(row.agents)
      const m = models.get(fam) ?? { n: 0, agents: 0 }
      models.set(fam, { n: m.n + sum, agents: a.ok && m.agents !== null ? m.agents + a.n : null })
      stages.set(row.stage, (stages.get(row.stage) ?? 0) + sum)
      cells.set(`${row.stage}\0${fam}`, (cells.get(`${row.stage}\0${fam}`) ?? 0) + sum)
      n += sum
    }
    tokens = why ? bad(why) : { ok: true, n, stages, models, cells }
  }
  const r = read('runs')
  const runs = r.rows ? { run: sumKey(r.rows, 'ranS'), wait: sumKey(r.rows, 'waitedS') } : { run: bad(r.why), wait: bad(r.why) }
  const s = read('stages')
  let failures = bad(s.why)
  let loops = bad(s.why)
  let byStage = null
  if (s.rows) {
    failures = sumKey(s.rows, 'failures')
    loops = sumKey(s.rows, 'loops')
    if (failures.ok && s.rows.every((row) => typeof row.stage === 'string')) {
      byStage = new Map()
      for (const row of s.rows) byStage.set(row.stage, (byStage.get(row.stage) ?? 0) + row.failures)
    } else if (failures.ok) failures = bad('A row has no stage.')
  }
  const q = isObj(data.questions) && typeof data.questions.missing !== 'string' ? data.questions : null
  let questions = bad(isObj(data.questions) && typeof data.questions.missing === 'string' ? noPath(data.questions.missing)
    : 'The part is absent or cannot be read.')
  if (q) {
    // the approval records (README) and the owner's answers (ESCALATIONS.md): either one counts; missing only when
    // neither was measured
    const f = [fig(q.approvals), fig(q.escalationsOwner)]
    const got = f.filter((x) => x.ok)
    questions = got.length ? { ok: true, n: got.reduce((a, x) => a + x.n, 0) }
      : bad(f.map((x) => full(x.why)).join(' '))
  }
  const l = read('lessons')
  const lessons = l.rows ? { ok: true, rows: l.rows.map((row) => ({
    lesson: clip(row.lesson ?? ''), action: clip(row.action ?? row.lesson ?? ''), answer: clip(row.answer ?? ''),
  })) } : bad(l.why)
  return { tokens, runs, failures, loops, byStage, questions, lessons, skipped }
}

const CSS = `:root{color-scheme:light;--ink:#14171c;--mut:#5a6270;--line:#dde1e7;--acc:#1f4fb0;--accb:#eef1fb}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:#fff;color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:920px;margin:0 auto;padding:clamp(24px,4vw,52px) max(5vw,16px)}
h1{font-size:clamp(26px,4vw,38px);line-height:1.1;margin:0 0 10px;text-wrap:balance}
h2{font-size:22px;margin:40px 0 10px;padding-top:14px;border-top:1px solid var(--line)}
h3{font-size:18px;margin:26px 0 8px}
p{max-width:75ch;margin:0 0 10px;overflow-wrap:anywhere}ol{margin:0 0 10px;padding-left:24px}li{overflow-wrap:anywhere}.mut{color:var(--mut)}
.scroll{overflow-x:auto;margin:6px 0 12px;border:1px solid var(--line);border-radius:8px;padding:0 4px}
table{border-collapse:collapse;width:100%;font-size:15px;min-width:640px}
th,td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}
th{font-weight:600;color:var(--mut);font-size:13px}
code{font:13.5px ui-monospace,Menlo,Consolas,monospace;background:#f1f3f6;padding:1px 5px;border-radius:3px;overflow-wrap:anywhere}
pre{background:#f6f8fa;border:1px solid var(--line);border-radius:6px;padding:10px 12px;overflow-x:auto}pre code{background:none;padding:0}
dl.meta{display:grid;grid-template-columns:max-content 1fr;gap:3px 14px;margin:0 0 6px;font-size:15px}dl.meta dt{color:var(--mut)}dl.meta dd{margin:0}
.note{border-left:4px solid var(--acc);background:var(--accb);padding:8px 14px;margin:10px 0 14px;border-radius:0 6px 6px 0}
.warn{border-left:4px solid #b25e00;background:#fff4e5;padding:8px 14px;margin:10px 0 14px;border-radius:0 6px 6px 0}
.bars{margin:8px 0 16px}.brow{display:grid;grid-template-columns:110px 1fr;gap:4px 14px;align-items:center;margin:10px 0}
.brow .lab{font-weight:600}.track{background:#f1f3f6;border-radius:4px;height:22px}.fill{background:var(--acc);height:22px;border-radius:4px;min-width:3px}
.brow .val{grid-column:2;font-size:15px}.brow .val span{color:var(--mut)}
@media(max-width:600px){table{font-size:13px}dl.meta{grid-template-columns:1fr}.brow{grid-template-columns:1fr}.brow .val{grid-column:1}.brow .lab{margin-bottom:-2px}}
td.n,th.n{text-align:right}td.n{white-space:nowrap}.cmp th,.cmp td{padding:7px 4px}.cmp{font-size:14.5px}.cmp td.e{white-space:nowrap}
.cmp td:first-child,.cmp th:first-child{white-space:nowrap}.cmp th{overflow-wrap:normal}
@media(max-width:700px){.scroll::before{content:"Scroll the table sideways to see every column.";display:block;position:sticky;left:0;padding:4px 6px;font-size:13px;color:var(--mut)}}
td.ms{color:#8a4b00;font-weight:600;white-space:nowrap}`

const POLICY = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
const head = (title) => `<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">\n`
  + `<meta http-equiv="Content-Security-Policy" content="${POLICY}">\n`
  + `<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="color-scheme" content="light">\n`
  + `<title>${esc(title)}</title>\n<style>\n${CSS}\n</style></head><body><main>\n`
const code = (html) => html.replace(/_evidence\/epic-data\.json|epic-data\.json|docs\/epics\//g, (m) => `<code>${m}</code>`)

/** The bars of one section. `items`: { lab, n, per: [[label, number|null]], tail }. */
function bars(items, total, val, tot, per) {
  const rows = items.map((it) => {
    const parts = it.bare ? [esc(it.bare)] : it.per.map(([l, v]) => `${esc(l)}: ${v === null ? 'missing' : per(v)}`)
    const span = `<span>${[...parts, it.tail].filter(Boolean).join(' &middot; ')}</span>`
    if (it.n === 0) return `<div class="brow"><div class="lab">${esc(it.lab)}</div><div class="val">${val(0)} <span>(measured: none)</span><br>${span}</div></div>`
    const share = (it.n / total) * 100
    return `<div class="brow"><div class="lab">${esc(it.lab)}</div><div class="track"><div class="fill" style="width:${Math.round(share * 10) / 10}%"></div></div>`
      + `<div class="val"><strong>${val(it.n)}</strong> &middot; ${pct(it.n, total)}% of ${tot(total)}<br>${span}</div></div>`
  })
  const sum = items.reduce((a, it) => a + (it.n ? pct(it.n, total) : 0), 0)
  const rounding = items.some((it) => it.n) && sum !== 100 ? ` Shares are rounded, so they add to ${sum}%.` : ''
  return { html: `<div class="bars">${rows.join('')}</div>`, rounding }
}

function labelsOf(epics) {
  const short = epics.map((e) => `${e.repo} ${/^\d+/.exec(e.epic)?.[0] ?? e.epic}`)
  return epics.map((e, i) => (short.indexOf(short[i]) === short.lastIndexOf(short[i]) ? short[i] : `${e.repo} ${e.epic}`))
}

/** The page. `input`: { epics: [{ repo, epic, data }], folders: [{ folder, why }], skipped, made }. */
export function renderPage(input) {
  const { folders, skipped, made } = input
  const epics = input.epics.map((e) => ({ ...e, f: figuresOf(e.data) }))
  const labels = labelsOf(epics)
  const N = epics.length
  const day = String(made).slice(0, 10)
  if (N === 0) return renderNothing(folders, day)
  const repos = new Set(epics.map((e) => e.repo)).size
  const notes = []
  const note = (i, what, why) => { notes.push(`<li><strong>${esc(`${epics[i].repo} ${epics[i].epic}`)}, ${what}:</strong> missing. ${esc(full(why))}</li>`); return notes.length }
  const many = N > 1
  const out = [head('Epic comparison')]
  out.push(`<h1>Epic comparison</h1>\n<p class="mut">${plural(N, 'epic', 'epics')} from ${plural(repos, 'repo', 'repos')} &middot; `
    + `data from <code>epic-data.json</code> files &middot; made ${esc(day)}</p>\n`)
  // figures
  const known = epics.map((e, i) => ({ e, i, label: labels[i] })).filter((x) => x.e.f.tokens.ok)
  const T = known.reduce((a, x) => a + x.e.f.tokens.n, 0)
  const anyMissing = epics.some((e) => !e.f.tokens.ok || !e.f.runs.run.ok || !e.f.runs.wait.ok || !e.f.failures.ok
    || !e.f.loops.ok || !e.f.questions.ok)
  out.push(glance(epics, labels, known, T, anyMissing))
  // table
  const cols = [['Tokens (k)', 'tokens', kk, 'tokens'], ['Run time (min)', 'run', mins, 'run time'],
    ['Waiting (min)', 'wait', mins, 'waiting time'], ['Failures (count)', 'failures', fmt, 'failures'],
    ['Loops (count)', 'loops', fmt, 'loops'], ['Questions to owner (count)', 'questions', fmt, 'questions to the owner']]
  const figOf = (e, key) => (key === 'run' || key === 'wait' ? e.f.runs[key] : e.f[key])
  const zero = '0 <span class="mut">(measured: none)</span>'
  const trs = epics.map((e, i) => `<tr><td>${esc(e.repo)}</td><td class="e">${esc(e.epic)}</td>${cols.map(([, key, f, name]) => {
    const x = figOf(e, key)
    if (!x.ok) return `<td class="ms">missing<sup>${note(i, name, x.why)}</sup></td>`
    return `<td class="n">${x.n === 0 ? zero : f(x.n)}</td>`
  }).join('')}</tr>`)
  const tot = cols.map(([, key, f]) => {
    const ok = epics.map((e) => figOf(e, key)).filter((x) => x.ok)
    const n = ok.reduce((a, x) => a + x.n, 0)
    const sub = `<br><span class="mut">${ok.length} of ${N} epics</span>`
    if (!ok.length) return `<td class="ms">missing${sub}</td>`
    return `<td class="n"><strong>${n === 0 ? '0' : f(n)}</strong>${sub}</td>`
  })
  const tail = many ? `<tr><td colspan="2"><strong>Total</strong></td>${tot.join('')}</tr>` : ''
  out.push(`<h2>${many ? 'Epics side by side' : 'This epic'}</h2>\n<p>One row ${many ? 'per epic' : 'for the one epic'}. `
    + 'Tokens are in thousands (k): input, output and cache writes, without cached reads. Times are minutes.'
    + `${anyMissing ? ' A cell that says &ldquo;missing&rdquo; was not measured; it is not 0 and it is left out of every total.' : ''}</p>\n`
    + `<div class="scroll"><table class="cmp"><thead><tr><th>Repo</th><th>Epic</th>${cols.map(([n]) => `<th class="n">${n}</th>`).join('')}</tr></thead>`
    + `<tbody>${trs.join('')}${tail}</tbody></table></div>\n`)
  if (!many) out.push('<div class="note">Nothing to compare this epic with yet: only 1 epic has a data file. '
    + 'Run the command with more repo folders to compare.</div>\n')
  if (notes.length) out.push(`<h3>Why a figure is missing</h3>\n<ol>${notes.join('')}</ol>\n`)
  const scope = (k, what) => (!many ? 'This epic' : k === N ? `All ${N} epics together` : `Only the ${k} epics with a ${what} figure are added up`)
  const stageNames = [...new Set(known.flatMap((x) => [...x.e.f.tokens.stages.keys()]))].sort(stageSort)
  out.push(tokensSections(epics, labels, known, T, stageNames, scope))
  out.push(failSection(epics, labels, scope, many))
  out.push(lessonSection(epics, labels))
  const parts = epics.flatMap((e, i) => e.f.skipped.map((s) => `${esc(labels[i])} ${s.part}: ${s.n} lines skipped`))
  if (parts.length) out.push(`<h3>Partly read</h3>\n<p class="mut">${parts.join('; ')}.</p>\n`)
  if (skipped.length) out.push(skipTable(skipped))
  out.push('</main></body></html>\n')
  return out.join('')
}

function tokensSections(epics, labels, known, T, stageNames, scope) {
  const N = epics.length
  if (!known.length) {
    return '<h2>Tokens by stage</h2>\n<p>No epic has a token figure, so there is nothing to add up.</p>\n'
      + epics.map((e, i) => `<p class="mut">${esc(labels[i])}: tokens missing. ${esc(full(e.f.tokens.why))}</p>`).join('')
  }
  const per = (pick) => epics.map((e, i) => [labels[i], e.f.tokens.ok ? pick(e.f.tokens) : null])
  const miss = (more = '') => epics.map((e, i) => (e.f.tokens.ok ? ''
    : `<p class="mut">${esc(labels[i])}: tokens missing. ${esc(full(e.f.tokens.why))}${more} It has no bar.</p>`)).join('')
  const val = (n) => `${kk(n)} k tokens`
  const a = bars(stageNames.map((s) => ({ lab: cap(s), n: known.reduce((x, k) => x + (k.e.f.tokens.stages.get(s) ?? 0), 0),
    per: per((t) => t.stages.get(s) ?? 0) })), T, val, kk, kk)
  const fams = [...MODELS, ...(known.some((k) => k.e.f.tokens.models.has('Other')) ? ['Other'] : [])]
  const b = bars(fams.map((m) => {
    const ag = known.map((k) => k.e.f.tokens.models.get(m)?.agents ?? 0)
    const sure = known.every((k) => (k.e.f.tokens.models.get(m)?.agents ?? 0) !== null)
    const agents = ag.reduce((x, y) => x + (y ?? 0), 0)
    return { lab: m, n: known.reduce((x, k) => x + (k.e.f.tokens.models.get(m)?.n ?? 0), 0),
      per: N > 1 ? per((t) => t.models.get(m)?.n ?? 0) : [], bare: N === 1 ? labels[0] : null,
      tail: sure ? plural(agents, 'agent', 'agents') : '' }
  }).sort((x, y) => y.n - x.n), T, val, kk, kk)
  const cellN = (s, m) => known.reduce((x, k) => x + (k.e.f.tokens.cells.get(`${s}\0${m}`) ?? 0), 0)
  const cell = (n, strong) => `<td style="text-align:right"${n ? '' : ' class="mut"'}>${n ? (strong ? `<strong>${kk(n)}</strong>` : kk(n)) : 'none'}</td>`
  const rows = stageNames.map((s) => `<tr><td>${esc(cap(s))}</td>${fams.map((m) => cell(cellN(s, m))).join('')}`
    + `<td style="text-align:right"><strong>${kk(fams.reduce((x, m) => x + cellN(s, m), 0))}</strong></td></tr>`)
  const mt = fams.map((m) => known.reduce((x, k) => x + (k.e.f.tokens.models.get(m)?.n ?? 0), 0))
  const intro = (extra = '') => `<p>${scope(known.length, 'token')}, in thousands of tokens.${extra}</p>`
  return `<h2>Tokens by stage</h2>\n${intro(a.rounding)}\n${a.html}${miss()}`
    + `<h2>Tokens by model</h2>${intro(known.length === N && N > 1 ? ' Fable is used only where risk asks for it.' : b.rounding)}${b.html}${miss(' Its models are not known.')}`
    + `<h3>Which model ran each stage</h3><p>${scope(known.length, 'token')}. &ldquo;none&rdquo; means that model was measured and not used in that stage.</p>`
    + `<div class="scroll"><table><thead><tr><th>Stage</th>${fams.map((m) => `<th style="text-align:right">${m} (k)</th>`).join('')}`
    + `<th style="text-align:right">All (k)</th></tr></thead><tbody>${rows.join('')}<tr><td><strong>Total</strong></td>`
    + `${mt.map((n) => cell(n, true)).join('')}<td style="text-align:right"><strong>${kk(T)}</strong></td></tr></tbody></table></div>`
}

function failSection(epics, labels, scope, many) {
  const ok = epics.map((e, i) => ({ e, i })).filter((x) => x.e.f.byStage)
  if (!ok.length) {
    return '<h2>Failures by stage</h2>\n<p>No epic has a failure figure.</p>\n'
      + epics.map((e, i) => `<p class="mut">${esc(labels[i])}: failures missing. ${esc(full(e.f.failures.why))}</p>`).join('')
  }
  const names = [...new Set(ok.flatMap((x) => [...x.e.f.byStage.keys()]))].sort(stageSort)
  const total = ok.reduce((a, x) => a + x.e.f.failures.n, 0)
  const b = bars(names.map((s) => ({ lab: cap(s), n: ok.reduce((a, x) => a + (x.e.f.byStage.get(s) ?? 0), 0),
    per: epics.map((e, i) => [labels[i], e.f.byStage ? (e.f.byStage.get(s) ?? 0) : null]) })), total,
  (n) => plural(n, 'failure', 'failures'), fmt, fmt)
  const miss = epics.map((e, i) => (e.f.byStage ? '' : `<p class="mut">${esc(labels[i])}: failures missing. ${esc(full(e.f.failures.why))} It has no bar.</p>`)).join('')
  return `<h2>Failures by stage</h2>\n<p>${scope(ok.length, 'failure')}, in failures.${b.rounding}</p>\n${b.html}${miss}`
}

function glance(epics, labels, known, T, anyMissing) {
  const N = epics.length
  const rows = []
  const names = (list) => list.map((i) => esc(labels[i])).join(', ')
  const unknown = epics.map((e, i) => i).filter((i) => !epics[i].f.tokens.ok)
  // cost
  let cost = 'No epic has a token figure.'
  if (known.length) {
    const top = known.reduce((a, x) => (x.e.f.tokens.n > a.e.f.tokens.n ? x : a))
    cost = `${esc(top.e.repo)} ${esc(top.e.epic)}: ${kk(top.e.f.tokens.n)} k tokens`
    cost += N === 1 ? ' (1 epic only).' : unknown.length ? `, ${pct(top.e.f.tokens.n, T)}% of ${kk(T)} k tokens.`
      : `, ${pct(top.e.f.tokens.n, T)}% of ${kk(T)} k tokens (${N} epics).`
    if (unknown.length) cost += ` This covers ${known.length} of ${N} epics; ${names(unknown)} ${unknown.length > 1 ? 'have' : 'has'} no token figure.`
  }
  rows.push(['Cost the most', cost])
  // time
  const both = epics.map((e, i) => i).filter((i) => epics[i].f.runs.run.ok && epics[i].f.runs.wait.ok)
  const run = both.reduce((a, i) => a + epics[i].f.runs.run.n, 0)
  const wait = both.reduce((a, i) => a + epics[i].f.runs.wait.n, 0)
  let time
  const share = run + wait > 0 ? `${pct(wait, run + wait)}% of run plus wait time was waiting.` : 'there was no run or wait time.'
  if (!both.length) time = 'No epic has both a run time and a waiting time, so no share is given.'
  else if (both.length === N) time = `Runs took ${mins(run)} min and waiting took ${mins(wait)} min${N > 1 ? ` across the ${N} epics` : ''}; ${share}`
  else {
    const out = epics.map((e, i) => i).filter((i) => !both.includes(i))
    time = `Runs took ${mins(run)} min and waiting took ${mins(wait)} min in the ${plural(both.length, 'epic', 'epics')} with both figures `
      + `(${names(both)}); ${share} ${names(out)} ${out.length === 1 ? 'is' : 'are'} not counted.`
  }
  rows.push(['Where the time went', time])
  if (known.length && T > 0) {
    const st = new Map()
    const md = new Map()
    for (const k of known) {
      for (const [s, n] of k.e.f.tokens.stages) st.set(s, (st.get(s) ?? 0) + n)
      for (const [m, v] of k.e.f.tokens.models) md.set(m, (md.get(m) ?? 0) + v.n)
    }
    const [ts, tn] = [...st].sort((a, b) => b[1] - a[1] || stageSort(a[0], b[0]))[0]
    rows.push(['Where the tokens went', `${esc(cap(ts))} used ${pct(tn, T)}% of ${unknown.length ? 'the known ' : ''}tokens. `
      + `By model: ${[...md].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([m, v]) => `${m} ${pct(v, T)}%`).join(', ')}.`])
  }
  // failures
  const fk = epics.filter((e) => e.f.byStage)
  let fail = 'No epic has a failure figure.'
  if (fk.length) {
    const tot = fk.reduce((a, e) => a + e.f.failures.n, 0)
    const st = new Map()
    for (const e of fk) for (const [s, n] of e.f.byStage) st.set(s, (st.get(s) ?? 0) + n)
    const [ts, tn] = [...st].sort((a, b) => b[1] - a[1] || stageSort(a[0], b[0]))[0] ?? ['', 0]
    fail = tot === 0 ? 'No failures were measured (0, measured: none).' : `${esc(cap(ts))}: ${fmt(tn)} of ${fmt(tot)} failures (${pct(tn, tot)}%)`
    if (tot && anyMissing) fail += fk.length === N ? `, all ${N} epics measured` : `, ${fk.length} of ${N} epics measured`
    if (tot) fail += '.'
  }
  rows.push(['Where things failed', fail])
  rows.push(['What to improve', improve(epics)])
  return `<h2>At a glance</h2>\n<dl class="meta">\n${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>\n`
}

/** The lessons grouped by action: [{ action, said, answers, seen: Set of epic numbers }]. */
function groupLessons(epics) {
  const groups = new Map()
  epics.forEach((e, i) => {
    if (!e.f.lessons.ok) return
    for (const row of e.f.lessons.rows) {
      const key = row.action.toLowerCase().replace(/\s+/g, ' ').trim()
      if (!key) continue
      const g = groups.get(key) ?? { action: row.action, said: row.lesson, answers: [], seen: new Set() }
      if (row.answer && !g.answers.includes(row.answer)) g.answers.push(row.answer)
      g.seen.add(i)
      groups.set(key, g)
    }
  })
  return [...groups.values()].sort((a, b) => b.seen.size - a.seen.size)
}

function improve(epics) {
  const N = epics.length
  const readers = epics.filter((e) => e.f.lessons.ok).length
  const groups = groupLessons(epics)
  const shared = groups.filter((g) => g.seen.size >= 2)
  const pick = N === 1 ? groups : shared
  if (!pick.length) return N === 1 ? 'No lesson was written down.' : readers < 2 ? 'Too few epics have lessons to compare.' : 'No two epics name the same action yet.'
  const list = pick.slice(0, 2).map((g, i) => (i === 0 && N > 1
    ? `${esc(g.action)} (named by ${g.seen.size === readers ? 'all epics read' : `${g.seen.size} of ${readers} epics`})` : esc(g.action)))
  return `${list.map((t, i) => t[0][i ? 'toLowerCase' : 'toUpperCase']() + t.slice(1)).join(', then ')}.`
}

function lessonSection(epics, labels) {
  const N = epics.length
  const groups = groupLessons(epics)
  const readers = epics.filter((e) => e.f.lessons.ok).length
  const ans = (g) => esc(g.answers.join('; ') || 'none given')
  const lost = epics.map((e, i) => (e.f.lessons.ok ? '' : `<p class="mut">${esc(labels[i])}: lessons missing. ${esc(full(e.f.lessons.why))}</p>`)).join('')
  if (N === 1) {
    const tbl = groups.length ? `<div class="scroll"><table><thead><tr><th>Action</th><th>What was said</th><th>Answer</th></tr></thead><tbody>${
      groups.map((g) => `<tr><td>${esc(g.action)}</td><td>${esc(g.said)}</td><td>${ans(g)}</td></tr>`).join('')}</tbody></table></div>\n` : ''
    return `<h2>Lessons</h2>\n${tbl}<p class="mut">No lesson can be called shared with only 1 epic.</p>\n${lost}`
  }
  const shared = groups.filter((g) => g.seen.size >= 2)
  const single = groups.filter((g) => g.seen.size < 2)
  const tbl = shared.length ? '<div class="scroll"><table><thead><tr><th>Action</th><th>Seen in</th><th>What was said</th><th>Answer</th></tr></thead><tbody>'
    + `${shared.map((g) => `<tr><td>${esc(g.action)}</td><td>${g.seen.size} of ${readers} epics</td><td>${esc(g.said)}</td><td>${ans(g)}</td></tr>`).join('')}</tbody></table></div>\n`
    : '<p>No two epics name the same action yet.</p>\n'
  const one = single.length ? `<p class="mut">${single.length === 1 ? 'One lesson' : `${single.length} lessons`} named by a single epic only (not shared): ${
    single.slice(0, 10).map((g) => `&ldquo;${esc(g.action)}&rdquo; (${esc(labels[[...g.seen][0]])})`).join('; ')}.</p>\n` : ''
  return `<h2>Lessons that name the same action</h2>\n<p>A lesson is listed once when two or more epics name the same action.</p>\n${tbl}${one}${lost}`
}

function skipTable(skipped) {
  return '<h2>Files skipped</h2>\n<p>These files were named with their reason and left out; the rest was compared.</p>\n'
    + '<div class="scroll"><table><thead><tr><th>Folder</th><th>File</th><th>Why</th></tr></thead><tbody>'
    + `${skipped.map((s) => `<tr><td><code>${esc(s.folder)}</code></td><td><code>${esc(s.file)}</code></td><td>${esc(s.why)}</td></tr>`).join('')}</tbody></table></div>\n`
}

function renderNothing(folders, day) {
  const safe = folders.map((f) => f.folder).filter((f) => /^[\w./~@+-]+$/.test(f))
  const cmd = safe.length === folders.length ? safe.join(' ') : '&lt;repo folder&gt; ...'
  return `${head('Epic comparison: nothing found')}<h1>Epic comparison</h1>\n<p class="mut">0 epics from ${plural(folders.length, 'folder', 'folders')} &middot; made ${esc(day)}</p>\n`
    + '<div class="warn"><strong>No epic data found.</strong> There is nothing to compare yet.</div>\n<h2>Folders searched</h2>\n'
    + '<div class="scroll"><table><thead><tr><th>Folder</th><th>Why it gave nothing</th></tr></thead><tbody>'
    + `${folders.map((f) => `<tr><td><code>${esc(f.folder)}</code></td><td>${code(esc(f.why))}</td></tr>`).join('')}</tbody></table></div>\n`
    + '<h2>What to do</h2>\n<p>Write the data file for each epic first, then compare again:</p>\n'
    + `<pre><code>node .saen/epic-data.mjs docs/epics/&lt;epic folder&gt;\nnode .saen/epic-compare.mjs ${cmd}</code></pre>\n`
    + '<p>The second command prints the path of the page it writes. Open that path in a browser.</p>\n</main></body></html>\n'
}
