# Epic XX: [name]

> Copy into the epic PR's description. `node .saen/local-gate.mjs pr-check <this text> --base <base branch>` checks
> it before the PR is opened: the `Review tier:` line must be at least the tier `node .saen/review-tier.mjs --base
> <base branch>` prints (A > B > C). Replace each bracketed part; keep exactly one `Review tier:` line.

## Mockups changed after approval

<!-- One line for each mockup that differs from the commit before the owner's UI answer, from
     `node .saen/release-report.mjs` (the same section), or "No mockup changed after approval."
     Line: - `<path>` (story <id>): before `<old path>` (<blob>), after `<new path>` (<blob>)
     The PR check recomputes the list at the PR head and refuses a report whose list differs. -->

[the list, or: No mockup changed after approval.]

## What changed

- [STORY-XX.N]: [one line]

## Review

Review tier: <A|B|C> — <reason>

<!-- The tiers: A is the full final review (Fable over the risky files, Opus over the rest); B is one narrow review;
     C is the READY check only.
     Write the tier the script printed, or a higher one, and its first because line or your own reason. -->

The lead may raise the tier, never lower it.
Rule files are at least tier B.
A Must finding of a tier-B review raises this PR to tier A once: write "Review tier: A — raised from B: <finding>"; the tier-A review is not raised again.

## Checks

- [ ] The batch check is green on the final commit and the release entries cover the change (under the 1.9.7 rules:
      `commands.verifyPr` passed on the final commit): [command and the end of its output]
- [ ] `node .saen/local-gate.mjs pr-check` passed on this text: [its line]
