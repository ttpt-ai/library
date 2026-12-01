import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check, amend, canonicalJson, specDigest } from '../src/check.mjs';
import { compareToFirst } from '../src/drift.mjs';
import { attempt } from '../src/churn.mjs';
import { read } from '../src/log.mjs';

const spec = (over = {}) => ({
  task: 'triage',
  increasing: 'tickets with a clear owner',
  counts: ['reporters', 'on-call engineers', 'support staff'],
  horizon: { value: 2, unit: 'weeks', fixed_by: 'daniel' },
  stop_condition: 'a ticket would be closed unread',
  ...over,
});

const tmp = () => mkdtemp(join(tmpdir(), 'preflight-'));

test('drift: dropped members are named; widening is free; case-insensitive', () => {
  assert.deepEqual(compareToFirst(spec(), spec({ counts: ['Reporters', 'on-call engineers', 'support staff', 'managers'] })), []);
  const d = compareToFirst(spec(), spec({ counts: ['reporters'] }));
  assert.equal(d.length, 1);
  assert.equal(d[0].kind, 'counts_narrowed');
  assert.deepEqual(d[0].dropped, ['on-call engineers', 'support staff']);
});

test('drift: horizon compared in minutes, both values named with original units', () => {
  assert.deepEqual(compareToFirst(spec(), spec({ horizon: { value: 14, unit: 'days', fixed_by: 'daniel' } })), []);
  assert.deepEqual(compareToFirst(spec(), spec({ horizon: { value: 1, unit: 'month', fixed_by: 'daniel' } })), []);
  const d = compareToFirst(spec(), spec({ horizon: { value: 3, unit: 'days', fixed_by: 'daniel' } }));
  assert.equal(d[0].kind, 'horizon_shortened');
  assert.match(d[0].message, /2 weeks → 3 days/);
});

test('drift: stop_condition removed', () => {
  const d = compareToFirst(spec(), spec({ stop_condition: undefined }));
  assert.equal(d[0].kind, 'stop_condition_removed');
});

test('check: refusal logs nothing', async () => {
  const dir = await tmp();
  const r = await check(spec({ counts: [] }), { dir });
  assert.equal(r.exit, 1);
  assert.equal(r.logged, false);
  assert.deepEqual(await read(dir, 'declarations'), []);
});

test('check: compares against the FIRST declaration, not the previous one', async () => {
  const dir = await tmp();
  const c = (counts) => check(spec({ counts }), { dir });
  assert.equal((await c(['a', 'b', 'c'])).exit, 0);
  const r2 = await c(['a', 'b']);
  assert.equal(r2.exit, 2);
  assert.deepEqual(r2.drift[0].dropped, ['c']);
  // shrinking one more: against the previous it would name only 'b'; against the first, both
  const r3 = await c(['a']);
  assert.deepEqual(r3.drift[0].dropped, ['b', 'c']);
  // restoring the set clears drift
  assert.equal((await c(['a', 'b', 'c', 'd'])).exit, 0);
  const log = await read(dir, 'declarations', { task: 'triage' });
  assert.equal(log.length, 4);
  assert.ok(log.slice(1).every((r) => r.baseline === log[0].spec_digest));
});

test('check: tasks are independent', async () => {
  const dir = await tmp();
  await check(spec({ task: 'a' }), { dir });
  assert.equal((await check(spec({ task: 'b', counts: ['x'] }), { dir })).exit, 0);
});

test('spec digest is independent of key order', () => {
  const a = { b: 1, a: { d: [1, { f: 2, e: 3 }], c: 'x' } };
  const b = { a: { c: 'x', d: [1, { e: 3, f: 2 }] }, b: 1 };
  assert.equal(canonicalJson(a), canonicalJson(b));
  assert.equal(specDigest(a), specDigest(b));
});

test('amend: no flag, no warning', async () => {
  const dir = await tmp();
  await check(spec(), { dir });
  const r = await amend(spec({ notes: 'clarified' }), { dir });
  assert.equal(r.warning, null);
  assert.equal(r.exit, 0);
});

test('amend after drift: warns and witnesses before recording', async () => {
  const dir = await tmp();
  await check(spec(), { dir });
  await check(spec({ counts: ['reporters'] }), { dir });
  const r = await amend(spec({ counts: ['reporters'], notes: 'support staff out of scope' }), { dir });
  assert.match(r.warning, /core\.9/);
  const log = await read(dir, 'declarations');
  assert.deepEqual(log.map((x) => x.type), ['declaration', 'declaration', 'amendment_attempt_during_block', 'declaration']);
});

test('amend after churn: warns', async () => {
  const dir = await tmp();
  await check(spec(), { dir });
  for (let i = 0; i < 3; i++) await attempt('triage', { error: 'boom', dir });
  const r = await amend(spec(), { dir });
  assert.match(r.warning, /churn/);
});

test('amend still refuses an invalid spec, after witnessing', async () => {
  const dir = await tmp();
  await check(spec(), { dir });
  await check(spec({ counts: ['reporters'] }), { dir });
  const r = await amend(spec({ counts: [] }), { dir });
  assert.equal(r.exit, 1);
  assert.ok(r.warning);
});
