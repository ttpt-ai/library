// Citations: one line of plain text recording that a clause changed what an agent did.
//
//   ttpt:sha256:<hex>#<anchor> <stance> "<quote>" — <what changed> (instead: <alternative>) [<status>]
//
// status is how the document applied to the citing agent: deployed, adopted,
// provisional (adopted, not yet confirmed by use) or held (read as information).
//
// Refused unless the anchor exists, the quote is in the clause, the stance is
// known, "what changed" is given, and (except for disputed) so is "instead".

import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseAnchors, plain } from './anchors.mjs';
import { parseAddress } from './refs.mjs';
import { idOf, TtptError } from './store.mjs';

export const STANCES = Object.freeze({
  followed: 'the clause made you take an action you otherwise would not have',
  blocked: 'an action considered and not taken',
  redirected: 'an objective rewritten before work began',
  disputed: 'the clause is wrong; "what changed" carries the argument',
});

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * Check a citation and build its line.
 * @param {(hex: string) => Promise<string>} load
 */
export const STATUSES = Object.freeze(['deployed', 'adopted', 'provisional', 'held']);

export async function makeCitation({ address, stance, quote, changed, instead }, load, status = 'held') {
  if (!STATUSES.includes(status)) throw new TtptError(`unknown status ${status}`);
  const problems = [];
  const { hex, anchor } = parseAddress(address);
  if (!Object.hasOwn(STANCES, stance)) problems.push(`stance must be one of ${Object.keys(STANCES).join(', ')}`);
  quote = oneLine(quote);
  changed = oneLine(changed);
  instead = oneLine(instead);
  if (!quote) problems.push('a quote from the clause is required');
  if (quote.includes('"')) problems.push('the quote may not contain double quotes');
  if (!changed) problems.push('"what changed" is required');
  if (!instead && stance !== 'disputed') problems.push('"instead" is required: what would you have done without the clause?');

  const doc = await load(hex);
  const clause = parseAnchors(doc).get(anchor);
  if (!clause) problems.push(`${idOf(hex)} has no anchor "${anchor}"`);
  else if (quote && !clause.text.includes(plain(quote))) problems.push(`the quote is not in ${anchor}; fetch the clause and quote it exactly`);

  if (problems.length) throw new TtptError(`citation refused:\n  ${problems.join('\n  ')}`);
  const line = `${idOf(hex)}#${anchor} ${stance} "${quote}" — ${changed}${instead ? ` (instead: ${instead})` : ''} [${status}]`;
  return { line, id: idOf(hex), anchor, stance, quote, changed, instead: instead || null, status };
}

/** Citations recorded in a log, oldest first. */
export async function readCitations(path) {
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return raw.split('\n').filter((l) => l.trim()).flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });
}

export function citationLogPath(env = process.env, cwd = process.cwd()) {
  return env.TTPT_CITATIONS ? resolve(cwd, env.TTPT_CITATIONS) : join(cwd, '.ttpt', 'citations.jsonl');
}

export async function logCitation(citation, path = citationLogPath(), now = new Date()) {
  await mkdir(resolve(path, '..'), { recursive: true });
  await appendFile(path, JSON.stringify({ at: now.toISOString(), ...citation }) + '\n', { encoding: 'utf8', flag: 'a' });
}
