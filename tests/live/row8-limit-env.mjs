/**
 * row8-limit-env.mjs — proof row 8, the full check's command can follow its time limit (story 116.3): the command
 * prints the SAEN_LIMIT_SECONDS it got, and it equals the run's own limit (the `limitMinutes` its `started` file holds,
 * x 60: the whole run from its start, smoke included, the scaled fullCheck.timeoutMinutes); a value the caller had in
 * its environment is replaced. 1.9.2 gives none: the command prints `absent` (FAIL).
 *
 * The repo: settings on main (optIn.agentLimits, fullCheck.timeoutMinutes 7, the default `load` time scale, no
 * commands.unitAll: the limit is given whether or not the 1.8.5 rules apply), commands.verifyPr a script outside the
 * repo that prints `SEEN_LIMIT_SECONDS=<value or absent>` and passes.
 *
 *   1. A full run started with nothing inherited: its command prints the limit.
 *   2. A second run started with SAEN_LIMIT_SECONDS=1 in its environment: its command prints the run's limit, not 1.
 *
 * Floors (else SKIP): user scopes, memory pressure at most 5. Each run ends within seconds.
 */
import { fullRun, printed, tools } from './full-repo.mjs'
import { MIN, RESERVE_CPU, RESERVE_MEM, runScene, say, waitFloors } from './scene.mjs'

const CHECK = ['#!/bin/bash', '# the proof scene\'s full check: says what SAEN_LIMIT_SECONDS it got',
  'echo "SEEN_LIMIT_SECONDS=${SAEN_LIMIT_SECONDS-absent}"', 'echo green', ''].join('\n')

await runScene('row 8: the full check\'s command gets SAEN_LIMIT_SECONDS, the run\'s own limit', 10 * MIN, async (ctx) => {
  const t = tools()
  const settings = { optIn: { agentLimits: true }, commands: { verifyPr: `/bin/bash '${t.write('check.sh', CHECK)}'` },
    fullCheck: { memoryMaxGb: 1, timeoutMinutes: 7 }, broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } }
  const s = ctx.scene(settings)
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  const problems = []
  const runs = []
  for (const [label, env] of [['nothing inherited', {}], ['SAEN_LIMIT_SECONDS=1 inherited', { SAEN_LIMIT_SECONDS: '1' }]]) {
    const run = fullRun(s, [], env)
    const seen = printed(run.log, 'SEEN_LIMIT_SECONDS')
    const limit = Number.isFinite(run.started?.limitMinutes) ? Math.round(run.started.limitMinutes * 60) : null
    say(`${label}: ${run.result?.state}; the command saw SAEN_LIMIT_SECONDS=${seen}; the run's limit ${run.started?.limitMinutes} min (scale ${run.started?.scale})`)
    if (limit === null) problems.push(`${label}: the run's started file holds no limitMinutes`)
    else if (seen !== String(limit)) problems.push(`${label}: the command saw ${seen}, the run's limit is ${limit} s`)
    if (run.result?.state !== 'passed') problems.push(`${label}: the run ${run.result?.state}`)
    runs.push(`${label}: printed ${seen}, limit ${limit ?? '?'} s (${run.started?.limitMinutes} min at scale ${run.started?.scale})`)
  }
  const text = runs.join('; ')
  return { pass: problems.length === 0, figures: problems.length === 0 ? text : `${problems.join('; ')} | ${text}` }
})
