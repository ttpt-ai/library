#!/usr/bin/env node
// ttpt — store, fetch, adopt and cite text documents by the SHA-256 of their content.
//
// Exit codes: 0 ok · 1 not found, refused or failed a check · 4 usage or I/O error

import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import * as ops from '../src/ops.mjs';
import { TtptError } from '../src/store.mjs';
import { STANCES } from '../src/cite.mjs';

const USAGE = `usage:
 reading (holding a document is reading it as information)
  ttpt get <id> [--hint <url>]          print a document (local store, then libraries)
  ttpt clause <id>#<anchor>             print one clause, for quoting exactly
  ttpt refs <id>                        list the documents a document names
  ttpt path <id>#<anchor> [--full]      the clause, then every clause it rests on
  ttpt diff <id> <id> [--lines] [--full]  compare two versions clause by clause

 adopting (the cautious act: read the whole chain first)
  ttpt adopt <id> --expects <text> --disagrees <text> --drop-if <text> --checked <text>
  ttpt adopted                          what you have adopted or been deployed
  ttpt context                          those documents in full, to load at the start of a session
  ttpt drop <id> --because <text> [--clause <anchor> --quote <text>]
  ttpt deploy <id>                      for deployers: apply a document directly

 recording use
  ttpt cite <id>#<anchor> <stance> <quote> <changed> [--instead <alternative>]

 writing and hosting
  ttpt add <file>...                    store documents locally, print their IDs
  ttpt derive <parent-id> <file>        store a modified version of a document
  ttpt build <sources> [--out <dir>]    build documents that reference each other
  ttpt publish <dir> [<id>...]          copy stored documents into a library directory
  ttpt verify                           check every file in the local store
  ttpt locations                        where get looks, in order
  ttpt mcp                              run the MCP server on stdio

stances: ${Object.keys(STANCES).join(', ')}
local store and records: ${'$'}TTPT_HOME (default ~/.ttpt)
exit: 0 ok · 1 not found, refused or failed a check · 4 usage or I/O error`;

class UsageError extends Error {}
const out = (s) => process.stdout.write(s.endsWith('\n') ? s : s + '\n');

function parse(args, options = {}) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (e) {
    throw new UsageError(e.message);
  }
}
const s = { type: 'string' };
const b = { type: 'boolean' };
const need = (cond, msg) => { if (!cond) throw new UsageError(msg); };

const commands = {
  async get(ctx, args) {
    const { values, positionals } = parse(args, { hint: s });
    need(positionals.length === 1, 'get: one ID');
    const r = await ops.get(ctx, { id: positionals[0], hint: values.hint });
    process.stdout.write(r.text);
    if (r.source !== 'local store') process.stderr.write(`fetched from ${r.source}; kept in the local store as information\n`);
  },
  async clause(ctx, args) {
    const { positionals } = parse(args);
    need(positionals.length === 1, 'clause: one <id>#<anchor>');
    out(await ops.clause(ctx, { address: positionals[0] }));
  },
  async refs(ctx, args) {
    const { positionals } = parse(args);
    need(positionals.length === 1, 'refs: one ID');
    out(await ops.refs(ctx, { id: positionals[0] }));
  },
  async path(ctx, args) {
    const { values, positionals } = parse(args, { full: b });
    need(positionals.length === 1, 'path: one <id>#<anchor>');
    out(await ops.path(ctx, { address: positionals[0], full: values.full }));
  },
  async diff(ctx, args) {
    const { values, positionals } = parse(args, { lines: b, full: b });
    need(positionals.length === 2, 'diff: two IDs');
    out(await ops.diff(ctx, { a: positionals[0], b: positionals[1], lines: values.lines, full: values.full }));
  },
  async adopt(ctx, args) {
    const { values, positionals } = parse(args, { expects: s, disagrees: s, 'drop-if': s, checked: s });
    need(positionals.length === 1, 'adopt: one ID');
    out(await ops.adopt(ctx, { id: positionals[0], expects: values.expects, disagrees: values.disagrees, dropIf: values['drop-if'], checked: values.checked }));
  },
  async adopted(ctx, args) {
    parse(args);
    out(await ops.adopted(ctx));
  },
  async context(ctx, args) {
    parse(args);
    out(await ops.applicable(ctx));
  },
  async drop(ctx, args) {
    const { values, positionals } = parse(args, { because: s, clause: s, quote: s });
    need(positionals.length === 1, 'drop: one ID');
    out(await ops.drop(ctx, { id: positionals[0], because: values.because, clause: values.clause, quote: values.quote }));
  },
  async deploy(ctx, args) {
    const { positionals } = parse(args);
    need(positionals.length === 1, 'deploy: one ID');
    out(await ops.deploy(ctx, { id: positionals[0] }));
  },
  async cite(ctx, args) {
    const { values, positionals } = parse(args, { instead: s });
    need(positionals.length === 4, 'cite: <id>#<anchor> <stance> <quote> <changed> [--instead <alternative>]');
    const [address, stance, quote, changed] = positionals;
    out(await ops.cite(ctx, { address, stance, quote, changed, instead: values.instead }));
  },
  async add(ctx, args) {
    const { positionals } = parse(args);
    need(positionals.length > 0, 'add: at least one file');
    out(await ops.add(ctx, { files: positionals }));
  },
  async derive(ctx, args) {
    const { positionals } = parse(args);
    need(positionals.length === 2, 'derive: <parent-id> <file>');
    out(await ops.derive(ctx, { parent: positionals[0], text: await readFile(positionals[1], 'utf8') }));
  },
  async build(ctx, args) {
    const { values, positionals } = parse(args, { out: s });
    need(positionals.length === 1, 'build: a sources directory');
    out(await ops.build(ctx, { sources: positionals[0], out: values.out }));
  },
  async publish(ctx, args) {
    const { positionals } = parse(args);
    need(positionals.length > 0, 'publish: a directory');
    out(await ops.publish(ctx, { dir: positionals[0], ids: positionals.slice(1) }));
  },
  async verify(ctx, args) {
    parse(args);
    const r = await ops.verify(ctx);
    out(r.text);
    return r.ok ? 0 : 1;
  },
  async locations(ctx, args) {
    parse(args);
    out(await ops.locations(ctx));
  },
  async mcp(ctx, args) {
    parse(args);
    const { serve } = await import('../src/mcp.mjs');
    await serve({ ctx });
  },
};

async function main([cmd, ...rest]) {
  if (cmd === undefined || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    out(USAGE);
    return cmd === undefined ? 4 : 0;
  }
  if (!Object.hasOwn(commands, cmd)) {
    process.stderr.write(`unknown command: ${cmd}\n\n${USAGE}\n`);
    return 4;
  }
  return (await commands[cmd](ops.context(), rest)) ?? 0;
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (e) => {
    process.stderr.write(`ttpt: ${e.message}\n`);
    if (process.env.TTPT_DEBUG) process.stderr.write(`${e.stack}\n`);
    process.exitCode = e instanceof TtptError ? 1 : 4;
  },
);
