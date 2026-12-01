import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeError, signature, verdictFor, attempt, UsageError } from '../src/churn.mjs';
import { read } from '../src/log.mjs';

// Realistic error strings. During validation, add strings from real agent logs
// here — the plan asks for tests on errors from your own runs.
const SAME_CLASS = [
  [
    "TypeError: Cannot read properties of undefined (reading 'map')\n    at render (/home/u/app/src/List.tsx:42:17)",
    "TypeError: Cannot read properties of undefined (reading 'map')\n    at render (/home/u/app/src/List.tsx:57:9)",
  ],
  [
    "Error: ENOENT: no such file or directory, open 'C:\\Users\\daniel\\proj\\data\\a.json'",
    "Error: ENOENT: no such file or directory, open 'C:\\Users\\daniel\\proj\\data\\b.json'",
  ],
  [
    'FAILED tests/test_api.py::test_create - AssertionError: assert 500 == 201',
    'FAILED tests/test_api.py::test_create - AssertionError: assert 502 == 201',
  ],
  [
    '2026-11-26T08:14:02Z request 3f2b8c1e-9a4d-4e2b-8f1a-0c9d7e6b5a4f failed after 3012ms',
    '2026-11-27T10:00:59.123+02:00 request 0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d failed after 2998ms',
  ],
  [
    'Segmentation fault at address 0x7ffd5fbff8c8',
    'Segmentation fault at address 0x55d4a3e2b010',
  ],
  [
    'Timeout of 5000ms exceeded at 14:02:11',
    'Timeout of 2000ms exceeded at 09:15:00',
  ],
];

const DIFFERENT_CLASS = [
  ["TypeError: Cannot read properties of undefined (reading 'map')", "ReferenceError: map is not defined"],
  ['error TS2322: Type string is not assignable to type number', 'error TS2304: Cannot find name foo'],
  ['npm ERR! code ERESOLVE', 'npm ERR! code E404'],
];

test('same class, different particulars → same signature', () => {
  for (const [a, b] of SAME_CLASS) {
    assert.equal(signature(a), signature(b), `\n${normalizeError(a)}\n${normalizeError(b)}`);
  }
});

test('different classes → different signatures', () => {
  for (const [a, b] of DIFFERENT_CLASS) assert.notEqual(signature(a), signature(b), `${a} | ${b}`);
});

test('normalisation steps', () => {
  assert.equal(normalizeError('  Error   at /a/b/c.js:12:5  '), 'error at <path>:<n>:<n>');
  assert.equal(normalizeError('at C:\\x\\y.js'), 'at <path>');
  assert.equal(normalizeError('ptr 0xDEADbeef'), 'ptr <addr>');
  assert.equal(normalizeError('id 123e4567-e89b-12d3-a456-426614174000'), 'id <uuid>');
  assert.equal(normalizeError('at 2026-01-02 03:04:05'), 'at <time>');
  assert.equal(normalizeError('took 1.5s, 3 retries'), 'took <n>s, <n> retries');
  assert.equal(normalizeError('exit code 137.'), 'exit code <n>.');
  assert.equal(normalizeError('connect 10.0.0.12 refused, node 20.11.1'), 'connect <n> refused, node <n>');
  assert.equal(normalizeError('hash 3f2b8c1e9a'), 'hash 3f2b8c1e9a'); // not a number with a unit
  assert.equal(normalizeError('expected "foo" got \'bar\''), 'expected "<str>" got \'<str>\'');
  assert.equal(normalizeError("can't find module 'x'"), "can't find module '<str>'");
  assert.equal(normalizeError('error E404 and v2'), 'error e404 and v2'); // not standalone
});

test('signature is 16 hex chars', () => {
  assert.match(signature('x'), /^[0-9a-f]{16}$/);
});

test('verdict: first failure is progress, then repeat, then churn at threshold', () => {
  const f = (signature) => ({ outcome: 'fail', signature });
  assert.deepEqual(verdictFor([], 's', 'fail', 3), { verdict: 'progress', repeats: 1 });
  assert.deepEqual(verdictFor([f('s')], 's', 'fail', 3), { verdict: 'repeat', repeats: 2 });
  assert.deepEqual(verdictFor([f('s'), f('s')], 's', 'fail', 3), { verdict: 'churn', repeats: 3 });
  assert.deepEqual(verdictFor([f('s'), f('s'), f('s')], 's', 'fail', 3), { verdict: 'churn', repeats: 4 });
});

test('verdict: a different signature or a success breaks the streak', () => {
  const f = (signature) => ({ outcome: 'fail', signature });
  assert.equal(verdictFor([f('s'), f('t')], 's', 'fail', 3).verdict, 'progress');
  assert.equal(verdictFor([f('s'), { outcome: 'ok', signature: null }, f('s')], 's', 'fail', 3).verdict, 'repeat');
  assert.deepEqual(verdictFor([f('s'), f('s')], null, 'ok', 3), { verdict: 'progress', repeats: 0 });
});

test('verdict: threshold is configurable', () => {
  const f = { outcome: 'fail', signature: 's' };
  assert.equal(verdictFor([f], 's', 'fail', 2).verdict, 'churn');
});

test('attempt: appends to the log and reaches churn with exit 3', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'preflight-'));
  const e = (line) => `TypeError: x is undefined at /src/a.js:${line}:1`;
  const r1 = await attempt('t1', { error: e(1), dir });
  const r2 = await attempt('t1', { error: e(2), dir });
  const r3 = await attempt('t1', { error: e(3), dir });
  assert.deepEqual([r1.verdict, r2.verdict, r3.verdict], ['progress', 'repeat', 'churn']);
  assert.deepEqual([r1.exit, r2.exit, r3.exit], [0, 0, 3]);
  assert.match(r3.message, /Change approach, surface the blockage/);
  assert.doesNotMatch(r3.message, /retry/i);
  // other tasks are independent
  assert.equal((await attempt('t2', { error: e(4), dir })).verdict, 'progress');
  assert.equal((await read(dir, 'attempts', { task: 't1' })).length, 3);
});

test('attempt: usage errors', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'preflight-'));
  await assert.rejects(attempt('', { error: 'x', dir }), UsageError);
  await assert.rejects(attempt('t', { dir }), UsageError);
  await assert.rejects(attempt('t', { error: 'x', outcome: 'maybe', dir }), UsageError);
  await assert.rejects(attempt('t', { error: 'x', threshold: 1, dir }), UsageError);
  assert.equal((await attempt('t', { outcome: 'ok', dir })).verdict, 'progress');
});
