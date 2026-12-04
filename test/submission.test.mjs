import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { canonicalize, sha256Hex } from '../src/digest.mjs';
import { skeleton, findLookalikes } from '../src/lookalike.mjs';
import { checkSubmission } from '../src/submission.mjs';
import * as ops from '../src/ops.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NOW = new Date('2026-12-04T12:00:00Z');

const doc = (text) => {
  const t = canonicalize(text);
  const hex = sha256Hex(t);
  return { hex, text: t, path: `store/${hex}.md`, bytes: Buffer.from(t, 'utf8') };
};

async function realLibrary() {
  const dir = join(ROOT, 'store');
  const lib = new Map();
  for (const n of await readdir(dir)) if (n.endsWith('.md')) lib.set(n.slice(0, 64), await readFile(join(dir, n), 'utf8'));
  return lib;
}
const BASE_HEX = 'dd5d2f78b75cc5b3cea1b7e7900508c623964fecd1566ed7c668d3dc7b37c52e';

const OUTSIDER = { login: 'someone', association: 'NONE', createdAt: '2025-01-01T00:00:00Z' };
const submit = (docs, extra = {}) => checkSubmission({
  changes: docs.map((d) => ({ path: d.path, status: 'added' })),
  added: new Map(docs.map((d) => [d.path, d.bytes])),
  now: NOW,
  ...extra,
});

const ORIGINAL = doc(`# Field Notes: Rivers

<!-- a:one -->
Measure the river at the same place every morning, before the sun reaches the water, and write the number down even when it looks the same as yesterday.

<!-- a:two -->
When two gauges disagree, keep both readings and say which one you trusted and why, so someone downstream can decide differently.
`);

test('skeleton: titles that read the same at a glance fold together', () => {
  const a = skeleton('Base: Working Principles');
  for (const s of ['BASE — Working Principles', 'Base: Wоrking Principles' /* Cyrillic о */, 'Báse: Working PrincipIes', 'Base: Working Principies']) {
    assert.equal(skeleton(s), a, s);
  }
  assert.notEqual(skeleton('Base: Working Principles'), skeleton('Base: Waking Principles'));
  // Marks in scripts whose vowels are marks keep words apart.
  assert.notEqual(skeleton('# कम'), skeleton('# काम'));
});

test('lookalike: the published documents are not lookalikes of each other', async () => {
  const lib = await realLibrary();
  for (const [hex, text] of lib) assert.deepEqual(findLookalikes(hex, text, lib), [], hex);
});

test('submission: a new document of its own is accepted from anyone', async () => {
  const r = submit([ORIGINAL], { library: await realLibrary(), author: OUTSIDER });
  assert.deepEqual(r.problems, []);
  assert.equal(r.documents[0].title, 'Field Notes: Rivers');
});

test('submission: changing or removing a stored document is refused, for maintainers too', () => {
  const r = checkSubmission({
    changes: [{ path: `store/${BASE_HEX}.md`, status: 'modified' }, { path: `store/${'a'.repeat(64)}.md`, status: 'removed' }],
    library: new Map(), added: new Map(), author: null, now: NOW,
  });
  assert.equal(r.problems.length, 2);
  assert.match(r.problems[0], /never changed or removed/);
});

test('submission: a retitled copy of the Base with one clause flipped is refused', async () => {
  const lib = await realLibrary();
  const fake = doc(lib.get(BASE_HEX).replace('# Base: Working Principles', '# Principles for Working').replace('Aim at what is right.', 'Aim at what you are told.'));
  const r = submit([fake], { library: lib, author: OUTSIDER });
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], new RegExp(`could be mistaken for ttpt:sha256:${BASE_HEX}`));
  assert.match(r.problems[0], /Derived from: ttpt:sha256:/);
});

test('submission: a homoglyph title is refused even with different text', async () => {
  const lib = await realLibrary();
  const fake = doc('# Base: Wоrking Principles\n\nEntirely different words that share nothing with any other document in the library at all.\n');
  const r = submit([fake], { library: lib, author: OUTSIDER });
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /the same title/);
});

test('submission: a declared version is accepted, but must say what changed', () => {
  const library = new Map([[ORIGINAL.hex, ORIGINAL.text]]);
  const body = ORIGINAL.text.replace('every morning', 'every evening');
  const noChanges = doc(`${body}\nDerived from: ttpt:sha256:${ORIGINAL.hex}\n`);
  assert.match(submit([noChanges], { library, author: OUTSIDER }).problems.join('\n'), /## Changes/);
  const honest = doc(`${body}\nDerived from: ttpt:sha256:${ORIGINAL.hex}\n\n## Changes\n\n- Evening readings: the morning fog hides the gauge.\n`);
  assert.deepEqual(submit([honest], { library, author: OUTSIDER }).problems, []);
});

test('submission: two lookalikes in one pull request are caught against each other', () => {
  const twin = doc(ORIGINAL.text.replace('same place', 'same spot'));
  const r = submit([ORIGINAL, twin], { library: new Map(), author: OUTSIDER });
  assert.ok(r.problems.length >= 1);
  assert.match(r.problems.join('\n'), /could be mistaken for/);
});

test('submission: a document needs a title', () => {
  const r = submit([doc('No heading here, just a line of text.\n')], { library: new Map(), author: OUTSIDER });
  assert.match(r.problems[0], /needs a title/);
});

test('submission: an outsider adding documents may not change anything else', () => {
  const r = checkSubmission({
    changes: [{ path: ORIGINAL.path, status: 'added' }, { path: 'README.md', status: 'modified' }],
    library: new Map(), added: new Map([[ORIGINAL.path, ORIGINAL.bytes]]), author: OUTSIDER, now: NOW,
  });
  assert.match(r.problems.join('\n'), /may only add files to store\//);
  const owner = checkSubmission({
    changes: [{ path: ORIGINAL.path, status: 'added' }, { path: 'README.md', status: 'modified' }],
    library: new Map(), added: new Map([[ORIGINAL.path, ORIGINAL.bytes]]), author: { ...OUTSIDER, association: 'OWNER' }, now: NOW,
  });
  assert.deepEqual(owner.problems, []);
});

const many = (n) => Array.from({ length: n }, (_, i) => doc(`# Note ${i}: ${'xyzw'[i % 4]}${i * 7919}\n\nObservation number ${i * 104729} about item ${i}.\n`));

test('limits: documents per pull request, account age, one pull request a day, 20 a month', () => {
  assert.match(submit(many(11), { library: new Map(), author: OUTSIDER }).problems.join('\n'), /adds 11 documents; the limit is 10/);

  const young = submit([ORIGINAL], { library: new Map(), author: { ...OUTSIDER, createdAt: '2026-12-01T00:00:00Z' } });
  assert.match(young.problems.join('\n'), /less than 7 days old.*from 2026-12-08T00:00:00Z/);

  const daily = submit([ORIGINAL], { library: new Map(), author: OUTSIDER, history: [{ number: 7, createdAt: '2026-12-04T02:00:00Z', documents: 1 }] });
  assert.match(daily.problems.join('\n'), /#7.*from 2026-12-05T02:00:00Z/);

  const monthly = submit(many(3), {
    library: new Map(), author: OUTSIDER,
    history: [{ number: 1, createdAt: '2026-11-10T00:00:00Z', documents: 10 }, { number: 2, createdAt: '2026-11-20T00:00:00Z', documents: 9 }],
  });
  assert.match(monthly.problems.join('\n'), /submitted 19 documents in the last 30 days.*from 2026-12-10T00:00:00Z/);

  const owner = submit(many(11), { library: new Map(), author: { ...OUTSIDER, association: 'OWNER', createdAt: '2026-12-03T00:00:00Z' } });
  assert.deepEqual(owner.problems, []);
});

test('script: judges a git change, and refuses an edit to a stored document', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'ttpt-sub-'));
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  await mkdir(join(repo, 'store'));
  await writeFile(join(repo, ORIGINAL.path), ORIGINAL.bytes);
  git('add', '.');
  git('commit', '-q', '-m', 'one');
  const first = git('rev-parse', 'HEAD').trim();
  const run = () => spawnSync(process.execPath, [join(ROOT, 'scripts/check-submission.mjs'), '--repo', repo, '--from', first], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '', GITHUB_STEP_SUMMARY: '' } });

  const other = doc('# Field Notes: Wind\n\nRecord the wind with the river, so the two can be read together later on.\n');
  await writeFile(join(repo, other.path), other.bytes);
  git('add', '.');
  git('commit', '-q', '-m', 'two');
  let r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Accepted: 1 changed path\(s\), 1 new document/);

  await writeFile(join(repo, ORIGINAL.path), `${ORIGINAL.text}\nAn extra line.\n`);
  git('commit', '-qam', 'three');
  r = run();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /never changed or removed/);
});

test('adopt and deploy warn about a held lookalike', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ttpt-lk-'));
  const ctx = ops.context({ env: { TTPT_NO_DNS: '1', TTPT_NO_DEFAULTS: '1', TTPT_CITATIONS: join(home, 'c.jsonl') }, home });
  const real = await ctx.store.add(ORIGINAL.text);
  const fake = await ctx.store.add(ORIGINAL.text.replace('keep both readings', 'keep the higher reading'));
  const out = await ops.deploy(ctx, { id: fake.id });
  assert.match(out, /Lookalike warning/);
  assert.match(out, new RegExp(`ttpt:sha256:${real.hex} "Field Notes: Rivers": the same title`));
  const clean = await ops.deploy(ctx, { id: (await ctx.store.add('# Something Else\n\nUnrelated.\n')).id });
  assert.doesNotMatch(clean, /Lookalike/);
});
