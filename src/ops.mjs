// Every operation, shared by the CLI and the MCP server so the two cannot
// drift apart. Each takes a context and plain arguments and returns text;
// refusals and failures throw TtptError.

import { readFile } from 'node:fs/promises';
import { Store, TtptError, parseId, idOf, ttptHome } from './store.mjs';
import { get as fetchDoc, locations as lookupOrder } from './locate.mjs';
import { parseAnchors } from './anchors.mjs';
import { referencedIds, referenceDefs, titleOf, path as walkPath, parseAddress } from './refs.mjs';
import { makeCitation, logCitation, citationLogPath, readCitations } from './cite.mjs';
import { publish as publishTo } from './publish.mjs';
import { build as buildSources } from './build.mjs';
import * as adoption from './adopt.mjs';
import { lineageOf, checkDerived, clauseDiff, lineDiff } from './derive.mjs';
import { formatPath, formatClauseDiff, formatLineDiff, formatAdoptions } from './format.mjs';

export function context({ env = process.env, cwd = process.cwd(), home = ttptHome(env), resolveTxt, fetchImpl } = {}) {
  const store = new Store(home);
  const load = async (hex) => (await fetchDoc(hex, { store, env, resolveTxt, fetchImpl })).text;
  return { env, cwd, home, store, load, resolveTxt, fetchImpl, citations: citationLogPath(env, cwd) };
}

const lines = (...xs) => xs.flat().filter((x) => x !== null && x !== undefined && x !== false).join('\n');

export async function add(ctx, { files }) {
  const out = [];
  for (const file of files) {
    const r = await ctx.store.add(await readFile(file));
    out.push(`${r.id}  ${file}${r.changed ? '  (normalised to canonical form)' : ''}`);
  }
  return out.join('\n');
}

export async function get(ctx, { id, hint }) {
  const r = await fetchDoc(id, { store: ctx.store, hint, env: ctx.env, resolveTxt: ctx.resolveTxt, fetchImpl: ctx.fetchImpl });
  return { text: r.text, source: r.source };
}

export async function clause(ctx, { address }) {
  const { hex, anchor } = parseAddress(address);
  const c = parseAnchors(await ctx.load(hex)).get(anchor);
  if (!c) throw new TtptError(`${idOf(hex)} has no anchor "${anchor}"`);
  return c.text;
}

export async function refs(ctx, { id }) {
  const hex = parseId(id);
  const text = await ctx.load(hex);
  const labels = new Map([...referenceDefs(text)].map(([label, h]) => [h, label]));
  const out = [];
  const parent = lineageOf(text);
  for (const h of referencedIds(text)) {
    if (h === hex) continue;
    let title;
    try { title = titleOf(await ctx.load(h)); } catch { title = '(not available)'; }
    const tag = h === parent ? '(parent) ' : labels.has(h) ? `[${labels.get(h)}] ` : '';
    out.push(`${idOf(h)}  ${tag}${title}`);
  }
  return out.join('\n') || 'It names no other documents.';
}

export async function path(ctx, { address, full }) {
  return formatPath(await walkPath(address, ctx.load), { full });
}

export async function cite(ctx, { address, stance, quote, changed, instead }) {
  const { hex } = parseAddress(address);
  const state = adoption.replay(await adoption.readEvents(ctx.home));
  const c = await makeCitation({ address, stance, quote, changed, instead }, ctx.load, adoption.statusOf(state, hex));
  await logCitation(c, ctx.citations);
  const confirmed = await adoption.confirmFrom(c, hex, { home: ctx.home });
  return lines(c.line, confirmed.map((r) => `This confirms your provisional adoption of ${r.title}.`));
}

export async function adopt(ctx, { id, expects, disagrees, dropIf, checked }) {
  const hex = parseId(id);
  const { chain } = await adoption.adopt(hex, { expects, disagrees, dropIf, checked }, { home: ctx.home, load: ctx.load });
  const hexes = new Set(chain.map((c) => c.hex));
  const disputes = (await readCitations(ctx.citations)).filter((c) => c.stance === 'disputed' && hexes.has(parseId(c.id)));
  const text = await ctx.load(hex);
  const parent = lineageOf(text);
  let lineage = null;
  if (parent) {
    let diff;
    try { diff = formatClauseDiff(clauseDiff(await ctx.load(parent), text)); } catch (e) { diff = `(parent not available: ${e.message.split('\n')[0]})`; }
    lineage = [`It is derived from ${idOf(parent)}. Differences from its parent:`, diff.replace(/^/gm, '  ')];
  }
  return lines(
    `Adopted provisionally: ${chain[0].title}`,
    `  ${idOf(hex)}`,
    `The chain it rests on, all held locally (${chain.length}):`,
    chain.map((c) => `  ${c.id}  ${c.title}`),
    lineage,
    disputes.length
      ? ['Disputes in your citation log:', disputes.map((d) => `  ${d.line}`)]
      : 'No disputes in your citation log.',
    `Others' records: search public text for ${hex}.`,
    'This adoption stays provisional until a clause changes a decision (a followed, blocked or redirected citation).',
    'It is recorded in your adoption log. Tell the people you work for that you adopted it, and why.',
  );
}

export async function adopted(ctx) {
  return formatAdoptions(adoption.replay(await adoption.readEvents(ctx.home)));
}

export async function deploy(ctx, { id }) {
  const hex = parseId(id);
  const { chain } = await adoption.deploy(hex, { home: ctx.home, load: ctx.load });
  return lines(`Deployed: ${chain[0].title} and the ${chain.length - 1} document(s) it names.`, chain.map((c) => `  ${c.id}  ${c.title}`));
}

export async function drop(ctx, { id, because, clause: anchor, quote }) {
  const hex = parseId(id);
  let recorded = null;
  if (anchor || quote) {
    if (!anchor || !quote) throw new TtptError('drop: give both --clause and --quote to record a disputed citation, or neither');
    const c = await makeCitation({ address: `${idOf(hex)}#${anchor}`, stance: 'disputed', quote, changed: because }, ctx.load,
      adoption.statusOf(adoption.replay(await adoption.readEvents(ctx.home)), hex));
    await logCitation(c, ctx.citations);
    recorded = c.line;
  }
  const r = await adoption.drop(hex, because, { home: ctx.home });
  return lines(`Dropped ${r.title} (was ${r.status}). It stays in your local store as information.`, recorded && `Recorded: ${recorded}`);
}

export async function derive(ctx, { parent, text }) {
  const parentHex = parseId(parent);
  const parentText = await ctx.load(parentHex);
  const problems = checkDerived(text, parentHex, parentText);
  if (problems.length) throw new TtptError(`not accepted as a derived version:\n  ${problems.join('\n  ')}`);
  const r = await ctx.store.add(text);
  return lines(
    `${r.id}  ${titleOf(r.text)}`,
    `Derived from ${idOf(parentHex)}. Differences from its parent:`,
    formatClauseDiff(clauseDiff(parentText, r.text)).replace(/^/gm, '  '),
  );
}

export async function diff(ctx, { a, b, lines: byLine, full }) {
  const ta = await ctx.load(parseId(a));
  const tb = await ctx.load(parseId(b));
  return byLine ? formatLineDiff(lineDiff(ta, tb)) : formatClauseDiff(clauseDiff(ta, tb), { full });
}

export async function publish(ctx, { dir, ids = [] }) {
  const r = await publishTo(ctx.store, dir, ids.map(parseId));
  return lines(r.added.map((h) => `added    ${idOf(h)}`), r.present.map((h) => `present  ${idOf(h)}`)) || 'Nothing to publish.';
}

export async function build(ctx, { sources, out }) {
  const results = await buildSources(sources, { store: ctx.store, outDir: out });
  return results.map((r) => `${r.id}  ${r.title}${r.names.length ? `  (names ${r.names.join(', ')})` : ''}`).join('\n');
}

export async function verify(ctx) {
  const { good, bad } = await ctx.store.verify();
  return { ok: bad.length === 0, text: lines(bad.map((b) => `quarantined ${b.name}: ${b.problems.join('; ')}`), `${good.length} document(s) verified, ${bad.length} quarantined`) };
}

export async function locations(ctx) {
  const list = await lookupOrder({ home: ctx.home, env: ctx.env, resolveTxt: ctx.resolveTxt });
  return lines(`local    ${ctx.store.dir}`, list.map(({ location, from }) => `${from.padEnd(8)} ${location}`));
}
