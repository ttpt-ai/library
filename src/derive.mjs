// Modified versions, and comparing versions.
//
// A document derived from another names its parent and says what it changed:
//
//   Derived from: ttpt:sha256:<parent hex>
//   ...
//   ## Changes
//   - Dropped the third step: ...
//
// The comparison is clause by clause, so anyone adopting a variant can see
// exactly which clauses were removed or reworded, including the cautious ones.

import { parseAnchors } from './anchors.mjs';

const DERIVED = /^Derived from:\s*ttpt:sha256:([0-9a-f]{64})\s*$/m;

export function lineageOf(text) {
  const m = DERIVED.exec(text);
  return m ? m[1] : null;
}

/** The body of the "## Changes" section, or null. */
export function changesSection(text) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^##\s+Changes\s*$/.test(l));
  if (start === -1) return null;
  const body = [];
  for (let i = start + 1; i < lines.length && !/^#{1,2}\s/.test(lines[i]); i++) body.push(lines[i]);
  return body.join('\n').trim();
}

export function checkDerived(text, parentHex, parentText) {
  const problems = [];
  const named = lineageOf(text);
  if (named !== parentHex) {
    problems.push(named
      ? `it names ttpt:sha256:${named} as its parent, not ttpt:sha256:${parentHex}`
      : `add a line "Derived from: ttpt:sha256:${parentHex}"`);
  }
  if (!changesSection(text)) problems.push('add a "## Changes" section listing what you changed from the parent and why');
  if (text.trim() === parentText.trim()) problems.push('it is the same as its parent');
  return problems;
}

/** Clause-level and heading-level differences from a to b. */
export function clauseDiff(a, b) {
  const A = parseAnchors(a);
  const B = parseAnchors(b);
  const headings = (t) => t.split('\n').filter((l) => /^#{1,6}\s/.test(l)).map((l) => l.trim());
  const ha = headings(a);
  const hb = headings(b);
  return {
    removed: [...A].filter(([k]) => !B.has(k)).map(([anchor, c]) => ({ anchor, text: c.text })),
    added: [...B].filter(([k]) => !A.has(k)).map(([anchor, c]) => ({ anchor, text: c.text })),
    changed: [...A].filter(([k, c]) => B.has(k) && B.get(k).text !== c.text)
      .map(([anchor, c]) => ({ anchor, before: c.text, after: B.get(anchor).text })),
    headingsRemoved: ha.filter((h) => !hb.includes(h)),
    headingsAdded: hb.filter((h) => !ha.includes(h)),
  };
}

/** Line diff by longest common subsequence: [{op: ' ' | '-' | '+', line}] */
export function lineDiff(a, b) {
  const x = a.split('\n');
  const y = b.split('\n');
  const n = x.length;
  const m = y.length;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { out.push({ op: ' ', line: x[i] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) out.push({ op: '-', line: x[i++] });
    else out.push({ op: '+', line: y[j++] });
  }
  while (i < n) out.push({ op: '-', line: x[i++] });
  while (j < m) out.push({ op: '+', line: y[j++] });
  return out;
}
