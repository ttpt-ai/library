// Canonical form, IDs, and the text-only rules for documents.
//
// The canonicalisation steps are a public contract: an independent
// implementation that disagrees about any of them produces different IDs for
// the same document. Changing them is a breaking change to every ID.
//
//   1. decode as strict UTF-8, remove a leading byte-order mark, normalise to NFC
//   2. CRLF and CR -> LF
//   3. strip trailing spaces and tabs from every line
//   4. collapse three or more consecutive blank lines to two
//   5. strip leading and trailing blank lines from the whole file
//   6. end with exactly one LF
//
// A document's ID is ttpt:sha256:<hex>, the SHA-256 of its canonical bytes.
// Stored files hold the canonical bytes, so plain `sha256sum` verifies them.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export const MAX_BYTES = 256 * 1024;
export const HEX_PATTERN = /^[0-9a-f]{64}$/;
export const ID_PATTERN = /^ttpt:sha256:([0-9a-f]{64})$/;
export const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
// Control characters other than tab and LF: C0, DEL and C1.
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/;

export function decode(input) {
  return typeof input === 'string' ? input : decoder.decode(input);
}

export function canonicalize(input) {
  let text = decode(input);
  text = text.replace(/^﻿/, '').normalize('NFC'); // 1
  text = text.replace(/\r\n?/g, '\n');                // 2
  text = text.replace(/[ \t]+$/gm, '');               // 3
  text = text.replace(/\n{4,}/g, '\n\n\n');           // 4: 3+ blank lines = 4+ LFs in a row
  text = text.replace(/^\n+/, '').replace(/\n+$/, ''); // 5
  return text + '\n';                                 // 6
}

export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** sha256:<hex> of the canonical form. */
export function digest(input) {
  return `sha256:${sha256Hex(canonicalize(input))}`;
}

/** ttpt:sha256:<hex> of the canonical form. */
export function idFor(input) {
  return `ttpt:sha256:${sha256Hex(canonicalize(input))}`;
}

export async function digestFile(path) {
  return digest(await readFile(path));
}

/** Problems with canonical text as a document, or [] if it is acceptable. */
export function textProblems(canonical) {
  const problems = [];
  const bytes = Buffer.byteLength(canonical, 'utf8');
  if (bytes > MAX_BYTES) problems.push(`${bytes} bytes; the limit is ${MAX_BYTES}`);
  const m = CONTROL.exec(canonical);
  if (m) {
    const code = m[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
    problems.push(`contains control character U+${code}; only tab and line feed are allowed`);
  }
  if (canonical.trim() === '') problems.push('is empty');
  return problems;
}

/**
 * Check a stored file: its name is <hex>.md, its bytes are valid canonical
 * text within the rules, and the SHA-256 of its bytes is the name.
 * @returns {string[]} problems, empty if the file is good
 */
export function storedFileProblems(name, bytes) {
  const m = /^([0-9a-f]{64})\.md$/.exec(name);
  if (!m) return [`name must be <64 lowercase hex>.md`];
  let text;
  try {
    text = decode(bytes);
  } catch {
    return ['is not valid UTF-8'];
  }
  const problems = [];
  if (canonicalize(text) !== text) problems.push('is not in canonical form (run it through `ttpt add`)');
  problems.push(...textProblems(text));
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== m[1]) problems.push(`SHA-256 of its bytes is ${actual}, not its name`);
  return problems;
}
