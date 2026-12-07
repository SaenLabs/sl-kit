#!/usr/bin/env node
// Reads one key from the repo's `.saen/process.json` and prints its value.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins only, so it runs with plain `node` in any repo.
//
//   node .saen/read-process.mjs <key>
//
// <key> is a dotted path, for example `integrationBranch` or `commands.verifyPr`.
// The file is found by walking up from the current folder to the first folder that holds
// `.saen/process.json`, so the reader works from a subfolder of the repo too.
//
// Output: a string value is printed as it is; any other value is printed as JSON. A newline follows.
// Exit codes:
//   0  the value was printed
//   1  the key is missing (stderr names the key)
//   2  no `.saen/process.json` was found, it could not be read, it is not valid JSON, or no key was given
//
// It does not validate the whole file; the process kit check does that. A caller reads an optional key
// with a fallback, and a required key with `|| exit 1`.

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'

const SETTINGS = join('.saen', 'process.json')

function findSettings(start) {
  let dir = resolve(start)
  for (;;) {
    const candidate = join(dir, SETTINGS)
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

function lookup(root, key) {
  let value = root
  for (const part of key.split('.')) {
    if (part === '' || value === null || typeof value !== 'object') return { found: false }
    if (!Object.prototype.hasOwnProperty.call(value, part)) return { found: false }
    value = value[part]
  }
  return { found: true, value }
}

function error(message) {
  process.stderr.write(`read-process: ${message}\n`)
}

// Returns the exit code. Output is written before returning, and the process ends on its own,
// so nothing written to a pipe is cut short by an early exit.
function main(key) {
  if (!key) {
    error('usage: node .saen/read-process.mjs <key>   (for example: commands.verifyPr)')
    return 2
  }

  const file = findSettings(process.cwd())
  if (!file) {
    error(`no .saen/process.json in ${process.cwd()} or any folder above it`)
    return 2
  }

  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    error(`cannot read .saen/process.json at ${file}: ${err.message}`)
    return 2
  }

  let settings
  try {
    settings = JSON.parse(text)
  } catch (err) {
    error(`.saen/process.json at ${file} is not valid JSON: ${err.message}`)
    return 2
  }

  const result = lookup(settings, key)
  if (!result.found) {
    error(`missing key ${key} in .saen/process.json (${file})`)
    return 1
  }

  const value = typeof result.value === 'string' ? result.value : JSON.stringify(result.value)
  process.stdout.write(`${value}\n`)
  return 0
}

process.exitCode = main(process.argv[2])
