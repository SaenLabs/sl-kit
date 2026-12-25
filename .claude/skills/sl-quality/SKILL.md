---
name: sl-quality
description: Choose and place the free quality checks of a repo. Use it when adding or tightening lint, type-check, secret scan, dependency scan or static analysis, when filling the quality floor (`commands.lint`, `commands.typecheck`, `commands.secrets`, `commands.deps`), when writing the repo's own CI workflow, when bringing in a strict rule in a codebase that already has violations, or when planning mutation and property tests for risky code. Names the free tools for TypeScript and Python, where each check runs (agent loop, commit, push, CI, release run, nightly), the CI patterns that keep a pull request from changing its own judge, and shrink-only baselines. Installs nothing and calls no network.
---

# Quality checks: free tools, where they run, how to bring them in

This skill answers four questions for a repo: which free checks to add for its languages, where each one runs, how to
write the CI side, and how to bring in each check without a big cleanup first. It installs nothing and changes no
setting. A person or an approved story makes each change.

The kit's quality floor (`docs/process/RULES.md`) is four commands in `.saen/process.json`: `commands.lint`,
`commands.typecheck`, `commands.secrets` and `commands.deps`. Section 1 names the tools that fill them, section 2 says
where each runs, section 3 gives the CI patterns that make a result count, section 4 brings the checks in one at a time,
and section 5 covers the harder tests that run only at a release.

Every row and link below was read on 2026-12-04 by the research behind kit 1.5.0. Versions, prices and licence terms
change: read the tool's page again before you rely on a number from this file.

## The free tools, per language

| Language | Tool | What it catches | Source |
|---|---|---|---|
| TypeScript | typescript-eslint `strict-type-checked` | `any`, casts, non-null `!`, `@ts-ignore` without a reason, floating or misused promises, a missing `await`, unsafe member access. It needs type information (`parserOptions.projectService`), and typed lint costs about a build's time. A double cast (`as unknown as T`) is not obviously covered: add a `no-restricted-syntax` or Semgrep rule if you need it (untested). | [configs](https://typescript-eslint.io/users/configs/), [performance](https://typescript-eslint.io/troubleshooting/typed-linting/performance/), read 2026-12-04 |
| TypeScript | Pin TypeScript 6 for ESLint | typescript-eslint 8.63.0's peer range is below TypeScript 6.1.0, and TypeScript 7.0 ships no API, so typescript-eslint cannot run on it. A TypeScript 7 `tsc` may run beside it under an alias. Re-check when 7.1 lands. | [issue 12518](https://github.com/typescript-eslint/typescript-eslint/issues/12518), [TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/), read 2026-12-04 |
| TypeScript | ESLint bulk suppressions (ESLint 9.24.0 and later) | Not a rule: a ratchet. It records the violations that exist today; a new violation fails and a fixed one must be pruned, so the file only shrinks. See section 4. | [suppressions](https://eslint.org/docs/latest/use/suppressions), [9.24.0](https://eslint.org/blog/2025/04/eslint-v9.24.0-released/), read 2026-12-04 |
| TypeScript | knip | Unused files, exports and dependencies across files, which lint alone misses (200+ plugins, among them Next.js and Vitest). Its homepage documents no baseline: for a ratchet, write its finding count to a `count` baseline. | [knip](https://knip.dev/), read 2026-12-04 |
| TypeScript | dependency-cruiser | Layer violations and circular imports against a layer graph the repo declares; `--baseline` and `--ignore-known` for known violations, `--cache` for speed. | [CLI](https://github.com/sverweij/dependency-cruiser/blob/main/doc/cli.md), read 2026-12-04 |
| Python | Ruff, rule families `F`, `B`, `S`, `BLE`, `ASYNC` | Pyflakes errors and unused code, likely bugs, security patterns (`S110`, try-except-pass), blind `except`, async misuse. 900+ rules and a replacement for Flake8 and many plugins, by its own account. | [Ruff](https://docs.astral.sh/ruff/), [S110](https://docs.astral.sh/ruff/rules/try-except-pass/), read 2026-12-04 |
| Python | pyright or mypy, strict mode | Wrong types and members that do not exist (an invented API) in typed libraries, when `Any` is not allowed. Advice, not a measured result; one third-party comparison scored typing conformance at 97.8% for pyright and 58.3% for mypy (March 2026). | [comparison](https://www.danilchenko.dev/posts/ty-vs-mypy-vs-pyright/), read 2026-12-04 |
| Python | ty, advice only | Astral's type checker reached 1.0 on 2026-12-01. Run it in an advisory lane, never in the gate. | [report](https://simonwillison.net/2026/Dec/1/ty/), read 2026-12-04 |
| Every language | gitleaks CLI | Secrets in files and history, with its `git`, `dir` and `stdin` commands (`detect` and `protect` are deprecated since v8.19.0). `--baseline-path` reports only new findings. Run the CLI, not `gitleaks-action`, which needs a licence key for an organisation's repos. | [gitleaks](https://github.com/gitleaks/gitleaks), [action licence](https://dsacms.github.io/ospo-guide/resources/gitleaks-action-license), read 2026-12-04 |
| Every language | OSV-Scanner on the lockfiles | Known-vulnerable packages: `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `uv.lock`, `poetry.lock`, `pylock.toml`. A `requirements.txt` is a manifest, so the result is best effort. | [supported files](https://google.github.io/osv-scanner/supported-languages-and-lockfiles/), read 2026-12-04 |
| Every language | Semgrep CE | Patterns, and taint inside one function or one file only. Add a few rules for the repo's own defects and test them with `semgrep --test` fixtures. The registry rules are licensed for your own internal business use only, no redistribution (not legal advice). | [CE and Pro](https://docs.semgrep.dev/semgrep-pro-vs-oss), [rules licence](https://semgrep.dev/legal/rules-license), read 2026-12-04 |
| Every language | CodeQL, for a public repo only | Taint across files (injection, path traversal, SSRF). Its licence allows open-source code and bars private code without a paid licence, so do not run the CLI on a private repo. | [CodeQL licence](https://github.com/github/codeql-cli-binaries/blob/main/LICENSE.md), read 2026-12-04 |
| Dependencies | pnpm `minimumReleaseAge` and `trustPolicy: no-downgrade` | `minimumReleaseAge` (minutes, default 1440, also for transitive packages) keeps a brand-new version out, which filters most made-up or malicious names. `trustPolicy: no-downgrade` fails an install when a package's trust level dropped (off by default). `blockExoticSubdeps` is on by default. | [pnpm settings](https://pnpm.io/settings/dependency-resolution), read 2026-12-04 |
| Dependencies | Dependabot `cooldown` | `default-days` and `semver-*-days` delay a version update. With none set, version updates (not security updates) wait 3 days. Built into GitHub. | [options](https://docs.github.com/en/code-security/dependabot/working-with-dependabot/dependabot-options-reference), read 2026-12-04 |
| Dependencies | `deps-gate.mjs` (the kit's, `optIn.depsGate`) | A change that adds a package, a lockfile host or an index table fails unless the owner approved it on `main` first. No linter finds a plausible package that does not exist; in a 2025 study of 16 models, at least 5.2% of samples (commercial models) and 21.7% (open-source models) named a package that does not exist. | [Spracklen et al.](https://arxiv.org/abs/2406.10279), read 2026-12-04 |
| TypeScript, local loop only | Biome and oxlint | Faster type-aware lint for the editor and the agent loop. Biome's `noFloatingPromises` catches about 75% of the cases typescript-eslint detects (its own figure); oxlint's type-aware engine covers 59 of 61 rules (vendor figure). Not the gate until rule parity is documented: two linters double the config a judge must protect. | [Biome 2](https://biomejs.dev/blog/biome-v2/), [oxlint](https://oxc.rs/blog/2026-07-22-type-aware-linting-stable), read 2026-12-04 |

Some sources are weaker than the rest: the gitleaks-action licence, the ty release and the pyright and mypy figures
come from third parties, and of Ruff only the `S110` rule page was read, so check each family's rule list before you
rely on it.

## Where each check runs

| Layer | Runs in | What goes there |
|---|---|---|
| **Agent loop** | seconds | A deterministic hook (Claude Code `PostToolUse` or `Stop`) after each edit and at the end of a turn, so the agent cannot argue with it: the formatter, ESLint on the touched files, `tsc --noEmit` or `tsc -b`, the related unit tests and a secret scan of what is staged. ESLint's cache is safe only here: it does not track other files, so typed rules can report stale results; CI runs uncached. The agent lock (`agent-lock.mjs`, guard layer) refuses `--no-verify` and edits to judge files. |
| **Commit** | under 10 s | The pre-commit hook, which `node .saen/local-gate.mjs install` writes where `optIn.localGate` is on, runs `commands.verifyCommit`: format and lint of the staged files, gitleaks on the staged diff, a warning when a judge file is touched. |
| **Push** | under 2 min | The pre-push hook: the full type-check, typed lint on the changed files, the tests of the touched packages, `ratchet.mjs check --base <commit>`, knip and dependency-cruiser on the changed packages. On a branch that fits `localGate.lightBranches`, the hook runs `commands.verifyCommit`, then `commands.lint`, then `commands.typecheck`. A hook can be skipped, so a pass here is feedback and never the judge. |
| **CI** | minutes | The required run, judged from the base commit (section 3): full typed lint and `tsc`, the full tests, Semgrep on the diff, OSV-Scanner on the lockfiles, gitleaks on the pull request's commits, dependency-cruiser, `ratchet.mjs`, `deps-gate.mjs`, `judge-check.mjs`, and one `ci-ok` job. |
| **Release run** | long, once per release | The full run (`commands.verifyPr`), once per release, from a clean build (`docs/WORKFLOW.md` § 4; under the 1.9.7 rules once per epic, on the final commit, and a later release re-runs only what changed), mutation and property tests on each risky story's changed code (section 5), the end-to-end journeys, and the production dependency audit (`npm audit`, high and critical). That audit stays off the pull request path: the registry's slow hours made it a flaky red mark on green pull requests ([CI notes of a public project](https://github.com/kirodotdev/KiroCrew/blob/main/docs/ci/ci-and-reviews.md), read 2026-12-04). The run starts as `node .saen/broker.mjs run --class release --what <label> -- <command>`. |
| **Nightly** | any, in quiet hours | `node .saen/nightly.mjs run` (where `optIn.nightly` is on) runs `commands.verifyPr` on a clean checkout of the default branch inside `nightly.window`, while the load per CPU is under `nightly.maxLoad`, and leaves a dated report; `node .saen/nightly.mjs schedule` prints the cron and systemd lines to install by hand. A red night is a story or a known-failure entry the next day. Slow extras that `commands.verifyPr` does not hold (a full `--force` mutation run on the critical modules, a secret scan of the whole history, OSV-Scanner on the default branch, knip and Semgrep over everything) go in a scheduled job the repo writes, which starts its command as `node .saen/broker.mjs run --class nightly --what <label> -- <command>`, so it gives way to every other class. |

A repo that ships every merge to `main` treats each epic's final gate as its release run. When a check makes the chain
slow, use `sl-fast-checks` (shards, change-based selection, waits); this skill does not repeat it.

## CI patterns (your repo writes its own workflow)

The kit installs no workflow (a kit path lands only under `docs/`, `.saen/` or `.claude/skills/`), so each repo writes
the CI side itself. A `pull_request` workflow runs from the merge commit, so a pull request can edit the workflow and
the scripts that judge it. These patterns stop that.

**(a) One `ci-ok` summary job.** It is the one required check. It lists every job in `needs`, runs with
`if: always()`, and fails unless each needed job's result is `success`, so a skipped or cancelled job counts as not
passed. Without `if: always()` the summary is skipped when a needed job fails.

```yaml
ci-ok:
  if: always()
  needs: [lint, typecheck, secrets, deps, test, judge]
  runs-on: ubuntu-latest
  steps:
    - name: Fail unless every needed job succeeded
      env:
        RESULTS: ${{ toJSON(needs.*.result) }}
      run: echo "$RESULTS" | jq -e 'all(.[]; . == "success")'
```

List `ci-ok` and each job in `ci.expectedChecks`.
`node .saen/checks-ran.mjs --commit <commit> --base <commit on main>` then checks the same from outside the workflow,
from the base's list, once the run has ended.

**(b) Judge files from the base commit.** Read each judge file out of git at the base, copy it to the runner's temporary
folder and run that copy; fail when one is missing in the base. The list of judge files is `judgeFiles` in
`.saen/process.json`. Put the secret scanner's own allow lists there too (`.gitleaks.toml`, `.gitleaksignore`):
gitleaks reads them from the folder it scans, so a branch that adds one can excuse its own secret. A kit script imports its neighbours: `judge-check.mjs` needs `opt-in.mjs`, and
`judge-check.mjs run` copies every other kit script from the base's lock, with its imports, before it starts one.

```yaml
env:
  BASE_SHA: ${{ github.event.pull_request.base.sha }}
steps:
  - uses: actions/checkout@<full SHA> # the version
    with:
      fetch-depth: 0
  - name: Copy the judge from the base commit
    run: |
      set -eu
      mkdir -p "$RUNNER_TEMP/base/.saen"
      for f in judge-check.mjs opt-in.mjs; do
        git show "$BASE_SHA:.saen/$f" > "$RUNNER_TEMP/base/.saen/$f"
      done
  - name: Judge files the branch changed
    if: ${{ !cancelled() }}
    run: node "$RUNNER_TEMP/base/.saen/judge-check.mjs" changed --base "$BASE_SHA"
  - name: Ratchet, run from the base
    if: ${{ !cancelled() }}
    run: >-
      node "$RUNNER_TEMP/base/.saen/judge-check.mjs" run --base "$BASE_SHA"
      .saen/ratchet.mjs check --base "$BASE_SHA"
  - name: Floor exceptions this pull request adds or changes, for the owner
    if: ${{ !cancelled() }}
    continue-on-error: true
    run: >-
      node "$RUNNER_TEMP/base/.saen/judge-check.mjs" run --base "$BASE_SHA"
      .saen/quality-floor.mjs check --base "$BASE_SHA"
```

`changed` lists each judge file the branch changes and exits 1, so the pull request shows it for the owner to judge.
The last step lists each quality-floor exception the branch adds or changes. It is information, not a gate
(`continue-on-error`): an exception is read from the settings on disk, the kit check prints "exception <key> added on
this branch: it counts once the owner merges", and the owner's merge is the approval.
The pull request that first adds these scripts fails the copy step (the base has none): the owner merges it, and later
pull requests are judged by it. Config files the lint run reads (`eslint.config.js`, the TypeScript base config) are
judge files too: take them from the base the same way (`git checkout "$BASE_SHA" -- <path>`; untested here), so the run
uses the base's strictness.

**(c) A public repo.** Since 2026-12-02 GitHub blocks `pull_request_target` in public repos (Free, Team and Enterprise
Cloud plans) unless an Actions event policy allows named workflow files; private and internal repos are not affected
([changelog](https://blog.github.com/changelog/2026-11-02-pull_request_target-blocked-by-default-december-2/), read
2026-12-04). Set that policy, naming the judge workflow files, before the repo goes public. In such a workflow never
check out or run the pull request's code. `actions/checkout` v7 refuses fork code there (never set its
`allow-unsafe-pr-checkout` input), but `git fetch` and `gh pr checkout` in a `run:` step are not covered, and a
downloaded artifact is untrusted data ([checkout](https://blog.github.com/changelog/2026-06-18-safer-pull_request_target-defaults-for-github-actions-checkout/),
[docs](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target), read 2026-12-04).

**(d) Pin actions to full SHAs.** Write `uses: owner/action@<full SHA> # the version`. An Actions policy can require
full-length commit SHAs at the repository or organisation level ([changelog](https://github.blog/changelog/2025-08-15-github-actions-policy-now-supports-blocking-and-sha-pinning-actions/),
read 2026-12-04).

## Adopt one check at a time

A strict rule switched on over old violations is a red build nobody can fix in one change. Bring each check in with
these steps, and keep the build green after every one.

1. **A clean package gets the full rules first.** Set the strict rules per package or folder. A package with no
   violations takes the whole rule set at once and needs no baseline.
2. **Baseline the rest, shrink-only.** Record today's findings in a file, commit it, and fail on anything beyond it.

   | Check | Record the known findings | `kind` for `ratchet.mjs` |
   |---|---|---|
   | ESLint | `eslint --suppress-all` on rules set to `error` (not `warn`) writes `eslint-suppressions.json`; a fixed violation then fails until `eslint --prune-suppressions` | `eslint` |
   | gitleaks | a JSON report, read back with `--baseline-path` | `gitleaks` |
   | knip, a count | the finding count in a file | `count` |
   | dependency-cruiser | `--baseline` writes the known-violations file; run with `--ignore-known` | none: see below |

   Prefer suppressions to `--max-warnings`: that is a ceiling, and a fix in one place can hide a new violation elsewhere
   ([CLI](https://eslint.org/docs/latest/use/command-line-interface), read 2026-12-04). `ratchet.mjs` has no kind for
   dependency-cruiser's file, and `lines` compares lines as a set, so it can miss a new violation whose lines are
   already in the file. Put that file in `judgeFiles` so any change to it reaches the owner, or keep its violation
   count in a `count` baseline.
3. **List each baseline in the settings.** `qualityFloor.baselines` holds `{ "file", "kind" }` entries, and
   `node .saen/ratchet.mjs check --base <commit>` reads that list from the base commit, so a pull request cannot drop
   one. Where `optIn.judgeFromMain` is on, a baseline that no `judgeFiles` pattern fits is a finding.
4. **Raising a baseline is a judge-file change the owner approves.** Never regenerate a baseline to turn a red check
   green: that hides a finding, and the check stops meaning anything. Remove the finding instead.
5. **A check the repo cannot run yet is an exception, not a skipped command.** Write it under
   `qualityFloor.exceptions`, keyed `lint`, `typecheck`, `secrets` or `deps`, as
   `{ reason, approvedBy, date, reviewBy }`: why, who approved it, the day the owner approved it, and the date to
   review it by. The owner's merge is the approval (section 3), and the agent lock stops agents merging. The release
   report names an overdue `reviewBy`.

   ```json
   {
     "qualityFloor": {
       "exceptions": {
         "lint": {
           "reason": "No linter runs yet; typed lint is its own story.",
           "approvedBy": "owner",
           "date": "2026-12-04",
           "reviewBy": "2027-03-04"
         }
       },
       "baselines": [
         { "file": "eslint-suppressions.json", "kind": "eslint" },
         { "file": ".gitleaks-baseline.json", "kind": "gitleaks" }
       ]
     }
   }
   ```

6. **Call each floor command from `commands.verifyPr` and from CI.** `quality-floor.mjs` checks only that each command
   is set and does more than nothing; it never runs one. So make the full check run them. One way: set
   `commands.verifyPr` to `sh ci/verify-pr.sh`, a script that reads each command, and give each CI job one step that
   does the same.

   ```sh
   set -eu
   for key in lint typecheck secrets deps; do
     sh -c "$(node .saen/read-process.mjs "commands.$key")"
   done
   ```

   In CI, one step per job: `sh -c "$(node .saen/read-process.mjs commands.lint)"`. A key with an approved exception is
   not set, so its step runs nothing.

## Mutation and property tests (risky stories, at the release run)

Tests written after the code share its mistakes: one study found tests generated after faulty code detected 14% of the
faults, against 25% when generated independently ([arXiv 2607.05139](https://arxiv.org/abs/2607.05139), read
2026-12-04). Mutation and property tests check the tests. They are slow, so they run once, at the release run, on the
changed code of each risky story (`docs/WORKFLOW.md` § 4), and never in a story's own checks.

- **StrykerJS, incremental mode** (JavaScript and TypeScript): stores results in `reports/stryker-incremental.json` and
  re-tests only changed code. It does not notice changes in files other than the mutated files and the test files. Keep
  the file between runs (a CI cache; your repo decides how), and pass `--force` for a full run on the critical modules.
  ([incremental mode](https://stryker-mutator.io/docs/stryker-js/incremental/), read 2026-12-04.)
- **mutmut** (Python): runs pytest, can be resumed, re-tests only the mutants of functions whose source changed, and by
  default mutates only called functions ([README](https://github.com/boxed/mutmut), read 2026-12-04).
- **Start the run through the broker**, as `node .saen/broker.mjs run --class release --what mutation -- <command>`, and give
  the tool's own worker setting `{cpus}`: the run takes the CPUs the broker grants, and waits in line while its minimum
  does not fit.
- **The surviving mutants** are an input to the final review, not an automatic block.
- **fast-check** (JavaScript and TypeScript; works with Jest, Mocha and Vitest) and **Hypothesis** (Python) suit
  parsers, normalisers, serialisers, round-trips and invariants ([fast-check](https://fast-check.dev/), read
  2026-12-04). An agent
  that proposed properties and wrote Hypothesis tests produced 984 bug reports, but of 50 reviewed by hand only 56% were
  valid: triage each failure ([Anthropic](https://www.anthropic.com/research/property-based-testing), read 2026-12-04).
- **The agent that writes a property is not the one that wrote the function.**

## What this skill does not do

- It installs nothing: no package, no hook, no workflow file, no setting. The repo adds each one through a story.
- It recommends no paid product: GitHub's Secret Protection and Code Security are paid and not used here.
- It calls no network. Its facts come from pages read on 2026-12-04; read a page again before you rely on a version or a
  licence term.
