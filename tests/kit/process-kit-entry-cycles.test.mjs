/**
 * process-kit-entry-cycles.test.mjs: no kit script that runs with a top-level await (as `process.exitCode = await
 * main(...)` does when it is the entry program) can reach an import() whose module imports the script back (live proof
 * rows 40 and 41, kit 1.9.8).
 *
 * While the entry program waits in its top-level await it has not finished evaluating; an import() made then of a
 * module whose static imports lead back to it waits for that evaluation, which waits for the import(): Node exits 13,
 * "unsettled top-level await". Row 40: approvals-carry.mjs import()ed approvals.mjs, which imported it back. Row 41:
 * review-record.mjs imports review-fix.mjs, which import()s full-run-rule.mjs and rereview-gate.mjs, which imported
 * review-record.mjs back. So every import() in ANY module of the script's static import graph counts, not only its
 * own. The source is read with the TypeScript parser: an import() of a fixed path ('./x.mjs', or new URL('x.mjs',
 * import.meta.url) and its .href) counts; a comment or a text that looks like one does not. The layers install into
 * one .saen folder, so a name is a script of any layer.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import ts from 'typescript'

const KIT = join(__dirname, '..', '..', 'kit')

/** Every kit .saen script's text, by its name. */
function kitScripts() {
  const files = new Map()
  for (const layer of readdirSync(KIT, { withFileTypes: true })) {
    const dir = join(KIT, layer.name, '.saen')
    if (!layer.isDirectory() || !existsSync(dir)) continue
    for (const name of readdirSync(dir)) if (name.endsWith('.mjs')) files.set(name, readFileSync(join(dir, name), 'utf8'))
  }
  return files
}

/** A script's static imports, its fixed-path import() calls, and whether it has a top-level await. */
function shapeOf(text) {
  const [statics, dynamics] = [[], []]
  let topAwait = false
  const name = (node) => (node && ts.isStringLiteralLike(node) && node.text.startsWith('./') ? basename(node.text) : null)
  const urlName = (node) => (node && ts.isNewExpression(node) && node.expression.getText() === 'URL' && node.arguments?.length === 2
    && ts.isStringLiteralLike(node.arguments[0]) && node.arguments[1].getText() === 'import.meta.url' ? basename(node.arguments[0].text) : null)
  const visit = (node, inFunction) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && name(node.moduleSpecifier)) statics.push(name(node.moduleSpecifier))
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [arg] = node.arguments
      const found = name(arg) ?? urlName(arg) ?? (arg && ts.isPropertyAccessExpression(arg) && arg.name.text === 'href' ? urlName(arg.expression) : null)
      if (found) dynamics.push(found)
    }
    if (!inFunction && (ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier))) topAwait = true
    ts.forEachChild(node, (child) => visit(child, inFunction || ts.isFunctionLike(node) || ts.isClassLike(node)))
  }
  visit(ts.createSourceFile('script.mjs', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS), false)
  return { statics, dynamics, topAwait }
}

/** The scripts `start` reaches by static imports, each with the one it was reached from (start: null). */
function staticGraph(shapes, start) {
  const from = new Map([[start, null]])
  const queue = [start]
  while (queue.length > 0) {
    const at = queue.shift()
    for (const next of shapes.get(at)?.statics ?? []) if (!from.has(next)) { from.set(next, at); queue.push(next) }
  }
  return from
}
const pathTo = (from, end) => {
  const chain = []
  for (let at = end; at !== null; at = from.get(at)) chain.unshift(at)
  return chain
}

/**
 * `<script> -> ... -> <module> import() <target> -> ... -> <script>` for each script with a top-level await, each
 * module of its static import graph (the script too) and each fixed-path import() there whose target's static
 * imports lead back to the script.
 */
function entryCycles(files) {
  const shapes = new Map([...files].map(([n, text]) => [n, shapeOf(text)]))
  const found = []
  for (const [entry, shape] of shapes) {
    if (!shape.topAwait) continue
    const graph = staticGraph(shapes, entry)
    for (const module of graph.keys()) {
      for (const target of new Set(shapes.get(module)?.dynamics ?? [])) {
        const back = staticGraph(shapes, target)
        if (back.has(entry)) found.push(`${pathTo(graph, module).join(' -> ')} import() ${pathTo(back, entry).join(' -> ')}`)
      }
    }
  }
  return found
}

describe('no kit script with a top-level await can reach an import() of a module that imports it back', () => {
  it('the kit has none', () => {
    const files = kitScripts()
    expect(files.size).toBeGreaterThan(100)
    expect(shapeOf(files.get('review-record.mjs')).topAwait).toBe(true)
    expect(shapeOf(files.get('review-fix.mjs')).dynamics).toEqual(expect.arrayContaining(['full-run-rule.mjs', 'rereview-gate.mjs']))
    expect(staticGraph(new Map([...files].map(([n, t]) => [n, shapeOf(t)])), 'review-record.mjs').has('review-fix.mjs')).toBe(true)
    expect(entryCycles(files)).toEqual([])
  })

  it('break-it: the import() in the script itself (row 40)', () => {
    const of = (entries) => entryCycles(new Map(Object.entries(entries)))
    expect(of({ 'e.mjs': "const m = await import('./a.mjs')", 'a.mjs': "import { x } from './b.mjs'", 'b.mjs': "export { y } from './e.mjs'" }))
      .toEqual(['e.mjs import() a.mjs -> b.mjs -> e.mjs'])
    expect(of({ 'e.mjs': "async function f() { return import(new URL('a.mjs', import.meta.url).href) }\nprocess.exitCode = await f()", 'a.mjs': "import './e.mjs'" }))
      .toEqual(['e.mjs import() a.mjs -> e.mjs'])
  })

  it('break-it: the import() in a module of the script\'s static import graph (row 41)', () => {
    const of = (entries) => entryCycles(new Map(Object.entries(entries)))
    const row41 = {
      'record.mjs': "import { fixStart } from './fix.mjs'\nasync function main() { return fixStart() }\nprocess.exitCode = await main()",
      'fix.mjs': "export async function fixStart() { const { rule } = await import('./rule.mjs'); return rule() }",
      'rule.mjs': "import { readLines } from './record.mjs'\nexport const rule = () => readLines",
    }
    expect(of(row41)).toEqual(['record.mjs -> fix.mjs import() rule.mjs -> record.mjs'])
    expect(of({ ...row41, 'rule.mjs': "import { readLines } from './gate.mjs'", 'gate.mjs': "export { readLines } from './record.mjs'" }))
      .toEqual(['record.mjs -> fix.mjs import() rule.mjs -> gate.mjs -> record.mjs'])
    expect(of({ ...row41, 'fix.mjs': "import './deep.mjs'", 'deep.mjs': "export const f = () => import(new URL('rule.mjs', import.meta.url))" }))
      .toEqual(['record.mjs -> fix.mjs -> deep.mjs import() rule.mjs -> record.mjs'])
    // the fix: the store in a leaf module that neither imports the script back
    expect(of({ ...row41, 'rule.mjs': "import { readLines } from './store.mjs'", 'store.mjs': "export const readLines = []" })).toEqual([])
  })

  it('break-it: no top-level await, a comment or a text is no cycle', () => {
    const of = (entries) => entryCycles(new Map(Object.entries(entries)))
    expect(of({ 'e.mjs': "import './f.mjs'\nasync function main() { await import('./a.mjs') }\nmain().then((code) => (process.exitCode = code))",
      'f.mjs': "export const g = () => import('./a.mjs')", 'a.mjs': "import './e.mjs'" })).toEqual([])
    expect(of({ 'e.mjs': "await import('./a.mjs')\n// import './e.mjs'", 'a.mjs': "const t = \"import './e.mjs'\"" })).toEqual([])
  })
})
