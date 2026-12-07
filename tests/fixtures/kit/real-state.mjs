// Epic 99 fix round: what a test may check in the real state folder (`~/.saen-kit`, from the system's user
// record). The folder is the user's own: a real check or story can change it while the tests run, so a test
// never compares the whole folder with how it was. It only asks whether something there belongs to one of its own
// temporary folders: a ledger line, or a file under checks/, that names one. The scripts write a repo's real
// path into both (the ledger's `repo`, a run record's `top`), so a test that wrote there is always named.
// This only reads: it never follows a link, and never prints what it reads, only where it found a name.
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'

/** The real state folder, as the scripts find it without SAEN_STATE_DIR. Only ever read. */
export const REAL_STATE = join(userInfo().homedir, '.saen-kit')

const LEDGER = 'run-ledger.jsonl'

/** The bytes of a regular file, or null when it is gone or is not one (it can change while it is read). */
function readFile(path) {
  let fd
  try {
    const stat = lstatSync(path)
    if (!stat.isFile()) return null
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if ((error).code === 'ENOENT' || (error).code === 'ELOOP') return null
    throw error
  }
  try {
    return fstatSync(fd).isFile() ? readFileSync(fd) : null
  } finally {
    closeSync(fd)
  }
}

/** The names in a folder, or none when it is gone or is not a folder. */
function list(dir) {
  try {
    return lstatSync(dir).isDirectory() ? readdirSync(dir).sort() : []
  } catch (error) {
    if ((error).code === 'ENOENT') return []
    throw error
  }
}

/**
 * Where the state folder `dir` names one of `own` (full paths of the test's temporary folders): each ledger line,
 * by its number, and each file under checks/, by its path in `dir`. Empty when nothing does, or when there is no
 * folder. Anything else in it, and any change to it, does not count.
 */
export function tracesOf(dir, own) {
  // as written, and as JSON writes it inside a string
  const names = [...new Set(own.filter((path) => path.length > 1).flatMap((path) => [path, JSON.stringify(path).slice(1, -1)]))]
  const holds = (text) => names.some((name) => text.includes(name))
  const found = []

  const ledger = readFile(join(dir, LEDGER))
  if (ledger !== null) {
    ledger.toString('utf8').split('\n').forEach((line, i) => {
      if (holds(line)) found.push(`${LEDGER} line ${i + 1}`)
    })
  }
  const walk = (path) => {
    const full = join(dir, path)
    const bytes = readFile(full)
    if (bytes !== null && holds(bytes.toString('utf8'))) found.push(path)
    for (const name of list(full)) walk(join(path, name))
  }
  walk('checks')
  return found
}
