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

A bad value, an unknown key in one of these groups, a near miss at the top level, or a file that cannot be read is an
error: every switch is off, every value is its default (no floor commands, no exceptions), and a script that starts
or stops something refuses to (exit 3). `commands` is an open group: its other keys belong to the scripts that read
them, and only a near miss of one of the four floor commands is an error there.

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
