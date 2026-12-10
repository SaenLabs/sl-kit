# Epic XX handoff

> Copy to `docs/epics/XX-epic-name/HANDOFF.md`. `/sl-sync-it` rewrites it from this template at each run, where the
> repo takes the checkpoint layer; without that layer the coordinator fills it by hand, from this template, at each
> clear point (`docs/WORKFLOW.md`, "Sessions"). It is the next session's starting point, read before `STATUS.md` and
> `BATCHES.md`.
>
> Facts only, each checked in this run: a commit id read with git, a test result quoted from its output, a file path
> that exists. Anything not checked in this run is written as "untested". No opinions, no narrative, no plans that are
> not in the next steps. Each section is a few lines at most; the whole file is replaced at each run.

## Where we are

- Epic: [XX — name] | Batch: [N] | Stage: [planning / building / batch merge / final gate / release]
- Branch: [branch] | Commit: [full id from `git rev-parse HEAD`] | Written: [YYYY-MM-DD HH:MM]
- Stage line (`pair` mode, the worker fills it at each stage; else none): [stage] [started / done / blocked / failed]

## Running now

- none
<!-- One line per background agent, shell, check or local stack still running: what it is, its id, what it is for,
     and what waits on it (the steps that need its result, or "nothing"), for example
     "full check of 1a2b3c4d (run w1234): the release; waits on it: the push and the PR".
     Write "- none" only when nothing runs. -->

## Done and verified

- [STORY-XX.N or step]: [commit id] — `[command]` → [its result, quoted]

## In progress

- [STORY-XX.N or step]: [what is unfinished, and the file or branch it is in]

## Next steps

1. [the next action, in order]

## Open decisions

- [question waiting for the owner, and who asked it] (or: none)

## Settled facts

- [a fact or ruling the next session must not re-derive or re-decide, with where it is recorded]

## Untested

- [what has not been run or checked, and why] (or: none)

## Resume commands

```bash
git switch [branch]
[the exact commands to run first]
```
