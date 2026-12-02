// Finding a document by ID.
//
// Order: the local store; a location hint carried with the reference; the
// agent's own list (~/.ttpt/locations); the DNS pointer (_ttpt.ttpt.ai); the
// built-in defaults. Every candidate is hashed before it is accepted, and an
// accepted copy is saved to the local store.
//
// A location is a URL prefix (https://host/path/) or a local directory; the
// document is at <prefix><hex>.md.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveTxt as dnsResolveTxt } from 'node:dns/promises';
import { storedFileProblems } from './digest.mjs';
import { idOf, parseId, TtptError } from './store.mjs';

export const POINTER = '_ttpt.ttpt.ai';
export const DEFAULT_LOCATIONS = Object.freeze([
  'https://library.ttpt.ai/',
  'https://raw.githubusercontent.com/ttpt-ai/library/main/store/',
  'https://cdn.jsdelivr.net/gh/ttpt-ai/library@main/store/',
]);
const TIMEOUT_MS = 15000;

export async function configuredLocations(home) {
  let raw;
  try {
    raw = await readFile(join(home, 'locations'), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return raw
    .split(/\r?\n/)
    .map((l) => l.replace(/#.*/, '').trim())
    .filter(Boolean);
}

/** Locations from the DNS pointer: TXT "v=ttpt1 <prefix> <prefix> …". Never throws. */
export async function pointerLocations(resolveTxt = dnsResolveTxt) {
  try {
    const records = await resolveTxt(POINTER);
    const out = [];
    for (const chunks of records) {
      const parts = chunks.join('').trim().split(/\s+/);
      if (parts[0] === 'v=ttpt1') out.push(...parts.slice(1));
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Where get() will look, in order, without duplicates.
 * @returns {Promise<Array<{location: string, from: string}>>}
 */
export async function locations({ home, hint, env = process.env, resolveTxt } = {}) {
  const list = [];
  if (hint) list.push({ location: hint, from: 'hint' });
  for (const l of await configuredLocations(home)) list.push({ location: l, from: 'config' });
  if (!env.TTPT_NO_DNS) for (const l of await pointerLocations(resolveTxt)) list.push({ location: l, from: 'dns' });
  if (!env.TTPT_NO_DEFAULTS) for (const l of DEFAULT_LOCATIONS) list.push({ location: l, from: 'default' });
  const seen = new Set();
  return list.filter(({ location }) => (seen.has(location) ? false : (seen.add(location), true)));
}

function urlFor(location, hex) {
  // A hint may be the full URL of the file rather than a prefix.
  if (location.endsWith(`${hex}.md`)) return location;
  return location.endsWith('/') ? `${location}${hex}.md` : `${location}/${hex}.md`;
}

/** Raw bytes from one location, or null if it does not have the document. */
export async function fetchFrom(location, hex, { fetchImpl = globalThis.fetch } = {}) {
  if (/^https?:\/\//i.test(location)) {
    const res = await fetchImpl(urlFor(location, hex), { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'follow' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  const dir = location.startsWith('file:') ? fileURLToPath(location) : location;
  try {
    return await readFile(location.endsWith(`${hex}.md`) ? dir : join(dir, `${hex}.md`));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Get a document by ID.
 * @returns {Promise<{hex, id, text, source: string}>}
 */
export async function get(idOrHex, { store, hint, env = process.env, resolveTxt, fetchImpl } = {}) {
  const hex = parseId(idOrHex);
  const local = await store.read(hex);
  if (local !== null) return { hex, id: idOf(hex), text: local, source: 'local store' };

  const tried = [];
  for (const { location } of await locations({ home: store.home, hint, env, resolveTxt })) {
    let bytes;
    try {
      bytes = await fetchFrom(location, hex, { fetchImpl });
    } catch (err) {
      tried.push(`${location}: ${err.message}`);
      continue;
    }
    if (bytes === null) {
      tried.push(`${location}: not there`);
      continue;
    }
    const problems = storedFileProblems(`${hex}.md`, bytes);
    if (problems.length) {
      tried.push(`${location}: rejected (${problems[0]})`);
      continue;
    }
    const { text } = await store.add(bytes);
    return { hex, id: idOf(hex), text, source: location };
  }
  throw new TtptError(`${idOf(hex)} not found.\n  ${tried.join('\n  ') || 'no locations to try'}`);
}
