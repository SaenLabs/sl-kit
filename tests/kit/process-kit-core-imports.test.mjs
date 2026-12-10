/**
 * process-kit-core-imports.test.mjs: a `core` script of `kit/kit.json` imports only Node built-ins and `core` files.
 *
 * A repo may take the `core` layer alone, so a core script that imports a file of another layer would not start there.
 * Static imports, `export ... from`, side-effect imports and `import()` of a fixed path all count; the source is read
 * with the TypeScript parser, so a comment or a text that looks like an import does not.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { join, posix } from 'node:path'
import ts from 'typescript'

const KIT = join(__dirname, '..', '..', 'kit')
const LAYERS = JSON.parse(readFileSync(join(KIT, 'kit.json'), 'utf8')).layers
const CORE = LAYERS.core.files

/** The fixed module names that a script's text imports. */
function importsOf(text) {
  const names = []
  const visit = (node) => {
    const from = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
      : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined
    if (from && ts.isStringLiteralLike(from)) names.push(from.text)
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('script.mjs', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS))
  return names
}

/** `<script> imports <name>` for each import of a core script that is no Node built-in and no core file. */
function problems(core = CORE, textOf = (path) => readFileSync(join(KIT, 'core', path), 'utf8')) {
  return core.filter((path) => path.endsWith('.mjs')).flatMap((path) => importsOf(textOf(path))
    .filter((name) => !(name.startsWith('.') ? core.includes(posix.join(posix.dirname(path), name)) : isBuiltin(name)))
    .map((name) => `${path} imports ${name}`))
}

describe('the core layer stands alone', () => {
  it('every core script imports only Node built-ins and core files', () => {
    expect(CORE.filter((path) => path.endsWith('.mjs')).length).toBeGreaterThan(30)
    expect(importsOf(readFileSync(join(KIT, 'core', '.saen/release-report.mjs'), 'utf8'))).toContain('./opt-in.mjs')
    expect(problems()).toEqual([])
  })

  it('break-it: a file moved out of core is named with each script that imports it', () => {
    const found = problems(CORE.filter((path) => path !== '.saen/check-records.mjs'))
    expect(found).toContain('.saen/story-ready-records.mjs imports ./check-records.mjs')
  })

  it('break-it: each form of import of a guard file is found; a comment or a text is not', () => {
    const guard = './command-guard.mjs'
    expect(LAYERS.guard.files).toContain('.saen/command-guard.mjs')
    const of = (text) => problems(['.saen/a.mjs'], () => text)
    for (const text of [`import { a } from '${guard}'`, `import {\n  a,\n} from "${guard}"`, `import '${guard}'`, `export { a } from '${guard}'`, `const m = await import('${guard}')`]) {
      expect(of(text), text).toEqual([`.saen/a.mjs imports ${guard}`])
    }
    expect(of(`// import '${guard}'\nconst text = "import '${guard}'"\nimport 'node:fs'`)).toEqual([])
  })
})
