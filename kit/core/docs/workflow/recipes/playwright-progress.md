# Recipe: a Playwright run that tells the broker how far it is

An example, not a requirement. The kit does not load anything here: copy what you want into your own repo, or point
your config at it. A repo that skips this recipe works as before. It covers a repo whose browser tests run with
Playwright; the same three ideas fit any runner.

## What the broker does with a progress file

`node .saen/broker.mjs run` starts a command with `SAEN_PROGRESS_FILE` set to one file that only that run writes. What
the file holds is one line of your choice:

- `node .saen/broker.mjs status` prints the line and its age under the run, so a person (or an agent) sees `12 of 40
  tests, 0 failed` instead of a silent run.
- Rule 6 (an idle run is reported, then a `builder` or `nightly` run is stopped) counts a change of this file as
  progress. A long browser run that is waiting on its tests is not idle while the file changes.

This recipe's reporter, `progress-reporter.mjs` in this folder, writes `<done> of <total> tests, <failed> failed`:

- at the start of the run (`onBegin`), when a test ends (`onTestEnd`, at most once a second) and at the end
  (`onEnd`);
- whole: the line goes to a draft file next to the progress file, then the draft is renamed over it;
- only when `SAEN_PROGRESS_FILE` is set. Without it (a run outside the broker) it writes and prints nothing;
- a write that fails prints one line on stderr, once, and the test run goes on.

A test counts as done when its last attempt ends: an attempt that failed and will be retried is not done.

## The config: one `reporter` line and a `workers` value

```js
// playwright.config.mjs
import { defineConfig } from '@playwright/test'

export default defineConfig({
  globalSetup: './global-setup.mjs',
  // one worker for each CPU the broker granted this run; without a broker, Playwright's own default
  workers: Number.parseInt(process.env.SAEN_CPUS ?? '', 10) || undefined,
  reporter: [['list'], ['./docs/workflow/recipes/progress-reporter.mjs']],
})
```

- The one line to add is the `reporter` line. Keep the reporters you have; this one prints nothing, so Playwright's own
  output stays as it is. A reporter path is read from the folder of the config file: change it when the config is in a
  subfolder.
- `workers` reads `SAEN_CPUS`: the CPUs the broker granted this run (`parallel-suite.mjs` gives each group its share).
  A run started without the broker has no `SAEN_CPUS`, so `workers` is `undefined` and Playwright decides, as before.
  A value that is not a whole number above 0 (such as `x` or `0`) is read the same way.
- The reporter file is a kit file, identical in every repo: do not edit it in place (the kit check reports the change
  as drift). To change it, copy it into your repo and point `reporter` at your copy.

## The lease check: first in the global setup

Run a browser through the broker, so that its CPUs and memory are counted. `node .saen/require-lease.mjs` refuses a run
that no broker lease holds, before any browser starts:

```js
// global-setup.mjs
import { execFileSync } from 'node:child_process'

export default function globalSetup() {
  // first, before anything else: no live lease means exit 2, and this throws so Playwright stops
  execFileSync('node', ['.saen/require-lease.mjs'], { stdio: 'inherit' })
}
```

- With no live lease it prints `require-lease: run it through the broker: node .saen/broker.mjs run <flags> --
  <command>` and exits 2; `execFileSync` throws and the run stops with that line on stderr.
- The path is read from the folder Playwright is started in: the repo's top folder.
- To also require a name, add `'--needs', 'stack'` (any names `broker.mjs run` takes, comma separated) to the argument
  list. With `SAEN_BROKER=off` it passes and says so on stderr. `SAEN_GUARD_OVERRIDE=<reason>` passes and logs the
  reason.
- The same line belongs first in `commands.stackUp`; see "Pool stacks" in `story-database-supabase.md`.

## Run it

```bash
node .saen/broker.mjs run --class builder --cpu 2-4 --what e2e -- npx playwright test
```

The run waits for 2 to 4 CPUs, starts `playwright test` with `SAEN_CPUS` set to the CPUs it got and
`SAEN_PROGRESS_FILE` set, and frees the lease when the command ends. In a second terminal:

```bash
node .saen/broker.mjs status
```

prints the run with its latest line, such as `progress: 12 of 40 tests, 0 failed (0 min ago)`.

## What it does not do

- It does not choose how many tests run at once beyond the `workers` value, and it does not stop a test.
- It counts tests, not time: a run of few, very long tests changes the file only when one ends. Rule 6 also looks at
  CPU and output, so a busy run is not stopped.
- Sharded runs (`--shard`) write one line each, from their own total, to the same file when they share a lease. Give
  each shard its own lease (`broker.mjs run` for each) to keep each line right.
