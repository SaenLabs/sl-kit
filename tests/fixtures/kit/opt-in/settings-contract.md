# The settings contract (a test fixture)

The contract for a repo's `.saen/process.json`, as an epic's plan states it. `tests/kit/process-kit-opt-in.test.mjs`
reads the C4 section below (up to the C5 heading): the keys of its JSON example, and the first column of its table.

### C4. `.saen/process.json` (owned by the repo, written once at adoption)

```json
{
  "schemaVersion": 1,
  "layers": ["core", "checkpoint", "skills", "guard"],
  "exclude": [{ "path": "docs/epics/EPIC-BLUEPRINT.md", "reason": "<why this repo keeps its own>" }],
  "integrationBranch": "feature/epic-{NN}-{slug}",
  "worktreeRoot": "../<repo>-wt",
  "commands": {
    "verifyCommit": "<what a worker runs before committing>",
    "verifyPr": "<the full check that gates a PR>",
    "worktreeSetup": "<optional: the script that prepares a worktree>"
  },
  "productRules": "CLAUDE.md",
  "productConstitution": "CONSTITUTION.md",
  "storyProductSections": "docs/epics/_story-product-sections.md"
}
```

Required: `schemaVersion`, `layers`, `integrationBranch`, `worktreeRoot`, `commands.verifyCommit`,
`commands.verifyPr`, `productRules`. Optional: `exclude`, `commands.worktreeSetup`, `productConstitution`,
`storyProductSections`, `commands.verifyChanged`. A missing required key makes the check fail and names the key.

These keys are optional too. `.saen/opt-in.mjs` reads and checks them, from the file on disk or from one commit's
copy; a new setting is read only through it. Each switched feature is off until its switch is `true`. The quality
floor reads the four commands (`commands.lint`, `commands.typecheck`, `commands.secrets`, `commands.deps`), the
exceptions and the baselines with no switch, so a bad value in this file makes the floor fail.

| Key | Values | When missing |
|---|---|---|
| `optIn.runLedger` | `true` or `false` | `false` |
| `optIn.fixLane` | `true` or `false` | `false` |
| `optIn.agentLimits` | `true` or `false` | `false` |
| `optIn.localGate` | `true` or `false` | `false` |
| `optIn.checksRan` | `true` or `false` | `false` |
| `optIn.judgeFromMain` | `true` or `false` | `false` |
| `optIn.frozenTests` | `true` or `false` | `false` |
| `optIn.depsGate` | `true` or `false` | `false` |
| `optIn.nightly` | `true` or `false` | `false` |
| `fullCheck.timeoutMinutes` | a whole number from 1 to 720 | 240 |
| `fullCheck.memoryMaxGb` | a whole number from 1 to 1024 | not set: half of the memory the check can use |
| `fixLane.riskPaths` | 1 to 100 path patterns; required when `optIn.fixLane` is `true` | none |
| `localGate.lightBranches` | 1 to 100 branch patterns, each with at most 3 `*` | none |
| `localGate.warnMinutes` | a whole number from 1 to 720 | not set |
| `standingServices` | a list of `{ "port": 1–65535, "name": "<text>", "stack": "<id>" }`; `stack` is optional | none |
| `ci.expectedChecks` | 1 to 100 entries: a check run's name (any app), `{ "name", "appId" }` (a check run from that GitHub App, `appId` 1–2147483647) or `{ "context" }` (a commit status); each name or context 1–200 characters, not blank, no control character, given once; required when `optIn.checksRan` is `true` | none |
| `judgeFiles` | 1 to 100 path patterns (a top-level list); required when `optIn.judgeFromMain` is `true` | none |
| `commands.lint` | text of 1–4000 characters, not blank, no control character, without `{story}` or `{port}` | not set |
| `commands.typecheck` | as `commands.lint` | not set |
| `commands.secrets` | as `commands.lint` | not set |
| `commands.deps` | as `commands.lint` | not set |
| `qualityFloor.exceptions` | an object keyed by `lint`, `typecheck`, `secrets` or `deps`; each value exactly `{ "reason", "approvedBy", "date", "reviewBy" }` (texts of 1–500 and 1–100 characters; real dates `YYYY-MM-DD`, `reviewBy` not before `date`) | none |
| `qualityFloor.baselines` | 1 to 100 entries, each exactly `{ "file", "kind" }`: one path with no `*`, given once; `kind` is `eslint`, `gitleaks`, `lines` or `count` | none |
| `deps.approvedFile` | one path with no `*`; required when `optIn.depsGate` is `true` | not set |
| `nightly.window` | `"HH:MM-HH:MM"`, 24-hour times on this computer's clock, start and end different (an end before the start crosses midnight); required when `optIn.nightly` is `true` | not set |
| `nightly.maxLoad` | a number above 0 and at most 1024, per CPU (the one-minute load average divided by the number of CPUs) | 0.5 |
| `nightly.turn` | 1–64 ASCII letters, digits, `.`, `_` and `-`, not `.` or `..` | `full-run` |
| `nightly.branch` | one branch name: a branch pattern with no `*` | not set: the remote's HEAD, falling back to `main` |
| `story.companions` | 1 to 64 path patterns: more companion files for `.saen/story-scope.mjs`, beside its own list (a story's branch may change a file that fits one without listing it in `## Files`) | none |
| `workers.max` | a whole number from 1 to 8 | 4 |
| `workers.maxLoad` | a number above 0 and at most 1, per CPU (the one-minute load average divided by `os.availableParallelism()`) | 0.5 |
| `broker.reserveCpu` | a whole number, 0 or more: the CPUs the broker keeps free for the owner's own work (not compared with this computer's; the broker works with what is there when it runs) | 4 |
| `broker.reserveMemGb` | a number, 0 or more: the memory in GB the broker keeps free (not compared with this computer's either) | 8 |
| `broker.caps` | `auto` (live caps where the system allows them) or `off` | `auto` |
| `broker.stacks.min` | a whole number from 0 to 64: the pool stacks the broker keeps running | `0` |
| `broker.stacks.max` | `"auto"` (what the machine has room for) or a whole number from 1 to 64, not under `min` | `"auto"` |
| `broker.stacks.idleStopMin` | a whole number from 1 to 1440: the minutes a pool stack that the broker started may sit idle before it stops | `20` |
| `broker.stacks.lean` | `true` or `false`: `commands.stackUp` gets `SAEN_STACK_LEAN=1` when `true` | `true` |
| `broker.idle.reportMin` | a whole number from 1 to 1440: the minutes a run may do no work before the broker reports it | `15` |
| `broker.idle.stopMin` | a whole number from 1 to 1440, above `reportMin`: the minutes after which a `builder` or `nightly` run that does no work is stopped (rule 6) | `30` |
| `broker.maxWall` | an object whose keys are only `release`, `final`, `builder` and `nightly`, each a whole number of minutes from 1 to 10080: a longer run is reported, never stopped | `{}` (no limit) |
| `broker.psi.holdAvg10` | a number above 0 and at most 100: the memory "some" avg10 percent above which a new run waits | `10` |
| `broker.psi.disturbAvg10` | a number above 0 and at most 100: the memory "some" avg10 percent above which a `final` or `release` run is logged as disturbed | `25` |
| `broker.commands` | a list of at most 64 `{ "pattern", "needs", "quiet", "changes" }`, only `pattern` required: `pattern` is 1 to 8 words one space apart, each 1 to 64 of `A-Za-z0-9@%+=:,./_-` and an optional `*` at its end; `needs`, `quiet` and `changes` are names (`[a-z0-9-]{1,32}`) as a comma list or a list, at most 8 in all, no name both `quiet` and `changes`; any other key is an error | none (`[]`) |
| `broker.classCpu` | an object with only `final` and `release`, each `"half-3/4"` (half to three quarters of the CPUs beside the reserve) or a `--cpu` value, `<min>` or `<min>-<max>`, whole numbers from 1 to 9999, `max` not under `min` | `{ "final": "half-3/4", "release": "half-3/4" }` |
| `commands.stackUp` | text of 1–4000 characters, not blank, no control character; `{stack}` is the only placeholder (`{story}` and `{port}` are errors); the broker sets `SAEN_STACK_ID` | not set |
| `commands.stackDown` | as `commands.stackUp` | not set |
| `commands.stackReset` | as `commands.stackUp` | not set |
| `commands.stackDoctor` | as `commands.stackUp` | not set |
| `reviewTiers.tierA` | at most 100 path patterns: a changed path that fits one gives a PR tier A | none (`[]`) |
| `reviewTiers.rules` | at most 100 path patterns: a changed path that fits one (rule files) gives a PR at least tier B | `["docs/WORKFLOW.md", "docs/workflow/**", "docs/process/**", ".saen/**", "CLAUDE.md", ".claude/agents/**"]` |
| `sizeLimit.lines` | `null` or a whole number from 1 to 100000: the most lines a checked file may have | not set (`null`: no limit) |
| `sizeLimit.warnAt` | a number above 0 and at most 1: the share of `lines` at which a file is warned about | `0.9` |
| `sizeLimit.include` | 1 to 100 path patterns of the files checked; a `{a,b}` group of 2 or more names, none empty and none holding `/`, stands for each of them (64 forms at most in one pattern) | `["**/*.{js,mjs,cjs,ts,tsx,jsx,py}"]` |
| `sizeLimit.baseline` | one path with no `*`: the file that lists the files already over the limit | `.saen/size-baseline.json` |
| `kitFeedback` | `off`, `draft-only` or `form` (`ask` is an error: it is gone) | `off` |
| `watchman.enabled` | `true` or `false` | `false` |
| `watchman.everyMin` | a whole number from 1 to 1440: the minutes between two passes of the watchman | `10` |
| `watchman.fix` | `kit-owned` (what the kit started), `off` (report only) or `all` | `kit-owned` |
| `tokenWeights` | an object of at most 16 entries: a model name part (1 to 32 of `a-z`, `0-9`, `.` and `-`) and exactly `{ "in", "out", "cacheRead", "cacheWrite" }`, each a number from 0 to 1000 | `{}` (weights not set) |
| `checks` | an object with only `ready`, `batch` and `pr`, each `true` or `false`: the READY, batch-merge and PR gates that ask for check records (`.saen/check-records.mjs`) | each `true` when the top-level `layers` holds `guard`, else `false`; `show` adds "(default: guard layer)" |
| `checks.testFiles` | 0 to 50 path patterns: files that also count as test or check files, beside the kit's rule (`*.test.<ext>`, `*.spec.<ext>`, `test_*.py`, `*_test.py`) | none (`[]`) |
| `fullCheck.timeScale` | `load` (the full run's time limit grows with the machine's load) or `fixed` | `load` |
| `fullCheck.maxScale` | a number from 1 to 4 with at most one decimal: the most the time limit grows by | `3` |
| `watchman.sessionIdleMinutes` | a whole number from 5 to 240: the minutes a session with work in flight may show no change before the watchman reports it | `20` |
| `drift.allow` | 0 to 100 texts `"<path>:<rule id>"`: one path (no `*`) and one of `builder-suite`, `builder-none`, `batch-full`, `approval-per-step`, `ai-trailer`, `attribution` | none (`[]`) |
| `sessions.mode` | `single` or `pair`: `pair` splits an epic between a lead session and a worker session; read from the committed copy of every default ref, and `pair` when any of them says so | `single`; `show` adds "(not enforced: no guard layer)" to `pair` when `layers` has no `guard` |
| `approvals` | an object with only `since` (a real date, `"YYYY-MM-DD"`) and `storyBranch` (a branch pattern that holds `{story}` exactly once and at most 3 `*`, no `**`, no white space): the day the approvals gate turns on and the pattern of a story's branch; read from the default branch's committed copy only | `since` not set: `show` prints "on when the kit lock holds approvalsExempt, off when it has none" and the gate is on when the kit lock holds `approvalsExempt`, or is off; `storyBranch` `story/{story}-*` |

A bad value, an unknown key in one of these groups, a near miss at the top level, or a file that cannot be read is an
error: every switch is off, every value is its default (no floor commands, no exceptions), and a script that starts
or stops something refuses to (exit 3). `commands` is an open group: its other keys belong to the scripts that read
them, and only a near miss of one of the four floor commands or of the six hooks (`storyDbUp`, `storyDbDown`,
`stackUp`, `stackDown`, `stackReset`, `stackDoctor`) is an error there. Kit 1.8.0 adds the rows from
`broker.stacks.min` down to `tokenWeights`: a repo that sets none of them reads exactly as on 1.7.0. Kit 1.8.1 adds the
row `approvals`: with `since` not set the gate is on when the kit lock holds `approvalsExempt`, and with no list there
either it is off. With the `approvals` group in error (not an object, an unknown key or a bad value) the gate is not
off: it refuses every build until the file is fixed (`approvals.mjs`, exit 3), while `opt-in` says every switch is
off. Kit 1.8.2 adds the rows from `checks` to `drift.allow`: in a repo whose `layers` hold `guard` the three `checks`
gates are on until a key turns one off.
Kit 1.8.3 adds the row `sessions.mode`: a repo that does not set it reads exactly as on 1.8.2, and any value but `single`
or `pair`, or another key under `sessions`, is an error.

Who approves an exception to the quality floor:

- `approvedBy` is the approver's name as text. `.saen/opt-in.mjs` checks its shape only: it is a record, not a proof.
- The quality floor reads `qualityFloor.exceptions` from the settings on disk, so an exception a branch writes counts
  on that branch. It is visible: for each exception the branch adds or changes against the default branch's merge
  base, `quality-floor.mjs check` (and so both kit checks) prints "exception <key> added on this branch: it counts
  once the owner merges" (or "changed"), without failing. The owner's merge is the approval: only the owner merges,
  and the agent lock refuses an agent's merge into the default branch and its push to it.
- What the kit cannot prove: that the owner, and not an agent using the owner's GitHub login or git identity on the
  owner's computer, made that merge; nor that the reason is true. The merged PR, whose diff shows the exception, is
  the record.

### C5. `.saen/process-kit.lock.json` (written by the sync, never by hand)
