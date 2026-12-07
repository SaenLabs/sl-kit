# sl-kit

A process kit for repos worked on with Claude Code: rules, templates, small Node scripts and skills. The npm package and
the command are called `saenlabs-kit`.

## What it is

sl-kit gives a repo a written way of working with Claude Code, Anthropic's coding agent. The owner approves a brief
and a plan. Agents then build small stories in parallel, each in its own git worktree. Scripts check the work, one
review runs at the end, and the owner merges. The kit is plain files: rules and templates in Markdown, small Node
scripts that check them, and Claude Code skills that follow them. One command copies it into a repo, and a lock file
records the hash of each file, so a kit file edited by hand is caught.

## Who it is for

Anyone who lets Claude Code build in a repo they care about, from one owner running several agents at once to a small
team. It needs Node 22.12 or later and a git repo. A few scripts (the broker, the turn queue and the local gate) run
on Linux and macOS only.

## The problem

An AI agent that works fast and alone tends to go wrong in the same few ways:

- it merges its own work, or pushes to `main`;
- it skips a check (`--no-verify`), or changes a test or a check until it passes;
- it drifts from the plan the owner approved, and edits files outside its task;
- several agents on one computer start test suites and databases at once, and each run breaks the others.

## What you get

- A workflow: a brief and a plan the owner approves, stories small enough to prove, batches of builders that run
  side by side, one final review, one pull request.
- Scripts that check it, so the rules do not rest on the agent's good will, and hooks that refuse the commands an
  agent should not run.
- Skills for each step, such as `/sl-epic-new` to plan an epic and `/sl-pr-review` to review a pull request.

## The flow

```mermaid
flowchart TD
    A["Idea"] --> B["Research<br/>agents read, the coordinator decides"]
    B --> C["Brief"]
    C --> D{{"Owner approves the brief"}}
    D --> E["Stories and batch plan"]
    E --> F{{"Owner approves the plan"}}
    F --> G["Parallel builders<br/>one worktree each"]
    G --> H["READY check<br/>evidence, scope, one key test"]
    H -->|"not ready"| G
    H --> I["Batch merge, then fast checks"]
    I -->|"next batch"| G
    I --> J["Final-commit checks<br/>the full chain when a shared file changed"]
    J --> K["Two-stage final review<br/>find, then disprove"]
    K --> L["One pull request"]
    L --> M{{"The owner merges"}}
    M --> N["Release"]
    classDef owner fill:#fff3cd,stroke:#8a6d00,color:#000
    class D,F,M owner
```

The yellow steps are the owner's. The full chain of checks also runs once at each release.
[How sl-kit works (interactive flow)](https://claude.ai/artifact/FDSPeQdhJpZcSuZuiyggcW) walks through every step,
the model used at each stage and the loops.

## What it stops

| An agent could | sl-kit | Turned on by |
|---|---|---|
| Merge a pull request, push to `main`, skip a git hook, or edit a file that judges its work | The agent lock refuses the command or the edit, and the agent stops and asks | the `guard` layer and one hook entry in your Claude settings |
| Rewrite a test until it passes | Frozen acceptance tests: each test file's hash is recorded, and the check fails when one changed, was deleted or gained a skip, or when the number of tests fell | `optIn.frozenTests` |
| Change the checks that judge its own pull request | Checks are loaded from `main`: `.saen/judge-check.mjs` runs a kit script from the base commit's copy and names each judge file a branch changed | `optIn.judgeFromMain` |
| Let a cancelled, skipped or missing check pass as green | Every expected check ran: the pull request fails unless each check in `ci.expectedChecks` ran on its head commit and passed | `optIn.checksRan` |
| Ship with no lint, type check, secret scan or dependency scan | The quality floor: each of the four needs a command, or an exception that the owner approves by merging it | always on (the kit check fails without it) |
| Change files outside its story | The scope check lists each changed path as `listed`, `companion` or `outside`, and fails on `outside` | `.saen/story-scope.mjs`, run at the READY check |
| Start every test suite at once on one computer | The broker queues each heavy run by class (`release`, `final`, `builder`, `nightly`) and gives it a share of CPUs and memory | `.saen/broker.mjs run` |
| Take more than its share while another run waits | Live CPU limits: on Linux with user systemd, each run has its own limit, and a lower class gives CPU and memory back while a higher class waits; no run is stopped | the broker, unless `broker.caps` is `off` |
| Share one test database or port range with another run | Named resources: `--needs <name>` lets one run hold a name at a time | `.saen/broker.mjs run --needs` |
| Change Docker under a running browser test | The quiet window: runs marked `--quiet docker` keep containers still, runs marked `--changes docker` wait for them, and the Docker events are recorded | `.saen/broker.mjs run --quiet` |

The agent lock is a lock against mistakes, not a security boundary. Keep branch protection, CI and your own merge.

## Try it in a minute

You need Node 22.12 or later and a git repo.

1. Create `.saen/process.json` in your repo, with your own commands in place of the examples. Each key is explained in
   [the reference](docs/reference.md#add-it-to-a-repo):

   ```json
   {
     "schemaVersion": 1,
     "layers": ["core", "checkpoint", "skills"],
     "integrationBranch": "feature/epic-{NN}-{slug}",
     "worktreeRoot": "../my-repo-wt",
     "commands": {
       "verifyCommit": "npm run lint && npm test",
       "verifyPr": "npm ci && npm run build && npm test",
       "lint": "npm run lint",
       "typecheck": "npm run typecheck",
       "secrets": "gitleaks git",
       "deps": "npm audit --audit-level=high"
     },
     "productRules": "CLAUDE.md"
   }
   ```

2. See what the first sync would do. It prints every file it would add or replace and writes nothing:

   ```sh
   npx saenlabs-kit@latest sync --dry-run
   ```

   The first sync replaces a file of yours that sits at a kit path, such as your own `docs/WORKFLOW.md`, without
   asking. Move it first, or list it under `exclude` in `.saen/process.json`.

3. Copy the kit in, then check it:

   ```sh
   npx saenlabs-kit@latest sync
   npx saenlabs-kit@latest check
   ```

   `check` fails while a quality floor command is missing, and each line it prints says where to fix it.

4. Commit the new files, read `docs/WORKFLOW.md`, start Claude Code in the repo and ask for `/sl-epic-new`.

## Layers

Take only the layers you want. Each layer's files are the same in every repo that uses the kit.

| Layer | What it adds |
|---|---|
| `core` | The workflow, the rules, templates for epics, stories and reports, and the Node scripts in `.saen/` |
| `checkpoint` | `/sl-sync-it`, a skill that saves the state of the work mid-session |
| `skills` | Skills to plan an epic, review a plan or a pull request, verify a story and speed up a slow check chain |
| `guard` | Hooks: the command guard, the agent lock and the session guard. Off until you add the layer and the settings entries |

## More

- [How sl-kit works (interactive flow)](https://claude.ai/artifact/FDSPeQdhJpZcSuZuiyggcW): every step, from idea to release.
- [docs/reference.md](docs/reference.md): the full setup, the settings, the guard, the switches and the release report.
- [CHANGELOG.md](CHANGELOG.md): what changed in each version.
- [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md): pull requests are welcome.
- [SECURITY.md](SECURITY.md): how to report a security problem.
- [LICENSE](LICENSE): MIT.

## Support

sl-kit is free and MIT-licensed. If it saves you time, you can [buy me a coffee](https://buymeacoffee.com/ravish049).
