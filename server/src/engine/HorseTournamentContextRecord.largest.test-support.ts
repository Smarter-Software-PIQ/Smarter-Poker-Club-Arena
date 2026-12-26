/**
 * THE LARGEST `tc` A RECORD CAN HOLD (tc40, 2026-12-25): every scalar at its longest storable value, every list at its
 * cap, every seat. Test support for the row-size law (aStoredDecisionRecordFitsItsRowAndCountsWhatItCut) and the law of
 * the field itself; built through the field's own tables so a new field of the block grows it.
 */
import {
  HORSE_TOURNAMENT_CONTEXT_BLOCK_FIELDS,
  HORSE_TOURNAMENT_CONTEXT_DECISION_FIELDS,
  HORSE_TOURNAMENT_CONTEXT_ISSUES_MAX,
  HORSE_TOURNAMENT_CONTEXT_NUMBER_MAX,
  HORSE_TOURNAMENT_CONTEXT_OPTIONAL_FIELDS,
  HORSE_TOURNAMENT_CONTEXT_PAYOUTS_MAX,
  HORSE_TOURNAMENT_CONTEXT_SEAT_MAX,
  HORSE_TOURNAMENT_CONTEXT_STACKS_MAX,
} from './HorseTournamentContextRecord.js';

/** The longest number the field stores: sixteen digits with a sign and a fraction is not reachable; this prints 17 bytes. */
const LONGEST_NUMBER = -(HORSE_TOURNAMENT_CONTEXT_NUMBER_MAX - 1);
const LONGEST_LABEL = 'L'.padEnd(48, 'x');
const seats = Array.from({ length: HORSE_TOURNAMENT_CONTEXT_SEAT_MAX + 1 }, (_, s) => s);
const longest = (kind: string): unknown =>
  kind === 'flag' ? 1 : kind === 'tri' ? 1 : kind === 'num' ? LONGEST_NUMBER : LONGEST_LABEL;

/** The largest block: about 37,000 bytes as the database prints it. */
export function largestTournamentContextBlock(): Record<string, unknown> {
  const k: Record<string, unknown> = {};
  for (const [short, kind] of Object.values(HORSE_TOURNAMENT_CONTEXT_BLOCK_FIELDS))
    k[short] = longest(kind);
  for (const [short, kind] of Object.values(HORSE_TOURNAMENT_CONTEXT_OPTIONAL_FIELDS))
    k[short] = longest(kind);
  k.ci = Array.from({ length: HORSE_TOURNAMENT_CONTEXT_ISSUES_MAX }, () => LONGEST_LABEL);
  k.sk = Array.from({ length: HORSE_TOURNAMENT_CONTEXT_STACKS_MAX }, () => LONGEST_NUMBER);
  k.pc = Array.from({ length: HORSE_TOURNAMENT_CONTEXT_PAYOUTS_MAX }, () => LONGEST_NUMBER);
  for (const short of ['su', 'bu', 'bx']) k[short] = seats.map((s) => [s, LONGEST_NUMBER]);
  for (const short of ['sx', 'px', 'lx', 'bn', 'by']) k[short] = 9_999_999;
  k.fl = [
    LONGEST_NUMBER,
    LONGEST_NUMBER,
    LONGEST_NUMBER,
    1,
    Array.from({ length: HORSE_TOURNAMENT_CONTEXT_PAYOUTS_MAX }, () => LONGEST_NUMBER),
  ];
  k.sv = [
    ...Array.from({ length: 7 }, () => LONGEST_NUMBER),
    Array.from({ length: HORSE_TOURNAMENT_CONTEXT_PAYOUTS_MAX }, () => LONGEST_NUMBER),
  ];
  return k;
}

/** The largest decision part. */
export function largestTournamentContextDecisionPart(): Record<string, unknown> {
  const h: Record<string, unknown> = {};
  for (const [short, kind] of Object.values(HORSE_TOURNAMENT_CONTEXT_DECISION_FIELDS))
    h[short] = longest(kind);
  h.mz = 6;
  h.mx = seats.slice(1);
  h.mq = 0;
  h.hx = 1;
  return h;
}

/** The largest `tc` as a decision is noted with it (the block in it). */
export function largestTournamentContextRecord(): Record<string, unknown> {
  return {
    v: 1,
    f: 'hu_sng',
    k: largestTournamentContextBlock(),
    h: largestTournamentContextDecisionPart(),
  };
}
