# Releasing

Only the maintainer releases. A release is a version tag pushed to a commit on `main`; the
[release workflow](.github/workflows/release.yml) does the rest.

## How the workflow publishes

- It runs only when a tag starting with `v` is pushed. Pull requests, forks and branch pushes never start it.
- The `verify` job installs with `npm ci` and runs the tests as one job per test group, side by side, the same
  groups as CI (`scripts/test-group.mjs`); together they run every test file once. The `checks` job runs the
  public-safety check and both kit checks. Both have a read-only token.
- The `publish` job starts only after every `verify` group and `checks` pass. It runs in the GitHub environment
  `npm`, so it waits until the maintainer approves it, and the environment accepts only `v*` tags. It is the only job
  with an OIDC token (`id-token: write`). It stops before publishing unless Node is 22.14 or later, npm is 11.5.1 or
  later, the tagged commit is on `main`, and the tag is exactly `v` followed by the version in `package.json`.
- It publishes with npm trusted publishing: npm checks the OIDC token against the trusted publisher set on
  npmjs.com (this repo, this workflow file and the `npm` environment), so there is no npm token in the repo, in its
  secrets or in the workflow. npm adds provenance to each version published this way from a public repo.
- Just before publishing, it asks npm whether this version is already there, because the maintainer may publish a
  version by hand from their own terminal (with a security key) before or after pushing its tag. If npm has this
  version and its tarball is exactly the tarball of the tagged checkout (the same integrity as
  `npm pack --dry-run --json --ignore-scripts`), the job skips the publish, prints a notice and passes. If npm has
  this version with another tarball, the job fails: the tag and the published version differ, so look into it. If npm
  does not have the version, the job publishes as before. Any other npm error fails the job. The check only reads the
  registry and runs no script of this repo.
- `tests/workflows.test.mjs` checks every one of these rules and fails if one is broken.

**Trusted publishing does not work yet (owner step).** npm's trusted publisher for the package still names the old
repository name `saenlabs-kit`, while the repo is now `sl-kit`, so npm rejects the workflow's OIDC token and a run
that reaches `npm publish` fails with `ENEEDAUTH` (the 1.9.7, 1.9.8 and 1.9.9 tags did). Until the owner changes the
repository of the trusted publisher to `sl-kit` on npmjs.com (step 2 below), publish each version by hand from a
terminal, `npm pack` then `npm publish saenlabs-kit-<x.y.z>.tgz`, from the commit you tag; the tag's run then finds
the version on npm and passes.

## The first release, once, in this order

Do these after the epic's final gate, once the work is merged to `main`. Version 1.8.0 is the first version published to
npm (no earlier version was tagged or published), and only after the owner has read the public-readiness report and
decided. The repo stays private until step 4: the name `saenlabs-kit` must be taken on npm before anyone can read a
README that tells them to run it.

1. **Run the public-readiness check, then publish 1.8.0 from your own machine**, once, from a clean checkout of `main`
   that has fetched every branch, tag and pull request head, signed in to `gh` and to npm with two-factor
   authentication. First run `PUBLIC_SAFE_NAMES_FILE=<your names file> node scripts/public-readiness.mjs`; it only
   reads and changes nothing. Read its report: publish only when it finds nothing private and the only problems left
   are settings not yet set; set those before step 4 and run it again then: it must end `READY`. The script reads
   only what its report lists. Check the rest by hand before step 4, because GitHub keeps it and shows it once the
   repo is public: the edit history of pull request and issue text and comments, commits that a force push left
   behind (GitHub still serves them by id), Actions run logs and artifacts, commit comments, and labels and
   milestones. Remove what holds a private name, or keep the repo private. Then:

   ```sh
   npm ci
   npm test
   npm pack
   npm publish saenlabs-kit-1.8.0.tgz
   ```

   npm asks for your two-factor code. Check: `npm view saenlabs-kit version` prints `1.8.0`. Make the tag
   (`git tag -a v1.8.0 -m v1.8.0`) but do not push it yet: until step 2, GitHub would create the `npm` environment
   on its own, with no reviewer.
2. **Create the `npm` environment and the trusted publisher.**
   - On GitHub, in the repo's Settings, Environments: create `npm`. Required reviewers: the maintainer. Deployment
     branches and tags: selected only, with the tag rule `v*`. No secrets and no variables in it.
   - On npmjs.com, in the package's settings: add a trusted publisher. Provider GitHub Actions, organization
     `SaenLabs`, repository `sl-kit`, workflow file `release.yml`, environment `npm`. A new trusted publisher
     that has no successful publish within 2 days expires, so do step 3 the same day.
     See <https://docs.npmjs.com/trusted-publishers>.
   - In the same settings, turn on "Require two-factor authentication and disallow tokens". From then on only the
     workflow can publish.
   - Now push the 1.8.0 tag: `git push origin v1.8.0`. Its run waits for your approval in the `npm` environment;
     reject it, because 1.8.0 is already published.
3. **Release 1.8.1 with the workflow**, within the 2 days, as "Every later release" below describes, approving the
   run in the `npm` environment. Check: `npm view saenlabs-kit version` prints `1.8.1`. The repo is still private,
   so npm adds no provenance to 1.8.1; versions published after step 4 have it.
4. **Only then make the repo public**, after the settings checklist below is done.

## Settings checklist before the repo is public

- **Actions**: in the organization's and the repo's Actions settings, require approval for workflow runs from all
  outside contributors; the default workflow token is read-only; Actions may not create or approve pull requests;
  only actions from GitHub and pinned by commit are allowed, where the plan offers it.
- **Ruleset on `main`**: a pull request with the maintainer's approval, code-owner review, the CI check required and
  up to date, no force push, no deletion, and no bypass list.
- **Ruleset on `v*` tags**: only the maintainer may create, update or delete them.
- **Secret scanning and push protection** on.
- **Private vulnerability reporting** on (`SECURITY.md` and `CODE_OF_CONDUCT.md` send reports there).
- **Wiki** off.
- **Two-factor authentication** required for every member of the organization.
- **The pull request title and body become public** with the repo, like every commit message: name no private repo,
  product, person or internal record in them. `node scripts/check-public-safe.mjs --messages <range>` checks commit
  messages; a pull request's text must be read by eye.

## Every later release

1. On a branch, set the new version in both places, to the same number (a test checks they match):
   - `npm version <x.y.z> --no-git-tag-version` (updates `package.json` and `package-lock.json`);
   - `kitVersion` in `kit/kit.json`.
2. Re-sync this repo's own copy of the kit: `node bin/saenlabs-kit.mjs sync`.
3. Add the version to `CHANGELOG.md`.
4. Run the checks. On a computer other runs share, start the full suite through the broker, so it gets its share
   and sizes its workers from it (`node .saen/broker.mjs run --class release --cpu 4-12 -- npm test --
   --maxWorkers={cpus}`); on a computer of its own, `npm test` is the same:

   ```sh
   npm test
   npm run check:public-safe
   node .saen/process-kit-check.mjs
   node bin/saenlabs-kit.mjs check
   ```

5. Open a pull request and merge it to `main`.
6. Tag the merge commit and push the tag:

   ```sh
   git checkout main
   git pull
   git tag -a v<x.y.z> -m v<x.y.z>
   git push origin v<x.y.z>
   ```

7. In the repo's Actions tab, open the Release run, check that every `verify` group and `checks` passed, and approve
   the `publish` job in the `npm` environment. When it passes, `npm view saenlabs-kit version` prints the new version
   and npmjs.com shows its provenance. If you published the version by hand, the run's notice says npm already has
   it with the same tarball, and that version has no provenance.

If the workflow stops before publishing (a failed test, a tag not on `main`, a tag that does not match
`package.json`, a rejected approval), nothing was published. Fix the cause on a branch, delete the tag
(`git push origin :refs/tags/v<x.y.z>` and `git tag -d v<x.y.z>`), and tag again. A version that npm has published
can never be published again, so a mistake after publishing needs a new version.
