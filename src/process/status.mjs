import { resolve } from 'node:path'
import { checkRepo, versionGap } from './check.mjs'
import { readLock } from './lock.mjs'
import { loadProcessConfig } from './config.mjs'

// `status`: per repo, the kit version, the layers, the excluded paths
// and any drifted file. One line per repo; exit 1 when any repo has drift or no kit.
// It runs the CLI's check, so a repo that check fails is not clean here either: a
// lock from another kit version is listed as `kitVersion (saenlabs-kit carries <x>)`
// (and its files are not compared with the kit). A lock newer than
// that kit says to upgrade the CLI instead: a sync would be a
// refused downgrade. `status` has no `--allow-version-mismatch`.

/** The drift entry for a lock from another kit version. */
function versionDrift(lockVersion, kitVersion) {
  const gap = versionGap(lockVersion, kitVersion)
  if (gap === 'newer') return `kitVersion (newer than saenlabs-kit's ${kitVersion}: upgrade saenlabs-kit)`
  if (gap === 'unordered') return `kitVersion (not a semver version; saenlabs-kit carries ${kitVersion})`
  return `kitVersion (saenlabs-kit carries ${kitVersion})`
}

export function statusRepos(repos, kit, out) {
  let code = 0
  for (const repo of repos) {
    const root = resolve(repo.root)
    const lockRead = readLock(root)
    if (lockRead.state === 'absent') {
      out(`${repo.label}  no kit`)
      code = 1
      continue
    }
    if (lockRead.state === 'invalid') {
      out(`${repo.label}  no kit  (lock is invalid: ${lockRead.reason})`)
      code = 1
      continue
    }
    const lock = lockRead.lock
    const config = loadProcessConfig(root)
    const excluded =
      config.exclude.length === 0 ? 'none' : config.exclude.map((e) => `${e.path} (${e.reason})`).join('; ')
    const result = checkRepo(root, kit)
    const drift = result.problems.map((p) =>
      p.kind === 'key'
        ? `key:${p.subject}`
        : p.kind === 'exclude'
          ? `exclude:${p.subject}`
          : p.kind === 'version'
            ? versionDrift(lock.kitVersion, kit?.kitVersion ?? '')
            : p.subject,
    )
    if (drift.length > 0) code = 1
    out(
      `${repo.label}  kit ${lock.kitVersion}  layers ${lock.layers.join(',')}  excluded: ${excluded}  drift: ${
        drift.length === 0 ? 'none' : drift.join(', ')
      }`,
    )
  }
  return code
}
