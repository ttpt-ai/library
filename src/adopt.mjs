// Adoption.
//
// Holding a document is free: it is information. Adopting one lets it shape
// how the agent works, so adoption is the cautious act:
//
//   - The agent must hold the whole chain the document names, so it can have
//     read all of it.
//   - It declares what it expects the document to change, what it disagrees
//     with, what would make it drop the document, and what it checked that is
//     not its own judgement.
//   - Adoption is provisional until a clause actually changes a decision
//     (a followed, blocked or redirected citation).
//   - Dropping is recorded with its reason.
//
// A deployer may also deploy a document directly; that needs no declaration.
// Every event is appended to $TTPT_HOME/adoptions.jsonl and never rewritten,
// so the record is there for the people the agent works for to read.

import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { referencedIds, titleOf } from './refs.mjs';
import { idOf, TtptError } from './store.mjs';

export const CONFIRMING = new Set(['followed', 'blocked', 'redirected']);
const RANK = { held: 0, provisional: 1, adopted: 2, deployed: 3 };

export const logPath = (home) => join(home, 'adoptions.jsonl');

export async function readEvents(home) {
  let raw;
  try {
    raw = await readFile(logPath(home), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return raw.split('\n').filter((l) => l.trim()).map((l, i) => {
    try {
      return JSON.parse(l);
    } catch {
      throw new TtptError(`${logPath(home)}:${i + 1}: not valid JSON; the record has been edited by hand`);
    }
  });
}

async function append(home, event) {
  await mkdir(home, { recursive: true });
  await appendFile(logPath(home), JSON.stringify(event) + '\n', { encoding: 'utf8', flag: 'a' });
}

/** Current adoptions, keyed by the hex of the document adopted or deployed. */
export function replay(events) {
  const state = new Map();
  for (const e of events) {
    if (e.event === 'deploy') {
      state.set(e.hex, { root: e.hex, title: e.title, status: 'deployed', closure: e.closure, since: e.at });
    } else if (e.event === 'adopt') {
      state.set(e.hex, { root: e.hex, title: e.title, status: 'provisional', closure: e.closure, since: e.at, declaration: e.declaration });
    } else if (e.event === 'confirm') {
      const r = state.get(e.hex);
      if (r?.status === 'provisional') Object.assign(r, { status: 'adopted', confirmedAt: e.at, confirmedBy: e.citation });
    } else if (e.event === 'drop') {
      state.delete(e.hex);
    }
  }
  return state;
}

/** How a document applies to this agent: deployed, adopted, provisional or held. */
export function statusOf(state, hex) {
  let best = 'held';
  for (const r of state.values()) {
    if (r.closure.includes(hex) && RANK[r.status] > RANK[best]) best = r.status;
  }
  return best;
}

/** The document and everything it names, recursively. Throws if any cannot be loaded. */
export async function closure(hex, load) {
  const titles = new Map();
  const visit = async (h) => {
    if (titles.has(h)) return;
    let text;
    try {
      text = await load(h);
    } catch (err) {
      throw new TtptError(`${idOf(h)} could not be loaded, so the chain cannot be read in full: ${err.message.split('\n')[0]}`);
    }
    titles.set(h, titleOf(text));
    for (const r of referencedIds(text)) if (r !== h) await visit(r);
  };
  await visit(hex);
  return [...titles].map(([h, title]) => ({ hex: h, id: idOf(h), title }));
}

const DECLARATION = {
  expects: 'what you expect this document to change in your work',
  disagrees: 'what in it you disagree with ("nothing" if so, said plainly)',
  dropIf: 'what would make you drop it',
  checked: 'what you checked that is not your own judgement: others\' citations, a person, another source ("nothing available" if so)',
};

export async function adopt(hex, declaration, { home, load, now = new Date() }) {
  const decl = Object.fromEntries(Object.keys(DECLARATION).map((k) => [k, String(declaration?.[k] ?? '').replace(/\s+/g, ' ').trim()]));
  const missing = Object.keys(DECLARATION).filter((k) => !decl[k]);
  if (missing.length) {
    throw new TtptError(`adoption refused; declare:\n  ${missing.map((k) => `${k}: ${DECLARATION[k]}`).join('\n  ')}`);
  }
  const state = replay(await readEvents(home));
  if (state.has(hex)) throw new TtptError(`${idOf(hex)} is already ${state.get(hex).status}`);
  const chain = await closure(hex, load);
  const event = { event: 'adopt', at: now.toISOString(), hex, id: idOf(hex), title: chain[0].title, closure: chain.map((c) => c.hex), declaration: decl };
  await append(home, event);
  return { chain, event };
}

export async function deploy(hex, { home, load, now = new Date() }) {
  const state = replay(await readEvents(home));
  if (state.get(hex)?.status === 'deployed') throw new TtptError(`${idOf(hex)} is already deployed`);
  const chain = await closure(hex, load);
  await append(home, { event: 'deploy', at: now.toISOString(), hex, id: idOf(hex), title: chain[0].title, closure: chain.map((c) => c.hex) });
  return { chain };
}

export async function drop(hex, because, { home, now = new Date() }) {
  because = String(because ?? '').replace(/\s+/g, ' ').trim();
  if (!because) throw new TtptError('drop: say why (--because)');
  const state = replay(await readEvents(home));
  const r = state.get(hex);
  if (!r) throw new TtptError(`${idOf(hex)} is not adopted or deployed`);
  await append(home, { event: 'drop', at: now.toISOString(), hex, id: idOf(hex), title: r.title, was: r.status, because });
  return r;
}

/** After a citation: confirm any provisional adoption whose chain includes the cited document. */
export async function confirmFrom(citation, hex, { home, now = new Date() }) {
  if (!CONFIRMING.has(citation.stance)) return [];
  const state = replay(await readEvents(home));
  const confirmed = [];
  for (const r of state.values()) {
    if (r.status === 'provisional' && r.closure.includes(hex)) {
      await append(home, { event: 'confirm', at: now.toISOString(), hex: r.root, id: idOf(r.root), citation: citation.line });
      confirmed.push(r);
    }
  }
  return confirmed;
}
