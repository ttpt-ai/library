// Append-only JSONL record under .audit/ (or PREFLIGHT_DIR).
//
// No rewrites, no compaction, no deletes. There is deliberately no function
// here that opens a log file for anything other than appending or reading.

import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export const FILES = Object.freeze({
  declarations: 'declarations.jsonl',
  attempts: 'attempts.jsonl',
  citations: 'citations.jsonl',
});

export function auditDir(env = process.env, cwd = process.cwd()) {
  return resolve(cwd, env.PREFLIGHT_DIR || '.audit');
}

function fileFor(dir, name) {
  const file = FILES[name];
  if (!file) throw new Error(`unknown log: ${name}`);
  return join(dir, file);
}

export async function append(dir, name, record) {
  await mkdir(dir, { recursive: true });
  await appendFile(fileFor(dir, name), JSON.stringify(record) + '\n', { encoding: 'utf8', flag: 'a' });
}

export async function read(dir, name, { task } = {}) {
  const path = fileFor(dir, name);
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const records = [];
  raw.split('\n').forEach((line, i) => {
    if (line.trim() === '') return;
    try {
      records.push(JSON.parse(line));
    } catch {
      throw new Error(`${path}:${i + 1}: not valid JSON — the log has been edited by hand or truncated`);
    }
  });
  return task === undefined ? records : records.filter((r) => r.task === task);
}
