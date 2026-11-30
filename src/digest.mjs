// Canonicalisation and SHA-256 for documents.
//
// The steps below are a public contract: an independent implementation that
// disagrees about any of them produces different digests for the same
// document, and then no citation verifies anywhere. Changing them is a
// breaking change to every digest in existence.
//
//   1. decode as UTF-8, normalise to Unicode NFC
//   2. CRLF and CR -> LF
//   3. strip trailing whitespace from every line
//   4. collapse three or more consecutive blank lines to two
//   5. strip leading and trailing blank lines from the whole file
//   6. ensure exactly one trailing LF
//
// Precise definitions:
//   - Step 1 decodes strictly (invalid UTF-8 is an error) and keeps a leading
//     byte-order mark as U+FEFF rather than discarding it.
//   - "Whitespace" in step 3 means U+0020 SPACE and U+0009 TAB only.
//   - A "blank line" is a line that is empty after step 3.
//   - Anchor markers (<!-- a:... -->) are part of the document and are digested.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function canonicalize(input) {
  let text = typeof input === 'string' ? input : decoder.decode(input);
  text = text.normalize('NFC');                       // 1
  text = text.replace(/\r\n?/g, '\n');                // 2
  text = text.replace(/[ \t]+$/gm, '');               // 3
  text = text.replace(/\n{4,}/g, '\n\n\n');           // 4: 3+ blank lines = 4+ LFs in a row
  text = text.replace(/^\n+/, '').replace(/\n+$/, ''); // 5
  return text + '\n';                                 // 6
}

export function digest(input) {
  const hex = createHash('sha256').update(canonicalize(input), 'utf8').digest('hex');
  return `sha256:${hex}`;
}

export async function digestFile(path) {
  return digest(await readFile(path));
}

export const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
