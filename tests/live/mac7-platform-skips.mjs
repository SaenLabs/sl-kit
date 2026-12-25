/**
 * mac7-platform-skips.mjs — Mac proof row m7, R12 part `mac` of kit 1.9.8 (story 119.16): on a Mac, a test the repo
 * lists as skipped under `darwin` is allowed there, and a story merge on a Mac whose map store holds no map at all
 * exits 0 with no failure row.
 *
 * The repo: row 37's (row37-mac-exit-zero.mjs repoOf): on main the settings (commands.skipList printing `unit<TAB>clock
 * > ticks` for the own-tests run only) and `.saen/skips-by-platform.json` listing that test under this machine's
 * platform, `darwin`; the epic 12-x with story 12.1 of batch 1; the epic branch checked out; a fixture home.
 *
 *   1. `broker.mjs run --record own-tests --story 12.1 -- true` (the run skips the test): exit 0, the skip line
 *      `allowed (platform darwin: <reason>)`.
 *   2. The map store `<state>/maps` empty; story/12.1-s changes app.js; `merge-story.mjs --epic 12-x --story 12.1`:
 *      exit 0, a `no map on this machine` line; `failure-log.mjs list --epic 12-x` holds no merge-readers row of 12.1.
 *
 * PASS: 1 and 2 as said. 1.9.7 (FAIL): the skip is refused (`is not in skips-allowed.json`), and the merge ends "not
 * checked" with a failure-log row. Off macOS: `RESULT: SKIP not a Mac`. Floors: none. Every folder is under the
 * temporary folder.
 */
import process from 'node:process'
import { macOnly } from './mac-measure.mjs'
import { realHomeCalls } from './prove.mjs'
import { HERE, noMapMerge, repoOf, skipRun } from './row37-mac-exit-zero.mjs'
import { MIN, runScene } from './scene.mjs'

if (macOnly()) {
  await runScene('m7: on the Mac a darwin platform skip is allowed, and a merge with no map exits 0 with no failure row', 10 * MIN, async (ctx) => {
    const s = repoOf(ctx)
    try {
      const skip = skipRun(s)
      const merge = noMapMerge(s)
      const problems = [
        ...(skip.status !== 0 || !skip.allowed ? [`step 1 (listed under ${HERE}): exit ${skip.status}, '${skip.line}'`] : []),
        ...(merge.status !== 0 || merge.readers === null ? [`step 2: merge-story exit ${merge.status}, '${merge.notChecked ?? merge.last}'`] : []),
        ...(merge.row !== null ? [`step 2: a failure-log row: '${merge.row}'`] : []),
      ]
      const text = `1: own-tests exit ${skip.status} '${skip.line}'; 2: merge-story exit ${merge.status} '${merge.readers ?? merge.notChecked}', ` +
        `failure row ${merge.row === null ? 'none' : `'${merge.row}'`}, no-map events ${merge.events}`
      return problems.length === 0 ? { pass: true, figures: text } : { pass: false, figures: `${problems.join('; ')}. ${text}` }
    } finally {
      process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME])}\n`)
    }
  })
}
