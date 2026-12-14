/**
 * process-kit-guard-tmux.test.mjs: story 111.3, the command guard (`kit/guard/.saen/command-guard.mjs`) and tmux.
 *
 * Every command below is plain text: it reaches the guard only as hook JSON on stdin, and none is ever run.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const GUARD = join(__dirname, '..', '..', 'kit', 'guard', '.saen', 'command-guard.mjs')
const STATE = mkdtempSync(join(tmpdir(), 'kit-guard-tmux-'))
afterAll(() => rmSync(STATE, { recursive: true, force: true }))
const LINE = 'command-guard: the default tmux server holds every session on this computer. ' +
  'End only your own: tmux -L <your socket> kill-server.\n'

/** What the guard answers for a command, given as text. */
function ask(command) {
  const input = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: STATE })
  const r = spawnSync(process.execPath, [GUARD], { input, encoding: 'utf8', cwd: STATE, env: { ...process.env, SAEN_STATE_DIR: STATE } })
  return { status: r.status, stderr: r.stderr }
}

describe('DW-7: ending the default tmux server or a session of it is refused with one line', () => {
  it.each([
    'tmux kill-server', 'tmux kill-session', 'tmux kill-ses -t x', 'tmux kill-session -a', 'tmux kill-serv',
    'env tmux kill-server', 'env -u TMUX tmux kill-server', 'sudo tmux kill-server', 'sudo -u x /usr/bin/tmux kill-session -t y',
    'ls; tmux kill-server', 'true && tmux kill-server', '(tmux kill-server)', 'echo "$(tmux kill-server)"',
    'tmux -L x kill-server; tmux kill-server', 'tmux -f a.conf kill-server', 'tmux -2u kill-server', 'tmux -- kill-server',
    'tmux ls \\; kill-server', "tmux ls ';' kill-session", 'tmux kill-session -L x', 'tmux "kill-server"', 't"mu"x kill\\-server',
    'bash -c "tmux kill-server"', "tmux new -d 'tmux kill-server'", 'tmux kill-$WHAT', 'tmux kill-{server,session}',
    'tmux -L default kill-server', 'tmux -L "" kill-server', 'tmux -S /tmp/tmux-1000/default kill-server',
    'tmux -S /tmp/mine/default kill-server', 'tmux -S default kill-session', 'tmux -S "$DIR/default" kill-server',
    'tmux kill-s', 'tmux kill-se$X', 'tmux kill-[s]erver', 'tmux new -s kill-switch \\; kill-server',
  ])('%s', (command) => {
    expect(ask(command)).toEqual({ status: 2, stderr: LINE })
  })
})

describe('DW-7: a named socket, another tmux command, and text that is not run pass', () => {
  it.each([
    'tmux -L x kill-server', 'tmux -Lx kill-session -t y', 'tmux -S /tmp/mine.sock kill-server', 'tmux -2 -f a.conf -L x kill-server',
    'env tmux -L x kill-server', 'sudo tmux -L x kill-ses', 'tmux -uL x kill-server', 'tmux -L "$SOCK" kill-server',
    'tmux ls', 'tmux kill-pane -t x', 'tmux kill-window -t x', 'tmux new -s work', 'tmux new -s kill-switch',
    'tmux -S /tmp/mine/default2 kill-server', 'git log --grep "tmux kill-server"', 'git log --grep="tmux kill-server" | head',
    "git log -S 'tmux kill-session' --oneline",
    'git commit -m "never run tmux kill-server"', 'grep -rn "tmux kill-server" docs', 'echo tmux kill-server',
    "git commit -m \"$(cat <<'EOF'\nfix: tmux kill-server is refused\nEOF\n)\"", "cat > a.md <<'EOF'\ntmux kill-server\nEOF",
  ])('%s', (command) => {
    expect(ask(command)).toEqual({ status: 0, stderr: '' })
  })
})
