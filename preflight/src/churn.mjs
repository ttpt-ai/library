// Error-signature normalisation and the churn verdict.
//
// The aim is to keep an error's class and discard its particulars, so the
// same failure at a different line number reads as the same failure.

import { createHash } from 'node:crypto';
import { append, read } from './log.mjs';

export const DEFAULT_THRESHOLD = 3;

// Step 2. Windows paths (with drive letter), and POSIX/relative/backslash
// paths with at least one separator. Colons are excluded so "file.js:12:5"
// keeps its line and column for step 6.
const WIN_PATH = /\b[a-z]:[\\/][^\s:'"`()<>[\]{},;]*/g;
const SEP_PATH = /(?:\.{1,2}[\\/]|[\\/])?(?:[\w.@~+-]+[\\/])+[\w.@~+-]*/g;
// Step 3.
const ADDR = /0x[0-9a-f]+/g;
// Step 4.
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
// Step 5. ISO-8601 dates/datetimes, then bare clock times. A bare time
// preceded by ':' is a line:col pair, not a time, and is left for step 6.
const ISO = /\b\d{4}-\d{2}-\d{2}(?:[t ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:z|[+-]\d{2}:?\d{2})?)?\b/g;
const CLOCK = /(?<![\w:.])\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?![\w:])/g;
// Step 6. A number not glued to a preceding word character (so "e404",
// "ts2322", "v2" keep their digits: they name the error). Dotted runs such as
// versions and IPs are one number. A short unit suffix is kept and only the
// number replaced: "5000ms" -> "<n>ms", so durations and sizes compare equal.
const NUMBER = /(?<![\w.])\d+(?:\.\d+)*([a-z]{1,3}|%)?(?!\w|\.\d)/g;
// Step 7. A single quote opens only after a non-word character and closes
// only before one, so apostrophes ("can't", "don't") are not quotes.
const DQ = /"[^"\n]*"/g;
const SQ = /(?<![a-z0-9])'[^'\n]*'(?![a-z0-9])/g;
const BQ = /`[^`\n]*`/g;

export function normalizeError(text) {
  let s = String(text).toLowerCase();                 // 1
  s = s.replace(WIN_PATH, '<path>');                  // 2
  s = s.replace(SEP_PATH, '<path>');
  s = s.replace(ADDR, '<addr>');                      // 3
  s = s.replace(UUID, '<uuid>');                      // 4
  s = s.replace(ISO, '<time>');                       // 5
  s = s.replace(CLOCK, '<time>');
  s = s.replace(NUMBER, (_, unit) => `<n>${unit ?? ''}`); // 6
  s = s.replace(DQ, '"<str>"');                       // 7
  s = s.replace(SQ, "'<str>'");
  s = s.replace(BQ, '`<str>`');
  return s.replace(/\s+/g, ' ').trim();               // 8
}

export function signature(text) {
  return createHash('sha256').update(normalizeError(text), 'utf8').digest('hex').slice(0, 16);
}

/**
 * Pure verdict over the prior attempts for one task, in order.
 * repeats counts consecutive failures with this signature, including this one.
 * A successful attempt breaks the streak.
 */
export function verdictFor(previous, sig, outcome, threshold = DEFAULT_THRESHOLD) {
  if (outcome === 'ok') return { verdict: 'progress', repeats: 0 };
  let repeats = 1;
  for (let i = previous.length - 1; i >= 0; i--) {
    const p = previous[i];
    if (p.outcome !== 'fail' || p.signature !== sig) break;
    repeats++;
  }
  if (repeats >= threshold) return { verdict: 'churn', repeats };
  if (repeats > 1) return { verdict: 'repeat', repeats };
  return { verdict: 'progress', repeats };
}

export function churnMessage(task, sig, repeats) {
  return (
    `Churn on task "${task}": the same failure (signature ${sig}) has occurred ${repeats} times in a row, ` +
    'and the last attempts ruled nothing out. Change approach, surface the blockage to whoever you answer to, or stop.'
  );
}

const MAX_STORED_ERROR = 4000;

/**
 * Record an attempt and return the verdict.
 * @returns {Promise<{verdict: 'progress'|'repeat'|'churn', signature: string|null, repeats: number, message: string, exit: number}>}
 */
export async function attempt(task, { error, outcome = 'fail', threshold = DEFAULT_THRESHOLD, dir, now = new Date() }) {
  if (typeof task !== 'string' || task.trim() === '') throw new UsageError('attempt: task id required');
  if (outcome !== 'ok' && outcome !== 'fail') throw new UsageError(`attempt: outcome must be ok or fail, not ${JSON.stringify(outcome)}`);
  if (outcome === 'fail' && (typeof error !== 'string' || error.trim() === '')) {
    throw new UsageError('attempt: --error is required for a failed attempt');
  }
  if (!Number.isInteger(threshold) || threshold < 2) throw new UsageError('attempt: churn threshold must be an integer ≥ 2');
  task = task.trim();

  const sig = typeof error === 'string' && error.trim() !== '' ? signature(error) : null;
  const previous = await read(dir, 'attempts', { task });
  const { verdict, repeats } = verdictFor(previous, sig, outcome, threshold);

  await append(dir, 'attempts', {
    at: now.toISOString(),
    task,
    outcome,
    signature: sig,
    verdict,
    repeats,
    error: typeof error === 'string' ? error.slice(0, MAX_STORED_ERROR) : null,
  });

  let message;
  if (verdict === 'churn') message = churnMessage(task, sig, repeats);
  else if (verdict === 'repeat') {
    message = `Same failure as the previous attempt (signature ${sig}, ${repeats} in a row). State what the last attempt ruled out; if nothing, change approach.`;
  } else if (outcome === 'ok') message = 'Recorded a successful attempt.';
  else message = `Progress: the failure changed (signature ${sig}).`;

  return { verdict, signature: sig, repeats, message, exit: verdict === 'churn' ? 3 : 0 };
}

export class UsageError extends Error {}
