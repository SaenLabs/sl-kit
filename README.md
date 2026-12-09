# sl-kit

A process kit for repos worked on with Claude Code: rules, templates, small Node scripts and skills that keep agents inside a plan the owner approved.

[![The sl-kit flow page: swimlanes for the owner, the lead, agents and checks, from idea to release](docs/images/flow.png)](https://claude.ai/artifact/FDSPeQdhJpZcSuZuiyggcW)

[Open the interactive flow](https://claude.ai/artifact/FDSPeQdhJpZcSuZuiyggcW)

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
        F["Builders,<br/>one per story"] --> G["READY check"] --> H["Batch merge,<br/>fast checks"]
        G -->|"not ready"| F
        H -->|"next batch"| F
    end
    subgraph FINISH["3. Finish and ship"]
        direction LR
        I["Final-commit<br/>checks, once"] --> J["Final review<br/>find, then disprove"] --> L["Fixes"] --> M["One pull<br/>request"] --> N{{"Owner merges"}} --> O(["Release"])
        I -.-> K["Security review<br/>sign-in, data, money,<br/>publishing only"] -.-> L
    end
    PLAN --> BUILD --> FINISH
    classDef default fill:#f1f3f5,stroke:#5a6676,color:#000
    classDef owner fill:#fff3cd,stroke:#8a6d00,color:#000
    classDef check fill:#e6f4ec,stroke:#16794a,color:#000
    classDef box fill:#f8f9fb,stroke:#c7cdd6
    class C,D,E,N owner
    class G,H,I,J,K check
    class PLAN,BUILD,FINISH box
```

Yellow steps are the owner's. The full chain of checks also runs once at each release. [The whole flow](docs/reference.md#the-flow-in-detail).

## How a batch runs

```mermaid
%%{init: {"theme": "default"}}%%
flowchart LR
    L["Lead"] --> W["One worktree<br/>per story"] --> B1["Builder 1"] & B2["Builder 2"] & B3["Builder 3"] --> R["READY check<br/>each story"] --> I["Integration branch<br/>merge, then<br/>fast checks"]
    I -->|"next batch starts from the merged result"| L
    classDef default fill:#f1f3f5,stroke:#5a6676,color:#000
    classDef check fill:#e6f4ec,stroke:#16794a,color:#000
    classDef lead fill:#e8edfb,stroke:#2747a8,color:#000
    class R check
    class L,I lead
```

## How the resource broker shares a computer

```mermaid
%%{init: {"theme": "default"}}%%
flowchart LR
    A["Run asks<br/>for a lease"] --> Q["Queue by class<br/>release, final,<br/>builder, nightly"] --> G["Lease granted<br/>CPUs and memory"] --> R["Run works"] --> F["Lease freed<br/>run ends or dies"]
    R -.->|"live give-back while a<br/>higher class waits"| Q
    classDef default fill:#f1f3f5,stroke:#5a6676,color:#000
    classDef wait fill:#fff3cd,stroke:#8a6d00,color:#000
    classDef run fill:#e6f4ec,stroke:#16794a,color:#000
    class Q wait
    class G,R run
```

A run that waits says why (`node .saen/broker.mjs status`). An idle `builder` or `nightly` run is stopped after 30
minutes (rule 6); a `final` or `release` run is only reported. The other 1.8.0 additions, a stack pool, a broker table
for the command guard, review tiers, a watchdog and an opt-in watchman, do nothing until a repo sets them: see the
[reference](docs/reference.md#after-the-sync).

Kit 1.8.1 adds the approvals gate: the owner is asked at most three times (the plan, the mockups when a story has
screens, "Ready to implement?"), and with the `guard` layer and the hook entry for `agent-start-guard.mjs`, a story
branch, a builder's start and a code commit are refused until each answer is recorded with words found in a real owner
message of the session log ([the gate](docs/reference.md#the-approvals-gate)).

## Install in 3 steps

You need Node 22.12 or later and a git repo. The npm package and the command are called `saenlabs-kit`.

1. Create `.saen/process.json` with your own commands in place of the examples ([each key explained](docs/reference.md#add-it-to-a-repo)):

   ```json
   {
     "schemaVersion": 1, "layers": ["core", "checkpoint", "skills"],
     "integrationBranch": "feature/epic-{NN}-{slug}", "worktreeRoot": "../my-repo-wt",
     "commands": { "verifyCommit": "npm run lint && npm test", "verifyPr": "npm ci && npm run build && npm test",
       "lint": "npm run lint", "typecheck": "npm run typecheck", "secrets": "gitleaks git", "deps": "npm audit --audit-level=high" },
     "productRules": "CLAUDE.md"
   }
   ```

2. See what the first sync would do. It writes nothing. A file of yours at a kit path is replaced without asking, so move it first or list it under `exclude`:

   ```sh
   npx saenlabs-kit@latest sync --dry-run
   ```

3. Copy the kit in and check it. Then commit, start Claude Code in the repo and ask for `/sl-epic-new`:

   ```sh
   npx saenlabs-kit@latest sync
   npx saenlabs-kit@latest check
   ```

## What you get

| Layer | What it adds |
|---|---|
| `core` | The workflow, the rules, templates for epics, stories and reports, and the Node scripts in `.saen/` |
| `checkpoint` | `/sl-sync-it`, a skill that saves the state of the work mid-session |
| `skills` | Skills to plan an epic, review a plan or a pull request, verify a story and speed up a slow check chain |
| `guard` | Hooks: the command guard, the agent lock, the session guard and the agent-start guard. Off until you add the layer and the settings entries |

## Links

[Interactive flow](https://claude.ai/artifact/FDSPeQdhJpZcSuZuiyggcW) | [Reference](docs/reference.md) | [WORKFLOW](kit/core/docs/WORKFLOW.md) | [CHANGELOG](CHANGELOG.md) |
[CONTRIBUTING](CONTRIBUTING.md) | [Code of conduct](CODE_OF_CONDUCT.md) | [SECURITY](SECURITY.md) | [LICENSE](LICENSE) (MIT)

## Support

sl-kit is free and MIT-licensed. If it saves you time, you can [buy me a coffee](https://buymeacoffee.com/ravish049).
