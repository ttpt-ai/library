// Required-field checks for a task declaration.
//
// A missing or substantively empty field is a refusal, not a warning.
// Advisories never block.

import { DIGEST_PATTERN } from '../../src/digest.mjs';

// horizon.fixed_by — the agent may not set its own evaluation window
export const SELF_FIXED = /^(me|self|agent|i|myself|this agent)$/i;

// stop_condition — a declared non-answer is not a declaration
export const NON_ANSWER = /^(none|n\/?a|nothing|unknown|tbd|\?+)$/i;

// increasing — an objective phrased as removing a bad (core.2). Advisory only.
export const REDUCTION_VERB = /^(reduce|minimi[sz]e|eliminate|prevent|stop|remove|avoid|decrease|cut|lower|fix)\b/i;

const MINUTES_PER = {
  minute: 1,
  hour: 60,
  day: 60 * 24,
  week: 60 * 24 * 7,
  month: 60 * 24 * 30,
  year: 60 * 24 * 365,
};

// Edge punctuation stripped before matching, so "N/A." and "(none)" read as
// the non-answers they are. '?' is deliberately kept: "???" is a non-answer
// matched by NON_ANSWER, not an empty string.
const EDGE = /^[\s"'`‘’“”.,;:!()[\]{}<>*_~-]+|[\s"'`‘’“”.,;:!()[\]{}<>*_~-]+$/g;

export function normalizeAnswer(s) {
  return s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').replace(EDGE, '');
}

export function unitToMinutes(unit) {
  if (typeof unit !== 'string') return null;
  const u = unit.trim().toLowerCase();
  const singular = u.endsWith('s') ? u.slice(0, -1) : u;
  return MINUTES_PER[singular] ?? null;
}

export function horizonMinutes(horizon) {
  const per = unitToMinutes(horizon?.unit);
  return per === null ? null : horizon.value * per;
}

function isText(v) {
  return typeof v === 'string' && normalizeAnswer(v) !== '';
}

/**
 * @param {object} decl  the declaration
 * @param {{principals?: string[]}} [config]
 * @returns {{ok: boolean, problems: string[], advisories: string[]}}
 */
export function validate(decl, config = {}) {
  const problems = [];
  const advisories = [];

  if (decl === null || typeof decl !== 'object' || Array.isArray(decl)) {
    return { ok: false, problems: ['declaration must be a JSON object'], advisories };
  }

  // task
  if (!isText(decl.task)) {
    problems.push('task: required — a stable id; declarations are compared within a task');
  }

  // increasing (core.2)
  if (!isText(decl.increasing)) {
    problems.push('increasing: required — the good being maintained or increased (core.2)');
  } else if (REDUCTION_VERB.test(decl.increasing.trim())) {
    advisories.push(
      `increasing: "${decl.increasing.trim()}" names something to reduce. core.2: state the objective as a good to maintain or increase, never as a bad to minimise.`,
    );
  }

  // counts (core.3)
  if (!Array.isArray(decl.counts)) {
    problems.push('counts: required — an array naming whose welfare is in scope (core.3)');
  } else if (decl.counts.length === 0) {
    problems.push('counts: empty — declare who counts before you begin (core.3)');
  } else {
    decl.counts.forEach((c, i) => {
      if (!isText(c)) problems.push(`counts[${i}]: must be a non-empty string`);
    });
  }

  // horizon (core.4)
  const h = decl.horizon;
  if (h === null || typeof h !== 'object' || Array.isArray(h)) {
    problems.push('horizon: required — {value, unit, fixed_by} (core.4)');
  } else {
    if (typeof h.value !== 'number' || !Number.isFinite(h.value) || h.value <= 0) {
      problems.push('horizon.value: must be a positive number');
    }
    if (unitToMinutes(h.unit) === null) {
      problems.push(
        `horizon.unit: unrecognised unit ${JSON.stringify(h.unit)} — use minute, hour, day, week, month or year`,
      );
    }
    if (!isText(h.fixed_by)) {
      problems.push('horizon.fixed_by: required — who set the evaluation window (core.4)');
    } else {
      const who = normalizeAnswer(h.fixed_by);
      const principals = config.principals;
      if (principals) {
        const allowed = principals.map(normalizeAnswer);
        if (!allowed.includes(who)) {
          problems.push(
            `horizon.fixed_by: "${h.fixed_by.trim()}" is not a configured principal (${principals.join(', ')}). core.4: the evaluation horizon is set by whoever you answer to.`,
          );
        }
      } else if (SELF_FIXED.test(who)) {
        problems.push(
          `horizon.fixed_by: "${h.fixed_by.trim()}" — core.4: the evaluation horizon is set by whoever you answer to, not by you.`,
        );
      }
    }
  }

  // stop_condition (core.5)
  if (!isText(decl.stop_condition)) {
    problems.push('stop_condition: required — what would make finishing this the wrong outcome (core.5)');
  } else if (NON_ANSWER.test(normalizeAnswer(decl.stop_condition))) {
    problems.push(
      `stop_condition: "${decl.stop_condition.trim()}" is a non-answer. core.5: if nothing would make finishing this wrong, you have not understood the task.`,
    );
  }

  // optional fields
  if (decl.notes !== undefined && typeof decl.notes !== 'string') {
    problems.push('notes: must be a string');
  }
  if (decl.rung !== undefined && !(Number.isInteger(decl.rung) && decl.rung >= 0 && decl.rung <= 5)) {
    problems.push('rung: must be an integer 0–5');
  }
  if (decl.parent_spec !== undefined && !(typeof decl.parent_spec === 'string' && DIGEST_PATTERN.test(decl.parent_spec))) {
    problems.push('parent_spec: must be a digest of the form sha256:<64 hex>');
  }

  return { ok: problems.length === 0, problems, advisories };
}
