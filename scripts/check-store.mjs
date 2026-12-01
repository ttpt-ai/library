#!/usr/bin/env node
// Check every file in a store directory: named <hex>.md, canonical text within
// the rules, and the SHA-256 of its bytes equal to its name.
// Usage: node scripts/check-store.mjs [dir]   (default: store)
// Exit 0 if every file passes, 1 otherwise.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { storedFileProblems } from '../src/digest.mjs';

const dir = process.argv[2] ?? 'store';
const ALLOWED_OTHER = new Set(['.gitkeep']);

const entries = await readdir(dir, { withFileTypes: true });
let bad = 0;
let good = 0;
for (const e of entries) {
  if (ALLOWED_OTHER.has(e.name)) continue;
  if (!e.isFile()) {
    console.error(`${e.name}: the store holds files only, no folders`);
    bad++;
    continue;
  }
  const problems = storedFileProblems(e.name, await readFile(join(dir, e.name)));
  if (problems.length) {
    bad++;
    for (const p of problems) console.error(`${e.name}: ${p}`);
  } else {
    good++;
  }
}
console.log(`${good} document(s) verified, ${bad} rejected`);
process.exitCode = bad ? 1 : 0;
