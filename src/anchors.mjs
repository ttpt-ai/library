// Clause anchors.
//
// A marker is an HTML comment, invisible when the markdown is rendered:
//   <!-- a:name -->
// On a line of its own, it anchors the text from the next line up to the next
// marker or the next heading. At the end of a line (used for list items), it
// anchors that line alone.
//
// Anchor names are letters, digits, '.', '_' and '-'. A name appears once per
// document and is never reused for a different clause.

import { TtptError } from './store.mjs';

const MARKER = /<!--\s*a:([A-Za-z0-9._-]+)\s*-->/;
const MARKER_G = /<!--\s*a:([A-Za-z0-9._-]+)\s*-->/g;
const OWN_LINE = /^\s*<!--\s*a:([A-Za-z0-9._-]+)\s*-->\s*$/;
const HEADING = /^#{1,6}\s/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;

/** Plain text of a clause: markers, list numbering, emphasis and code ticks removed, whitespace collapsed. */
export function plain(raw) {
  return raw
    .split('\n')
    .map((l) => l.replace(MARKER_G, '').replace(LIST_ITEM, '').replace(/^#{1,6}\s+/, ''))
    .join(' ')
    .replace(/\*\*|__|`|\*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** @returns {Map<string, {raw: string, text: string, line: number}>} line is 1-based */
export function parseAnchors(doc) {
  const lines = doc.split('\n');
  const anchors = new Map();
  const put = (name, raw, line) => {
    if (anchors.has(name)) throw new TtptError(`anchor "${name}" appears twice (lines ${anchors.get(name).line} and ${line})`);
    anchors.set(name, { raw, text: plain(raw), line });
  };
  for (let i = 0; i < lines.length; i++) {
    const own = OWN_LINE.exec(lines[i]);
    if (own) {
      const body = [];
      for (let j = i + 1; j < lines.length && !MARKER.test(lines[j]) && !HEADING.test(lines[j]); j++) body.push(lines[j]);
      put(own[1], body.join('\n').trim(), i + 2);
      continue;
    }
    const inline = MARKER.exec(lines[i]);
    if (inline) put(inline[1], lines[i], i + 1);
  }
  return anchors;
}

/**
 * Insert markers into a document, each placed by the opening words of its clause.
 * List items get an end-of-line marker; anything else gets a marker on its own line before it.
 * @param {string} doc
 * @param {Record<string, string>} openings  anchor name → opening words
 */
export function insertMarkers(doc, openings) {
  const lines = doc.split('\n');
  const plainLines = lines.map(plain);
  const before = new Map(); // line index → names
  const after = new Map();
  const errors = [];
  for (const [name, opening] of Object.entries(openings)) {
    if (!/^[A-Za-z0-9._-]+$/.test(name)) {
      errors.push(`"${name}": anchor names are letters, digits, '.', '_' and '-'`);
      continue;
    }
    const want = plain(opening);
    const hits = plainLines.flatMap((p, i) => (p.startsWith(want) && !HEADING.test(lines[i]) ? [i] : []));
    if (hits.length !== 1) {
      errors.push(`"${name}": opening words ${JSON.stringify(opening)} match ${hits.length} lines, need exactly 1`);
      continue;
    }
    const i = hits[0];
    const map = LIST_ITEM.test(lines[i]) ? after : before;
    map.set(i, [...(map.get(i) ?? []), name]);
  }
  if (errors.length) throw new TtptError(`anchors could not be placed:\n  ${errors.join('\n  ')}`);
  const out = [];
  lines.forEach((line, i) => {
    for (const n of before.get(i) ?? []) out.push(`<!-- a:${n} -->`);
    const tail = (after.get(i) ?? []).map((n) => ` <!-- a:${n} -->`).join('');
    out.push(line + tail);
  });
  return out.join('\n');
}
