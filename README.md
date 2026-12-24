# sl-kit

A process kit for repos worked on with Claude Code: rules, templates, small Node scripts and skills that keep agents
inside a plan the owner approved, and records that show each check ran. This README describes kit 1.9.6.

[![The sl-kit flow page: a column each for you, the main session, agents, scripts and GitHub][flow-image]][flow]

[Open the interactive flow][flow]

[flow]: https://saenlabs.github.io/sl-kit/how-sl-kit-works.html
[flow-image]: docs/images/flow.png

## How an epic runs

```mermaid
%%{init: {"theme": "default"}}%%
flowchart TB
    subgraph PLAN["1. Plan"]
        direction LR
        A(["Idea"]) --> B["Brief, stories<br/>and batch plan"] --> C{{"Owner approves<br/>the plan"}}
        C --> D{{"Owner approves mockups,<br/>only with screens"}} --> E{{"Owner says:<br/>ready to implement"}}
    end
    subgraph BUILD["2. Build, batch by batch"]
        direction LR
        F["Builders, one per story,<br/>own tests: own-tests record"] --> G["READY check"]
        G --> H["Batch merge, one batch check:<br/>batch records"]
        G -->|"not ready"| F
        H -->|"next batch"| F
    end
    subgraph FINISH["3. Finish and ship"]
        direction LR
        I["Fail-before run,<br/>once"] --> J["Final review<br/>find, then disprove"]
        J --> L["Fixes"] --> R["One full browser run,<br/>once, then the walk"]
        R --> M["One pull<br/>request"] --> N{{"Owner merges"}} --> O(["Release"])
        I -.-> K["Security review<br/>sign-in, data, money,<br/>publishing only"] -.-> L
    end
    PLAN --> BUILD --> FINISH
    classDef default fill:#f1f3f5,stroke:#5a6676,color:#000
    classDef owner fill:#fff3cd,stroke:#8a6d00,color:#000
    classDef check fill:#e6f4ec,stroke:#16794a,color:#000
    classDef box fill:#f8f9fb,stroke:#c7cdd6
    class C,D,E,N owner
    class G,H,I,J,K,R check
    class PLAN,BUILD,FINISH box
```

Yellow steps are the owner's. [The whole flow](docs/reference.md#the-flow-in-detail).

## The three asks and the approvals gate

Before any build the owner answers at most three times, never once per story: the plan (the brief, the stories and the
batch plan together, shown as a page by `node .saen/plan-page.mjs <epic folder>`), the mockups when a story has screens,
and "Ready to implement?". With no screens there is one question, "Approve the plan; ready to implement?". Each answer
is recorded under `## Approvals` in the epic's `README.md`, and counts only when its words are found in a real message
of the owner in the session log: `node .saen/approvals.mjs check <epic folder>` prints the verdict, and exits 1 when
the words could not be checked. Each story links its mockups from its own "Screens and flow", never from the brief.

With the `guard` layer, the command guard refuses a story branch or worktree, a code commit and a merge for an epic that
is not approved, and `.saen/agent-start-guard.mjs` refuses a builder's start. The gate is on once the kit lock's
`approvalsExempt` list (the epic folders tracked at the repo's first sync at 1.8.1 or later) is on the default branch,
or from `approvals.since` when a repo sets it. `saenlabs-kit exempt <folder>` is the one way to add to that list. A
refusal ends with `Override: SAEN_GUARD_OVERRIDE=<reason>, logged.` ([the gate](docs/reference.md#the-approvals-gate)).

## The check order and its records

Each check runs once, at one place, and leaves a record that a script reads before the next step:

| Step | Who | Record | Refused without it by | Setting |
|---|---|---|---|---|
| The story's new or changed tests, once | builder | `own-tests` | `story-ready.mjs`, at READY | `checks.ready` |
| A call to a live service the story names | builder | `live-call` | `story-ready.mjs`, at READY | `checks.ready` |
| One batch check per batch merge (all unit tests, the changed screens) | merger | batch records (`light-check` without `commands.unitAll`) | the command guard, at the next story | `checks.batch` |
| Each new test file on the base commit, `node .saen/fail-before.mjs run` | lead | `fail-before` | the command guard, at `gh pr create` | `checks.pr` |
| One full run on the final commit, after green unit tests | lead | `full-run` | the same | `checks.pr` |
| A re-run of a file the time limit cut | lead | `cut-rerun` | the same | `checks.pr` |

- A record is written only by the broker, after the command ends:
  `node .saen/broker.mjs run --record <kind> --story <id> -- <command>` for `own-tests` and `live-call`, `--epic
  <folder>` for the others (`fail-before.mjs` starts one for each new test file). A run refuses during an unfinished
  merge, rebase or cherry-pick and on a tree that is not clean, and fails on a skipped test that
  `docs/epics/<folder>/skips-allowed.json` does not name, where `commands.skipList` is set. `node .saen/full-check.mjs start --epic <folder>` writes the `full-run` record itself.
  `node .saen/check-records.mjs list` prints them.
- A record holds the commit, whether the work tree was clean, the exit code and each named file with its sha256. The
  store is a chain (each line holds the hash of the line before it), so a line written by hand makes every check that
  reads it fail. With any `checks.*` on, the command guard refuses a write into the store.
- READY also refuses a story whose `DW-n` Done When text differs from the copy on the epic's integration branch.
- Each `checks.*` is on by default only where the repo takes the `guard` layer; set it to `false` in
  `.saen/process.json` to turn it off. A repo without the layer runs `node .saen/check-gate.mjs batch|pr --epic
  <folder>` for the same lines.
- With `fullCheck.timeScale` `"load"` (the default) the full run's time limit grows with the machine's load and the
  lease grant, at most `fullCheck.maxScale` (3) and 720 minutes. A file or group the limit cut is listed in the cut
  file, the run's result is `cut`, never `passed`, and `node .saen/full-check.mjs cut` prints the list.

Records guard against mistakes, not against an agent that sets out to forge them: branch protection and the owner's
merge stay the boundary ([check records and the gates](docs/reference.md#check-records-and-the-gates)).

## Lead and worker sessions

By default one session leads the epic and starts every agent: `sessions.mode` is `single`, and a repo that keeps it
needs nothing from this section. With `pair`, two sessions share an epic:

| Session | Opened in | Does | Is refused |
|---|---|---|---|
| Lead | the main checkout, across epics | plans, asks the owner, records approvals, rules | builds, heavy runs |
| Worker | the epic's worktree, one per epic | runs every build, merge, check, review and fix agent | asking the owner |

- The owner opens both sessions. Each claims its own role with the id its first prompt prints
  (`node .saen/sessions.mjs claim lead|worker --session <id> [--epic <folder>]`).
- Files are the contract between them. The worker writes its questions with `node .saen/escalate.mjs add` and its
  progress with `node .saen/stage.mjs`; the lead sees both on its next prompt. A message carries no decision.
- The owner types each approval at the lead's terminal. Words typed in the worker never count.

To turn it on, with the `guard` layer:

1. Stop tracking `docs/epics/SESSION-ACTIVE.md` if git tracks it, and add that path to `.gitignore`.
2. Add the hook entries that `node .saen/watchman.mjs hooks --print` prints to the committed `.claude/settings.json`:
   the command guard with its whole matcher, the agent-start guard, the ask guard (`AskUserQuestion`) and the session
   guard.
3. Commit `"sessions": { "mode": "pair" }` to `.saen/process.json` on the default branch, between epics. A branch cannot
   turn it on or off.
4. Where the watchman timer is installed, run `node .saen/watchman.mjs install` again.

`node .saen/sessions.mjs show` prints the mode, the roles and each hook entry that is missing. The pair rules guard
against mistakes, as the approvals gate does. The whole page: [sessions](kit/core/docs/workflow/sessions.md).

## Time and tokens per stage

`node .saen/usage.mjs <epic folder>` prints real figures from the token hook's log: by stage (plan, build, batch check,
final, review, fix, release, other, lead), by story, and the epic's check runs, with minutes, output tokens, new input,
cache read and models. Add the hook's two entries (`node .saen/watchman.mjs hooks --print` prints them) to the
committed `.claude/settings.json`, and put one `Stage: <stage>` line in each agent prompt
([usage and the token hook](docs/reference.md#usage-and-the-token-hook)).

## Idle sessions and repo drift

- With `watchman.enabled` set to `true`, the watchman reports a main session that has work in flight and no change for
  `watchman.sessionIdleMinutes` minutes (20 by default) as rule `session-idle`, for the owner. A lead waiting on its
  builders is not idle while they work.
- A watchman `stray-server` item says "look at it", with port, pid, program, folder and age. An alert is not
  permission to stop a process. The item names `node .saen/stop-server.mjs <port>` only when the run ledger shows
  that a kit run started the process; a server under a live broker run is not listed. `stop-server.mjs` refuses a
  Claude program, an ancestor of one and a standing service of any repo the watchman knows.
- An owner edits a judge file only while no agent is at work in that folder, or with the commit in the same command:
  the judge-file watch puts back a change made during an agent's call.
- `saenlabs-kit check` reads the repo's own instruction files (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`,
  `.claude/CLAUDE.md`, `.github/copilot-instructions.md`) and prints a `drift:` problem line for each line that
  contradicts a kit rule, and one when the committed `.claude/settings.json` does not turn AI attribution off with
  `"attribution": false`. An owner who accepts a line lists `"<path>:<rule id>"` in `drift.allow`
  ([idle sessions and repo drift](docs/reference.md#idle-sessions-handoffs-repo-drift-and-the-exemption-list)).

## How the resource broker shares a computer

```mermaid
%%{init: {"theme": "default"}}%%
flowchart LR
    A["Run asks<br/>for a lease"] --> Q["Queue by class<br/>release, final,<br/>builder, nightly"]
    Q --> G["Lease granted<br/>CPUs and memory"] --> R["Run works"] --> F["Lease freed<br/>run ends or dies"]
    R -.->|"live give-back while a<br/>higher class waits"| Q
    classDef default fill:#f1f3f5,stroke:#5a6676,color:#000
    classDef wait fill:#fff3cd,stroke:#8a6d00,color:#000
    classDef run fill:#e6f4ec,stroke:#16794a,color:#000
    class Q wait
    class G,R run
```

A `final` or `release` run takes a share of the CPUs that follows the computer's size, and `--ports <n>` leases test
ports (`SAEN_PORTS`) from `broker.ports`, so move fixed test ports out of that range. A run that waits says why (`node
.saen/broker.mjs status`). An idle `builder` or `nightly` run is stopped after 30
minutes; a `final` or `release` run is only reported ([after the sync](docs/reference.md#after-the-sync)).

## Install

You need Node 22.12 or later and a git repo. The package and the command are called `saenlabs-kit`.

1. Create `.saen/process.json` with your own commands in place of the examples
   ([each key explained](docs/reference.md#add-it-to-a-repo)):

   ```json
   {
     "schemaVersion": 1, "layers": ["core", "checkpoint", "skills"],
     "integrationBranch": "feature/epic-{NN}-{slug}", "worktreeRoot": "../my-repo-wt",
     "commands": { "verifyCommit": "npm run lint && npm test", "verifyPr": "npm ci && npm run build && npm test",
       "lint": "npm run lint", "typecheck": "npm run typecheck", "secrets": "gitleaks git",
       "deps": "npm audit --audit-level=high" },
     "productRules": "CLAUDE.md"
   }
   ```

2. See what the first sync would do. The dry run writes nothing. A file of yours at a kit path
   is replaced without asking, so move it first or list it under `exclude`:

   ```sh
   K="saenlabs-kit@1.9.6"
   npx --yes --package "$K" saenlabs-kit sync --dry-run
   ```

3. Copy the kit in, turn AI attribution off and commit it, then check. `check` reads the committed
   `.claude/settings.json` and exits 1 until it sets `"attribution": false` (add the key to the file if you have one);
   any other `drift:` line it prints names what to change:

   ```sh
   npx --yes --package "$K" saenlabs-kit sync
   mkdir -p .claude && [ -e .claude/settings.json ] || printf '{ "attribution": false }\n' > .claude/settings.json
   git add -A && git commit -qm "Add the process kit"
   npx --yes --package "$K" saenlabs-kit check
   ```

4. Right after the sync, with the `guard` layer, add its hook entries. The guard layer stops nothing before that, and
   the sync never edits Claude settings. `node .saen/hooks.mjs check` lists the missing entries; `node .saen/hooks.mjs
   add`, which you run in a terminal and never inside Claude Code, shows the change, asks for a typed `yes`, keeps a
   copy of the old file and adds only what is missing:

   ```sh
   node .saen/hooks.mjs check
   node .saen/hooks.mjs add
   ```

   Then commit, start Claude Code in the repo and ask for `/sl-epic-new`.

## What you get

| Layer | What it adds |
|---|---|
| `core` | The workflow, the rules, templates for epics, stories and reports, and the Node scripts in `.saen/` |
| `checkpoint` | `/sl-sync-it`, a skill that saves the state of the work mid-session |
| `skills` | Skills to plan an epic, review a plan or a pull request, verify a story and speed up a slow check chain |
| `guard` | Hooks: the command guard, the agent lock, the session and agent-start guards; turns each `checks.*` on |

## Links

[Interactive flow][flow] | [Reference](docs/reference.md) |
[WORKFLOW](kit/core/docs/WORKFLOW.md) | [CHANGELOG](CHANGELOG.md) | [CONTRIBUTING](CONTRIBUTING.md) |
[Code of conduct](CODE_OF_CONDUCT.md) | [SECURITY](SECURITY.md) | [LICENSE](LICENSE) (MIT)

## Support

sl-kit is free and MIT-licensed. If it saves you time, you can [buy me a coffee](https://buymeacoffee.com/ravish049).
