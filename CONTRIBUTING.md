# Contributing

Thank you for helping. Bug reports, ideas and pull requests are all welcome.

## How to contribute

1. Fork the repo on GitHub and create a branch from `main`.
2. Make the change, then run `npm test` and `npm run check:public-safe`.
3. Open a pull request to `main` and fill in the template.
4. CI runs after a maintainer approves the run. The `ci-ok` check must be green before the maintainer merges.

The steps are in full under "Making a change" below.

## Before you start

- For a bug or an idea, open an issue first using one of the templates. For a small fix, a pull request on its own
  is fine.
- If you use the kit in your own repo and have a suggestion, use the "Kit suggestion from an adopter" form. Give
  numbers only, and nothing from a private repo.
- Never report a security problem in a public issue. See [SECURITY.md](SECURITY.md).

## Where the files live

- `kit/` is the master copy of the kit: one folder per layer, and `kit/kit.json`, which lists every file. This is
  what the package ships and what `saenlabs-kit sync` copies into other repos.
- This repo also uses the kit itself, so the same files appear again at the root (`docs/`, `.saen/`,
  `.claude/skills/`), with the lock `.saen/process-kit.lock.json`. Those root copies are written by the sync, never
  by hand.
- `bin/` and `src/` are the `saenlabs-kit` command; `scripts/` holds this repo's own checks.

To change a kit file, edit it under `kit/`, then re-sync the root copies and commit both:

```sh
node bin/saenlabs-kit.mjs sync
```

If you edit a root copy instead, or forget the sync, `node .saen/process-kit-check.mjs` or
`node bin/saenlabs-kit.mjs check` fails and names the file; the sync above fixes it.

## Making a change

1. Fork the repo on GitHub and clone your fork.
2. Use Node 22.12 or later (`nvm use` reads `.nvmrc`), then install and turn on the pre-commit hook:

   ```sh
   npm ci
   npm run hooks
   ```

   `npm run hooks` points git at `.githooks/`, whose pre-commit hook runs the public-safety check below.

3. Create a branch for your change: `git checkout -b fix/short-name`.
4. Make the change, with a test for any change in behaviour. For a kit file, follow "Where the files live" above.
5. Run the checks. All four must pass:

   ```sh
   npm test
   npm run check:public-safe
   node .saen/process-kit-check.mjs
   node bin/saenlabs-kit.mjs check
   ```

   `npm test` takes about 6 minutes; while you work, `npx vitest run <test file>` runs one file. CI runs the tests
   as groups side by side; `node scripts/test-group.mjs <group>` runs one group as CI does (`--list` names them).

6. Push the branch to your fork and open a pull request against `main`. Fill in the template. The pull request's
   title and body are public, like your commit messages.

## The public-safety check

`scripts/check-public-safe.mjs` reads every file in git's index and fails on private package scopes, absolute home
folder paths (`/home/<name>/`, `/Users/<name>/`), internal host names, and anything shaped like a token or a private
key. It names the file, line and rule, never the text it found. Use `~/`, relative paths and `example.com` in
examples. `--messages <range>` checks commit messages the same way, for example
`node scripts/check-public-safe.mjs --messages origin/main..HEAD`.

The maintainer also keeps a private list of product and repo names that must not appear here. It is not in this
repo; the check reads it only when `PUBLIC_SAFE_NAMES_FILE` points at that file, and says so when it does not.

## Review

Every pull request needs the maintainer's review and approval before it is merged (see `.github/CODEOWNERS`); only
the maintainer merges. CI runs the tests, the public-safety check and both kit checks on every pull request. For
pull requests from forks it runs with a read-only token and no secrets. A first-time contributor's CI run may wait
for the maintainer to approve it.

## License of contributions

This project is under the [MIT license](LICENSE). By opening a pull request you agree that your contribution is
licensed under the same MIT license (inbound = outbound, as in GitHub's terms of service). There is no separate
contributor agreement to sign.

## Code of conduct

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).
