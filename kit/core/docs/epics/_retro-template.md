# Epic XX retro

> Copy to `docs/epics/XX-epic-name/RETRO.md` at the end of the epic, before its PR (`docs/WORKFLOW.md` § 3).
> The epic's PR does not open until every row below has an Action and a Where / why. If nothing repeated, delete the
> table and write the single line: No repeat problems found.

**Inputs read**: every story's Issues and What Didn't Work; review findings (the PR's security review, final review
and walk); the repo's list of flaky tests, where it keeps one; checks that failed more than once during the epic;
bypasses, if any.

**Action**, in order of preference:
- `check`: a new automatic check (a test, a gate script, a hook rule). Best, because it runs every time.
- `skill`: a change to a `.claude/skills/*` skill. A process skill from the kit is changed in the kit and synced.
- `template`: a change to the story template, `EPIC-BLUEPRINT.md` or `docs/WORKFLOW.md`. These are kit files: the
  change is made in the kit and synced to every repo.
- `claude-md`: one line in the product rules file (`productRules` in `.saen/process.json`). Last resort; it is read
  every session.
- `kit-feedback`: a lesson about a kit file, written as a draft with `node .saen/kit-feedback.mjs new <slug>`; it leaves
  the repo only through the form `kit-feedback.mjs send` opens, where `kitFeedback` is `form`.
- `accepted`: no change, with the reason (a one-off, or not worth a rule).

The owner approves each row before the PR opens: the owner writes `approve` or `refuse` in its Answer cell, and
`node .saen/release-report.mjs check` fails on an empty Answer cell.

| Lesson | Source | Action | Where / why | Answer |
|--------|--------|--------|-------------|--------|
| [what went wrong or slow, in one line] | [STORY-XX.N, review, flaky tests] | check | [the check's path] | |

## Stop, revert or simplify?

For each kit rule, script or step this epic used or paid for: keep, simplify, revert or stop, with one line why. A
kit that only grows gets slower. The owner approves each line with the rows above.

| Rule, script or step | Keep, simplify, revert or stop | Why | Answer |
|----------------------|--------------------------------|-----|--------|
| [a kit rule, script or step] | keep | [one line] | |

## Cost

Filled by the coordinator before the PR (`docs/WORKFLOW.md` § 3) from `_evidence/agent-runs.jsonl`: one row per
stage, and one row for the main session. A figure nobody reported is written `not reported`, never estimated. The owner
writes `approve` or `refuse` in each row's Answer cell.

| Stage | Model | Agents | Tokens | Minutes | Answer |
|-------|-------|--------|--------|---------|--------|
| [research / stories / tests / build / merge / checks / walk / security-review / final-review / fix / fix-review / other] | [model] | [n] | [total] | [total] | |
| the main session | Opus | 1 | [total] | [total] | |
