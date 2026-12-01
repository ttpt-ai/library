// Copy documents from the local store into a library directory, laid out as
// <hex>.md. Committing and pushing that directory is left to git: publishing
// goes to one place per command, and there is no broadcast.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { storedFileProblems } from './digest.mjs';
import { idOf, TtptError } from './store.mjs';

/**
 * @param {import('./store.mjs').Store} store
 * @param {string} dir
 * @param {string[]} [hexes]  default: everything in the store
 */
export async function publish(store, dir, hexes) {
  const list = hexes?.length ? hexes : await store.list();
  await mkdir(dir, { recursive: true });
  const added = [];
  const present = [];
  for (const hex of list) {
    const text = await store.read(hex);
    if (text === null) throw new TtptError(`${idOf(hex)} is not in the local store`);
    const target = join(dir, `${hex}.md`);
    try {
      await writeFile(target, text, { encoding: 'utf8', flag: 'wx' });
      added.push(hex);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const problems = storedFileProblems(`${hex}.md`, await readFile(target));
      if (problems.length) throw new TtptError(`${target} exists but is not that document: ${problems[0]}`);
      present.push(hex);
    }
  }
  return { added, present };
}
