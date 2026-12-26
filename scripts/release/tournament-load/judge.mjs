#!/usr/bin/env node
/**
 * The verdict of the tournament load check.
 *
 * Both engines played the same event on the same machine, one after the other,
 * from the same copy. The candidate is judged against the serving engine and
 * never against a stopwatch, because a shared machine has no steady speed.
 *
 *   pass            the candidate deals and serves the break as the serving engine does
 *   slow            it does not, and `reasons` says in what
 *   could_not_tell  the check itself did not produce two readable plays. Never a
 *                   pass and never a slow engine (CLAUDE.md 10.86).
 *
 * Usage: judge.mjs <serving.json> <candidate.json>
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Dec 24: typical delay +82 ms on this check, +95 ms in production. Two healthy plays differ by a few ms. */
export const LIMITS = Object.freeze({
  typicalDelayMs: 30,
  p95DelayMs: 100,
  lateShare: 0.05,
  addOnSecondsRatio: 1.5,
  addOnSecondsSlack: 10,
  addOnUnservedShare: 0.02,
  handsRatio: 0.6,
  /** Tables allowed to be mid-hand or closing at the count, over the serving engine's. */
  stallFrozen: 1,
});
/** What a play must hold before it can be compared at all. */
export const ENOUGH = Object.freeze({
  players: 600,
  tables: 60,
  handsGraded: 200,
  addOnEligible: 500,
});

const count = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const share = (part, whole) => (whole > 0 ? part / whole : 0);

function whyUnreadable(play, name, { needsHands }) {
  if (!play || typeof play !== 'object') return `the ${name} engine's play could not be read`;
  if (play.harnessError) return `the ${name} engine's play stopped: ${play.harnessError}`;
  const fields = needsHands ? Object.keys(ENOUGH) : ['players'];
  for (const field of fields) {
    if (!count(play[field]) || play[field] < ENOUGH[field]) {
      return `the ${name} engine's play has ${field} ${play[field] ?? 'unread'}, needs ${ENOUGH[field]}`;
    }
  }
  if (needsHands) {
    for (const field of ['typicalDelayMs', 'p95DelayMs']) {
      if (typeof play[field] !== 'number') return `the ${name} engine's ${field} is unread`;
    }
    for (const field of ['lateHands', 'addOnTaken', 'addOnUnserved', 'addOnSeconds']) {
      if (!count(play[field])) return `the ${name} engine's ${field} is unread`;
    }
    if (play.breakOver !== true) return `the ${name} engine's add-on break did not finish`;
  }
  return null;
}

export function judge(serving, candidate) {
  const unreadable =
    whyUnreadable(serving, 'serving', { needsHands: true }) ??
    whyUnreadable(candidate, 'candidate', { needsHands: false });
  if (unreadable) return { verdict: 'could_not_tell', reasons: [unreadable] };

  const reasons = [];
  // The serving engine played the whole event on this machine minutes earlier,
  // so an event the candidate leaves unplayed is the candidate's.
  if (
    !count(candidate.handsGraded) ||
    candidate.handsGraded < serving.handsGraded * LIMITS.handsRatio
  ) {
    reasons.push(
      `dealt ${candidate.handsGraded ?? 0} graded hands, the serving engine ${serving.handsGraded}`
    );
  }
  if (candidate.breakOver !== true) reasons.push('its add-on break did not finish');
  if (reasons.length > 0) return { verdict: 'slow', reasons };
  const candidateUnreadable = whyUnreadable(candidate, 'candidate', { needsHands: true });
  if (candidateUnreadable) return { verdict: 'could_not_tell', reasons: [candidateUnreadable] };

  const over = (field, unit) => {
    const more = candidate[field] - serving[field];
    if (more > LIMITS[field]) {
      reasons.push(
        `${field} ${candidate[field]} ${unit}, the serving engine ${serving[field]} ${unit} (limit +${LIMITS[field]})`
      );
    }
  };
  over('typicalDelayMs', 'ms');
  over('p95DelayMs', 'ms');
  const late = [candidate, serving].map((play) => share(play.lateHands, play.handsGraded));
  if (late[0] - late[1] > LIMITS.lateShare) {
    reasons.push(
      `${(late[0] * 100).toFixed(1)}% of hands late, the serving engine ${(late[1] * 100).toFixed(1)}%`
    );
  }
  const secondsLimit = serving.addOnSeconds * LIMITS.addOnSecondsRatio + LIMITS.addOnSecondsSlack;
  if (candidate.addOnSeconds > secondsLimit) {
    reasons.push(
      `add-on break served in ${candidate.addOnSeconds} s, the serving engine ${serving.addOnSeconds} s (limit ${secondsLimit.toFixed(1)} s)`
    );
  }
  const unserved = [candidate, serving].map((play) =>
    share(play.addOnUnserved, play.addOnEligible)
  );
  if (unserved[0] - unserved[1] > LIMITS.addOnUnservedShare) {
    reasons.push(
      `${candidate.addOnUnserved} of ${candidate.addOnEligible} Horses missed the add-on, the serving engine ${serving.addOnUnserved} of ${serving.addOnEligible}`
    );
  }
  // Lost answers must not stop a table (December 25). Judged only when both
  // engines were read through the same stall; otherwise the verdict says so.
  const stalled = [candidate, serving].every(
    (play) => count(play.stallTables) && play.stallTables > 0 && count(play.stallFrozen)
  );
  if (stalled && candidate.stallFrozen > serving.stallFrozen + LIMITS.stallFrozen) {
    reasons.push(
      `${candidate.stallFrozen} of ${candidate.stallTables} tables froze after database answers were lost, the serving engine ${serving.stallFrozen} of ${serving.stallTables}`
    );
  }
  return {
    verdict: reasons.length > 0 ? 'slow' : 'pass',
    reasons,
    ...(stalled ? {} : { notRead: ['the practice stall'] }),
  };
}

/**
 * A slow reading is played again, the other way round, before it counts: the
 * machine is shared and one bad minute is not an engine. Two slow readings are.
 */
export function settle(first, second) {
  if (first.verdict !== 'slow') return { ...first, plays: 1 };
  if (!second || second.verdict === 'could_not_tell') {
    return {
      verdict: 'could_not_tell',
      reasons: [`read slow once (${first.reasons.join('; ')}) and could not be read again`],
      plays: 1,
    };
  }
  if (second.verdict === 'pass') {
    return { verdict: 'pass', reasons: [], plays: 2, firstReading: first.reasons };
  }
  return { verdict: 'slow', reasons: second.reasons, plays: 2, firstReading: first.reasons };
}

function load(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [s1, c1, s2, c2] = process.argv.slice(2);
  const first = judge(load(s1), load(c1));
  const result = s2 ? settle(first, judge(load(s2), load(c2))) : first;
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
