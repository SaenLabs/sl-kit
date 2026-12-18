# Release report: {{version}}

> Written by `node .saen/release-report.mjs` on {{date}} (the computer's local date) from
> `docs/epics/_release-report-template.md`. The script
> reads only and sends nothing; it writes this one file. Each figure comes from a file or from GitHub, never from an
> estimate: a figure nobody reported shows as "not reported" and is left out of every sum.

**Epics in this release:** {{epics}}

## Mockups changed after approval

## Brief changes after the plan

## Owner's end list

## Decisions taken in the owner's absence

## Judge files changed on this branch

## Guard overrides and refusals

## Speed

The speed table of the release: each figure from a log a script wrote, within the window; a figure with no such log is
`not measured` and counts as a miss.

<!-- speed-targets
Calendar hours per story | about 3 | 1.5 or less
Full-run starts per green | 6.3 | 2 or less
Mean broker wait per run | 200 s | 60 s or less
Minutes queued with 8+ CPUs idle | not measured (7 h once) | 0
Fix time after the batch merge | 3 h | 45 min or less
Building stopped by a guard | 5 h 20 min | 0
Build share of agent minutes | 25-40 % | 50 % or more
Cache read per build story | 23M Sonnet, 44M Opus | no worse
-->

## Where the tokens went

From each epic's `_evidence/agent-runs.jsonl`, by stage and model. A line's `note` is never printed.

{{tokens}}

### The main session

From the coordinator's session transcripts, each message counted once. The transcript format is Claude Code's own
and not documented, so this part is best effort. A session is named only by its number, never by its path. Its
count is input + output + cache creation; cache reads are shown on a line of their own and are left out of the count
and of rule 6, because the agents' log figures hold none of this session's cache reads. The two compare only roughly.

{{main-session}}

## Usage by stage

From each epic's `_evidence/agent-runs.jsonl` (the hook's lines, with their start and end times) and the broker's
check records, as `node .saen/usage.mjs <epic>` prints them. New input is input + cache write; cache reads have their
own column. A 1.7.0 line has no split by token type, so its tokens are in a note, never in a row.

{{usage}}

## How often each loop ran

The `kind: loop` lines of each log: a story sent back by the READY check, a fix attempt, a re-run.

{{loops}}

## Full runs

{{runs}}

## CI minutes

{{ci}}

## Per story

For each story: the minutes its runs waited for the broker (the `waitedS` of its `grant` events), its builder runs
stopped (`stop` events), and its tokens from the logs; beside them, the same figures from the previous report, or
`not recorded`. Made by the script, so the next release can show whether an approved change helped.

{{per-story}}

## Open known failures

From HEAD's committed `.saen/known-failures.json`.

{{known-failures}}

## The quality floor's exceptions

From `qualityFloor.exceptions` in HEAD's committed `.saen/process.json`, and which checks run the floor's commands
(read as text from `commands.verifyPr`, the script files it names, and the CI workflow files: nothing is run).
"not seen" means that `commands.verifyPr` names a script file HEAD does not hold as a readable file.

{{exceptions}}

## What could not be read

{{unread}}

## Proposed changes

The script adds one row, citing its figure, for each of these fixed rules that fires. The limits below are the
defaults; a repo may change the numbers on the `Limits` line, which the script reads.

1. A stage holds the most agent tokens of the release and over the stage-share limit of them: can that stage use a
   smaller model, a shorter brief or fewer agents?
2. A stage has the loops limit or more `loop` lines in one epic: why does it repeat?
3. A full run takes longer than the run-minutes limit: make it faster without weakening it (`sl-fast-checks`).
4. A known failure is still ruled `fix`: fix it or rule it.
5. Each quality-floor exception: is it still needed? One whose `reviewBy` date has passed is marked overdue (it is
   due through the whole `reviewBy` day).
6. The main session counted more tokens (input + output + cache creation, no cache reads) than all agents together:
   is the coordinator doing an agent's work? The two figures compare only roughly.
7. A floor command is set, but neither `commands.verifyPr` (with the script files it names) nor a CI workflow runs
   it, or no CI workflow runs it and `commands.verifyPr`'s script is "not seen": call it from both (`sl-quality`).

Limits: stage share 40%, loops 3, run minutes 30.

The coordinator adds its own rows below the script's. The `Answer` column starts empty: the owner writes `approve`
or `refuse` in each row. An approved row turns into a story of the next epic (for a change to a kit file, an epic in
the kit's repo).

{{proposals}}
