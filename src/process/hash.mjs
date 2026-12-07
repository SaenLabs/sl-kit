import { createHash } from 'node:crypto'

// A lock entry is `sha256-` followed by the lower-case hex SHA-256
// of the file's bytes.
export const LOCK_HASH_RE = /^sha256-[0-9a-f]{64}$/

export function lockHash(data) {
  return `sha256-${createHash('sha256').update(data).digest('hex')}`
}
