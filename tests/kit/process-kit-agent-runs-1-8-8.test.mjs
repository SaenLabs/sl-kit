/**
 * process-kit-agent-runs-1-8-8.test.mjs: story 112.7, DW-2 and DW-3. The token hook labels an agent with the story of
 * its own brief (a `Story:` line, then a `STORY-<id>` file name); the transcript's branch and cwd count only when the
 * brief names none. Two builders started from one lead session (the same branch and cwd) get their own stories.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, scratch } from '../fixtures/cli/helpers.mjs'

const SOURCE = fileURLToPath(new URL('../../kit/guard/.saen/agent-runs.mjs', import.meta.url))
afterAll(cleanup)

const LEAD = { cwd: '/work/lead', gitBranch: 'feature/epic-112-kit' } // what both builders' transcripts say

/** A transcript of one agent: its brief, then one assistant message. */
function transcript(root, name, brief, extra = LEAD) {
  const path = join(root, name)
  const user = { type: 'user', message: { role: 'user', content: brief }, timestamp: '2026-12-08T10:00:00.000Z', ...extra }
  const reply = {
    type: 'assistant',
    message: { id: `m-${name}`, model: 'model-a', usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 } },
    timestamp: '2026-12-08T10:01:00.000Z',
    ...extra,
  }
  writeFileSync(path, `${JSON.stringify(user)}\n${JSON.stringify(reply)}\n`)
  return path
}

/** Runs the hook for a transcript; returns the one log line. */
function run(brief, extra) {
  const root = scratch('agent-runs-188-')
  mkdirSync(join(root, '.saen'), { recursive: true })
  copyFileSync(SOURCE, join(root, '.saen', 'agent-runs.mjs'))
  const path = transcript(root, 'agent.jsonl', brief, extra)
  const input = {
    session_id: 's1', transcript_path: '/nowhere/main.jsonl', cwd: root, hook_event_name: 'SubagentStop',
    stop_hook_active: false, agent_id: 'a1', agent_type: 'sl-builder', agent_transcript_path: path, last_assistant_message: 'done',
  }
  const ran = spawnSync(process.execPath, [join(root, '.saen', 'agent-runs.mjs')], { cwd: root, input: JSON.stringify(input), encoding: 'utf8', timeout: 20000 })
  expect(ran.status, ran.stderr).toBe(0)
  const text = readFileSync(join(root, '.saen', 'agent-runs.jsonl'), 'utf8').trim()
  return JSON.parse(text)
}

describe('112.7 DW-2: the story comes from the agent\'s own brief first', () => {
  it('two builders of one lead session get their own stories (a Story: line, a STORY file name)', () => {
    const one = run('Build it.\nStory: 112.7\nStage: build\n')
    const two = run('Read docs/epics/112-x/stories/STORY-112.9a-name.md and build it.')
    expect(one.story).toBe('112.7')
    expect(two.story).toBe('112.9a')
    expect(one.stage).toBe('build')
  })

  it('the transcript branch and cwd count only when the brief names none, and keep the letter', () => {
    expect(run('Build it.', { cwd: '/w', gitBranch: 'story/17.27a-x' }).story).toBe('17.27a')
    expect(run('Story: 3.1', { cwd: '/w', gitBranch: 'story/17.27a-x' }).story).toBe('3.1')
    expect(run('Build it.', LEAD).story).toBeUndefined()
  })

  it('break-it: a Story: line in a code block is skipped; two letters are no letter', () => {
    expect(run('```\nStory: 9.9\n```\nStory: 4.5\n').story).toBe('4.5')
    expect(run('Story: 17.27ab').story).toBe('17.27')
  })

  it('break-it: STORY-112.10 beside STORY-112.1 are two ids', () => {
    const line = run('STORY-112.10-a.md then STORY-112.1-b.md')
    expect(line.story).toBe('112.10')
    expect(line.stories).toBe(2)
  })

  it('break-it: a brief over its size limit names nothing; the branch is used', () => {
    expect(run(`Story: 9.9\n${'x'.repeat(250_000)}`, { cwd: '/w', gitBranch: 'story/2.2-x' }).story).toBe('2.2')
  })
})

describe('112.7 DW-3: a brief with more than one story labels the first and counts all', () => {
  it('stories is the number of different ids; the first one is the label', () => {
    const line = run('Do STORY-5.1-a.md first, then STORY-5.2-b.md and story 5.3.')
    expect(line.story).toBe('5.1')
    expect(line.stories).toBe(3)
  })

  it('one story leaves `stories` out', () => {
    expect('stories' in run('Story: 5.1')).toBe(false)
  })
})
