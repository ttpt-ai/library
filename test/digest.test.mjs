import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  canonicalize, digest, idFor, textProblems, storedFileProblems,
  DIGEST_PATTERN, ID_PATTERN, MAX_BYTES,
} from '../src/digest.mjs';

test('1: NFC normalisation — composed and decomposed forms digest the same', () => {
  const composed = 'café\n';
  const decomposed = 'café\n';
  assert.equal(canonicalize(decomposed), composed);
  assert.equal(digest(composed), digest(decomposed));
});

test('1: strict UTF-8 — invalid bytes throw', () => {
  assert.throws(() => canonicalize(Buffer.from([0x61, 0xff, 0x62])));
});

test('1: a leading BOM is removed, so a re-saved file keeps its ID', () => {
  const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('x\n')]);
  assert.equal(canonicalize(withBom), 'x\n');
  assert.equal(digest(withBom), digest('x\n'));
  assert.equal(canonicalize('﻿x'), 'x\n');
  assert.equal(canonicalize('a﻿b'), 'a﻿b\n'); // only a leading one
});

test('2: CRLF and lone CR become LF', () => {
  assert.equal(canonicalize('a\r\nb\rc\n'), 'a\nb\nc\n');
});

test('3: trailing spaces and tabs are stripped from every line', () => {
  assert.equal(canonicalize('a  \nb\t\t\nc \t \n'), 'a\nb\nc\n');
});

test('3: leading whitespace and non-breaking spaces are untouched', () => {
  assert.equal(canonicalize('  a\nb \n'), '  a\nb \n');
});

test('3 before 4: whitespace-only lines count as blank', () => {
  assert.equal(canonicalize('a\n  \n\t\n \n\nb\n'), 'a\n\n\nb\n');
});

test('4: three or more blank lines collapse to two; two are kept', () => {
  assert.equal(canonicalize('a\n\n\n\n\n\nb\n'), 'a\n\n\nb\n');
  assert.equal(canonicalize('a\n\n\nb\n'), 'a\n\n\nb\n');
  assert.equal(canonicalize('a\n\nb\n'), 'a\n\nb\n');
});

test('5: leading and trailing blank lines are stripped', () => {
  assert.equal(canonicalize('\n\n  \na\n\n\n'), 'a\n');
});

test('6: exactly one trailing LF', () => {
  assert.equal(canonicalize('a'), 'a\n');
  assert.equal(canonicalize('a\n\n'), 'a\n');
  assert.equal(canonicalize(''), '\n');
});

test('trivial edits do not change the digest; real ones do', () => {
  const base = '# Title\n\n1. **Clause.** Text.\n';
  assert.equal(digest(base), digest('\r\n# Title   \r\n\t\r\n1. **Clause.** Text.\r\n\r\n'));
  // Extra blank lines collapse to two, not to one: that is a visible change.
  assert.notEqual(digest(base), digest('# Title\n\n\n\n1. **Clause.** Text.\n'));
  assert.notEqual(digest(base), digest('# Title\n\n1. **Clause.** Text!\n'));
});

test('anchor markers are part of the digest', () => {
  const plain = '1. Clause.\n';
  const marked = '<!-- a:core.1 -->\n1. Clause.\n';
  assert.notEqual(digest(plain), digest(marked));
});

test('digest format and known values (reference: sha256sum over the canonical bytes)', () => {
  assert.match(digest('x'), DIGEST_PATTERN);
  assert.equal(digest('x'), 'sha256:73cb3858a687a8494ca3323053016282f3dad39d42cf62ca4e79dda2aac7d9ac');
  assert.equal(
    digest('\r\n# Title  \r\n\r\n1. **Clause.** Text.'),
    'sha256:d838a1e07c4539b5a42c016ecc9f010f8ca4eab68f0542a5271e0a6d12c3acc2',
  );
});

test('idFor: ttpt:sha256:<hex> of the canonical form', () => {
  assert.equal(idFor('x'), 'ttpt:sha256:73cb3858a687a8494ca3323053016282f3dad39d42cf62ca4e79dda2aac7d9ac');
  assert.match(idFor('anything'), ID_PATTERN);
  assert.equal(idFor('a\r\n'), idFor('a'));
});

test('textProblems: size, control characters, emptiness', () => {
  assert.deepEqual(textProblems('# Fine\n\ttabs are fine\n'), []);
  assert.match(textProblems('bell\u0007\n')[0], /U\+0007/);
  assert.match(textProblems('c1\u0085\n')[0], /U\+0085/);
  assert.match(textProblems('x'.repeat(MAX_BYTES) + '\n')[0], /limit/);
  assert.match(textProblems('\n')[0], /empty/);
});

const stored = (text) => {
  const bytes = Buffer.from(text, 'utf8');
  return [`${createHash('sha256').update(bytes).digest('hex')}.md`, bytes];
};

test('storedFileProblems: a canonical file named by its hash passes', () => {
  assert.deepEqual(storedFileProblems(...stored('# Doc\n\nText.\n')), []);
});

test('storedFileProblems: wrong name, wrong hash, non-canonical, bad UTF-8', () => {
  const [name, bytes] = stored('# Doc\n');
  assert.match(storedFileProblems('doc.md', bytes)[0], /name/);
  assert.match(storedFileProblems(name.toUpperCase(), bytes)[0], /name/);
  assert.match(storedFileProblems(`${'0'.repeat(64)}.md`, bytes).join(), /not its name/);
  assert.match(storedFileProblems(...stored('# Doc\r\n')).join(), /canonical/);
  assert.match(storedFileProblems(...stored('# Doc')).join(), /canonical/);
  assert.match(storedFileProblems(name, Buffer.from([0xff, 0x0a]))[0], /UTF-8/);
});
