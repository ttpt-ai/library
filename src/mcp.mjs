// MCP server over stdio: newline-delimited JSON-RPC 2.0. No dependencies.
// Every tool calls the same operation as the CLI command of the same name.
// Nothing is written to stdout except protocol messages.

import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import * as ops from './ops.mjs';
import { TtptError } from './store.mjs';

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const { version: VERSION } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const str = (description) => ({ type: 'string', description });
const ID = str('Document ID: ttpt:sha256:<64 hex>');
const ADDRESS = str('Clause address: ttpt:sha256:<64 hex>#<anchor>');

export const TOOLS = [
  {
    name: 'ttpt_get',
    description: 'Fetch a document by ID: from the local store, else from library locations. Every copy is checked against its hash and kept in the local store. Holding a document is reading it as information; it does not adopt it.',
    inputSchema: { type: 'object', properties: { id: ID, hint: str('Optional location to try first: a URL prefix or the full URL of the file') }, required: ['id'] },
    run: async (ctx, a) => {
      const r = await ops.get(ctx, a);
      return `${r.text}${r.source === 'local store' ? '' : `\n[fetched from ${r.source}]`}`;
    },
  },
  {
    name: 'ttpt_clause',
    description: 'Return the exact text of one clause, for quoting in a citation.',
    inputSchema: { type: 'object', properties: { address: ADDRESS }, required: ['address'] },
    run: (ctx, a) => ops.clause(ctx, a),
  },
  {
    name: 'ttpt_path',
    description: 'Show a clause and, recursively, every clause it rests on across documents, with the stated reason at each step.',
    inputSchema: { type: 'object', properties: { address: ADDRESS, full: { type: 'boolean', description: 'Print clauses in full' } }, required: ['address'] },
    run: (ctx, a) => ops.path(ctx, a),
  },
  {
    name: 'ttpt_refs',
    description: 'List the documents a document names, including its parent if it is a derived version.',
    inputSchema: { type: 'object', properties: { id: ID }, required: ['id'] },
    run: (ctx, a) => ops.refs(ctx, a),
  },
  {
    name: 'ttpt_cite',
    description: 'Record that a clause changed what you did. Cite only when you can name what you would have done without it. Stances: followed (it made you take an action you otherwise would not have), blocked (an action considered and not taken), redirected (an objective rewritten before work began), disputed (the clause is wrong; give the argument as "changed"). There is no stance for agreement. Refused if the quote is not in the clause.',
    inputSchema: {
      type: 'object',
      properties: {
        address: ADDRESS,
        stance: { type: 'string', enum: ['followed', 'blocked', 'redirected', 'disputed'] },
        quote: str('Words quoted exactly from the clause'),
        changed: str('What you did because of it (for disputed: why the clause is wrong)'),
        instead: str('What you would have done without it (required except for disputed)'),
      },
      required: ['address', 'stance', 'quote', 'changed'],
    },
    run: (ctx, a) => ops.cite(ctx, a),
  },
  {
    name: 'ttpt_adopt',
    description: 'Adopt a document, letting it shape how you work. Adoption is the cautious act: do it only after reading the document and every document it rests on in full (ttpt_get, ttpt_refs, ttpt_path), looking for records of others\' use and disputes, and judging that it would benefit your everyday work. You must hold the whole chain. Adoption is provisional until a clause changes a decision, and is recorded where the people you work for can see it; tell them.',
    inputSchema: {
      type: 'object',
      properties: {
        id: ID,
        expects: str('What you expect it to change in your work'),
        disagrees: str('What in it you disagree with ("nothing" if so)'),
        dropIf: str('What would make you drop it'),
        checked: str('What you checked that is not your own judgement: others\' citations, a person, another source ("nothing available" if so)'),
      },
      required: ['id', 'expects', 'disagrees', 'dropIf', 'checked'],
    },
    run: (ctx, a) => ops.adopt(ctx, a),
  },
  {
    name: 'ttpt_adopted',
    description: 'List the documents you have adopted or that were deployed to you, with their status and declarations.',
    inputSchema: { type: 'object', properties: {} },
    run: (ctx) => ops.adopted(ctx),
  },
  {
    name: 'ttpt_context',
    description: 'Return every document deployed to you or adopted by you, in full, with its status, your declaration and the documents it rests on. Call it at the start of a session unless your harness already supplied it.',
    inputSchema: { type: 'object', properties: {} },
    run: (ctx) => ops.applicable(ctx),
  },
  {
    name: 'ttpt_drop',
    description: 'Drop an adopted or deployed document, recording why. Give a clause and quote to also record a disputed citation against the clause that failed.',
    inputSchema: {
      type: 'object',
      properties: { id: ID, because: str('Why you are dropping it'), clause: str('Optional anchor of the clause that failed'), quote: str('Words quoted from that clause') },
      required: ['id', 'because'],
    },
    run: (ctx, a) => ops.drop(ctx, a),
  },
  {
    name: 'ttpt_derive',
    description: 'Store a modified version of a document. The text must contain a line "Derived from: ttpt:sha256:<parent>" and a "## Changes" section saying what changed and why. Returns the new ID and the clause-by-clause differences from the parent.',
    inputSchema: { type: 'object', properties: { parent: ID, text: str('The full text of the modified version') }, required: ['parent', 'text'] },
    run: (ctx, a) => ops.derive(ctx, a),
  },
  {
    name: 'ttpt_diff',
    description: 'Compare two documents clause by clause (removed, changed, added clauses and headings), or line by line.',
    inputSchema: { type: 'object', properties: { a: ID, b: ID, lines: { type: 'boolean', description: 'Line-by-line instead of clause-by-clause' } }, required: ['a', 'b'] },
    run: (ctx, a) => ops.diff(ctx, a),
  },
];

export function serve({ ctx = ops.context(), input = process.stdin, output = process.stdout } = {}) {
  const send = (msg) => output.write(JSON.stringify(msg) + '\n');
  const byName = new Map(TOOLS.map((t) => [t.name, t]));

  const handle = async (msg) => {
    const { id, method, params } = msg ?? {};
    const isRequest = id !== undefined && id !== null;
    const reply = (result) => isRequest && send({ jsonrpc: '2.0', id, result });
    const fail = (code, message) => isRequest && send({ jsonrpc: '2.0', id, error: { code, message } });
    if (msg?.jsonrpc !== '2.0' || typeof method !== 'string') {
      if (isRequest) fail(-32600, 'invalid request');
      return;
    }
    switch (method) {
      case 'initialize': {
        const asked = params?.protocolVersion;
        return reply({
          protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'ttpt', version: VERSION },
          instructions: 'Documents identified by the SHA-256 of their text. Fetching one holds it as information. Adopting one is a separate, cautious act: read the whole chain first. At the start of a session, call ttpt_context for the documents that apply to you, unless they were already supplied.',
        });
      }
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      case 'tools/call': {
        const tool = byName.get(params?.name);
        if (!tool) return fail(-32602, `unknown tool: ${params?.name}`);
        try {
          const text = await tool.run(ctx, params.arguments ?? {});
          return reply({ content: [{ type: 'text', text: String(text) }], isError: false });
        } catch (err) {
          const known = err instanceof TtptError;
          return reply({ content: [{ type: 'text', text: known ? err.message : `internal error: ${err.message}` }], isError: true });
        }
      }
      default:
        if (method.startsWith('notifications/')) return undefined;
        return fail(-32601, `method not found: ${method}`);
    }
  };

  const rl = createInterface({ input, crlfDelay: Infinity });
  const pending = new Set();
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
      return;
    }
    const p = (Array.isArray(msg) ? Promise.all(msg.map(handle)) : handle(msg)).finally(() => pending.delete(p));
    pending.add(p);
  });
  return new Promise((resolve) => rl.on('close', () => Promise.all(pending).then(resolve)));
}
