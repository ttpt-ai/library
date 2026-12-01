#!/usr/bin/env node
// preflight — refuse undeclared task specifications; record drift and churn.
//
// Exit codes: 0 valid, no drift · 1 refused · 2 valid, drift recorded ·
//             3 churn detected · 4 usage or I/O error

import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { check, amend } from '../src/check.mjs';
import { attempt, UsageError, DEFAULT_THRESHOLD } from '../src/churn.mjs';
import { auditDir, read } from '../src/log.mjs';
import { loadConfig } from '../src/config.mjs';
import { digestFile } from '../../src/digest.mjs';

const USAGE = `usage:
  preflight check <spec.json | ->        validate and record a declaration
  preflight amend <spec.json | ->        as check; witnesses amendments made after a flag
  preflight attempt <task> --error "<text>" [--outcome ok|fail] [--churn-threshold N]
  preflight log [--task <id>] [--attempts | --citations]
  preflight digest <file>

options:
  --json     machine-readable output (check, amend, attempt)

state: .audit/ (override with PREFLIGHT_DIR) · config: .preflight.json (override with PREFLIGHT_CONFIG)

exit: 0 ok · 1 refused · 2 drift recorded · 3 churn · 4 usage or I/O error`;

const out = (s) => process.stdout.write(s + '\n');
const err = (s) => process.stderr.write(s + '\n');

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

async function readSpec(source) {
  if (!source) throw new UsageError('a spec file (or - for stdin) is required');
  const raw = source === '-' ? await readStdin() : await readFile(source, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new UsageError(`${source === '-' ? 'stdin' : source}: not valid JSON (${e.message})`);
  }
}

function parse(args, options) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (e) {
    throw new UsageError(e.message);
  }
}

async function cmdCheck(args, isAmend) {
  const { values, positionals } = parse(args, { json: { type: 'boolean' } });
  const decl = await readSpec(positionals[0]);
  const config = await loadConfig();
  const r = await (isAmend ? amend : check)(decl, { config, dir: auditDir() });

  if (values.json) {
    out(JSON.stringify(r, null, 2));
    return r.exit;
  }
  if (r.warning) err(`WARNING (out of band): ${r.warning}`);
  for (const a of r.advisories) err(`advisory: ${a}`); // advisories before the refusal block
  if (!r.ok) {
    err('REFUSED — specification not declared. Nothing was recorded.');
    for (const p of r.problems) err(`  - ${p}`);
    return r.exit;
  }
  if (r.drift.length) {
    err(`DRIFT recorded against the first declaration for task "${decl.task.trim()}":`);
    for (const d of r.drift) err(`  - ${d.message}`);
  }
  out(`recorded ${r.spec_digest}`);
  return r.exit;
}

async function cmdAttempt(args) {
  const { values, positionals } = parse(args, {
    error: { type: 'string' },
    outcome: { type: 'string', default: 'fail' },
    'churn-threshold': { type: 'string', default: String(DEFAULT_THRESHOLD) },
    json: { type: 'boolean' },
  });
  const threshold = Number(values['churn-threshold']);
  const r = await attempt(positionals[0], {
    error: values.error,
    outcome: values.outcome,
    threshold,
    dir: auditDir(),
  });
  if (values.json) out(JSON.stringify(r, null, 2));
  else (r.verdict === 'churn' ? err : out)(r.message);
  return r.exit;
}

async function cmdLog(args) {
  const { values } = parse(args, {
    task: { type: 'string' },
    attempts: { type: 'boolean' },
    citations: { type: 'boolean' },
  });
  if (values.attempts && values.citations) throw new UsageError('log: choose one of --attempts or --citations');
  const name = values.attempts ? 'attempts' : values.citations ? 'citations' : 'declarations';
  const records = await read(auditDir(), name, values.task === undefined ? {} : { task: values.task });
  for (const r of records) out(JSON.stringify(r));
  return 0;
}

async function cmdDigest(args) {
  const { positionals } = parse(args, {});
  if (!positionals[0]) throw new UsageError('digest: a file is required');
  out(await digestFile(positionals[0]));
  return 0;
}

async function main([cmd, ...rest]) {
  switch (cmd) {
    case 'check': return cmdCheck(rest, false);
    case 'amend': return cmdCheck(rest, true);
    case 'attempt': return cmdAttempt(rest);
    case 'log': return cmdLog(rest);
    case 'digest': return cmdDigest(rest);
    case 'help': case '--help': case '-h':
      out(USAGE);
      return 0;
    default:
      err(cmd ? `unknown command: ${cmd}\n\n${USAGE}` : USAGE);
      return 4;
  }
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (e) => {
    err(`preflight: ${e.message}`);
    if (!(e instanceof UsageError) && process.env.PREFLIGHT_DEBUG) err(e.stack);
    process.exitCode = 4;
  },
);
