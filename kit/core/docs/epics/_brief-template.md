# Epic XX brief: [Name]

> Copy to `docs/epics/XX-epic-name/BRIEF.md`. The coordinator writes it after the research, then drafts the stories from
> it, and shows the owner all of it as the plan page (`docs/WORKFLOW.md`, "The brief"). The brief has no approval line
> of its own: the owner's one plan answer covers it, the stories and the batch plan, and is recorded under
> `## Approvals` in the epic's README (`docs/workflow/plan.md`, "Approvals"). Work with screens fills `## Mockups` and
> deletes `## Spec`; work no user sees fills `## Spec` and deletes `## Mockups`. A bug needs no brief.
>
> Each story's `## Goal` names the brief items it covers (for example "Covers: In scope 2, Spec contract 1"). A change
> after the plan answer that drops or shrinks what the brief promised goes back to the owner before any story changes.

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

<!-- For work that adds or changes a screen. At plan time, list each screen and its states here; the drawn mockups are
the second ask, shown after the plan answer. They stay out of this brief. After the plan answer, a change to it needs a
new yes only when a line under In scope or Out of scope is added, removed or changed, or one of those headings is
missing or doubled; any other change passes and is listed in the PR report. Each story links its mockups in its
`## Screens and flow`. -->

- Each new or changed screen, in each state (empty, loading, error, success, no access), listed here by name. The
  files are committed under `_evidence/mockups/` and linked from each story's `## Screens and flow`, and the plan page
  is run again to show them. A screenshot of a quick build, an image or a plain HTML file that opens in a browser
  (`_evidence/mockups/<screen>.html`) are all acceptable mockups.
- The flow between the screens, with the user's main paths: [a short list; the picture goes in the stories]
- The theme and components used: [the product's design system or theme, by name or path]

## Spec

<!-- For work no user sees. Short: the behaviour and the contracts, not the build steps. -->

1. What goes in: [inputs, with their shape and where they come from]
2. What comes out: [outputs, files, exit codes or responses]
3. What it refuses: [the inputs or states it rejects, and how it says so]
4. The contracts other code relies on: [names, formats and guarantees that must not change without notice]
