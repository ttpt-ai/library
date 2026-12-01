// The local store: ~/.ttpt/store/<hex>.md (override the root with TTPT_HOME).
//
// Files are written once and never modified. Every read re-checks the file
// against its name; a file that fails is moved to quarantine, not served.

import { mkdir, readFile, writeFile, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { canonicalize, decode, textProblems, sha256Hex, storedFileProblems, HEX_PATTERN } from './digest.mjs';

export function ttptHome(env = process.env) {
  return env.TTPT_HOME || join(homedir(), '.ttpt');
}

export class TtptError extends Error {}

/** Accepts ttpt:sha256:<hex>, sha256:<hex> or a bare <hex>; returns <hex>. */
export function parseId(s) {
  const m = /^(?:ttpt:)?(?:sha256:)?([0-9a-f]{64})$/.exec(String(s ?? '').trim());
  if (!m) throw new TtptError(`not a document ID: ${JSON.stringify(s)} (expected ttpt:sha256:<64 hex>)`);
  return m[1];
}

export const idOf = (hex) => `ttpt:sha256:${hex}`;

export class Store {
  constructor(home = ttptHome()) {
    this.home = home;
    this.dir = join(home, 'store');
  }

  path(hex) {
    return join(this.dir, `${hex}.md`);
  }

  /** Canonicalise and store. Never overwrites. */
  async add(input) {
    const original = decode(input);
    const canonical = canonicalize(original);
    const problems = textProblems(canonical);
    if (problems.length) throw new TtptError(`not accepted as a document: ${problems.join('; ')}`);
    const hex = sha256Hex(canonical);
    await mkdir(this.dir, { recursive: true });
    let existed = false;
    try {
      await writeFile(this.path(hex), canonical, { encoding: 'utf8', flag: 'wx' });
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      existed = true;
    }
    return { hex, id: idOf(hex), changed: original !== canonical, existed, text: canonical };
  }

  /** The text, or null if absent. A file that fails its check is quarantined. */
  async read(hex) {
    let bytes;
    try {
      bytes = await readFile(this.path(hex));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
    const problems = storedFileProblems(`${hex}.md`, bytes);
    if (problems.length) {
      await this.quarantine(hex);
      return null;
    }
    return bytes.toString('utf8');
  }

  async list() {
    let names;
    try {
      names = await readdir(this.dir);
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    return names.filter((n) => /^[0-9a-f]{64}\.md$/.test(n)).map((n) => n.slice(0, 64)).sort();
  }

  /** Check every stored file; quarantine the bad ones. */
  async verify() {
    const good = [];
    const bad = [];
    let names = [];
    try {
      names = await readdir(this.dir);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    for (const name of names.sort()) {
      const problems = storedFileProblems(name, await readFile(join(this.dir, name)));
      if (problems.length) {
        bad.push({ name, problems });
        await this.quarantineName(name);
      } else {
        good.push(name.slice(0, 64));
      }
    }
    return { good, bad };
  }

  async quarantine(hex) {
    return this.quarantineName(`${hex}.md`);
  }

  async quarantineName(name) {
    const q = join(this.home, 'quarantine');
    await mkdir(q, { recursive: true });
    await rename(join(this.dir, name), join(q, `${name}.${Date.now()}`));
  }
}

export { HEX_PATTERN };
