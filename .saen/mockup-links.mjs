// mockup-links.mjs: which mockup files a story links, for plan-page.mjs and the approvals check.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses no module, reads no disk and starts nothing. Importing this file runs nothing.
//
// mockupLinks(storyText, epicFolder) -> [{ path, label }], sorted by path. `path` is relative to the epic folder
// and lies under `_evidence/mockups/`; `label` is the text of the story's link, or the file name for a backticked
// path or a link with no text. Only the story's `## Screens and flow` section is read. A link counts as a Markdown
// link or a backticked path, relative to the story file (`../_evidence/mockups/a.png`) or to the epic folder
// (`_evidence/mockups/a.png`). An absolute path, a URL, a path with `..` inside it, a `#`, `?` or `%` and a link in
// another section are not counted. Whether the file exists is the caller's check; `epicFolder` is only a name.
const PREFIX = '_evidence/mockups/'
const SAFE = /^[A-Za-z0-9._ /-]+$/
const FENCE = /^ {0,3}(`{3,}|~{3,})/

/** The lines of the story's `## Screens and flow` section (fences left out). */
function screens(text) {
  const out = []
  let inside = false
  let fence = null
  for (const line of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    const mark = FENCE.exec(line)
    if (fence !== null) {
      if (mark !== null && mark[1][0] === fence[0] && mark[1].length >= fence.length) fence = null
      continue
    }
    if (mark !== null) {
      fence = mark[1]
      continue
    }
    if (/^#{1,2} /.test(line)) inside = /^## +screens and flow\s*$/i.test(line)
    else if (inside) out.push(line)
  }
  return out
}

/** The path a link target names, relative to the epic folder, or null when it is not a mockup file. */
function resolveTarget(target) {
  if (target === '' || target.length > 1000 || !SAFE.test(target) || target.startsWith('/') || target.endsWith('/')) return null
  const fromStory = target.startsWith('../')
  const rest = (fromStory ? target.slice(3) : target).replace(/^(?:\.\/)+/, '')
  if (rest.split('/').some((part) => part === '' || part === '.' || part === '..')) return null
  return rest.startsWith(PREFIX) && rest.length > PREFIX.length ? rest : null
}

export function mockupLinks(storyText, _epicFolder) {
  const found = new Map()
  const add = (target, label) => {
    const path = resolveTarget(target.trim())
    if (path !== null && !found.has(path)) found.set(path, label.trim() === '' ? path.slice(path.lastIndexOf('/') + 1) : label.trim())
  }
  for (const line of screens(storyText)) {
    const rest = line.replace(/\[([^\]]*)\]\(([^)\s]*)\)/g, (_, label, target) => {
      add(target, label.replace(/`/g, ''))
      return ' '
    })
    for (const m of rest.matchAll(/`([^`]+)`/g)) add(m[1], '')
  }
  return [...found].map(([path, label]) => ({ path, label })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}
