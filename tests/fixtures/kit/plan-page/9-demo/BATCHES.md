# Epic 9: the demo epic, batches

Two stories in two batches. Rules are in `docs/WORKFLOW.md`.

## Rulings

- **R1** (owner). Ask at most three times.

## Batch 1: the first story

| Story | Model | Owns | Depends on |
|---|---|---|---|
| 9.1 First story | sonnet | `first.mjs` | none |

**Batch gate:** fast checks only.

## Batch 2: the second story

| Story | Model | Owns | Depends on |
|---|---|---|---|
| 9.2 Second story | opus: a guard | `second.mjs` | 9.1 |

**Batch gate:** the full chain.
