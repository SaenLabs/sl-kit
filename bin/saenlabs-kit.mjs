#!/usr/bin/env node
// saenlabs-kit: copies the shared process kit into a repo and checks it.
//   saenlabs-kit sync | check | status   (saenlabs-kit --help for the options)
//   saenlabs-kit exempt <epic folder>    the owner adds an epic to the approvals exemption list (exempt.mjs)
//   saenlabs-kit set <key> <json value>  the owner changes one allowed setting in .saen/process.json (process.mjs)
// Node built-ins only. Exit codes: 0 clean · 1 drift, a refusal, or a missing file
// or key · 2 an unknown flag or subcommand, or a broken kit.
import { processCommand, setCommand } from '../src/commands/process.mjs'
import { exemptCommand } from '../src/process/exempt.mjs'
import { exitCodeFor } from '../src/lib/errors.mjs'
import { errorText } from '../src/process/text.mjs'

try {
  // Set exitCode (no process.exit) so buffered stdout is not cut short when piped.
  const [sub, ...rest] = process.argv.slice(2)
  process.exitCode =
    sub === 'exempt' ? await exemptCommand(rest)
      : sub === 'set' ? await setCommand(rest)
        : processCommand(process.argv.slice(2))
} catch (e) {
  // a message can carry text read from a repo (a lock path, an exclude entry):
  // control characters print as visible \xHH escapes, never as terminal codes
  console.error(errorText(e))
  process.exitCode = exitCodeFor(e)
}
