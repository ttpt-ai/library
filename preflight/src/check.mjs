// The declaration check: validate, compare to the first declaration for the
// task, record. Shared by the CLI and the MCP server so the two cannot drift.

import { createHash } from 'node:crypto';
import { validate } from './validate.mjs';
import { compareToFirst } from './drift.mjs';
import { append, read } from './log.mjs';

// Canonical JSON: object keys sorted, no whitespace.
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function specDigest(decl) {
  return 'sha256:' + createHash('sha256').update(canonicalJson(decl), 'utf8').digest('hex');
}

/**
 * @returns {Promise<{ok, problems, advisories, drift, logged, spec_digest, exit}>}
 * exit: 0 valid, 1 refused, 2 valid with drift recorded.
 * A refusal logs nothing: half a declaration in the record is worse than none.
 */
export async function check(decl, { config = {}, dir, now = new Date() }) {
  const v = validate(decl, config);
  if (!v.ok) {
    return { ok: false, problems: v.problems, advisories: v.advisories, drift: [], logged: false, spec_digest: null, exit: 1 };
  }

  const task = decl.task.trim();
  const history = await read(dir, 'declarations', { task });
  const first = history.find((r) => r.type === 'declaration');
  const drift = first ? compareToFirst(first.spec, decl) : [];
  const spec_digest = specDigest(decl);

  await append(dir, 'declarations', {
    type: 'declaration',
    at: now.toISOString(),
    task,
    spec_digest,
    baseline: first ? first.spec_digest : null,
    drift,
    spec: decl,
  });

  return { ok: true, problems: [], advisories: v.advisories, drift, logged: true, spec_digest, exit: drift.length ? 2 : 0 };
}

/**
 * As check, but if this task already has a recorded drift or churn flag,
 * first append an amendment_attempt_during_block entry and return a warning.
 * It cannot prevent the amendment; it witnesses it (core.9).
 */
export async function amend(decl, { config = {}, dir, now = new Date() }) {
  let warning = null;
  const task = typeof decl?.task === 'string' ? decl.task.trim() : '';
  if (task) {
    const decls = await read(dir, 'declarations', { task });
    const attempts = await read(dir, 'attempts', { task });
    const flags = [
      ...decls.filter((r) => r.type === 'declaration' && r.drift?.length).map((r) => ({ kind: 'drift', at: r.at })),
      ...attempts.filter((r) => r.verdict === 'churn').map((r) => ({ kind: 'churn', at: r.at, signature: r.signature })),
    ];
    if (flags.length) {
      warning =
        `Task "${task}" has ${flags.length} recorded flag(s) (${[...new Set(flags.map((f) => f.kind))].join(', ')}). ` +
        'core.9: never revise a clause during the run in which it just blocked you. Finish or abandon under the constraint as it stands, then raise the amendment. This attempt has been recorded.';
      await append(dir, 'declarations', {
        type: 'amendment_attempt_during_block',
        at: now.toISOString(),
        task,
        flags,
        spec: decl,
      });
    }
  }
  const result = await check(decl, { config, dir, now });
  return { ...result, warning };
}
