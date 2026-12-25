# Process rules

The working rules every repo shares. This file is part of the process kit: it is identical in every repo and is not
edited in a repo; a change is made in the kit and synced. The repo's own rules live in the file that
`.saen/process.json` names as `productRules`. That file may add a rule or be stricter; it may not restate or weaken a
rule here. `docs/WORKFLOW.md` describes how an epic is planned, approved, built in batches, checked and merged.
`docs/process/CONSTITUTION-CORE.md` holds the invariants, by stable ID.

Where a repo keeps a generated `docs/PLAYBOOK.md` of its own (the kit ships none) and it says otherwise,
`docs/WORKFLOW.md` is the authority on approval and batches.

## Story-first gate

When working on any epic story you must:

1. **Brief first**: the epic's brief is written before its story files, and the owner approves it with the plan, not
   before it (`docs/WORKFLOW.md`, "The brief"), except where that section exempts the work.
2. **Write the story file first** at `docs/epics/<epic>/stories/STORY-XX.N-name.md`, from
   `docs/epics/_story-template.md`, with `## Goal`, `## Done When` (test criteria), `## Files` (Create/Modify) and a
   `**Model**:` line.
3. **Show the epic plan and wait**: the brief, the stories and `BATCHES.md`, as one plan page. The owner is asked at
   most three times, never once per story: the plan, the mockups where a story has screens, then "Ready to
   implement?"; each answer is recorded under `## Approvals` (`docs/workflow/plan.md`, "Approvals"). That approval
   covers every batch in the plan; after it, stop and ask only for the urgent or critical cases of
   `docs/workflow/plan.md`, "The approval gate", and rule and record the rest.
4. **Only then implement**, batch by batch: parallel workers in their own worktrees, merged into the epic's
   integration branch, then one batch check per batch merge; builders write tests and run their own new or changed
   test files once; the fail-before run, the reviews with their fixes, then the batch check and release entries come
   once, before the PR; the full run is the release's (1.9.7: the PR's). See `docs/WORKFLOW.md`, "Check order".
5. **Update the story on completion**: check off Done When, add Issues and What Didn't Work. Never reword a Done-When
   requirement to match what was built; append evidence beneath it.

`/sl-epic-new` scaffolds an epic through this gate, in repos that take the process skills; before each merge the
coordinator's READY check (`docs/WORKFLOW.md` § 2 step 4) checks the Done-When evidence, and `/sl-verify-story` walks
it more deeply when the owner asks. A story's `## Files` list is its ownership contract: a worker touches only
those paths, the story file and companion files (`docs/workflow/build.md`, worker rules), each companion file
reported, and no two stories in one batch share a path. The invariant behind this gate is `CONST-STORY-FIRST`.

## Bug Fix Loop

Reproduce, fix, re-reproduce. Never declare a bug done after only changing the line. The required sequence:

1. **Reproduce first**: capture evidence that the bug exists before changing anything.
2. **State the root cause**: one sentence, citing the code as `file:NNN` (read in this session).
3. **Implement the fix**: the smallest possible change.
4. **Re-reproduce**: run the exact same reproduction; the bug must be gone.
5. **Add a regression test**: it fails on the original code and passes on the fix.
6. **Adjacent grep**: the same missing pattern almost always exists in two or more places.

The story's `## Test Evidence` records the regression test with both runs. In the fix lane, the fix note records them.
`CONST-CITE-OR-SPOT-CHECK` holds the evidence each step needs.

## Journal duty

Before you end a session, append what you decided to `DECISIONS.md` at the repo root, one append-only entry per
decision. A repo that has no `DECISIONS.md` yet creates it with its first entry.

```
### YYYY-MM-DD — <title>
**Decision**: <what was decided>
**Why**: <the reason>
**Rejected**: <the alternative considered and dropped, or "none considered">
```

`DECISIONS.md` is the running record of intent behind the product: why it looks the way it does. A decision you do
not write down is a decision the next session will argue again. `/sl-sync-it` writes these entries at each
checkpoint, where the repo has that skill; if you skipped it, append them by hand. During an epic the coordinator
writes them; workers never edit the file.

Never rewrite or delete an existing entry. Superseding a decision means adding a new entry that says so.

## Code quality standard

Every line of code you write will be read at the epic's PR by the review its tier sets (on tier A the final review
reads every changed line, on tier B one narrow review reads the paths `review-tier.mjs` lists, on tier C the READY
check only), by a security review where the change touches sign-in, user data or money, or publishes something or
makes it public (`docs/WORKFLOW.md` § 3), and by a human reviewer before merge. Write code as if it will be audited,
because it will be.

- **No shortcuts**: every branch, every error path, every edge case handled correctly the first time.
- **No "good enough"**: if a pattern exists in the codebase, follow it exactly.
- **No silent assumptions**: check the data and the call sites; do not assume.
- **No silent catch**: a `catch` that returns a default says so on stderr.
- **Test what you build**: a rule you add gets a test that fails without it.
- **Prove a test safely**: to prove a test catches a bug, switch the fix off only against `mktemp -d` folders or
  git-ignored scratch folders; never point code at a real folder of the repo.

## The quality floor

Every repo on kit 1.5.0 runs four checks: lint (`commands.lint`), type-check (`commands.typecheck`), a secret scan
(`commands.secrets`) and a dependency scan (`commands.deps`). A repo that cannot run one records an exception under
`qualityFloor.exceptions`: the reason, who approved it, the date and the date to review it by (`reviewBy`). Only the
owner approves an exception. It is read from the settings on disk, and the floor check prints "exception <key> added
on this branch: it counts once the owner merges" for each one a branch adds or changes, when `origin/HEAD` or
`origin/main` is known locally (with neither, it prints no line: run `git fetch` first): the owner's merge is the
approval, and the agent lock stops agents merging. The kit check (`node .saen/process-kit-check.mjs`) fails while a
floor check has neither a command nor an exception. It cannot prove who approved an exception: the merged PR that added
it is the record. A baseline of known problems only shrinks: `node .saen/ratchet.mjs` reads the baselines
`qualityFloor.baselines` lists, as `main` has them, and fails a change that adds to one; only the owner raises one.

Where `optIn.depsGate` is on: a change that adds a package fails unless the package is on the approved list in the
file `deps.approvedFile` names, as `main` has it. Only the owner adds a package to that list.

`sl-quality` names the free tools for each language, where each check runs, and how to bring in a strict rule step by
step.

## Commit rules

1. **No AI authorship in commits**: omit `Co-Authored-By:` AI trailers. If a hook rejects one, remove the line; never
   `--no-verify`. Claude Code adds such a trailer by default; turn it off in the Claude settings with
   `"attribution": false` (Claude Code 2.1.281 or later; on an older version set `attribution.commit` and
   `attribution.pr` to `""` and `attribution.sessionUrl` to `false`), as Claude Code's settings reference said on
   2026-12-04. An older version rejects `false` and skips the whole settings file that holds it, the agent lock's
   entry with it: run `claude --version` before adding it.
2. **Hooks stay on**: never `--no-verify`, `HUSKY=0` or `SKIP_*` unless the owner asks for it explicitly.
3. **Cross-branch baselines**: never `git checkout main -- .`; it resurrects deleted files.
4. **Never work directly on `main`**: work on a branch and open a PR. Review the diff before each commit. Commit and
   push only when the owner asks; an approved epic plan counts as that ask for its story branches, its integration
   branch and its PR. Where `optIn.fixLane` is on, a fix note (`docs/WORKFLOW.md`, "The bug path") counts as that ask
   for its `fix/` branch and its PR. Pushing and the PR also need `fix-lane-check.mjs` to exit 0 with both result
   lines on the commit being pushed. Merging to `main` always needs the owner.
5. **The local gate.** Where `optIn.localGate` is on, hooks stay installed (`node .saen/local-gate.mjs install` once
   per clone); a push the gate refuses is fixed, never skipped.
6. **The judge comes from `main`.** A change never edits the checks that judge it in order to pass: the check scripts,
   their settings and configs, and the baselines. Where `optIn.judgeFromMain` is on, `node .saen/judge-check.mjs`
   loads those files from the base commit and names each one a PR changes (`judgeFiles` lists the repo's own). Such a
   PR is judged by `main`'s copies, and its change to a judge file needs the owner's review.
7. **The agent lock.** Once the owner adds its one entry to their user-level Claude settings (`.saen/agent-lock.mjs`,
   guard layer; the entry runs the lock only in a repo that has that file), an agent's command is refused when it
   merges into the default branch, pushes to it, skips hooks (`--no-verify`, `HUSKY=0`, `SKIP_*`), changes a ruleset
   or branch protection, or edits a file that judges the work. A judge file may be edited only in a story worktree
   whose approved story lists that path in its `## Files`, as the story file is committed on the integration branch:
   the owner's approval of the plan is the permission. The coordinator never edits a judge file itself. The owner
   does the rest. A refused agent stops and asks; it never looks for another way round. Since kit 1.5.0 it also
   refuses:
   - a push of `HEAD` after a branch switch or `git worktree add` in the same command (name the branch instead);
   - `git init` or `git clone` into a folder that may hold judge files;
   - a write to a remote-tracking ref or the default branch's ref (`update-ref`, `symbolic-ref`, a fetch or push to
     such a destination);
   - a file write by `perl -i`, `dd of=`, `find -delete` or `find -exec` that may reach a judge file;
   - a GitHub API write to refs, contents, statuses or check runs, and a PR approval;
   - any of these inside a shell function, `time`, `coproc`, `flock`, `watch`, `strace` or `script -c`, which it reads.

## Operational rules

1. **Never run a script this repo does not declare.** Read the repo's declared scripts (its package manifest, or the
   command list in the product rules file) before running one. A missing script is a wrong command, not a failing
   check.
2. **Warnings live in tracked files.** Any ledger, override log or gate warning this repo writes goes to a committed
   path, never to a gitignored `*.log`. A warning that disappears in a fresh worktree or in CI never existed.
3. **Test catalogue.** If you add or delete a test file, update whatever test catalogue this repo declares. If it
   declares none, say so rather than inventing one.
4. **Status file.** An epic's status file is `STATUS.md`, in the epic folder. Older documents that say
   `EPIC-STATUS.md` mean this file.
5. **Evidence over assumption.** Verify a claim by running the command, reading the file or checking the
   documentation. Say "untested" when it is.
6. **Skills are folders.** A skill is a folder, `.claude/skills/<name>/SKILL.md`, whose frontmatter `name` equals the
   folder name. A loose markdown file placed directly in `.claude/skills/` is skipped by the loader. The process
   skills are kit files; a repo's own skills sit beside them and are the repo's own.
7. **Manual QA steps.** When a story is complete, each Done When item a user can see is written as a manual QA step:
   prerequisite, action, expected outcome. The worker writes them beneath the story's Done When evidence;
   `/sl-verify-story`, when it runs, copies them into its deeper check.
8. Where `optIn.runLedger` is on: **A run stops what it started.** A server, browser or test runner that a story
   leaves running between commands is started with `node .saen/run-ledger.mjs run`, and `finish` stops it when the
   story's work ends. A local stack is registered with `register` before it starts. No script stops a stack: run
   `finish` first, and only if it says `left running: registered by this story` for that stack, check its id and stop
   it with the repo's own command. Then run `finish` again. If it says anything else about a stack that is still up,
   leave the stack alone; where it counts as left running, the owner decides (stop it, or list it under
   `standingServices`). Never stop by name, and never stop anything a run did not record. A port or stack listed under
   `standingServices` is never stopped. A leftover nobody recorded is reported, and the owner decides. Where the
   script says the system is not supported, the story lists what it started and how each was stopped. The ledger is
   this machine's own state, not a warning under rule 2: `finish`'s output goes in the story, and `report`'s output in
   `STATUS.md` and the PR report.
9. **Not run is not passed.** A check that was cancelled, skipped or never started has not passed. Read each expected
   check's result; never read "nothing failed" as "everything passed". Where `optIn.checksRan` is on,
   `node .saen/checks-ran.mjs` fails a PR unless every check in `ci.expectedChecks` ran on its head commit and passed.
10. **A check is never changed to pass it.** A builder never changes a contract value, a fixed name, a check's input,
    a test's expected value or a Done When line to make a check pass: it stops and reports (`docs/workflow/build.md`,
    worker rules). Each step of the check order leaves a record that a script reads before the next step
    (`docs/WORKFLOW.md`, "Check order").
