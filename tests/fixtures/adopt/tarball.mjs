/**
 * tarball.mjs — builds gzip'd tar files in memory for the adopt tests (story 118.11): the shape `npm pack` writes
 * (ustar headers, entries under package/, a pax header for a path over 100 bytes), and the bad shapes the readers
 * refuse (links, devices, paths outside package/, a wrong checksum).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { gzipSync } from 'node:zlib'

const octal = (n, width) => `${n.toString(8).padStart(width - 1, '0')}\0`

/** One 512-byte header. `type` is a tar type letter; `badSum` writes a wrong checksum. */
function header(name, size, type, { linkname = '', badSum = false } = {}) {
  const h = Buffer.alloc(512)
  h.write(name, 0, 100, 'utf8')
  h.write(octal(0o644, 8), 100)
  h.write(octal(0, 8), 108)
  h.write(octal(0, 8), 116)
  h.write(octal(size, 12), 124)
  h.write(octal(0, 12), 136)
  h.write('        ', 148)
  h.write(type, 156)
  h.write(linkname, 157, 100)
  h.write('ustar\0', 257)
  h.write('00', 263)
  let sum = 0
  for (const b of h) sum += b
  h.write(`${(badSum ? sum + 1 : sum).toString(8).padStart(6, '0')}\0 `, 148)
  return h
}
const pad = (data) => Buffer.concat([data, Buffer.alloc((512 - (data.length % 512)) % 512)])

/** A pax record "<len> key=value\n" (its length counts itself). */
function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`
  let length = Buffer.byteLength(body) + 1
  while (String(length).length + Buffer.byteLength(body) !== length) length++
  return `${length}${body}`
}

/**
 * A tarball of `entries`: [{ path, data, type ('0' file, '5' folder, '2' link, '1' hard link, '3' device), linkname,
 * badSum }]. A path over 100 bytes gets a pax header, as npm writes one. `gzip: false` gives the bare tar.
 */
export function tarball(entries, { gzip = true } = {}) {
  const parts = []
  for (const { path, data = '', type = '0', linkname, badSum } of entries) {
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data)
    let name = path
    if (Buffer.byteLength(path) > 100) {
      const pax = Buffer.from(paxRecord('path', path))
      parts.push(header('PaxHeader/long', pax.length, 'x'), pad(pax))
      name = path.slice(0, 100)
    }
    const size = type === '0' ? bytes.length : 0
    parts.push(header(name, size, type, { linkname, badSum }))
    if (size) parts.push(pad(bytes))
  }
  parts.push(Buffer.alloc(1024))
  const tar = Buffer.concat(parts)
  return gzip ? gzipSync(tar) : tar
}

/** Every file below `dir`, as [rel, bytes], sorted. */
export function filesOf(dir) {
  const out = []
  const walk = (folder) => {
    for (const name of readdirSync(folder).sort()) {
      const abs = join(folder, name)
      if (statSync(abs).isDirectory()) walk(abs)
      else out.push([relative(dir, abs).split('\\').join('/'), readFileSync(abs)])
    }
  }
  walk(dir)
  return out
}

/** The tarball `npm pack` would make of a package holding the kit folder `kitDir`, plus `extra` entries. */
export function kitTarball(kitDir, extra = []) {
  const entries = [{ path: 'package/package.json', data: '{ "name": "saenlabs-kit", "version": "0.0.0" }\n' }]
  for (const [rel, data] of filesOf(kitDir)) entries.push({ path: `package/kit/${rel}`, data })
  return tarball([...entries, ...extra])
}
