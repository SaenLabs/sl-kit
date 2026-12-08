// story-scope-split.mjs: the split-sibling rule of story-scope.mjs (its SPLIT SIBLINGS), in a file of its own so
// story-scope.mjs stays under the size limit.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses no Node module and runs nothing; story-scope.mjs hands it a function that reads a blob.
//
// SPLIT SIBLINGS. An added `<dir>/<stem>-<part><ext>` beside a listed `<dir>/<stem><ext>` is
// `companion: <path> (a split sibling of <listed path>)` only when its text was moved out of that file:
//   - the listed file has fewer lines at HEAD than at the merge base (it lost L lines);
//   - the sibling's non-blank lines that are lines of the listed file at the merge base (compared trimmed) are moved
//     lines, and there are at most L of them: the file shrank by at least what moved;
//   - the sibling has at most NEW_LINES (10) non-blank lines of its own (an import, an export, a header comment).
// Anything else, also a sibling of unrelated text beside a file that lost one line, is outside.
//
// Importing this file runs nothing. It exports NEW_LINES, lineCount and splitOf.

/** The most non-blank lines a split sibling may hold that are not lines of the file it was split from. */
export const NEW_LINES = 10

/** The lines of `bytes` (a Buffer or null): its line breaks, and a last line with no break; 0 for null. */
export function lineCount(bytes) {
  if (bytes === null) return 0
  return (bytes.toString('latin1').match(/\n/g) ?? []).length + (bytes.length > 0 && bytes.at(-1) !== 10 ? 1 : 0)
}

/** The trimmed non-blank lines of `bytes` (a Buffer or null). */
const textLines = (bytes) => (bytes === null ? [] : bytes.toString('latin1').split('\n').map((line) => line.trim()).filter((line) => line !== ''))

/**
 * Why the added `path` is a split sibling of a listed path (SPLIT SIBLINGS at the top), or undefined. `listed` is the
 * set of listed changed paths; `blobAt(commit, path)` gives a file's bytes at a commit, or null when it is not there.
 */
export function splitOf(blobAt, mergeBase, head, path, listed) {
  const dir = path.slice(0, path.lastIndexOf('/') + 1)
  const name = path.slice(dir.length)
  for (let dot = name.indexOf('.', 1); dot !== -1; dot = name.indexOf('.', dot + 1)) {
    const stem = name.slice(0, dot)
    for (let dash = stem.indexOf('-', 1); dash !== -1 && dash < stem.length - 1; dash = stem.indexOf('-', dash + 1)) {
      const original = dir + stem.slice(0, dash) + name.slice(dot)
      if (!listed.has(original)) continue
      const before = blobAt(mergeBase, original)
      const lost = lineCount(before) - lineCount(blobAt(head, original))
      if (lost <= 0) continue
      const from = new Set(textLines(before))
      const sibling = textLines(blobAt(head, path))
      const moved = sibling.filter((line) => from.has(line)).length
      if (moved <= lost && sibling.length - moved <= NEW_LINES) return `a split sibling of ${original}`
    }
  }
}
