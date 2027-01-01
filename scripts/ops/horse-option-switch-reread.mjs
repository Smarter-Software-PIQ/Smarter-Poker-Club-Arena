// scripts/ops/horse-option-switch-reread.mjs
// WHAT THE PREFLIGHT READ IS READ AGAIN BEFORE THE WRITE (2026-12-28).
//
// Check 13 of the switch tool runs the tests that read the switch snapshot, and that takes minutes. The switch table,
// the serving build, the engine's health, the maintenance state and the clock were read BEFORE it and never again, so a
// write could rest on answers that were minutes old: another lane's switch, a release that went live meanwhile, a
// release window that had opened. Now, for shadow, on_shadow and on:
//   - before the readers: the tool says how long they take and does not begin when a window opens before their
//     expected end plus five minutes (windowAhead);
//   - after the readers pass: the same reads and the same rules once more, on a fresh clock, and a refusal when any
//     rule now fails, when the switch rows or the serving build differ from the first reading, or when the second
//     reading failed or cannot be compared (evaluateReread).
// `off` and every rollback run no reader, so nothing here is asked of them: off is the brake.
import {
  checkMaintenanceAndCutoverHold,
  checkUtcWindowAndBlackout,
} from './horse-option-switch-lib.mjs';

/** How long after the expected end of the readers no window may have opened. */
export const WINDOW_MARGIN_MS = 5 * 60_000;

const minutes = (ms) => Math.ceil(ms / 60_000);

/**
 * Pure. The first moment between now and the expected end of the readers plus the margin at which a window the tool
 * already refuses is open (the hourly switch window has closed, the daily blackout, an owner maintenance window), as one
 * { code, reason }, else null. A window that is open NOW is the preflight's own refusal and is not repeated here.
 */
export function windowAhead({ nowUtc, expectedMs, ownerWindowsConfig }) {
  const start = nowUtc.getTime();
  const end = start + expectedMs + WINDOW_MARGIN_MS;
  const refusedAt = (ms) => {
    const at = new Date(ms);
    const window = checkUtcWindowAndBlackout({ nowUtc: at });
    if (!window.ok) return window.reason;
    const owner = checkMaintenanceAndCutoverHold({ nowUtc: at, ownerWindowsConfig });
    return owner.ok ? null : owner.reason;
  };
  if (refusedAt(start) !== null) return null;
  // every minute, and the last moment itself
  for (let ms = start + 60_000; ; ms += 60_000) {
    const at = Math.min(ms, end);
    const why = refusedAt(at);
    if (why !== null)
      return {
        code: 'WINDOW_OPENS_BEFORE_THE_READERS_END',
        reason:
          `the tests that read the switch snapshot take about ${minutes(expectedMs)} minutes, and at ` +
          `${new Date(at).toISOString()}, before their expected end plus ${minutes(WINDOW_MARGIN_MS)} minutes, no switch may be ` +
          `written: ${why}. They were not started; begin again after it`,
      };
    if (at === end) return null;
  }
}

/** What a reading holds that must still be true at the write, or throws when the reading does not say it. */
function factsOf(reading) {
  const { switchRows, servingRegistries, engineHealth, evidenceSha } = reading ?? {};
  if (!Array.isArray(switchRows)) throw new Error('the switch table was not read');
  if (!Array.isArray(servingRegistries) || servingRegistries.length === 0)
    throw new Error('no serving engine published its option registry');
  if (!engineHealth?.releaseSha) throw new Error("the engine's /health does not name its release");
  const facts = new Map();
  for (const r of switchRows) {
    if (!r?.option || !r.state) throw new Error('a switch row names no option or no state');
    facts.set(
      `switch ${r.option}`,
      [r.state, r.updated_at, r.updated_by].filter((x) => x != null).join(', ')
    );
  }
  facts.set(
    'serving build (option registry)',
    [...new Set(servingRegistries.map((r) => `${r.release_sha} ${r.registry_digest ?? ''}`.trim()))]
      .sort()
      .join(', ')
  );
  facts.set('serving build (/health)', String(engineHealth.releaseSha));
  facts.set('evidence file', String(evidenceSha ?? 'none'));
  return facts;
}

/** Pure. The refusals of the second reading: [] only when it was made, compares, is unchanged and passes every rule. */
export function evaluateReread(first, second) {
  const out = [];
  let before;
  let after;
  try {
    before = factsOf(first);
    after = factsOf(second);
  } catch (e) {
    out.push({
      code: 'REREAD_NOT_COMPARABLE',
      reason: `what the preflight read cannot be compared with a second reading after the readers (${e.message}): nothing is written on a reading that may be old`,
    });
  }
  if (before && after) {
    const changed = [...new Set([...before.keys(), ...after.keys()])]
      .filter((k) => before.get(k) !== after.get(k))
      .map((k) => `${k}: ${before.get(k) ?? 'no row'} -> ${after.get(k) ?? 'no row'}`);
    if (changed.length > 0)
      out.push({
        code: 'CHANGED_WHILE_THE_READERS_RAN',
        reason: `changed between the preflight and the write: ${changed.join('; ')}. Read it, then start again`,
      });
  }
  if (!second?.result || !Array.isArray(second.result.failures)) {
    if (out.length === 0)
      out.push({
        code: 'REREAD_NOT_COMPARABLE',
        reason: 'the second reading gave no verdict: nothing is written on it',
      });
  } else
    for (const f of second.result.failures)
      out.push({ ...f, reason: `after the readers ran: ${f.reason}` });
  return out;
}
