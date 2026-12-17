/**
 * Five-card Omaha (PLO5) engine certification on a FRESH sample (2026-12-17).
 *
 * The December 16 post-cutover read compared 24 hours before the cutover with the time after it and stopped
 * at "GATE 2: too few decisions to judge": 22 of the 50 PLO5 tournament heads-up river decisions it needs
 * were recorded before the switch. That baseline is history and can never grow, so the old read could never
 * certify. This certification does not lean on a pre-cutover baseline. It reads ONE window that starts at an
 * engine cutover (--since) and grades it with the exploit report's absolute gate
 * (scripts/ops/horse-exploit-report-lib.mjs, gateResult 'absolute'): no PLO5 tournament cell may carry a
 * realised cost, and every decisive cell (heads-up flop, turn and river) needs MIN_N (50) effective decisions.
 *
 * Verdicts, never a guess:
 *   CERTIFIED       every decisive cell has its 50 decisions and none carries a realised cost
 *   NOT CERTIFIED   a cell carries a realised cost (COSTLY) in the window
 *   INCONCLUSIVE    a decisive cell is short of 50; the verdict names each cell's count and what it still needs
 * The bar is MIN_N and can be raised (--min-decisions) but never lowered.
 */
import {
  MAX_RANGE_DAYS,
  MIN_N,
  buildReport,
  gateResult,
  isoUtc,
  resolvePlan,
} from './horse-exploit-report-lib.mjs';

export const GAME = 'plo5';
export const MODE = 'tournament';
export const MIN_DECISIONS = MIN_N;

export const VERDICT_EXIT = Object.freeze({
  CERTIFIED: 0,
  'NOT CERTIFIED': 1,
  INCONCLUSIVE: 2,
});

/** The plan for one fresh window: PLO5 tournaments only, from the cutover instant to --until (default now). */
export function certificationPlan({ sinceMs, untilMs = null }, nowMs = Date.now()) {
  if (!Number.isFinite(sinceMs)) {
    throw new Error(
      '--since <cutover instant> is required: the fresh window starts at an engine cutover'
    );
  }
  const until = untilMs ?? nowMs;
  if (!(sinceMs < until)) throw new Error('--since must be earlier than --until (and than now)');
  if (until - sinceMs > MAX_RANGE_DAYS * 86_400_000) {
    throw new Error(`the window may not be longer than ${MAX_RANGE_DAYS} days`);
  }
  return resolvePlan({ since: sinceMs, until, games: [GAME], mode: MODE }, nowMs);
}

export function checkMinDecisions(raw) {
  if (raw === undefined || raw === null) return MIN_DECISIONS;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new Error('--min-decisions must be a whole number');
  if (n < MIN_DECISIONS) {
    throw new Error(`--min-decisions may raise the bar, never lower it below ${MIN_DECISIONS}`);
  }
  return n;
}

/**
 * Grade a built exploit report for the fresh window. `minDecisions` above MIN_N makes cells that pass the
 * report's own bar still count as short here.
 */
export function certify(report, { minDecisions = MIN_DECISIONS, windowOpen = false } = {}) {
  const gate = gateResult(report, 'absolute');
  const last = report.windows.length - 1;
  const decisive = report.cells.filter(
    (c) => c.decisive && c.game === GAME && c.mode === MODE && c.dim === ''
  );
  const counts = ['flop', 'turn', 'river'].map((street) => {
    const c = decisive.find((d) => d.street === street);
    const w = c?.windows?.[last];
    const n = w ? Math.floor(Number(w.nEff ?? w.n ?? 0)) || 0 : 0;
    return { street, n, needed: minDecisions, short: Math.max(0, minDecisions - n) };
  });
  const shortCells = counts.filter((c) => c.short > 0);
  const window = report.windows[last];
  const base = { game: GAME, mode: MODE, window, minDecisions, counts, gate: gate.line };
  if (gate.exitCode === 1) {
    return { ...base, verdict: 'NOT CERTIFIED', reason: gate.line };
  }
  if (gate.exitCode === 2 || shortCells.length > 0) {
    const list = shortCells
      .map((c) => `${c.street} ${c.n}/${c.needed} (needs ${c.short} more)`)
      .join(', ');
    return {
      ...base,
      verdict: 'INCONCLUSIVE',
      reason: `too few PLO5 tournament heads-up decisions after the cutover: ${list}. ${
        windowOpen
          ? 'The window is still open: run the same command again later; the count only grows.'
          : 'The window is closed: widen --until (the count only grows) or start again from a later cutover.'
      } No verdict is given on a short sample.`,
    };
  }
  return {
    ...base,
    verdict: 'CERTIFIED',
    reason: `every PLO5 tournament heads-up decisive cell has at least ${minDecisions} decisions after the cutover and none carries a realised cost`,
  };
}

export function formatCertification(result) {
  const lines = [
    `PLO5 engine certification (fresh sample): ${result.verdict}`,
    `Window: ${result.window?.from ?? '?'} to ${result.window?.to ?? '?'} (PLO5 tournaments)`,
    `Decisions needed per decisive cell: ${result.minDecisions}`,
    ...result.counts.map(
      (c) => `  heads-up ${c.street}: ${c.n}${c.short ? ` (short ${c.short})` : ''}`
    ),
    `Exploit gate (absolute): ${result.gate}`,
    `VERDICT: ${result.verdict}: ${result.reason}`,
  ];
  return lines.join('\n');
}

/** Build the report from the exploit report's raw document and grade it. */
export function certifyRaw(raw, plan, opts = {}) {
  return certify(buildReport(raw, plan), opts);
}

export { isoUtc };
