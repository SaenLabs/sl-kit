/**
 * row38-stack-fresh.mjs — proof row 38, R13 of kit 1.9.8 (story 119.17): a shared test stack is checked fresh before
 * it is handed out, a stack that will not start is one rejection with its last lines and is rested, the broker's status
 * shows each stack's last freshness answer, and a lease label may hold parentheses.
 *
 * The scene's repo has a stack pool whose commands are shell stand-ins (no container tool): each stack is a seed file
 * `.marks/seed-<n>` in the repo, and every command call is appended to a log there.
 *   stackUp     appends the stack to .marks/ups and seeds it `main`; for stack 2 it prints
 *               `listen tcp 127.0.0.1:54322: bind: address already in use` and exits 1.
 *   stackReset  appends the stack to .marks/resets and seeds it `fresh`.
 *   stackFresh  exit 0 when the seed is `fresh`; for stack 1 otherwise prints `stale: seeded for <seed>` and exits 1.
 *   stackDown   true.
 * The settings (commands.stackFresh among them) are committed on `main`, the default branch, and the runs start there.
 *
 *   1. A prime run (`--needs stack`) starts stack 1 and ends (its give-back resets it). Then the scene seeds stack 1
 *      `main` again, as a hand test of another branch leaves a stack.
 *   2. Run A (`--needs stack`) prints the stack it got, the seed it sees and how many resets ran before it.
 *   3. A holder run keeps stack 1 busy. Run B (`--needs stack`) needs a new stack: stack 2's stackUp fails. Run C
 *      (`--needs stack`) needs a new stack too.
 *   4. `broker.mjs status`.
 *   5. A run `--what 'hand test (t6)' -- true`.
 *
 * PASS: A got stack 1 seeded `fresh` with 2 resets before it (the prime's give-back and the take's own reset); B ended
 * non-zero with exactly one `could not start` line, and that line holds `address already in use`; C got stack 3 and
 * the stackUp log reads 1,2,3 (stack 2 rested); the status line of stack 1 ends `fresh <state> <n> min ago`; the label
 * run exits 0. 1.9.7 allows the bad outcomes: stack 1 is handed out seeded `main` with no reset at the take, stack 2 is
 * started again at the next take (ups 1,2,2), the rejection does not carry the line, and the label is refused (exit 2).
 *
 * Floors: user scopes, memory pressure at most 5, 4 GB free. Every run asks 1 CPU and 1 GB and ends within seconds; the
 * holder ends at step 5 or at the cleanup. Everything is in temp folders (repo, state folder, fixture home).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { ended, entries, runKit, runScene, say, start, until, waitFloors } from './scene.mjs'

const BUSY = 'listen tcp 127.0.0.1:54322: bind: address already in use'
const SETTINGS = {
  broker: { reserveCpu: 4, reserveMemGb: 1, stacks: { min: 0, max: 3, idleStopMin: 60 } },
  commands: {
    stackUp: `mkdir -p .marks && echo {stack} >> .marks/ups && if [ "$SAEN_STACK_ID" = 2 ]; then echo '${BUSY}'; exit 1; fi; echo main > .marks/seed-{stack}`,
    stackReset: 'mkdir -p .marks && echo {stack} >> .marks/resets && echo fresh > .marks/seed-{stack}',
    stackFresh: 's=$(cat .marks/seed-{stack} 2>/dev/null || echo none); [ "$s" = fresh ] && exit 0; [ "$SAEN_STACK_ID" = 1 ] || exit 0; echo "stale: seeded for $s"; exit 1',
    stackDown: 'true',
  },
}
const SMALL = ['--cpu', '1-1', '--mem', '1-1G', '--needs', 'stack']
const lines = (path) => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : [])
const last = (text, n = 3) => text.trim().split('\n').slice(-n).join(' | ')

await runScene('row 38: stacks are checked fresh, a failed start is rested, status shows the answer, labels take ( )', 10 * 60_000, async (ctx) => {
  const s = ctx.scene(SETTINGS)
  fixtureEnv(s.env)
  const marks = join(s.dir, '.marks')
  const homeLine = () => process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME])}\n`)
  const figures = await waitFloors(s, { memGb: 4 }, ctx.floorWaitMin)
  if (figures.skip) return homeLine(), { skip: figures.skip }
  const problems = []
  const quote = []

  // 1. the prime run starts stack 1; then stack 1 is seeded for main again
  const prime = await ended(start(s, [...SMALL, '--what', 'prime'], ['true']))
  say(`prime: exit ${prime.code}; ups ${lines(join(marks, 'ups')).join(',')}; resets ${lines(join(marks, 'resets')).join(',')}`)
  if (prime.code !== 0) return homeLine(), { pass: false, figures: `the prime run failed (exit ${prime.code}): ${last(prime.said)}` }
  mkdirSync(marks, { recursive: true })
  writeFileSync(join(marks, 'seed-1'), 'main\n')

  // 2. run A: which stack, which seed, how many resets before it
  const a = await ended(start(s, [...SMALL, '--what', 'run a'], ['/bin/sh', '-c', 'echo "A: stack $SAEN_STACK_ID seed $(cat .marks/seed-$SAEN_STACK_ID) resets $(wc -l < .marks/resets)"']))
  const seen = /A: stack (\d+) seed (\S+) resets\s+(\d+)/.exec(a.said)
  say(`run A: exit ${a.code}: ${seen?.[0] ?? last(a.said)}`)
  const freshOk = a.code === 0 && seen?.[1] === '1' && seen?.[2] === 'fresh' && seen?.[3] === '2'
  if (!freshOk) problems.push(`run A got ${seen ? `stack ${seen[1]} seeded '${seen[2]}' after ${seen[3]} reset(s)` : `no stack (exit ${a.code}: ${last(a.said)})`}, not stack 1 reset to fresh`)
  quote.push(seen ? `A: stack ${seen[1]} seed ${seen[2]}, ${seen[3]} reset(s) before it` : `A: exit ${a.code}`)

  // 3. the holder keeps stack 1; B's new stack 2 fails; C's new stack
  const holder = start(s, [...SMALL, '--what', 'holder'], ['/bin/sh', '-c', 'while [ ! -f .marks/stop ]; do sleep 0.2; done'])
  const held = await until(() => entries(s).find((one) => one.what === 'holder' && !one.waiting && Number.isInteger(one.stack)), 'the holder and its stack', 120_000)
  say(`the holder holds stack ${held.stack}`)
  const b = await ended(start(s, [...SMALL, '--what', 'run b'], ['true']))
  const rejections = b.said.split('\n').filter((line) => line.includes('could not start'))
  say(`run B: exit ${b.code}; rejection lines: ${rejections.length}: ${rejections.join(' / ') || last(b.said)}`)
  if (b.code === 0 || rejections.length !== 1 || !rejections[0].includes('address already in use')) problems.push(`run B: exit ${b.code}, ${rejections.length} rejection line(s)${rejections.length ? `, '${rejections[0].trim().slice(0, 160)}'` : ''}, not one holding the stackUp line`)
  quote.push(`B: exit ${b.code} '${(rejections[0] ?? last(b.said, 1)).trim().slice(0, 140)}'`)
  const c = await ended(start(s, [...SMALL, '--what', 'run c'], ['/bin/sh', '-c', 'echo "C: stack $SAEN_STACK_ID"']))
  const cStack = /C: stack (\d+)/.exec(c.said)?.[1] ?? null
  const ups = lines(join(marks, 'ups')).join(',')
  say(`run C: exit ${c.code}, stack ${cStack ?? 'none'}: ${last(c.said, 2)}; ups ${ups}`)
  if (c.code !== 0 || cStack !== '3' || ups !== '1,2,3') problems.push(`run C: exit ${c.code}, stack ${cStack ?? 'none'}; stackUp ran for ${ups} (stack 2 not rested)`)
  quote.push(`C: exit ${c.code} stack ${cStack ?? 'none'}, stackUp for ${ups}`)

  // 4. the status shows stack 1's freshness answer
  const status = runKit(s, 'broker.mjs', ['status'])
  const row = (status.stdout ?? '').split('\n').find((line) => /^\s*stack 1\s/.test(line)) ?? ''
  say(`status exit ${status.status}; stack 1: ${row.trim() || '(no line)'}${/stack 2/.test(status.stdout) ? `; stack 2: ${status.stdout.split('\n').find((line) => /^\s*stack 2\s/.test(line))?.trim()}` : ''}`)
  if (!/ fresh (fresh|stale|unknown|refused) \d+ min ago/.test(row)) problems.push(`status: stack 1's line has no fresh answer ('${row.trim().slice(0, 120)}')`)
  quote.push(`status, stack 1: '${(/ {2}(fresh .*)$/.exec(row)?.[1] ?? row.trim()).slice(0, 120)}'`)

  // 5. a label with parentheses
  const label = await ended(start(s, ['--cpu', '1-1', '--mem', '1-1G', '--what', 'hand test (t6)'], ['true']))
  const told = label.code === 0 ? last(label.said, 1) : label.said.trim().split('\n')[0]
  say(`label run: exit ${label.code}: ${told}`)
  if (label.code !== 0) problems.push(`--what 'hand test (t6)': exit ${label.code} '${told.slice(0, 120)}'`)
  quote.push(`label: exit ${label.code}${label.code !== 0 ? ` '${told.slice(0, 100)}'` : ''}`)

  writeFileSync(join(marks, 'stop'), '')
  await ended(holder)
  homeLine()
  return { pass: problems.length === 0, figures: `${problems.length > 0 ? `${problems.join('; ')} | ` : ''}${quote.join('; ')}` }
})
