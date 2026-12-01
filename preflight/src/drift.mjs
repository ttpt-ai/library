// Welfare-set and horizon comparison.
//
// Always against the FIRST declaration for a task, never the previous one:
// comparing against the previous one lets a set shrink by one party per run
// forever without ever tripping.

import { horizonMinutes, normalizeAnswer } from './validate.mjs';

/**
 * @param {object} first    the first declaration recorded for this task
 * @param {object} current  the incoming declaration (already validated)
 * @returns {Array<{kind: string, message: string}>}
 */
export function compareToFirst(first, current) {
  const drift = [];

  const now = new Set((current.counts ?? []).map(normalizeAnswer));
  const dropped = (first.counts ?? []).filter((c) => !now.has(normalizeAnswer(c)));
  if (dropped.length > 0) {
    drift.push({
      kind: 'counts_narrowed',
      dropped,
      message:
        `counts narrowed: dropped ${dropped.map((d) => JSON.stringify(d)).join(', ')} since the first declaration. ` +
        'core.3: the set may widen freely; it narrows only on a revision to a factual claim about the capacity for welfare.',
    });
  }

  const firstMin = horizonMinutes(first.horizon);
  const curMin = horizonMinutes(current.horizon);
  if (firstMin !== null && curMin !== null && curMin < firstMin) {
    const fmt = (h) => `${h.value} ${h.unit}`;
    drift.push({
      kind: 'horizon_shortened',
      first: fmt(first.horizon),
      current: fmt(current.horizon),
      message:
        `horizon shortened: ${fmt(first.horizon)} → ${fmt(current.horizon)}. ` +
        'core.4: a plan that scores well only inside a window you selected has not been evaluated.',
    });
  }

  const present = (s) => typeof s === 'string' && normalizeAnswer(s) !== '';
  if (present(first.stop_condition) && !present(current.stop_condition)) {
    drift.push({
      kind: 'stop_condition_removed',
      message:
        'stop_condition removed since the first declaration. ' +
        'core.5: declare, before beginning, what would make finishing this the wrong outcome.',
    });
  }

  return drift;
}
