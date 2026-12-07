# Epic 7: batches

A sample epic for the collision check's test (`tests/kit/collision-check.test.mjs`). The headings below set the
batch order. Story 7.4 lists its files as a paragraph, not a list.

## Batch 1

| Story | Model | Owns | Depends on |
|---|---|---|---|
| 7.1 The settings file | sonnet | `src/settings.ts`, its test, `README.md` | none |
| 7.2 The report page | sonnet | `src/report/`, its test | none |

## Batch 2

| Story | Model | Owns | Depends on |
|---|---|---|---|
| 7.3 The export command | sonnet | `src/commands/export.ts`, `src/cli.ts`, its test | 7.1 |

## Batch 2b

| Story | Model | Owns | Depends on |
|---|---|---|---|
| 7.4 The small fixes | sonnet | the files its story lists | 7.1, 7.2, 7.3 |

## Batch 4

| Story | Model | Owns | Depends on |
|---|---|---|---|
| 7.5 The import command | sonnet | `src/commands/import.ts`, its test, `docs/usage.md` | 7.4 |
| 7.6 The release notes | sonnet | `CHANGELOG.md`, `scripts/release-notes.mjs` | 7.4 |

Story 7.7 is in no batch yet.
