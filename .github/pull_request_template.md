## What changed

<!-- One or two sentences. Link the issue if there is one ("Fixes #12"). -->

## Why

<!-- The problem this solves. -->

## How it was tested

<!-- The test you added or changed, and the end of the `npm test` output. -->

## Review tier

Review tier: <A|B|C> — <reason>

<!-- `node .saen/review-tier.mjs --base main` prints the tier; write it or a higher one. The lead may raise the tier,
     never lower it. Rule files are at least tier B. -->

## Checklist

- [ ] `npm test` passes
- [ ] The public-safety check is clean: `npm run check:public-safe`
- [ ] `node .saen/process-kit-check.mjs` and `node bin/saenlabs-kit.mjs check` pass (a kit file changed under `kit/` was re-synced)
- [ ] A change in behaviour comes with a test
- [ ] `CHANGELOG.md` has an entry if the change is user-facing
- [ ] No AI co-author trailers in the commits
- [ ] I have read [CONTRIBUTING.md](../CONTRIBUTING.md), and I agree that this contribution is licensed under the
      repo's MIT license
