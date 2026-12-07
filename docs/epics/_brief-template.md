# Epic XX brief: [Name]

**Approved**: [YYYY-MM-DD, the owner's words] — empty until the owner approves; no story file is written before then,
except in an epic of three stories or fewer (below)

> Copy to `docs/epics/XX-epic-name/BRIEF.md`. The coordinator writes it after the research and shows it to the owner
> before any story file is drafted (`docs/WORKFLOW.md`, "The brief"). Work with screens fills `## Mockups` and
> deletes `## Spec`; work no user sees fills `## Spec` and deletes `## Mockups`. A bug needs no brief. In an epic of
> three stories or fewer the stories may be drafted before the brief is approved; the owner's one answer approves the
> brief and the plan together.
>
> After the approval, each story's `## Goal` names the brief items it covers (for example "Covers: In scope 2, Spec
> contract 1"). A change to the goal, the scope, the mockups or the spec goes back to the owner before any story
> changes.

## Summary

<!-- The summary is two pages at most, so it is read in full. Facts cite their `_evidence/` file. -->

### Goal

[One or two sentences: what the epic achieves and why now.]

### Users

[Who uses the result, and what each of them does with it.]

### In scope

1. [What the epic delivers, numbered so a story can cite it.]

### Out of scope

- [What it does not do, and where that work goes instead, if anywhere.]

### Research conclusions

- [A conclusion] (`_evidence/research-<topic>.md`)

### Main choices

| Choice | The alternative not taken | Why |
|---|---|---|
| [what we do] | [what we do not do] | [the reason, citing evidence where there is some] |

### Risks

- [What could go wrong, and how the plan limits it.]

### Open questions

- [The question] — recommendation: [the coordinator's answer and why].

### Rough story list

1. [Title only]

## Mockups

<!-- For work that adds or changes a screen. Drawn with the product's existing theme and components. -->

- Each new or changed screen, in each state (empty, loading, error, success, no access), linked from here and kept
  under `_evidence/mockups/`: [`_evidence/mockups/<screen>-<state>.png`]. A screenshot of a quick build, an image or
  a plain HTML file that opens in a browser (`_evidence/mockups/<screen>.html`) are all acceptable mockups.
- The flow between the screens, with the user's main paths: [`_evidence/mockups/flow.png`, or a short list]
- The theme and components used: [the product's design system or theme, by name or path]

## Spec

<!-- For work no user sees. Short: the behaviour and the contracts, not the build steps. -->

1. What goes in: [inputs, with their shape and where they come from]
2. What comes out: [outputs, files, exit codes or responses]
3. What it refuses: [the inputs or states it rejects, and how it says so]
4. The contracts other code relies on: [names, formats and guarantees that must not change without notice]
