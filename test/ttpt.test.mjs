import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Store, parseId, TtptError } from '../src/store.mjs';
import { get, locations, pointerLocations } from '../src/locate.mjs';
import { parseAnchors, insertMarkers, plain } from '../src/anchors.mjs';
import { derivations, referenceDefs, checkReferences, path, parseAddress } from '../src/refs.mjs';
import { makeCitation } from '../src/cite.mjs';
import { publish } from '../src/publish.mjs';
import { build } from '../src/build.mjs';

const tmp = (p = 'ttpt-') => mkdtemp(join(tmpdir(), p));
const NO_NET = { TTPT_NO_DNS: '1', TTPT_NO_DEFAULTS: '1' };

// ---------- store

test('store: add canonicalises, never overwrites, reads back verified', async () => {
  const s = new Store(await tmp());
  const a = await s.add('# Doc\r\n\r\nText.   \r\n');
  assert.equal(a.changed, true);
  assert.equal(a.existed, false);
  assert.match(a.id, /^ttpt:sha256:[0-9a-f]{64}$/);
  const b = await s.add('# Doc\n\nText.\n');
  assert.equal(b.hex, a.hex);
  assert.equal(b.existed, true);
  assert.equal(await s.read(a.hex), '# Doc\n\nText.\n');
  assert.deepEqual(await s.list(), [a.hex]);
});

test('store: rejects non-text; a tampered file is quarantined, not served', async () => {
  const home = await tmp();
  const s = new Store(home);
  await assert.rejects(s.add('bell\u0007\n'), TtptError);
  const { hex } = await s.add('# Doc\n');
  await writeFile(s.path(hex), '# Changed\n');
  assert.equal(await s.read(hex), null);
  assert.equal((await readdir(join(home, 'quarantine'))).length, 1);
});

test('store: verify reports and quarantines bad files', async () => {
  const s = new Store(await tmp());
  await s.add('# One\n');
  await mkdir(s.dir, { recursive: true });
  await writeFile(join(s.dir, `${'0'.repeat(64)}.md`), 'not this\n');
  const r = await s.verify();
  assert.equal(r.good.length, 1);
  assert.equal(r.bad.length, 1);
});

test('parseId accepts the three forms', () => {
  const hex = 'a'.repeat(64);
  for (const s of [`ttpt:sha256:${hex}`, `sha256:${hex}`, hex]) assert.equal(parseId(s), hex);
  assert.throws(() => parseId('ttpt:sha256:abc'), TtptError);
});

// ---------- locate

test('pointer: reads v=ttpt1 TXT records, ignores others and failures', async () => {
  const fake = async () => [['v=ttpt1 https://a/ ', 'https://b/'], ['v=spf1 -all']];
  assert.deepEqual(await pointerLocations(fake), ['https://a/', 'https://b/']);
  assert.deepEqual(await pointerLocations(async () => { throw new Error('ENOTFOUND'); }), []);
});

test('locations: hint, config, dns, defaults, in order, without duplicates', async () => {
  const home = await tmp();
  await writeFile(join(home, 'locations'), '# mine\nhttps://mine/\nhttps://a/\n');
  const resolveTxt = async () => [['v=ttpt1 https://a/ https://library.ttpt.ai/']];
  const r = await locations({ home, hint: 'https://hint/', env: {}, resolveTxt });
  assert.deepEqual(r.map((x) => `${x.from} ${x.location}`), [
    'hint https://hint/',
    'config https://mine/',
    'config https://a/',
    'dns https://library.ttpt.ai/',
    'default https://raw.githubusercontent.com/ttpt-ai/library/main/store/',
    'default https://cdn.jsdelivr.net/gh/ttpt-ai/library@main/store/',
  ]);
});

test('get: fetches from a library directory, checks the hash, saves locally', async () => {
  const lib = await tmp();
  const source = new Store(await tmp());
  const { hex } = await source.add('# Shared\n\nBody.\n');
  await publish(source, lib);

  const home = await tmp();
  await writeFile(join(home, 'locations'), `${lib}\n`);
  const s = new Store(home);
  const r = await get(`ttpt:sha256:${hex}`, { store: s, env: NO_NET });
  assert.equal(r.source, lib);
  assert.equal(await s.read(hex), '# Shared\n\nBody.\n');
  assert.equal((await get(hex, { store: s, env: NO_NET })).source, 'local store');
});

test('get: a tampered copy is rejected and the next location is used', async () => {
  const good = await tmp();
  const bad = await tmp();
  const src = new Store(await tmp());
  const { hex } = await src.add('# Real\n');
  await publish(src, good);
  await writeFile(join(bad, `${hex}.md`), '# Forged\n');

  const home = await tmp();
  await writeFile(join(home, 'locations'), `${bad}\n${good}\n`);
  const r = await get(hex, { store: new Store(home), env: NO_NET });
  assert.equal(r.source, good);
  assert.equal(r.text, '# Real\n');
});

test('get: over HTTP, 404 moves on, and a hint may be a full URL', async () => {
  const src = new Store(await tmp());
  const { hex, text } = await src.add('# Web\n');
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    if (url === `https://two/x/${hex}.md`) return new Response(text, { status: 200 });
    return new Response('nope', { status: 404 });
  };
  const home = await tmp();
  await writeFile(join(home, 'locations'), 'https://one/\nhttps://two/x\n');
  const r = await get(hex, { store: new Store(home), env: NO_NET, fetchImpl });
  assert.equal(r.text, '# Web\n');
  assert.deepEqual(seen, [`https://one/${hex}.md`, `https://two/x/${hex}.md`]);

  const seen2 = [];
  await get(hex, {
    store: new Store(await tmp()), env: NO_NET, hint: `https://h/any/${hex}.md`,
    fetchImpl: async (url) => (seen2.push(url), new Response(text)),
  });
  assert.deepEqual(seen2, [`https://h/any/${hex}.md`]);
});

test('get: not found anywhere names every location tried', async () => {
  const home = await tmp();
  await writeFile(join(home, 'locations'), `${await tmp()}\n`);
  await assert.rejects(get('b'.repeat(64), { store: new Store(home), env: NO_NET }), /not found[\s\S]*not there/);
});

// ---------- anchors

const DOC = `# T: Doc

<!-- a:intro -->
First paragraph,
continued.

Second paragraph, same anchor.
<!-- a:next -->
**Bold lead.** Next one.

## Heading

Outside any anchor.

1.  Item one. <!-- a:i.1 -->
2.  Item **two**. <!-- a:i.2 -->
`;

test('parseAnchors: own-line markers run to the next marker or heading; inline markers anchor their line', () => {
  const a = parseAnchors(DOC);
  assert.deepEqual([...a.keys()], ['intro', 'next', 'i.1', 'i.2']);
  assert.equal(a.get('intro').text, 'First paragraph, continued. Second paragraph, same anchor.');
  assert.equal(a.get('next').text, 'Bold lead. Next one.');
  assert.equal(a.get('i.2').text, 'Item two.');
  assert.throws(() => parseAnchors('<!-- a:x -->\na\n<!-- a:x -->\nb\n'), /twice/);
});

test('insertMarkers: places by opening words, inline for list items, refuses ambiguity', () => {
  const src = '# T\n\n**Lead.** Text.\n\n1.  Alpha one.\n2.  Beta two.\n';
  const out = insertMarkers(src, { lead: 'Lead.', b: 'Beta' });
  assert.equal(out, '# T\n\n<!-- a:lead -->\n**Lead.** Text.\n\n1.  Alpha one.\n2.  Beta two. <!-- a:b -->\n');
  // An own-line marker runs to the next marker, so it takes in the unmarked item below it.
  assert.equal(parseAnchors(out).get('lead').text, 'Lead. Text. Alpha one.');
  assert.throws(() => insertMarkers(src, { x: 'Gamma' }), /match 0 lines/);
  assert.throws(() => insertMarkers('a one\na two\n', { x: 'a' }), /match 2 lines/);
});

test('plain strips emphasis, markers and list numbering', () => {
  assert.equal(plain('10.  **Make** `it`. <!-- a:p.10 -->'), 'Make it.');
});

// ---------- refs and path

const hexA = 'a'.repeat(64);
const UP = `# Upper: Root\n\n<!-- a:base-fact -->\nYou cannot check yourself.\n`;

test('derivations and reference definitions', () => {
  const text = `[up]: ttpt:sha256:${hexA}\n\n- p.1 ← [up]#x, #local — because\n- #y ← [up]#z\n`;
  assert.deepEqual([...referenceDefs(text)], [['up', hexA]]);
  const d = derivations(text);
  assert.deepEqual(d.get('p.1'), { sources: [{ label: 'up', anchor: 'x' }, { label: null, anchor: 'local' }], gloss: 'because', line: 3 });
  assert.deepEqual(d.get('y').sources, [{ label: 'up', anchor: 'z' }]);
});

test('checkReferences: undefined label, missing anchors here and there', async () => {
  const text = `# X\n\n<!-- a:here -->\nH.\n\n[up]: ttpt:sha256:${hexA}\n\n- here ← [up]#base-fact, [up]#missing, [nope]#a, #gone\n- absent ← [up]#base-fact\n`;
  const problems = await checkReferences(text, async () => UP);
  assert.equal(problems.length, 4);
  assert.match(problems.join('\n'), /\[up\]#missing/);
  assert.match(problems.join('\n'), /\[nope\] has no reference/);
  assert.match(problems.join('\n'), /#gone/);
  assert.match(problems.join('\n'), /derives "absent"/);
});

test('path walks clause to clause across documents, once per clause', async () => {
  const s = new Store(await tmp());
  const up = await s.add(UP);
  const low = await s.add(`# Lower: Leaf\n\n<!-- a:a -->\nA.\n<!-- a:b -->\nB.\n\n[up]: ${up.id}\n\n- a ← [up]#base-fact, #b — reason a\n- b ← [up]#base-fact — reason b\n`);
  const tree = await path(`${low.id}#a`, async (h) => s.read(h));
  assert.equal(tree.how, 'reason a');
  assert.deepEqual(tree.from.map((n) => n.anchor), ['base-fact', 'b']);
  assert.equal(tree.from[0].text, 'You cannot check yourself.');
  assert.equal(tree.from[1].from[0].seen, true);
  assert.equal(parseAddress(`${low.id}#a`).anchor, 'a');
});

// ---------- cite

test('cite: builds the line; refuses bad stance, quote, missing instead', async () => {
  const s = new Store(await tmp());
  const d = await s.add('# B\n\n1.  On the third repeat, change approach, raise it, or stop. <!-- a:p.10 -->\n');
  const load = async (h) => s.read(h);
  const c = await makeCitation({ address: `${d.id}#p.10`, stance: 'blocked', quote: 'change approach,  raise it', changed: 'raised it', instead: 'retried' }, load);
  assert.equal(c.line, `${d.id}#p.10 blocked "change approach, raise it" — raised it (instead: retried) [held]`);
  const disputed = await makeCitation({ address: `${d.id}#p.10`, stance: 'disputed', quote: 'third repeat', changed: 'two is enough' }, load);
  assert.match(disputed.line, /disputed "third repeat" — two is enough \[held\]$/);
  await assert.rejects(makeCitation({ address: `${d.id}#p.10`, stance: 'agreed', quote: 'third', changed: 'x', instead: 'y' }, load), /stance/);
  await assert.rejects(makeCitation({ address: `${d.id}#p.10`, stance: 'followed', quote: 'fourth repeat', changed: 'x', instead: 'y' }, load), /quote is not in/);
  await assert.rejects(makeCitation({ address: `${d.id}#p.10`, stance: 'followed', quote: 'third', changed: 'x' }, load), /instead/);
  await assert.rejects(makeCitation({ address: `${d.id}#p.99`, stance: 'followed', quote: 'third', changed: 'x', instead: 'y' }, load), /no anchor/);
});

// ---------- build

async function sources(files, anchors) {
  const dir = await tmp('ttpt-src-');
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  if (anchors) await writeFile(join(dir, 'anchors.json'), JSON.stringify(anchors));
  return dir;
}

test('build: orders by placeholders, fills IDs, inserts anchors, checks derivations', async () => {
  const dir = await sources({
    'b.md': '# Base: Main\n\n1.  Do the thing.\n\n[up]: ttpt:[Root]\n\n- p.1 ← [up]#fact — because\n',
    'u.md': '# Upper: Root\n\nThe fact.\n',
  }, { 'b.md': { 'p.1': 'Do the thing.' }, 'u.md': { fact: 'The fact.' } });
  const s = new Store(await tmp());
  const out = await tmp();
  const r = await build(dir, { store: s, outDir: out });
  assert.deepEqual(r.map((x) => x.file), ['u.md', 'b.md']);
  const base = await s.read(r[1].hex);
  assert.match(base, new RegExp(`\\[up\\]: ${r[0].id}`));
  assert.match(base, /Do the thing\. <!-- a:p\.1 -->/);
  assert.equal((await readdir(out)).length, 2);
  const tree = await path(`${r[1].id}#p.1`, async (h) => s.read(h));
  assert.equal(tree.from[0].text, 'The fact.');
});

test('build: refuses a cycle, an unknown title, a broken derivation, an unplaceable anchor', async () => {
  const s = new Store(await tmp());
  const cyc = await sources({ 'a.md': '# A\n\nttpt:[B]\n', 'b.md': '# B\n\nttpt:[A]\n' });
  await assert.rejects(build(cyc, { store: s }), /cycle/);
  const unknown = await sources({ 'a.md': '# A\n\nttpt:[Nobody]\n' });
  await assert.rejects(build(unknown, { store: s }), /names no source/);
  const broken = await sources({
    'a.md': '# A\n\nFact.\n', 'b.md': '# B\n\nX.\n\n[a]: ttpt:[A]\n\n- x ← [a]#fact\n',
  }, { 'a.md': { fact: 'Fact.' }, 'b.md': { x: 'X.' } });
  const ok = await build(broken, { store: s });
  assert.equal(ok.length, 2);
  const broken2 = await sources({
    'a.md': '# A\n\nFact.\n', 'b.md': '# B\n\nX.\n\n[a]: ttpt:[A]\n\n- x ← [a]#missing\n',
  }, { 'a.md': { fact: 'Fact.' }, 'b.md': { x: 'X.' } });
  await assert.rejects(build(broken2, { store: s }), /\[a\]#missing/);
  const unplaceable = await sources({ 'a.md': '# A\n\nFact.\n' }, { 'a.md': { f: 'Not here' } });
  await assert.rejects(build(unplaceable, { store: s }), /match 0 lines/);
});

// ---------- CLI

const BIN = fileURLToPath(new URL('../bin/ttpt.mjs', import.meta.url));

test('CLI: add, get, clause, path, cite, publish, verify; exit codes', async () => {
  const home = await tmp();
  const work = await tmp();
  const env = { ...process.env, ...NO_NET, TTPT_HOME: home, TTPT_CITATIONS: join(work, 'c.jsonl') };
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: work, env, encoding: 'utf8' });

  const f = join(work, 'doc.md');
  await writeFile(f, '# D\n\n<!-- a:rule -->\nAsk what the last failure taught.\n');
  const add = run('add', f);
  assert.equal(add.status, 0);
  const id = add.stdout.split(/\s+/)[0];
  assert.match(id, /^ttpt:sha256:/);
  assert.equal(run('get', id).stdout, '# D\n\n<!-- a:rule -->\nAsk what the last failure taught.\n');
  assert.equal(run('clause', `${id}#rule`).stdout.trim(), 'Ask what the last failure taught.');
  assert.match(run('path', `${id}#rule`).stdout, /Ask what the last failure taught/);

  const cite = run('cite', `${id}#rule`, 'followed', 'the last failure taught', 'stopped and asked', '--instead', 'a third retry');
  assert.equal(cite.status, 0, cite.stderr);
  assert.match(cite.stdout, /followed "the last failure taught" — stopped and asked \(instead: a third retry\)/);
  assert.equal(JSON.parse(await readFile(join(work, 'c.jsonl'), 'utf8')).stance, 'followed');
  assert.equal(run('cite', `${id}#rule`, 'followed', 'not there', 'x', '--instead', 'y').status, 1);

  const lib = join(work, 'lib');
  assert.match(run('publish', lib).stdout, /^added/);
  assert.match(run('publish', lib).stdout, /^present/);
  assert.equal(run('verify').status, 0);
  assert.equal(run('get', 'c'.repeat(64)).status, 1);
  assert.equal(run('get').status, 4);
  assert.equal(run('nonsense').status, 4);
  assert.equal(run().status, 4);
});
