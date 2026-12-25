/**
 * no-real-home-end.fixture.mjs: one test file for setup-no-real-home.test.mjs to run in a vitest of its own (its own
 * temp folder): the setup gives the file a temp home, and the end of the file removes it. Not a *.test.mjs: the suite
 * itself does not run it.
 */
import { expect, it } from 'vitest'
import { existsSync } from 'node:fs'

it('has a temp home of the setup while it runs', () => {
  expect(process.env.HOME).toMatch(/kit-test-home-/)
  expect(existsSync(process.env.HOME)).toBe(true)
})
