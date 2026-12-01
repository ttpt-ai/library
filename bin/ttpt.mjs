#!/usr/bin/env node
// ttpt — store, fetch and cite text documents by the SHA-256 of their content.
//
// Exit codes: 0 ok · 1 not found, refused or failed a check · 4 usage or I/O error

import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { Store, TtptError, parseId, idOf, ttptHome } from '../src/store.mjs';
import { get, locations } from '../src/locate.mjs';
import { parseAnchors } from '../src/anchors.mjs';
import { referencedIds, referenceDefs, titleOf, path, parseAddress } from '../src/refs.mjs';
import { makeCitation, logCitation, citationLogPath, STANCES } from '../src/cite.mjs';
import { publish } from '../src/publish.mjs';
import { build } from '../src/build.mjs';

const USAGE = `usage:
  ttpt add <file>...                    store documents locally, print their IDs
  ttpt get <id> [--hint <url>]          print a document (local store, then libraries)
  ttpt clause <id>#<anchor>             print one clause, for quoting exactly
  ttpt refs <id>                        list the documents a document names
  ttpt path <id>#<anchor> [--full]      the clause, then every clause it rests on
  ttpt cite <id>#<anchor> <stance> <quote> <changed> [--instead <alternative>]
                                        check and record a citation, print its line
  ttpt publish <dir> [<id>...]          copy stored documents into a library directory
  ttpt build <sources> [--out <dir>]    build documents that reference each other
  ttpt verify                           check every file in the local store
  ttpt locations                        where get looks, in order

stances: ${Object.keys(STANCES).join(', ')}
local store: ${'$'}TTPT_HOME/store (default ~/.ttpt/store) · extra locations: ${'$'}TTPT_HOME/locations
exit: 0 ok · 1 not found, refused or failed a check · 4 usage or I/O error`;

class UsageError extends Error {}
const out = (s) => process.stdout.write(s + '\n');
const err = (s) => process.stderr.write(s + '\n');

function parse(args, options = {}) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (e) {
    throw new UsageError(e.message);
  }
}

const store = new Store(ttptHome());
const load = async (hex) => (await get(hex, { store })).text;

const commands = {
  async add(args) {
    const { positionals } = parse(args);
    if (!positionals.length) throw new UsageError('add: at least one file');
    for (const file of positionals) {
      const r = await store.add(await readFile(file));
      out(`${r.id}  ${file}${r.changed ? '  (normalised to canonical form)' : ''}`);
    }
    return 0;
  },

  async get(args) {
    const { values, positionals } = parse(args, { hint: { type: 'string' } });
    if (positionals.length !== 1) throw new UsageError('get: one ID');
    const r = await get(positionals[0], { store, hint: values.hint });
    process.stdout.write(r.text);
    if (r.source !== 'local store') err(`fetched from ${r.source}; saved to the local store`);
    return 0;
  },

  async clause(args) {
    const { positionals } = parse(args);
    const { hex, anchor } = parseAddress(positionals[0]);
    const c = parseAnchors(await load(hex)).get(anchor);
    if (!c) throw new TtptError(`${idOf(hex)} has no anchor "${anchor}"`);
    out(c.text);
    return 0;
  },

  async refs(args) {
    const { positionals } = parse(args);
    const hex = parseId(positionals[0]);
    const text = await load(hex);
    const labels = new Map([...referenceDefs(text)].map(([label, h]) => [h, label]));
    for (const h of referencedIds(text)) {
      if (h === hex) continue;
      let title = '';
      try { title = titleOf(await load(h)); } catch { title = '(not available)'; }
      out(`${idOf(h)}  ${labels.has(h) ? `[${labels.get(h)}] ` : ''}${title}`);
    }
    return 0;
  },

  async path(args) {
    const { values, positionals } = parse(args, { full: { type: 'boolean' } });
    const tree = await path(positionals[0], load);
    const clip = (s) => (values.full || s.length <= 160 ? s : s.slice(0, 157) + '…');
    const print = (node, depth) => {
      const pad = '  '.repeat(depth);
      out(`${pad}${depth ? '← ' : ''}${node.id}#${node.anchor}  ${node.title}${node.seen ? '  (shown above)' : ''}`);
      if (node.seen) return;
      out(`${pad}  "${clip(node.text)}"`);
      if (node.how) out(`${pad}  rests on these because: ${node.how}`);
      for (const f of node.from) print(f, depth + 1);
    };
    print(tree, 0);
    return 0;
  },

  async cite(args) {
    const { values, positionals } = parse(args, { instead: { type: 'string' } });
    if (positionals.length !== 4) throw new UsageError('cite: <id>#<anchor> <stance> <quote> <changed> [--instead <alternative>]');
    const [address, stance, quote, changed] = positionals;
    const c = await makeCitation({ address, stance, quote, changed, instead: values.instead }, load);
    await logCitation(c, citationLogPath());
    out(c.line);
    return 0;
  },

  async publish(args) {
    const { positionals } = parse(args);
    if (!positionals.length) throw new UsageError('publish: a directory');
    const [dir, ...ids] = positionals;
    const r = await publish(store, dir, ids.map(parseId));
    for (const h of r.added) out(`added    ${idOf(h)}`);
    for (const h of r.present) out(`present  ${idOf(h)}`);
    return 0;
  },

  async build(args) {
    const { values, positionals } = parse(args, { out: { type: 'string' } });
    if (positionals.length !== 1) throw new UsageError('build: a sources directory');
    const results = await build(positionals[0], { store, outDir: values.out });
    for (const r of results) out(`${r.id}  ${r.title}${r.names.length ? `  (names ${r.names.join(', ')})` : ''}`);
    return 0;
  },

  async verify(args) {
    parse(args);
    const { good, bad } = await store.verify();
    for (const b of bad) err(`quarantined ${b.name}: ${b.problems.join('; ')}`);
    out(`${good.length} document(s) verified, ${bad.length} quarantined`);
    return bad.length ? 1 : 0;
  },

  async locations(args) {
    parse(args);
    out(`local    ${store.dir}`);
    for (const { location, from } of await locations({ home: store.home })) out(`${from.padEnd(8)} ${location}`);
    return 0;
  },
};

async function main([cmd, ...rest]) {
  if (cmd === undefined || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    out(USAGE);
    return cmd === undefined ? 4 : 0;
  }
  if (!Object.hasOwn(commands, cmd)) {
    err(`unknown command: ${cmd}\n\n${USAGE}`);
    return 4;
  }
  return commands[cmd](rest);
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (e) => {
    err(`ttpt: ${e.message}`);
    if (process.env.TTPT_DEBUG) err(e.stack);
    process.exitCode = e instanceof TtptError ? 1 : 4;
  },
);
