/**
 * process-kit-story-id.test.mjs: story 112.7, DW-1 and DW-4. One story id pattern, `\d+\.\d+[a-z]?` (contract C5),
 * is exported by `kit/core/.saen/token-sessions.mjs` and every story reader there keeps the letter.
 */
import { describe, expect, it } from 'vitest'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SOURCE = fileURLToPath(new URL('../../kit/core/.saen/token-sessions.mjs', import.meta.url))
const load = () => import(pathToFileURL(SOURCE).href)

describe('112.7 DW-1: STORY_ID and the readers that use it', () => {
  it('exports the pattern text of contract C5', async () => {
    const { STORY_ID } = await load()
    expect(STORY_ID).toBe(String.raw`\d+\.\d+[a-z]?`)
  })

  it('a branch story/17.27a-x gives 17.27a', async () => {
    const { placeOf } = await load()
    expect(placeOf({ brief: '', branch: 'story/17.27a-x', cwd: '/w' }).story).toBe('17.27a')
  })

  it('a file name STORY-17.27A-x.md in the brief gives 17.27a, lower case', async () => {
    const { placeOf } = await load()
    expect(placeOf({ brief: 'Read docs/epics/17-e/stories/STORY-17.27A-x.md', branch: '', cwd: '' }).story).toBe('17.27a')
  })

  it('a Story: line, a cwd folder and a loose id keep the letter', async () => {
    const { placeOf } = await load()
    expect(placeOf({ brief: 'Story: 5.2b\n', branch: '', cwd: '' }).story).toBe('5.2b')
    expect(placeOf({ brief: '', branch: '', cwd: '/x/wt/5.2c-name' }).story).toBe('5.2c')
    expect(placeOf({ brief: 'do story 5.2d now', branch: '', cwd: '' }).story).toBe('5.2d')
  })

  it('break-it: two letters are no letter (17.27ab is 17.27)', async () => {
    const { placeOf, idOf } = await load()
    expect(idOf('17.27ab')).toBe('17.27')
    expect(placeOf({ brief: '', branch: 'story/17.27ab-x', cwd: '' }).story).toBe('17.27')
  })

  it('break-it: 112.10 and 112.1 are two ids, never a prefix of each other', async () => {
    const { placeOf } = await load()
    const r = placeOf({ brief: 'STORY-112.10-a.md and STORY-112.1-b.md', branch: '', cwd: '' })
    expect(r.story).toBe('112.10')
    expect(r.stories).toBe(2)
  })

  it('break-it: a Story: line inside a code block is skipped', async () => {
    const { placeOf } = await load()
    expect(placeOf({ brief: '```\nStory: 9.9\n```\nStory: 3.4\n', branch: '', cwd: '' }).story).toBe('3.4')
  })
})

describe('112.7 DW-4: token-collect.mjs uses the same reader', () => {
  it('imports placeOf from token-sessions.mjs and has no id pattern of its own', async () => {
    const { readFileSync } = await import('node:fs')
    const text = readFileSync(fileURLToPath(new URL('../../kit/core/.saen/token-collect.mjs', import.meta.url)), 'utf8')
    expect(text).toMatch(/import \{[^}]*placeOf[^}]*\} from '\.\/token-sessions\.mjs'/)
    expect(text).not.toMatch(/\\d\+\\\.\\d\+/)
  })
})
