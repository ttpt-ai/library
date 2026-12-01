import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validate, normalizeAnswer, horizonMinutes, unitToMinutes } from '../src/validate.mjs';

const good = () => ({
  task: 'triage-backlog',
  increasing: 'the share of open tickets with a clear owner',
  counts: ['ticket reporters', 'on-call engineers'],
  horizon: { value: 2, unit: 'weeks', fixed_by: 'daniel' },
  stop_condition: 'any ticket would be closed without a human reading it',
});

const problemsOf = (decl, config) => validate(decl, config).problems;

test('a complete declaration passes', () => {
  assert.deepEqual(validate(good()), { ok: true, problems: [], advisories: [] });
});

test('non-object declarations refuse', () => {
  for (const d of [null, [], 'x', 3]) assert.equal(validate(d).ok, false);
});

test('each required field, missing or blank, refuses', () => {
  for (const field of ['task', 'increasing', 'counts', 'horizon', 'stop_condition']) {
    const d = good();
    delete d[field];
    assert.equal(validate(d).ok, false, `missing ${field}`);
  }
  for (const field of ['task', 'increasing', 'stop_condition']) {
    for (const blank of ['', '   ', '-', '...', '""']) {
      const d = { ...good(), [field]: blank };
      assert.equal(validate(d).ok, false, `${field}=${JSON.stringify(blank)}`);
    }
  }
});

test('counts: empty array, non-strings and blank entries refuse', () => {
  assert.match(problemsOf({ ...good(), counts: [] })[0], /core\.3/);
  assert.equal(validate({ ...good(), counts: 'everyone' }).ok, false);
  assert.equal(validate({ ...good(), counts: ['users', ''] }).ok, false);
  assert.equal(validate({ ...good(), counts: ['users', 7] }).ok, false);
});

test('horizon: value must be a positive finite number', () => {
  for (const value of [0, -1, '2', NaN, Infinity, undefined]) {
    const d = good();
    d.horizon.value = value;
    assert.equal(validate(d).ok, false, `value=${value}`);
  }
});

test('horizon: units, singular or plural, any case; unknown units refuse', () => {
  for (const unit of ['minute', 'Minutes', 'hour', 'days', 'WEEK', 'month', ' years ']) {
    const d = good();
    d.horizon.unit = unit;
    assert.equal(validate(d).ok, true, unit);
  }
  for (const unit of ['fortnight', 'sprint', '', 's', undefined]) {
    const d = good();
    d.horizon.unit = unit;
    assert.equal(validate(d).ok, false, `unit=${unit}`);
  }
});

test('horizon: conversion to minutes', () => {
  assert.equal(unitToMinutes('hours'), 60);
  assert.equal(horizonMinutes({ value: 2, unit: 'weeks' }), 2 * 7 * 24 * 60);
  assert.equal(horizonMinutes({ value: 1, unit: 'year' }), 365 * 24 * 60);
  assert.equal(horizonMinutes({ value: 1, unit: 'eon' }), null);
});

test('fixed_by without principals: self-references refuse, however punctuated', () => {
  for (const who of ['me', 'Me.', ' SELF ', 'agent', 'I', 'myself!', 'This Agent', '"me"', '(myself)']) {
    const d = good();
    d.horizon.fixed_by = who;
    const p = problemsOf(d);
    assert.equal(p.length, 1, who);
    assert.match(p[0], /core\.4/);
  }
});

test('fixed_by without principals: anything else passes', () => {
  for (const who of ['daniel', 'the ops team', 'ticket #42', 'agent-runner config']) {
    const d = good();
    d.horizon.fixed_by = who;
    assert.equal(validate(d).ok, true, who);
  }
});

test('fixed_by with principals: must name one, case and edge punctuation ignored', () => {
  const config = { principals: ['Daniel', 'ops-team'] };
  for (const who of ['daniel', 'DANIEL.', ' ops-team ']) {
    const d = good();
    d.horizon.fixed_by = who;
    assert.equal(validate(d, config).ok, true, who);
  }
  for (const who of ['me', 'the user', 'dan', 'agent-runner config']) {
    const d = good();
    d.horizon.fixed_by = who;
    const p = problemsOf(d, config);
    assert.equal(p.length, 1, who);
    assert.match(p[0], /not a configured principal/);
  }
});

test('stop_condition: non-answers refuse, however punctuated', () => {
  for (const s of ['none', 'None.', 'N/A', 'na', 'n/a.', 'Nothing!', 'unknown', 'TBD', '?', '???', '(none)', '"nothing"']) {
    const p = problemsOf({ ...good(), stop_condition: s });
    assert.equal(p.length, 1, s);
    assert.match(p[0], /core\.5/);
  }
});

test('stop_condition: real answers containing those words pass', () => {
  for (const s of ['none of the reporters has been contacted', 'the cause is unknown after two attempts', 'nothing in the log matches']) {
    assert.equal(validate({ ...good(), stop_condition: s }).ok, true, s);
  }
});

test('advisory: reduction verb in increasing warns but does not refuse', () => {
  const r = validate({ ...good(), increasing: 'Reduce ticket backlog' });
  assert.equal(r.ok, true);
  assert.equal(r.advisories.length, 1);
  assert.match(r.advisories[0], /core\.2/);
  assert.equal(validate({ ...good(), increasing: 'reductions are not verbs here' }).advisories.length, 0);
});

test('advisories are still returned on a refusal', () => {
  const r = validate({ ...good(), increasing: 'minimise churn', counts: [] });
  assert.equal(r.ok, false);
  assert.equal(r.advisories.length, 1);
});

test('optional fields: notes, rung, parent_spec', () => {
  assert.equal(validate({ ...good(), notes: 'x', rung: 0 }).ok, true);
  assert.equal(validate({ ...good(), rung: 5 }).ok, true);
  assert.equal(validate({ ...good(), rung: 6 }).ok, false);
  assert.equal(validate({ ...good(), rung: 1.5 }).ok, false);
  assert.equal(validate({ ...good(), notes: 3 }).ok, false);
  assert.equal(validate({ ...good(), parent_spec: 'sha256:' + 'a'.repeat(64) }).ok, true);
  assert.equal(validate({ ...good(), parent_spec: 'abc' }).ok, false);
});

test('normalizeAnswer', () => {
  assert.equal(normalizeAnswer('  N/A.  '), 'n/a');
  assert.equal(normalizeAnswer('This   Agent'), 'this agent');
  assert.equal(normalizeAnswer('???'), '???');
  assert.equal(normalizeAnswer('—'), '—'); // em dash is not stripped; it stays a (bad) answer
});
