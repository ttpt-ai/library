// References between documents, derivation lines, and the thought path.
//
// A document names another by its full ID. A reference definition gives it a
// label for use in derivation lines:
//   [upper]: ttpt:sha256:<hex>
// A derivation line names a clause here and the clauses it rests on:
//   - p.4 ← [upper]#decline, [upper]#channel — gloss
//   - #starts ← [upper]#difference, #copies — gloss   (no label = this document)

import { parseAnchors, plain } from './anchors.mjs';
import { idOf, TtptError } from './store.mjs';

const ID_G = /ttpt:sha256:([0-9a-f]{64})/g;
const DEF = /^\[([^\]]+)\]:\s*ttpt:sha256:([0-9a-f]{64})\s*$/;
const DERIV = /^\s*[-*]\s+#?([A-Za-z0-9._-]+)\s*←\s*(.+?)\s*$/;
const SOURCE = /^(?:\[([^\]]+)\])?#([A-Za-z0-9._-]+)$/;

/** Every document ID named in the text, in order of first mention. */
export function referencedIds(text) {
  return [...new Set([...text.matchAll(ID_G)].map((m) => m[1]))];
}

/** @returns {Map<string, string>} label → hex */
export function referenceDefs(text) {
  const defs = new Map();
  for (const line of text.split('\n')) {
    const m = DEF.exec(line.trim());
    if (m) defs.set(m[1], m[2]);
  }
  return defs;
}

/** The document's title: its first level-1 heading. */
export function titleOf(text) {
  const m = /^#\s+(.+)$/m.exec(text);
  return m ? m[1].trim() : '(untitled)';
}

/**
 * @returns {Map<string, {sources: Array<{label: string|null, anchor: string}>, gloss: string, line: number}>}
 */
export function derivations(text) {
  const out = new Map();
  text.split('\n').forEach((line, i) => {
    const m = DERIV.exec(line);
    if (!m) return;
    const [body, gloss = ''] = m[2].split(/\s+—\s+/, 2);
    const sources = body.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
      const sm = SOURCE.exec(s);
      if (!sm) throw new TtptError(`line ${i + 1}: cannot read source ${JSON.stringify(s)}`);
      return { label: sm[1] ?? null, anchor: sm[2] };
    });
    if (out.has(m[1])) throw new TtptError(`line ${i + 1}: a second derivation line for "${m[1]}"`);
    out.set(m[1], { sources, gloss: gloss.trim(), line: i + 1 });
  });
  return out;
}

/** Split ttpt:sha256:<hex>#anchor. */
export function parseAddress(s) {
  const m = /^(?:ttpt:)?(?:sha256:)?([0-9a-f]{64})#([A-Za-z0-9._-]+)$/.exec(String(s ?? '').trim());
  if (!m) throw new TtptError(`not a clause address: ${JSON.stringify(s)} (expected ttpt:sha256:<hex>#<anchor>)`);
  return { hex: m[1], anchor: m[2] };
}

/**
 * Check a document's references: every label used is defined, every anchor it
 * derives from exists, and every clause it derives exists here.
 * @param {string} text
 * @param {(hex: string) => Promise<string>} load  text of another document
 * @returns {Promise<string[]>} problems
 */
export async function checkReferences(text, load) {
  const problems = [];
  const here = parseAnchors(text);
  const defs = referenceDefs(text);
  const cache = new Map();
  const anchorsOf = async (hex) => {
    if (!cache.has(hex)) cache.set(hex, parseAnchors(await load(hex)));
    return cache.get(hex);
  };
  for (const [clause, { sources, line }] of derivations(text)) {
    if (!here.has(clause)) problems.push(`line ${line}: derives "${clause}", which is not an anchor in this document`);
    for (const { label, anchor } of sources) {
      if (label === null) {
        if (!here.has(anchor)) problems.push(`line ${line}: #${anchor} is not an anchor in this document`);
        continue;
      }
      const hex = defs.get(label);
      if (!hex) {
        problems.push(`line ${line}: [${label}] has no reference definition`);
        continue;
      }
      let anchors;
      try {
        anchors = await anchorsOf(hex);
      } catch (err) {
        problems.push(`line ${line}: [${label}] ${idOf(hex)} could not be loaded: ${err.message}`);
        continue;
      }
      if (!anchors.has(anchor)) problems.push(`line ${line}: [${label}]#${anchor} is not an anchor in that document`);
    }
  }
  return problems;
}

/**
 * The thought path from a clause: the clause, then each clause it rests on, recursively.
 * @param {string} address  ttpt:sha256:<hex>#anchor
 * @param {(hex: string) => Promise<string>} load
 * @returns {Promise<object>} node: {id, anchor, title, text, how, from: node[], seen?}
 *   how is the gloss of the derivation line: how this clause follows from those in `from`.
 */
export async function path(address, load) {
  const { hex, anchor } = parseAddress(address);
  const visited = new Set();
  const walk = async (hex, anchor) => {
    const key = `${hex}#${anchor}`;
    const doc = await load(hex);
    const clause = parseAnchors(doc).get(anchor);
    if (!clause) throw new TtptError(`${idOf(hex)} has no anchor "${anchor}"`);
    const node = { id: idOf(hex), anchor, title: titleOf(doc), text: clause.text, how: '', from: [] };
    if (visited.has(key)) return { ...node, seen: true };
    visited.add(key);
    const d = derivations(doc).get(anchor);
    if (!d) return node;
    node.how = d.gloss;
    const defs = referenceDefs(doc);
    for (const s of d.sources) {
      const target = s.label === null ? hex : defs.get(s.label);
      if (!target) throw new TtptError(`${idOf(hex)}: [${s.label}] has no reference definition`);
      node.from.push(await walk(target, s.anchor));
    }
    return node;
  };
  return walk(hex, anchor);
}

export { plain };
