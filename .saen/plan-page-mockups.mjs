// plan-page-mockups.mjs: the Mockups section of the plan page, for plan-page.mjs.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and mockup-links.mjs only, starts no other program and makes no request.
// Importing this file runs nothing. It exports MOCKUP_CSS, mockupsSection and cannotShow (the type and size test,
// which approvals-mockups.mjs applies to a mockup behind `UI approved`).
//
// Each file of `_evidence/mockups/` is shown under the story whose "Screens and flow" section links it (the first
// story, when two do), with a group "Not linked by a story" last. A picture (png, jpg, gif, webp, svg) is an `img`
// with a `data:` address. An HTML file is an `iframe` with an empty `sandbox` and its document in `srcdoc`, behind
// a content security policy of `default-src 'none'` (inline styles and `data:` pictures only); every `meta`, `base`
// and `link` tag of the file is cut or made inert, whatever its attributes, so the frame neither refreshes nor
// loads from the network. A file is never read when it is a link, sits in a link, is not a regular file, is over
// 1 MiB or has another type, and it is never dropped silently: it is named with its reason. So is each link of a
// story that names no file in the folder or a path outside it.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { badLinks, mockupLinks } from './mockup-links.mjs'
import { hasScreens } from './approvals-records.mjs'

const MAX_MOCKUP = 1024 * 1024
const MAX_LISTED = 200
const RESERVE = 128 * 1024
const POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"
const PICTURES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' }

export const MOCKUP_CSS = `.grp{margin:22px 0 6px;font-size:17px}.grp .sid{margin-right:8px}
.note,.warn{padding:8px 14px;margin:10px 0 14px;border-radius:0 6px 6px 0}.note{border-left:4px solid var(--acc);background:var(--accb)}.warn{border-left:4px solid #b25e00;background:#fff4e5}
.states{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,560px),1fr));gap:18px}
.card{border:1px solid var(--line);border-radius:10px;padding:12px 14px 14px;background:#fff}
.card .cap{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:baseline;margin-bottom:8px}.card .cap strong{font-size:16px}.card .cap a{font-size:15px}
.fname{font:13.5px ui-monospace,Menlo,Consolas,monospace;color:var(--mut);overflow-wrap:anywhere}
.frame{border:1px solid #c9ced6;border-radius:8px;background:#e9ecf1;padding:14px;margin-top:8px}.frame img{display:block;max-width:100%;height:auto;margin:0 auto;background:#fff}
.frame iframe{display:block;width:100%;height:460px;border:1px solid var(--line);border-radius:8px;background:#fff}
.fail{border:1px dashed #b25e00;border-radius:10px;padding:10px 14px;margin:10px 0;background:#fffaf2}.fail p{margin:2px 0}`

/** The file's bytes, or a reason (a string) it cannot be read. Never follows a link. */
function readMockup(path) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    return error.code === 'ELOOP' ? 'it is a link, not a regular file' : 'it could not be opened'
  }
  try {
    const info = fstatSync(fd)
    if (!info.isFile()) return 'it is not a regular file'
    if (info.size > MAX_MOCKUP) return `the file is too large (${(info.size / 1048576).toFixed(1)} MiB; the limit is 1 MiB)`
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** Why the page cannot show a file of this name and size (its type, over 1 MiB), or null when it can. */
export function cannotShow(name, size) {
  const type = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : ''
  if (type !== '.html' && PICTURES[type] === undefined) return `of a type the plan page cannot show (${type === '' ? 'no extension' : type})`
  return size > MAX_MOCKUP ? `over the plan page's size limit (${MAX_MOCKUP} bytes)` : null
}

/** The HTML document that goes into `srcdoc`: the policy first, then the file without its own doctype and its `meta`,
 * `base` and `link` tags (quoted values read whole); any such tag left is renamed to an inert tag, so none can hide. */
const framed = (text) => `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${POLICY}"><meta http-equiv="x-dns-prefetch-control" content="off">${text.replace(/^\s*<!doctype[^>]*>/i, '').replace(/<\/?(?:meta|base|link)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^'">])*>?/gi, '').replace(/<(\/?)(meta|base|link)(?=[\s/>]|$)/gi, '<$1x-inert-$2')}`

/**
 * The section's HTML, or '' when the epic has no screens and no mockup file.
 * `ctx`: { epic, pageDir, stories: [{ id, anchor, text }], title(story) (html), esc, visible, hrefTo, kind, room (bytes) }.
 */
export function mockupsSection(ctx) {
  const { epic, pageDir, esc, visible } = ctx
  const dir = join(epic, '_evidence', 'mockups')
  const outer = ctx.kind(join(epic, '_evidence'))
  const found = outer === 'folder' ? ctx.kind(dir) : outer
  const folder = found === null || found === 'folder' ? found : 'link'
  const names = folder === 'folder' ? readdirSync(dir).filter((n) => !n.startsWith('.')).sort() : []
  const listed = names.slice(0, MAX_LISTED)
  const exists = new Set(listed)
  const screens = ctx.stories.filter((s) => hasScreens(s.text) === true)
  const claimed = new Map()
  const groups = ctx.stories.map((s) => ({ story: s, own: [], also: [], lost: badLinks(s.text) }))
  const all = new Set(names)
  groups.forEach((g) => {
    for (const { path, label } of mockupLinks(g.story.text, epic)) {
      const name = path.slice('_evidence/mockups/'.length)
      if (!all.has(name)) g.lost.push({ target: path, label, why: `the file does not exist in _evidence/mockups/` })
      if (!exists.has(name)) continue
      if (claimed.has(name)) g.also.push({ name, by: claimed.get(name) })
      else {
        claimed.set(name, g.story)
        g.own.push({ name, label })
      }
    }
  })
  groups.push({ story: null, own: listed.filter((n) => !claimed.has(n)).map((name) => ({ name, label: name })), also: [], lost: [] })
  const lostItem = (l) => `<div class="fail"><p><strong>${esc(visible(l.label))}</strong> (no link): <code>${esc(visible(l.target))}</code></p><p>Not shown and not linked: ${esc(l.why)}.</p></div>`
  const extra = groups.reduce((n, g) => n + g.lost.length, 0)
  const lacking = screens.filter((s) => !groups.some((g) => g.story === s && g.own.length > 0))
  const sid = (s) => `<a href="#${s.anchor}">${esc(s.id)}</a> ${ctx.title(s)}`
  if (names.length === 0 && screens.length === 0 && folder !== 'link') return ''
  const head = '<h2 id="mockups">Mockups</h2>'
  if (folder === 'link') return `${head}\n<div class="warn"><strong>The mockups folder is a link, so it was not read.</strong> Nothing from it is shown.</div>`
  if (names.length === 0) {
    return `${head}\n<div class="warn"><strong>No mockup file exists yet.</strong> This epic has screens, but the folder <code>_evidence/mockups/</code> holds no file.</div>
<p>These stories have screens and still need a mockup. Each story must link at least one file in its &ldquo;Screens and flow&rdquo; section:</p>
<ul>${lacking.map((s) => `<li>${sid(s)}</li>`).join('')}</ul>
${groups.filter((g) => g.lost.length > 0).map((g) => `<h4>Cannot be shown: ${sid(g.story)}</h4>\n${g.lost.map(lostItem).join('\n')}\n`).join('')}<p>Your approval of the screens does not count until each of these stories has a mockup.</p>`
  }

  let used = 0
  const budget = Math.max(0, ctx.room - RESERVE)
  let shown = 0
  const fails = (list) => (list.length === 0 ? '' : `<h4>Cannot be shown</h4>\n${list.join('\n')}`)
  const parts = []
  for (const g of groups) {
    const cards = []
    const failed = []
    for (const { name, label } of g.own) {
      const abs = join(dir, name)
      const href = ctx.hrefTo(abs, pageDir)
      const type = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : ''
      const fail = (why, linked = true) => failed.push(`<div class="fail"><p><strong>${linked ? `<a href="${esc(href)}">${esc(visible(name))}</a>` : esc(visible(name))}</strong>${linked ? '' : ' (no link)'}</p><p>Not shown${linked ? '' : ' and not linked'}: ${why}.</p></div>`)
      const kind = ctx.kind(abs)
      if (kind !== 'file') fail(kind === 'link' ? 'it is a link, not a regular file (a link is never followed)' : 'it is not a regular file', false)
      else if (type !== '.html' && PICTURES[type] === undefined) fail(`this kind of file (${esc(visible(type === '' ? 'no extension' : type))}) is not one the page can show`)
      else if (used >= budget) fail('the page has no room left (4 MiB limit)')
      else {
        const bytes = readMockup(abs)
        if (typeof bytes === 'string') {
          fail(esc(bytes), !bytes.startsWith('it is a link'))
          continue
        }
        const body = type === '.html' ? `<iframe sandbox="" title="${esc(visible(label))}" srcdoc="${esc(framed(bytes.toString('utf8')))}"></iframe>` : `<img src="data:${PICTURES[type]};base64,${bytes.toString('base64')}" alt="${esc(visible(label))}">`
        const card = `<div class="card"><div class="cap"><strong>${esc(visible(label))}</strong><a href="${esc(href)}">Open full size</a></div><div class="fname">${esc(visible(name))}</div><div class="frame">${body}</div></div>`
        if (used + Buffer.byteLength(card) > budget) fail('the page has no room left (4 MiB limit)')
        else {
          used += Buffer.byteLength(card)
          cards.push(card)
          shown++
        }
      }
    }
    failed.push(...g.lost.map(lostItem))
    if (cards.length + failed.length + g.also.length === 0) continue
    const title = g.story === null ? 'Not linked by a story' : `<a href="#${g.story.anchor}" class="sid">${esc(g.story.id)}</a>${ctx.title(g.story)}`
    const also = g.also.map(({ name, by }) => `<a href="${esc(ctx.hrefTo(join(dir, name), pageDir))}">${esc(visible(name))}</a> (shown under ${esc(by.id)})`)
    parts.push(`<h3 class="grp">${title} <span class="mut">(${plural(g.own.length + g.also.length + g.lost.length, 'file')})</span></h3>
${cards.length === 0 ? '' : `<div class="states">\n${cards.join('\n')}\n</div>`}
${fails(failed)}${also.length === 0 ? '' : `<p class="mut">Also linked here: ${also.join(' &middot; ')}</p>`}`)
  }
  const total = names.length + extra
  const more = names.length > MAX_LISTED ? `${names.length - MAX_LISTED} more files are not listed.` : ''
  const unlinked = groups.at(-1).own.length
  const count = `${total} mockup ${total === 1 ? 'file' : 'files'}`
  const lostLine = extra === 0 ? '' : ` ${extra} of them ${extra === 1 ? 'is a link' : 'are links'} to no file the page can read.`
  const note =
    shown === total
      ? `<div class="note"><strong>${count}, ${total === 1 ? 'shown' : 'all shown'}.</strong> ${screenLine(screens, lacking, sid)}${unlinked === 0 ? '' : ` ${unlinked} ${unlinked === 1 ? 'file belongs' : 'files belong'} to no story yet.`}</div>`
      : `<div class="warn"><strong>${shown} of ${total} ${total === 1 ? 'file is' : 'files are'} shown. ${total - shown} cannot be shown on this page.</strong>${lostLine} Each is named with its reason under its story; open a file from its link where one is given.</div>`
  return `${head}
<p>These are the screens the stories ask for. Each picture shows one state, in plain words. Open a file full size to judge it on its own. Say in the session whether the screens are right.</p>
<p class="mut">The approval counts only for mockups committed before it: commit the epic folder before the question is asked.</p>
${note}${more === '' ? '' : `\n<p class="mut">${more}</p>`}
${parts.join('\n')}`
}

const plural = (n, word) => `${n} ${n === 1 ? word : `${word}s`}`

/** One sentence on the stories with screens: how many, and which have no mockup. */
function screenLine(screens, lacking, sid) {
  if (screens.length === 0) return ''
  if (lacking.length === 0) return `${screens.length} ${screens.length === 1 ? 'story has' : 'stories have'} screens, and ${screens.length === 1 ? 'it has a mockup' : screens.length === 2 ? 'both have mockups' : 'all have mockups'}.`
  return `${lacking.length} of ${screens.length} stories with screens still need a mockup: ${lacking.map(sid).join(', ')}.`
}
