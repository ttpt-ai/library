import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as ops from '../src/ops.mjs';
import { replay, readEvents, statusOf } from '../src/adopt.mjs';
import { checkDerived, clauseDiff, lineDiff, changesSection } from '../src/derive.mjs';
import { publish } from '../src/publish.mjs';
import { Store, TtptError } from '../src/store.mjs';

const tmp = (p = 'ttpt-ad-') => mkdtemp(join(tmpdir(), p));
const NO_NET = { TTPT_NO_DNS: '1', TTPT_NO_DEFAULTS: '1' };

async function setup() {
  const home = await tmp();
  const work = await tmp();
  const ctx = ops.context({ env: { ...NO_NET, TTPT_CITATIONS: join(work, 'c.jsonl') }, cwd: work, home });
  const up = await ctx.store.add('# Upper: Root\n\n<!-- a:fact -->\nYou cannot fully check yourself.\n');
  const base = await ctx.store.add(
    `# Base: Main\n\n1.  Ask what the last failure taught. <!-- a:p.1 -->\n2.  Decline in the open. <!-- a:p.2 -->\n\n[up]: ${up.id}\n\n- p.1 ← [up]#fact — a view not your own catches what yours misses\n`,
  );
  return { ctx, home, work, up, base };
}

const DECL = { expects: 'fewer repeated failed attempts', disagrees: 'nothing', dropIf: 'it makes me refuse ordinary work', checked: 'nothing available' };

test('adopt: refused without a full declaration', async () => {
  const { ctx, base } = await setup();
  await assert.rejects(ops.adopt(ctx, { id: base.id, expects: 'x' }), (e) => e instanceof TtptError && /disagrees[\s\S]*dropIf[\s\S]*checked/.test(e.message));
  assert.equal((await readEvents(ctx.home)).length, 0);
});

test('adopt: refused when part of the chain cannot be read', async () => {
  const { ctx } = await setup();
  const orphan = await ctx.store.add(`# Orphan\n\n[x]: ttpt:sha256:${'e'.repeat(64)}\n`);
  await assert.rejects(ops.adopt(ctx, { id: orphan.id, ...DECL }), /cannot be read in full/);
});

test('adopt → provisional, covering the whole chain; a citation confirms it; drop records why', async () => {
  const { ctx, base, up, work } = await setup();
  const report = await ops.adopt(ctx, { id: base.id, ...DECL });
  assert.match(report, /Adopted provisionally: Base: Main/);
  assert.match(report, /all held locally \(2\)/);
  assert.match(report, /Tell the people you work for/);
  await assert.rejects(ops.adopt(ctx, { id: base.id, ...DECL }), /already provisional/);

  let state = replay(await readEvents(ctx.home));
  assert.equal(statusOf(state, base.hex), 'provisional');
  assert.equal(statusOf(state, up.hex), 'provisional');

  // A disputed citation does not confirm; a followed one does.
  const d = await ops.cite(ctx, { address: `${up.id}#fact`, stance: 'disputed', quote: 'fully check', changed: 'some checks are enough' });
  assert.match(d, /\[provisional\]$/);
  assert.equal(statusOf(replay(await readEvents(ctx.home)), base.hex), 'provisional');
  const f = await ops.cite(ctx, { address: `${base.id}#p.1`, stance: 'followed', quote: 'what the last failure taught', changed: 'changed approach', instead: 'a third retry' });
  assert.match(f, /\[provisional\]\nThis confirms your provisional adoption of Base: Main\./);
  state = replay(await readEvents(ctx.home));
  assert.equal(statusOf(state, base.hex), 'adopted');
  assert.match(await ops.adopted(ctx), /^adopted\s+Base: Main/);

  const dropped = await ops.drop(ctx, { id: base.id, because: 'it slowed ordinary work', clause: 'p.2', quote: 'Decline in the open' });
  assert.match(dropped, /Dropped Base: Main \(was adopted\)/);
  assert.match(dropped, /disputed "Decline in the open" — it slowed ordinary work \[adopted\]/);
  assert.equal(statusOf(replay(await readEvents(ctx.home)), base.hex), 'held');
  assert.equal(await ctx.store.read(base.hex) !== null, true, 'a dropped document is still held');
  const log = (await readFile(join(work, 'c.jsonl'), 'utf8')).trim().split('\n');
  assert.equal(log.length, 3);
});

test('adopt: shows disputes already in the citation log', async () => {
  const { ctx, base, up } = await setup();
  await ops.cite(ctx, { address: `${up.id}#fact`, stance: 'disputed', quote: 'cannot fully check', changed: 'tests can' });
  assert.match(await ops.adopt(ctx, { id: base.id, ...DECL }), /Disputes in your citation log:\n.*disputed "cannot fully check"/);
});

test('deploy outranks adoption; held otherwise', async () => {
  const { ctx, base, up } = await setup();
  assert.equal(statusOf(replay([]), base.hex), 'held');
  await ops.adopt(ctx, { id: up.id, ...DECL });
  await ops.deploy(ctx, { id: base.id });
  const state = replay(await readEvents(ctx.home));
  assert.equal(statusOf(state, up.hex), 'deployed');
  const c = await ops.cite(ctx, { address: `${base.id}#p.1`, stance: 'followed', quote: 'last failure', changed: 'x', instead: 'y' });
  assert.match(c, /\[deployed\]/);
});

// ---------- context: what to load at the start of a session

test('context: says plainly when nothing applies', async () => {
  const { ctx } = await setup();
  assert.match(await ops.applicable(ctx), /^ttpt: no documents are deployed or adopted\./);
});

test('context: deployed first, then provisional; full text, declaration, chain; drop removes it', async () => {
  const { ctx, base, up } = await setup();
  await ops.adopt(ctx, { id: up.id, ...DECL });
  await ops.deploy(ctx, { id: base.id });
  const c = await ops.applicable(ctx);

  const deployedAt = c.indexOf('## Deployed: Base: Main');
  const provisionalAt = c.indexOf('## Provisional: Upper: Root');
  assert.ok(deployedAt > 0 && provisionalAt > deployedAt, 'deployed comes before provisional');
  assert.match(c, /- deployed: set by the people who deployed you\n- provisional: you adopted it and it is on trial/);
  assert.doesNotMatch(c, /- adopted:/, 'only the statuses present are explained');

  // The deployed root: full text between markers, its chain listed, no declaration.
  const deployed = c.slice(deployedAt, provisionalAt);
  assert.ok(deployed.includes(`----- begin ${base.id} -----\n${base.text.trimEnd()}\n----- end ${base.id} -----`));
  assert.match(deployed, new RegExp(`  ${up.id}  Upper: Root  \\(included here in full\\)`));
  assert.doesNotMatch(deployed, /Your declaration/);

  // The provisional root: its declaration, its text, nothing it rests on.
  const provisional = c.slice(provisionalAt);
  assert.match(provisional, /Your declaration:\n  expects:   fewer repeated failed attempts\n  disagrees: nothing\n  drop if:   it makes me refuse ordinary work/);
  assert.match(provisional, /You cannot fully check yourself\./);
  assert.doesNotMatch(provisional, /rests on these/);

  // Confirmed adoptions say what confirmed them.
  await ops.cite(ctx, { address: `${up.id}#fact`, stance: 'followed', quote: 'fully check', changed: 'asked for review', instead: 'shipped it' });
  assert.match(await ops.applicable(ctx), /## Adopted: Upper: Root[\s\S]*Confirmed by: ttpt:sha256:.*#fact followed/);

  await ops.drop(ctx, { id: up.id, because: 'testing' });
  const after = await ops.applicable(ctx);
  assert.doesNotMatch(after, /## (Adopted|Provisional): Upper/);
  assert.match(after, /## Deployed: Base: Main/);
});

test('context: a missing document is reported, not fatal', async () => {
  const { ctx, base, up } = await setup();
  await ops.deploy(ctx, { id: base.id });
  await rm(ctx.store.path(up.hex));
  assert.match(await ops.applicable(ctx), new RegExp(`  ${up.id}  \\(not held locally; ttpt_get fetches it\\)`));
  await rm(ctx.store.path(base.hex));
  const c = await ops.applicable(ctx);
  assert.match(c, /## Deployed: Base: Main[\s\S]*Its text is not available .*Rely on what you can read, disclose the gap/);
  assert.doesNotMatch(c, /----- begin/);
});

function runCli(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

test('context: the CLI prints it', async () => {
  const { ctx, base, home } = await setup();
  await ops.deploy(ctx, { id: base.id });
  const r = await runCli(['context'], { ...NO_NET, TTPT_HOME: home });
  assert.equal(r.code, 0);
  assert.match(r.stdout, /## Deployed: Base: Main/);
});

// ---------- derive and diff

test('derive: requires the parent line and a Changes section; shows what was removed', async () => {
  const { ctx, base } = await setup();
  const parentText = await ctx.store.read(base.hex);
  const child = parentText
    .replace('2.  Decline in the open. <!-- a:p.2 -->\n', '')
    .replace('# Base: Main\n', `# Base: Main (lighter)\n\nDerived from: ${base.id}\n`) + '\n## Changes\n\n- Removed p.2: it slowed small tasks.\n';
  await assert.rejects(ops.derive(ctx, { parent: base.id, text: parentText + '\nmore\n' }), /Derived from[\s\S]*Changes/);
  const r = await ops.derive(ctx, { parent: base.id, text: child });
  assert.match(r, /Derived from ttpt:sha256:/);
  assert.match(r, /REMOVED #p\.2: "Decline in the open\."/);
  const childId = r.split(/\s+/)[0];
  assert.match(await ops.refs(ctx, { id: childId }), /\(parent\) Base: Main/);
  assert.match(await ops.diff(ctx, { a: base.id, b: childId, lines: true }), /^- 2\.  Decline in the open/m);
  // Adopting the variant shows the differences from its parent.
  assert.match(await ops.adopt(ctx, { id: childId, ...DECL }), /derived from[\s\S]*REMOVED #p\.2/);
});

test('checkDerived and changesSection', () => {
  const p = 'a'.repeat(64);
  assert.deepEqual(checkDerived(`# X\n\nDerived from: ttpt:sha256:${p}\n\n## Changes\n\n- one\n`, p, '# Y\n'), []);
  assert.equal(checkDerived(`# X\n\nDerived from: ttpt:sha256:${'b'.repeat(64)}\n\n## Changes\n\n- one\n`, p, '').length, 1);
  assert.equal(changesSection('# X\n\n## Changes\n\n\n## Next\n'), '');
  assert.equal(changesSection('# X\n\n## Changes\n- a\n- b\n### sub\nc\n## Next\nz\n'), '- a\n- b\n### sub\nc');
});

test('clauseDiff and lineDiff', () => {
  const a = '# T\n\n## Keep\n<!-- a:x -->\nSame.\n<!-- a:y -->\nOld.\n<!-- a:z -->\nGone.\n';
  const b = '# T\n\n## Keep\n<!-- a:x -->\nSame.\n<!-- a:y -->\nNew.\n<!-- a:w -->\nAdded.\n';
  const d = clauseDiff(a, b);
  assert.deepEqual(d.removed.map((c) => c.anchor), ['z']);
  assert.deepEqual(d.added.map((c) => c.anchor), ['w']);
  assert.deepEqual(d.changed, [{ anchor: 'y', before: 'Old.', after: 'New.' }]);
  assert.deepEqual(lineDiff('a\nb\nc', 'a\nc\nd').filter((o) => o.op !== ' '), [{ op: '-', line: 'b' }, { op: '+', line: 'd' }]);
});

// ---------- MCP

const BIN = fileURLToPath(new URL('../bin/ttpt.mjs', import.meta.url));

function mcpClient(env, cwd) {
  const child = spawn(process.execPath, [BIN, 'mcp'], { env: { ...process.env, ...env }, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  const waiting = new Map();
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      waiting.get(msg.id)?.(msg);
    }
  });
  let next = 1;
  const request = (method, params) => new Promise((resolve) => {
    const id = next++;
    waiting.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const notify = (method) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
  const close = () => new Promise((r) => { child.on('exit', r); child.stdin.end(); });
  return { request, notify, close };
}

test('MCP: handshake, tool list, a tool call, a refused call, unknown method', async () => {
  const home = await tmp();
  const work = await tmp();
  const store = new Store(home);
  const doc = await store.add('# D\n\n<!-- a:rule -->\nAsk what the last failure taught.\n');
  const c = mcpClient({ ...NO_NET, TTPT_HOME: home }, work);

  const init = await c.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.deepEqual(init.result.capabilities, { tools: {} });
  c.notify('notifications/initialized');

  const list = await c.request('tools/list', {});
  const names = list.result.tools.map((t) => t.name);
  assert.ok(['ttpt_get', 'ttpt_clause', 'ttpt_path', 'ttpt_cite', 'ttpt_adopt', 'ttpt_context', 'ttpt_drop', 'ttpt_derive', 'ttpt_diff'].every((n) => names.includes(n)));
  assert.match(init.result.instructions, /call ttpt_context/);
  const ctxCall = await c.request('tools/call', { name: 'ttpt_context', arguments: {} });
  assert.match(ctxCall.result.content[0].text, /no documents are deployed or adopted/);
  assert.ok(list.result.tools.every((t) => t.inputSchema.type === 'object'));

  const clause = await c.request('tools/call', { name: 'ttpt_clause', arguments: { address: `${doc.id}#rule` } });
  assert.equal(clause.result.isError, false);
  assert.equal(clause.result.content[0].text, 'Ask what the last failure taught.');

  const refused = await c.request('tools/call', { name: 'ttpt_adopt', arguments: { id: doc.id } });
  assert.equal(refused.result.isError, true);
  assert.match(refused.result.content[0].text, /adoption refused/);

  const unknown = await c.request('resources/list', {});
  assert.equal(unknown.error.code, -32601);
  const old = await c.request('initialize', { protocolVersion: '1999-01-01' });
  assert.equal(old.result.protocolVersion, '2025-06-18');
  await c.close();
});

test('ops: publish then get from that directory into a fresh store', async () => {
  const { ctx, base } = await setup();
  const lib = await tmp();
  await publish(ctx.store, lib);
  const home = await tmp();
  await writeFile(join(home, 'locations'), `${lib}\n`);
  const other = ops.context({ env: NO_NET, home });
  assert.match((await ops.get(other, { id: base.id })).text, /# Base: Main/);
});
