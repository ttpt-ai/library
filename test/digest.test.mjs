import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalize, digest, DIGEST_PATTERN } from '../src/digest.mjs';

test('1: NFC normalisation — composed and decomposed forms digest the same', () => {
  const composed = 'café\n';
  const decomposed = 'café\n';
  assert.equal(canonicalize(decomposed), composed);
  assert.equal(digest(composed), digest(decomposed));
});

test('1: strict UTF-8 — invalid bytes throw', () => {
  assert.throws(() => canonicalize(Buffer.from([0x61, 0xff, 0x62])));
});

test('1: a leading BOM is kept, not discarded', () => {
  const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('x\n')]);
  assert.equal(canonicalize(withBom), '﻿x\n');
  assert.notEqual(digest(withBom), digest('x\n'));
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
