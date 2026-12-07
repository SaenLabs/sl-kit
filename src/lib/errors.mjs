// Exit-code contract: the thrown error decides the exit code. bin/saenlabs-kit.mjs
// catches these, prints .message to stderr, and exits with `.exitCode`.
//   0 = clean
//   1 = PreconditionError: drift, a refusal, or a missing file or key
//   2 = UsageError: an unknown flag or subcommand, or a broken kit

export class PreconditionError extends Error {
  exitCode = 1
  constructor(message) {
    super(message)
    this.name = 'PreconditionError'
  }
}

export class UsageError extends Error {
  exitCode = 2
  constructor(message) {
    super(message)
    this.name = 'UsageError'
  }
}

export function exitCodeFor(err) {
  // Duck-type on a numeric .exitCode so every typed error maps correctly; anything else = 2.
  if (err && typeof err.exitCode === 'number') {
    return err.exitCode
  }
  return 2
}
