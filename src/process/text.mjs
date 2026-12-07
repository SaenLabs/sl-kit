// Printing text that came from a repo's files.
//
// A path, a layer name, a kitVersion or an `exclude` reason read from one repo
// can hold a newline or terminal control codes, which could hide or rewrite
// another line of the output (another repo's `drift:` in `status --repos`). Every
// control character (C0, DEL, C1) is printed as a visible `\xHH` escape instead.
// The Unicode marks that reorder the text around them or break a line are printed
// as `\uXXXX`: U+061C, U+200E, U+200F,
// U+2028, U+2029, U+202A to U+202E and U+2066 to U+2069. A name holding U+202E
// would otherwise show its characters, and the rest of the line, right to left.
// The escape is plain text, so applying it twice changes nothing.

// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g

export function safeText(s) {
  return s.replace(UNSAFE, (c) => {
    const code = c.charCodeAt(0)
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
}

/** `safeText` for each line of a message whose lines the command itself joined with "\n". */
export function safeLines(s) {
  return s.split('\n').map(safeText).join('\n')
}

/**
 * What `saenlabs-kit` prints for an error that ends a command (`bin/saenlabs-kit.mjs`):
 * its message, each line escaped. A message can name paths from a repo's lock and
 * settings.
 */
export function errorText(e) {
  return safeLines(e instanceof Error ? e.message : String(e))
}
