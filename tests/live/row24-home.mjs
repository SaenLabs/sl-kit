/**
 * row24-home.mjs — the fixture home of proof row 24, for every node program of the scene (NODE_OPTIONS --import, after
 * tests/setup/no-machine-file.mjs). Some kit programs take the home from the user record, never from $HOME
 * (`os.userInfo().homedir`: the sync CLI's hook line reads `<home>/.claude/settings.json` that way), so a fixture HOME
 * alone would leave them reading the real home. Here `os.userInfo()` gives `homedir: $HOME` when $HOME is a folder under
 * the temporary folder (the scene's fixture home), and is left as it is otherwise. It changes no rule the row proves:
 * the adopt grant reads the hook's transcript_path, and the judge-file watch already takes `~` from $HOME.
 */
import os from 'node:os'
import { syncBuiltinESMExports } from 'node:module'
import { realpathSync } from 'node:fs'
import { sep } from 'node:path'

const home = process.env.HOME
const tmp = (() => { try { return realpathSync(os.tmpdir()) } catch { return null } })()
if (typeof home === 'string' && tmp !== null && home.startsWith(`${tmp}${sep}kit-live-home-`)) {
  const original = os.userInfo
  os.userInfo = function userInfo(...args) {
    return { ...original.apply(this, args), homedir: home }
  }
  syncBuiltinESMExports()
}
