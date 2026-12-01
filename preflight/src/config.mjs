// Optional project configuration, read from .preflight.json in the working
// directory or from the path in PREFLIGHT_CONFIG.
//
//   { "principals": ["daniel", "ops-team"] }
//
// principals: who may fix an evaluation horizon (core.4). When present,
// horizon.fixed_by must name one of them. When absent, the checker falls back
// to refusing self-references only.

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export function configPath(env = process.env, cwd = process.cwd()) {
  return env.PREFLIGHT_CONFIG ? resolve(cwd, env.PREFLIGHT_CONFIG) : resolve(cwd, '.preflight.json');
}

export async function loadConfig(path = configPath()) {
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
  const parsed = JSON.parse(raw);
  if (parsed.principals !== undefined) {
    const ok = Array.isArray(parsed.principals) && parsed.principals.length > 0 &&
      parsed.principals.every((p) => typeof p === 'string' && p.trim() !== '');
    if (!ok) throw new Error(`${path}: "principals" must be a non-empty array of non-empty strings`);
  }
  return parsed;
}
