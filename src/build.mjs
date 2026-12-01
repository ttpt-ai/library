// Build a set of documents that reference each other.
//
// Sources are plain markdown drafts. A placeholder ttpt:[Title] names another
// source by its title (the part of its first heading after "Type: ", or the
// whole heading). anchors.json maps each source file to {anchor: opening words}.
//
// The build orders the sources so every document is hashed after the ones it
// names, replaces placeholders with real IDs, inserts anchor markers, checks
// every derivation line resolves, and stores the results.

import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalize, sha256Hex, textProblems } from './digest.mjs';
import { insertMarkers } from './anchors.mjs';
import { checkReferences, titleOf } from './refs.mjs';
import { idOf, TtptError } from './store.mjs';

const PLACEHOLDER = /ttpt:\[([^\]]+)\]/g;

function shortTitle(title) {
  const i = title.indexOf(': ');
  return i === -1 ? title : title.slice(i + 2);
}

/**
 * @param {string} sourcesDir
 * @param {{store: import('./store.mjs').Store, outDir?: string, load?: (hex) => Promise<string>}} opts
 * @returns {Promise<Array<{file, title, id, hex, names: string[]}>>} in build order
 */
export async function build(sourcesDir, { store, outDir, load }) {
  const files = (await readdir(sourcesDir)).filter((f) => f.endsWith('.md')).sort();
  if (!files.length) throw new TtptError(`${sourcesDir}: no .md sources`);
  let anchorMap = {};
  try {
    anchorMap = JSON.parse(await readFile(join(sourcesDir, 'anchors.json'), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw new TtptError(`anchors.json: ${err.message}`);
  }
  for (const key of Object.keys(anchorMap)) {
    if (!files.includes(key)) throw new TtptError(`anchors.json names ${JSON.stringify(key)}, which is not a source`);
  }

  const sources = new Map(); // short title → source
  for (const file of files) {
    const text = await readFile(join(sourcesDir, file), 'utf8');
    const title = titleOf(text);
    const key = shortTitle(title);
    if (sources.has(key)) throw new TtptError(`two sources share the title "${key}"`);
    const names = [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]))];
    sources.set(key, { file, title, text, names });
  }
  const byTitle = (name) => sources.get(name) ?? [...sources.values()].find((s) => s.title === name);
  for (const s of sources.values()) {
    for (const n of s.names) if (!byTitle(n)) throw new TtptError(`${s.file}: ttpt:[${n}] names no source`);
  }

  // Order: each document after everything it names.
  const order = [];
  const state = new Map();
  const visit = (s, trail) => {
    if (state.get(s) === 'done') return;
    if (state.get(s) === 'active') {
      throw new TtptError(`documents name each other in a cycle: ${[...trail, s.file].join(' → ')}. A document can only carry the IDs of documents that exist before it; mention the later one by name in prose instead.`);
    }
    state.set(s, 'active');
    for (const n of s.names) visit(byTitle(n), [...trail, s.file]);
    state.set(s, 'done');
    order.push(s);
  };
  for (const s of sources.values()) visit(s, []);

  const built = new Map(); // source → {hex, text}
  const loadAny = async (hex) => {
    for (const b of built.values()) if (b.hex === hex) return b.text;
    if (load) return load(hex);
    const t = await store.read(hex);
    if (t === null) throw new TtptError(`${idOf(hex)} not available`);
    return t;
  };
  const results = [];
  for (const s of order) {
    let text = s.text.replace(PLACEHOLDER, (_, n) => idOf(built.get(byTitle(n)).hex));
    text = canonicalize(insertMarkers(text, anchorMap[s.file] ?? {}));
    const problems = [...textProblems(text), ...(await checkReferences(text, loadAny))];
    if (problems.length) throw new TtptError(`${s.file}:\n  ${problems.join('\n  ')}`);
    const hex = sha256Hex(text);
    built.set(s, { hex, text });
    results.push({ file: s.file, title: s.title, hex, id: idOf(hex), names: s.names });
  }

  for (const { hex, text } of built.values()) await store.add(text);
  if (outDir) {
    await mkdir(outDir, { recursive: true });
    for (const { hex, text } of built.values()) await writeFile(join(outDir, `${hex}.md`), text, 'utf8');
  }
  return results;
}
