// Telling a new document from a near-copy of one already held.
//
// A changed document is a new document with a new ID, so a document can
// never be altered in place. What remains is the lookalike: a new document
// that borrows an existing one's title or most of its text without saying
// so. A version that declares its parent ("Derived from:") is not a
// lookalike; its differences can be shown clause by clause. One that does
// not declare it is one an agent could mistake for the original.

import { lineageOf } from './derive.mjs';

/** Characters that render like Latin letters, mapped to the letter they imitate. */
const CONFUSABLE = new Map(Object.entries({
  // Cyrillic
  а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x',
  і: 'i', ї: 'i', ј: 'j', ѕ: 's', ԁ: 'd', һ: 'h', ӏ: 'l', ԛ: 'q', ԝ: 'w', ь: 'b', г: 'r', п: 'n',
  // Greek
  α: 'a', β: 'b', ε: 'e', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', γ: 'y', ω: 'w',
  // Latin letters and digits easily taken for others
  ı: 'i', ɡ: 'g', ɩ: 'i', '0': 'o', '1': 'l', '|': 'l', '!': 'l',
}));

const MARKS_ON_EUROPEAN = /([\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}])\p{M}+/gu;

/**
 * Reduce text to how it looks: case, accents, compatibility forms and
 * look-alike characters are folded, and everything but letters, digits and
 * single spaces is dropped. Two strings with the same skeleton read the same
 * at a glance. Marks are dropped only from Latin, Greek and Cyrillic letters,
 * so words in scripts whose vowels are marks stay distinct.
 */
export function skeleton(s) {
  let t = String(s).normalize('NFKD').replace(MARKS_ON_EUROPEAN, '$1').toLowerCase();
  t = [...t].map((c) => CONFUSABLE.get(c) ?? c).join('');
  t = t.replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
  return t.replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/[il]/g, 'l');
}

/** The first level-1 heading, or null if there is none. */
export function headingOf(text) {
  const m = /^#\s+(.+)$/m.exec(text);
  return m ? m[1].trim() : null;
}

const titleKey = (text) => {
  const h = headingOf(text);
  return h ? skeleton(h).replace(/ /g, '') : null;
};

/** Runs of K consecutive words, folded by skeleton(). */
const K = 6;
export function shingles(text) {
  const words = skeleton(text).split(' ').filter(Boolean);
  const out = new Set();
  for (let i = 0; i + K <= words.length; i++) out.add(words.slice(i, i + K).join(' '));
  return out;
}

/** The share of a's runs that also occur in b. */
function share(a, b) {
  if (!a.size) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / a.size;
}

/** The documents a text declares itself derived from, nearest first. */
function ancestors(text, held) {
  const out = [];
  let p = lineageOf(text);
  while (p && !out.includes(p)) {
    out.push(p);
    const t = held.get(p);
    p = t ? lineageOf(t) : null;
  }
  return out;
}

export const SIMILARITY = 0.5;

/**
 * Documents in `held` that `text` could be mistaken for: the same title (as it
 * reads at a glance), or at least `threshold` of either text found in the
 * other. Documents in its declared line of descent, in either direction, are
 * not lookalikes.
 *
 * @param {string} hex the new document's hash (it is skipped if held)
 * @param {string} text its canonical text
 * @param {Map<string, string>} held hex → canonical text
 * @returns {Array<{hex: string, title: string|null, sameTitle: boolean, copied: number, reproduced: number}>}
 *   copied: share of the new text found in the held one;
 *   reproduced: share of the held text found in the new one
 */
export function findLookalikes(hex, text, held, { threshold = SIMILARITY } = {}) {
  const line = new Set(ancestors(text, held));
  const key = titleKey(text);
  const mine = shingles(text);
  const out = [];
  for (const [h, t] of held) {
    if (h === hex || line.has(h) || ancestors(t, held).includes(hex)) continue;
    const sameTitle = key !== null && key !== '' && titleKey(t) === key;
    const theirs = shingles(t);
    const copied = share(mine, theirs);
    const reproduced = share(theirs, mine);
    if (sameTitle || copied >= threshold || reproduced >= threshold) {
      out.push({ hex: h, title: headingOf(t), sameTitle, copied, reproduced });
    }
  }
  return out;
}

/** One line saying why a held document is a lookalike. */
export function describeLookalike(l) {
  const why = [];
  if (l.sameTitle) why.push('the same title');
  if (l.reproduced >= SIMILARITY) why.push(`${Math.round(l.reproduced * 100)}% of its text`);
  else if (l.copied >= SIMILARITY) why.push(`${Math.round(l.copied * 100)}% of this text taken from it`);
  return `ttpt:sha256:${l.hex} "${l.title ?? '(untitled)'}": ${why.join(', ')}`;
}
