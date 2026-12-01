import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/preflight.mjs', import.meta.url));

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'preflight-cli-'));
  const run = (args, input) =>
    spawnSync(process.execPath, [BIN, ...args], {
      cwd: dir,
      input,
      encoding: 'utf8',
      env: { ...process.env, PREFLIGHT_DIR: join(dir, '.audit'), PREFLIGHT_CONFIG: join(dir, 'none.json') },
    });
  const spec = async (name, over = {}) => {
    const path = join(dir, name);
    await writeFile(path, JSON.stringify({
      task: 'cli',
      increasing: 'tickets with an owner',
      counts: ['reporters', 'engineers'],
      horizon: { value: 1, unit: 'week', fixed_by: 'daniel' },
      stop_condition: 'a ticket closed unread',
      ...over,
    }));
    return path;
  };
  return { dir, run, spec };
}

test('exit 0, 2, 1 for check; refusal block after advisories; refusal logs nothing', async () => {
  const { run, spec } = await setup();
  assert.equal(run(['check', await spec('a.json')]).status, 0);
  const drift = run(['check', await spec('b.json', { counts: ['reporters'] })]);
  assert.equal(drift.status, 2);
  assert.match(drift.stderr, /DRIFT[\s\S]*engineers/);
  const refused = run(['check', await spec('c.json', { increasing: 'reduce backlog', stop_condition: 'N/A' })]);
  assert.equal(refused.status, 1);
  assert.ok(refused.stderr.indexOf('advisory') < refused.stderr.indexOf('REFUSED'));
  assert.equal(run(['log']).stdout.trim().split('\n').length, 2);
});

test('check reads stdin and supports --json', async () => {
  const { run } = await setup();
  const r = run(['check', '-', '--json'], JSON.stringify({ task: 'x' }));
  assert.equal(r.status, 1);
  assert.equal(JSON.parse(r.stdout).ok, false);
});

test('exit 3 for churn', async () => {
  const { run } = await setup();
  const codes = [1, 2, 3].map((n) => run(['attempt', 'cli', '--error', `Error at /a.js:${n}:1`]).status);
  assert.deepEqual(codes, [0, 0, 3]);
  assert.equal(run(['log', '--attempts', '--task', 'cli']).stdout.trim().split('\n').length, 3);
});

test('exit 4 for usage and I/O errors', async () => {
  const { run, dir } = await setup();
  assert.equal(run([]).status, 4);
  assert.equal(run(['frobnicate']).status, 4);
  assert.equal(run(['check']).status, 4);
  assert.equal(run(['check', join(dir, 'missing.json')]).status, 4);
  assert.equal(run(['check', '-'], '{not json').status, 4);
  assert.equal(run(['attempt', 'cli']).status, 4);
  assert.equal(run(['check', '--bogus', 'x']).status, 4);
});

test('digest prints sha256:<hex>', async () => {
  const { run, dir } = await setup();
  const f = join(dir, 'd.md');
  await writeFile(f, 'x\r\n\r\n');
  const r = run(['digest', f]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), 'sha256:73cb3858a687a8494ca3323053016282f3dad39d42cf62ca4e79dda2aac7d9ac');
});

test('principals from .preflight.json are enforced', async () => {
  const { run, spec, dir } = await setup();
  const cfg = join(dir, 'cfg.json');
  await writeFile(cfg, JSON.stringify({ principals: ['ops-team'] }));
  const r = spawnSync(process.execPath, [BIN, 'check', await spec('p.json')], {
    cwd: dir, encoding: 'utf8',
    env: { ...process.env, PREFLIGHT_DIR: join(dir, '.audit'), PREFLIGHT_CONFIG: cfg },
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not a configured principal/);
});
