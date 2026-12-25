// session-notice-row.mjs: the hook row of the session notice (kit 1.9.8, story 119.18), and the doc of HOOKS's rows.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by watchman-rules.mjs,
// whose HOOKS takes NOTICE_ROWS through one spread; it imports nothing, starts nothing and reads or writes no file.
// Importing it runs nothing.
//
// HOOKS (watchman-rules.mjs) is the one list of the hook entries the kit wants: { event, script, timeout, matcher?,
// onFailure?, args?, quiet?, layer, file }. args: words after the script in the command (`watch`). layer: the kit layer
// that ships the script; file: `repo` or `user` (the agent lock's), as HOOK_FILES names them. hooks.mjs reads it whole;
// every hook script of a layer has a row. entryOf builds each row's command; a `quiet` row's command never fails: it
// does nothing (exit 0) when its script is not there, and runs it without `exec`, so the shell text after it is the
// last word on the exit.
//
// THE SESSION NOTICE. A session opened where the kit is not loaded (the home folder, a copy of a repo with no kit)
// runs none of the repo's guards, no sl- agents and no token log, and says nothing about it. NOTICE_ROWS is the
// user-level SessionStart entry (matcher `startup|resume`) that runs the state folder's launcher copy
// (<state dir>/guard/.saen/agent-lock-launch.mjs, the one `hooks.mjs add` writes, watchman-rules.mjs LAUNCHER) with
// `notice`: it prints one line on stdout where the kit is not loaded, else nothing (agent-lock-launch.mjs THE
// NOTICE). The command ends `notice 2>/dev/null || exit 0`, so a launcher copy of kit 1.9.7 (which answers `notice`
// with "bad arguments", exit 2) prints nothing and fails no session, and a missing copy is skipped. It is
// information only and refuses nothing. The notice exists on a machine only after the owner runs `node
// .saen/hooks.mjs add` there: `hooks.mjs check` names the row while it is missing.
export const NOTICE_ROWS = Object.freeze([
  Object.freeze({ event: 'SessionStart', script: 'agent-lock-launch.mjs', timeout: 10, matcher: 'startup|resume', args: 'notice 2>/dev/null || exit 0', quiet: true, layer: 'guard', file: 'user' }),
])
