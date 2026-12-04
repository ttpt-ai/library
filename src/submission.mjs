// The rules for adding documents to a public library repository.
//
// Anyone may add a document. No one may change or remove one: a changed
// document is a new document with a new ID. A new document may not pass
// itself off as an existing one. And no single account may add documents
// faster than a legitimate author would, since volume from one source
// clutters the library for everyone else.
//
// Every refusal says what rule was met and what to do, including when the
// author can submit again. A refused document can still be hosted anywhere
// else and reach agents by its ID; these rules decide only what this library
// holds.

import { storedFileProblems } from './digest.mjs';
import { checkDerived, lineageOf } from './derive.mjs';
import { findLookalikes, describeLookalike, headingOf } from './lookalike.mjs';

export const LIMITS = Object.freeze({
  documentsPerPullRequest: 10,
  hoursBetweenPullRequests: 24,
  documentsPer30Days: 20,
  minimumAccountAgeDays: 7,
});

const MAINTAINER = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const STORE_FILE = /^store\/([^/]+)$/;
const DAY = 24 * 3600 * 1000;
const when = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * @param {object} a
 * @param {Array<{path: string, status: 'added'|'modified'|'removed'}>} a.changes every changed path
 * @param {Map<string, string>} a.library hex → text of the documents already in the library
 * @param {Map<string, Buffer>} a.added path → bytes of each added file under store/
 * @param {{login: string, association: string, createdAt: string}|null} a.author
 *   the pull request's author; null for a push, which only maintainers can make
 * @param {Array<{number: number, createdAt: string, documents: number}>} a.history
 *   the author's other open or merged pull requests that added documents, from the last 30 days
 * @returns {{problems: string[], notes: string[], documents: Array<{hex: string, title: string|null}>}}
 */
export function checkSubmission({ changes, library, added, author = null, history = [], now = new Date(), limits = LIMITS }) {
  const problems = [];
  const notes = [];
  const outsider = author !== null && !MAINTAINER.has(author.association);

  // 1. Append-only.
  for (const c of changes) {
    if (!c.path.startsWith('store/') || c.status === 'added') continue;
    problems.push(`${c.path}: documents in store/ are never changed or removed. A changed document is a new document with a new ID; add it as a new file, with "Derived from:" naming this one.`);
  }

  const storeAdds = changes.filter((c) => c.status === 'added' && c.path.startsWith('store/'));
  if (outsider && storeAdds.length && changes.some((c) => !c.path.startsWith('store/'))) {
    problems.push('A pull request that adds documents may only add files to store/. Put other changes in a pull request of their own.');
  }

  // 2. Each new document: a valid stored file with a title.
  const fresh = new Map();
  for (const c of storeAdds) {
    const m = STORE_FILE.exec(c.path);
    if (!m) {
      problems.push(`${c.path}: store/ holds files only, no folders.`);
      continue;
    }
    const bytes = added.get(c.path);
    const bad = bytes ? storedFileProblems(m[1], bytes) : ['could not be read'];
    if (bad.length) {
      problems.push(`${c.path}: ${bad.join('; ')}.`);
      continue;
    }
    const text = bytes.toString('utf8');
    if (headingOf(text) === null) {
      problems.push(`${c.path}: a document in the library needs a title, its first line "# <title>", so it can be told apart from others.`);
      continue;
    }
    fresh.set(m[1].slice(0, 64), text);
  }

  // 3. No lookalikes; declared versions must say what they changed.
  const pool = new Map([...library, ...fresh]);
  for (const [hex, text] of fresh) {
    const name = `store/${hex}.md`;
    for (const l of findLookalikes(hex, text, pool)) {
      problems.push(`${name} "${headingOf(text)}" could be mistaken for ${describeLookalike(l)}. If it is a version of that document, add the line "Derived from: ttpt:sha256:${l.hex}" and a "## Changes" section saying what changed and why. If it is not, give it a title and text of its own.`);
    }
    const parent = lineageOf(text);
    if (parent && pool.has(parent)) {
      for (const p of checkDerived(text, parent, pool.get(parent))) problems.push(`${name}: as a version of ttpt:sha256:${parent}, ${p}.`);
    } else if (parent) {
      notes.push(`${name} names a parent that is not in this library (ttpt:sha256:${parent}); its lineage was not checked here.`);
    }
  }

  // 4. Volume from one account.
  if (outsider && storeAdds.length) {
    const t = now.getTime();
    if (storeAdds.length > limits.documentsPerPullRequest) {
      problems.push(`This pull request adds ${storeAdds.length} documents; the limit is ${limits.documentsPerPullRequest} per pull request. Split it, one pull request per ${limits.hoursBetweenPullRequests} hours.`);
    }
    const age = (t - Date.parse(author.createdAt)) / DAY;
    if (!(age >= limits.minimumAccountAgeDays)) {
      problems.push(`The account ${author.login} is less than ${limits.minimumAccountAgeDays} days old. Documents from new accounts are accepted from ${when(Date.parse(author.createdAt) + limits.minimumAccountAgeDays * DAY)}.`);
    }
    const gap = limits.hoursBetweenPullRequests * 3600 * 1000;
    const recent = history.filter((h) => h.documents > 0 && t - Date.parse(h.createdAt) < gap);
    if (recent.length) {
      const last = Math.max(...recent.map((h) => Date.parse(h.createdAt)));
      problems.push(`${author.login} opened another pull request adding documents (#${recent.map((h) => h.number).join(', #')}) within the last ${limits.hoursBetweenPullRequests} hours. One per ${limits.hoursBetweenPullRequests} hours; the next can be opened from ${when(last + gap)}.`);
    }
    const window = history.filter((h) => h.documents > 0 && t - Date.parse(h.createdAt) < 30 * DAY)
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    let total = window.reduce((n, h) => n + h.documents, 0) + storeAdds.length;
    if (total > limits.documentsPer30Days) {
      const submitted = total - storeAdds.length;
      let free = t;
      for (const h of window) {
        if (total <= limits.documentsPer30Days) break;
        total -= h.documents;
        free = Date.parse(h.createdAt) + 30 * DAY;
      }
      problems.push(`${author.login} has submitted ${submitted} documents in the last 30 days; with these ${storeAdds.length} that exceeds ${limits.documentsPer30Days}. These can be submitted from ${when(free)}.`);
    }
  }

  return { problems, notes, documents: [...fresh].map(([hex, text]) => ({ hex, title: headingOf(text) })) };
}
