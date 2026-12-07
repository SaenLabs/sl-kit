#!/usr/bin/env node
// compare-kit.mjs: compares this repo's kit/ with another copy of the kit, file by file, by SHA-256.
//
//   node scripts/compare-kit.mjs <other kit dir>
//
// For every file of every layer that kit/kit.json lists, it prints one line:
//   same <sha256> <layer>/<file>
//   DIFFERENT <ours> <theirs> <layer>/<file>
//   MISSING <layer>/<file>          (the other kit has no such file)
// It also checks that kit/kit.json lists exactly the public layers (core, checkpoint, skills, guard), that every
// other field of kit/kit.json equals the other kit's, that kit/ holds no file outside the listed ones, and that the
// other kit lists the same files in each of those layers.
//
// Exit codes: 0 every file is the same; 1 a difference; 2 bad arguments. Node built-ins only.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC_LAYERS = ['core', 'checkpoint', 'skills', 'guard'];
const ours = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'kit');
const args = process.argv.slice(2);
if (args.length !== 1 || !existsSync(join(args[0], 'kit.json'))) {
  console.error('usage: node scripts/compare-kit.mjs <other kit dir>   (a folder holding kit.json)');
  process.exit(2);
}
const theirs = resolve(args[0]);

const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const abs = join(dir, name);
    return statSync(abs).isDirectory() ? walk(abs) : [relative(ours, abs).split('\\').join('/')];
  });

const ourKit = JSON.parse(readFileSync(join(ours, 'kit.json'), 'utf8'));
const theirKit = JSON.parse(readFileSync(join(theirs, 'kit.json'), 'utf8'));
let problems = 0;
const problem = (line) => {
  problems += 1;
  console.log(line);
};

const layers = Object.keys(ourKit.layers);
if (JSON.stringify(layers) !== JSON.stringify(PUBLIC_LAYERS)) {
  problem(`LAYERS kit/kit.json lists ${layers.join(', ')}; expected ${PUBLIC_LAYERS.join(', ')}`);
}
const { layers: _ours, ...ourRest } = ourKit;
const { layers: _theirs, ...theirRest } = theirKit;
if (JSON.stringify(ourRest) !== JSON.stringify(theirRest)) problem('DIFFERENT kit.json (a field other than layers)');

const listed = new Set(['kit.json']);
for (const layer of layers) {
  const files = ourKit.layers[layer].files;
  if (JSON.stringify(files) !== JSON.stringify(theirKit.layers[layer]?.files)) {
    problem(`DIFFERENT kit.json layer ${layer} lists other files`);
  }
  for (const file of files) {
    const rel = `${layer}/${file}`;
    listed.add(rel);
    const other = join(theirs, layer, file);
    if (!existsSync(other)) {
      problem(`MISSING ${rel}`);
      continue;
    }
    const a = sha(join(ours, layer, file));
    const b = sha(other);
    if (a === b) console.log(`same ${a} ${rel}`);
    else problem(`DIFFERENT ${a} ${b} ${rel}`);
  }
}
for (const rel of walk(ours)) if (!listed.has(rel)) problem(`EXTRA kit/${rel} is not listed in kit/kit.json`);

console.log(problems === 0 ? `result: kit/ matches (${listed.size - 1} files)` : `result: ${problems} difference(s)`);
process.exit(problems === 0 ? 0 : 1);
