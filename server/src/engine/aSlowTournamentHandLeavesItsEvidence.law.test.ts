/**
 * A slow tournament hand leaves its evidence (2026-12-17).
 *
 * After the 2026-12-13 Supabase 4XL -> 2XL downgrade players saw "Unintended
 * Delay Between Hands" on tournament tables as well as cash ones. Cash tables
 * had written one [CashNextHandStart.breach] line per slow hand since
 * 2026-11-10, with the gap split into named stages, the parallel prepare
 * branches and the completed hand's settlement spans. Tournament tables had
 * nothing: the span was created `isTournamentTable() ? null : ...`, so every
 * tournament delay had to be reconstructed by hand from scattered logs.
 *
 * Pinned here: a tournament table opens the same span at the same completion
 * stamp, writes under its own tag and line budget, names its tournament, and
 * labels the waits the structure asked for (balance park, break,
 * hand-for-hand, final-table deal, maintenance break, rebuy pause) so a
 * legitimate pause is never mistaken for a slow database. The cash line and
 * the cash-only cashDealGap metric are unchanged.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { ServerTableEngine } from './ServerTableEngine.js';
import {
  CASH_NEXT_HAND_BREACH_TAG,
  CashBreachLineBudget,
  CashNextHandSpan,
  TOURNAMENT_NEXT_HAND_BREACH_TAG,
  TOURNAMENT_NEXT_HAND_LIMIT_MS,
  reportCashNextHandBreach,
} from './CashDealGap.js';

const TOURNAMENT_ID = '0b6b5d7e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const TABLE_ID = '22222222-2222-2222-2222-222222222222';

const parseT = (line: string) => JSON.parse(line.slice(TOURNAMENT_NEXT_HAND_BREACH_TAG.length + 1));
const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);

function tournamentEngine(tournament = true): any {
  const e = new ServerTableEngine(TABLE_ID) as any;
  e.isTournamentTable = () => tournament;
  e.tableInfo = { ...(e.tableInfo ?? {}), tournament_id: tournament ? TOURNAMENT_ID : null };
  return e;
}

afterEach(() => vi.restoreAllMocks());

describe('a slow tournament hand leaves its evidence', () => {
  it('holds tournaments to the same limit as cash (same rest, same felt promise)', () => {
    expect(TOURNAMENT_NEXT_HAND_LIMIT_MS).toBe(2000);
    expect(TOURNAMENT_NEXT_HAND_BREACH_TAG).toBe('[TournamentNextHandStart.breach]');
  });

  it('writes one tournament line with stages, prepare spans, settlement and its tournament', () => {
    const span = new CashNextHandSpan(TABLE_ID, 12, 'post_hand_hold', 1000, 'tournament');
    span.enter('load_next_hand_inputs', null, 1200);
    span.recordSubSpan('load_seats', 1700.4);
    span.enter('next_hand_rest', null, 2900);
    span.enter('deal', null, 3100);
    const { gapMs, stages } = span.close(3600);
    const lines: string[] = [];
    reportCashNextHandBreach(
      {
        tableId: TABLE_ID,
        mode: 'tournament',
        tournamentId: TOURNAMENT_ID,
        handNumber: 12,
        nextHandNumber: 13,
        gapMs,
        at: 1_700_000_000_000,
        stages,
        prepareSpansMs: span.subSpansMs(),
        settlement: { complete: true, spansMs: { hand_history: 1500 }, threw: [] },
      },
      (l) => lines.push(l),
      new CashBreachLineBudget(600, 60_000, TOURNAMENT_NEXT_HAND_BREACH_TAG)
    );
    expect(lines).toHaveLength(1);
    expect(lines[0].startsWith(`${TOURNAMENT_NEXT_HAND_BREACH_TAG} {`)).toBe(true);
    const rec = parseT(lines[0]);
    expect(rec).toMatchObject({
      v: 2,
      mode: 'tournament',
      tournamentId: TOURNAMENT_ID,
      legitimatePause: false,
      outcome: 'dealt',
      handNumber: 12,
      nextHandNumber: 13,
      gapMs: 2600,
      limitMs: 2000,
      prepareSpansMs: { load_seats: 1700 },
      settlement: { overlapping: true, complete: true, spansMs: { hand_history: 1500 } },
    });
    expect(sum(rec.stages)).toBe(rec.gapMs);
  });

  it('a legitimate pause says so; a malformed tournament id is dropped, never echoed', () => {
    const lines: string[] = [];
    reportCashNextHandBreach(
      {
        tableId: TABLE_ID,
        mode: 'tournament',
        tournamentId: 'not-a-uuid; drop table',
        handNumber: 3,
        nextHandNumber: 4,
        excluded: 'balance_park',
        gapMs: 9000,
        at: 1,
        stages: { tournament_move_pause: 9000 },
      },
      (l) => lines.push(l),
      new CashBreachLineBudget(600, 60_000, TOURNAMENT_NEXT_HAND_BREACH_TAG)
    );
    const rec = parseT(lines[0]);
    expect(rec.legitimatePause).toBe(true);
    expect(rec.excluded).toBe('balance_park');
    expect(rec.tournamentId).toBeNull();
    expect(lines[0]).not.toContain('drop table');
  });

  it('cash lines keep their exact shape and tag; budgets are separate per mode', () => {
    const log = vi.fn();
    vi.spyOn(console, 'warn').mockImplementation(log);
    const base = {
      tableId: 't',
      handNumber: 1,
      nextHandNumber: 2,
      gapMs: 2500,
      at: 1,
      stages: { deal: 2500 },
    };
    reportCashNextHandBreach(base);
    reportCashNextHandBreach({ ...base, mode: 'tournament', tournamentId: TOURNAMENT_ID });
    const [cashLine] = log.mock.calls[0];
    const [tourLine] = log.mock.calls[1];
    expect(cashLine.startsWith(`${CASH_NEXT_HAND_BREACH_TAG} `)).toBe(true);
    expect(cashLine).not.toContain('"mode"');
    expect(cashLine).not.toContain('legitimatePause');
    expect(tourLine.startsWith(`${TOURNAMENT_NEXT_HAND_BREACH_TAG} `)).toBe(true);
    // A full cash budget never silences a tournament line (and the reverse).
    const cashBudget = new CashBreachLineBudget(1, 60_000);
    const lines: string[] = [];
    reportCashNextHandBreach(base, (l) => lines.push(l), cashBudget);
    reportCashNextHandBreach(base, (l) => lines.push(l), cashBudget);
    reportCashNextHandBreach({ ...base, mode: 'tournament' }, (l) => lines.push(l));
    expect(lines).toHaveLength(2);
    expect(lines[1].startsWith(TOURNAMENT_NEXT_HAND_BREACH_TAG)).toBe(true);
  });

  it('a tournament table opens the span at the completion stamp, in tournament mode', () => {
    const e = tournamentEngine();
    e.armNextHandRest(2000);
    expect(e.cashBreachSpan).toBeInstanceOf(CashNextHandSpan);
    expect(e.cashBreachSpan.mode).toBe('tournament');
    // The cash-only metric anchor is still never armed for a tournament.
    expect(e.cashDealGapAnchorMs ?? null).toBeNull();
    const c = tournamentEngine(false);
    c.armNextHandRest(2000);
    expect(c.cashBreachSpan.mode).toBe('cash');
  });

  it.each([
    ['tournament_move_pause', {}, 'balance_park'],
    ['idle_seat_moves', {}, 'balance_park'],
    ['terminal_closeout_pause', {}, 'terminal_closeout'],
    ['rebuy_pause', {}, 'rebuy_pause'],
    ['parked_for_pause', { maintenancePaused: true }, 'maintenance_break'],
    ['parked_for_pause', { finalTableDealPaused: true }, 'final_table_deal'],
    [
      'parked_for_pause',
      { handForHandPaused: true, pauseRequiresExplicitResume: true },
      'tournament_break',
    ],
    ['parked_for_pause', { handForHandPaused: true, holdBeforeNextHand: true }, 'tournament_break'],
    ['parked_for_pause', { handForHandPaused: true }, 'hand_for_hand'],
    ['idle_not_enough_players', {}, 'waiting_for_players'],
    ['load_next_hand_inputs', {}, null],
    ['seat_move_defer_backoff', {}, null],
  ])('a tournament wait in %s with %o is labelled %s', (phase, flags, expected) => {
    const e = tournamentEngine();
    e.armNextHandRest(2000);
    Object.assign(e, flags);
    e.setLoopPhase(phase);
    expect(e.cashBreachSpan.excluded).toBe(expected);
  });

  it('a cash table keeps its existing labels (no tournament classification)', () => {
    const e = tournamentEngine(false);
    e.armNextHandRest(2000);
    e.maintenancePaused = true;
    e.setLoopPhase('parked_for_pause');
    expect(e.cashBreachSpan.excluded).toBe('parked_for_pause');
  });

  it('an aborted slow tournament wait writes its line, naming the tournament', () => {
    let now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const e = tournamentEngine();
    e.armNextHandRest(2000);
    e.handForHandPaused = true;
    e.pauseRequiresExplicitResume = true;
    now += 100;
    e.setLoopPhase('parked_for_pause');
    now += 300_000;
    e.settleCashBreachSpan('aborted', 'table_stopped');
    const line = warn.mock.calls
      .map((c) => String(c[0]))
      .find((l) => l.startsWith(TOURNAMENT_NEXT_HAND_BREACH_TAG));
    expect(line).toBeDefined();
    const rec = parseT(line!);
    expect(rec).toMatchObject({
      mode: 'tournament',
      tournamentId: TOURNAMENT_ID,
      outcome: 'aborted',
      reason: 'table_stopped',
      excluded: 'tournament_break',
      legitimatePause: true,
      counted: false,
    });
    expect(rec.stages.parked_for_pause).toBe(300_000);
    expect(sum(rec.stages)).toBe(rec.gapMs);
  });

  it('the source never gates the span back to cash only', () => {
    const src = readFileSync(new URL('./ServerTableEngineDealing.ts', import.meta.url), 'utf8');
    const at = src.indexOf('this.cashBreachSpan = new CashNextHandSpan(');
    expect(at).toBeGreaterThan(-1);
    const stmt = src.slice(at, src.indexOf(';', at));
    expect(stmt).toContain("this.isTournamentTable() ? 'tournament' : 'cash'");
    expect(src).not.toMatch(/cashBreachSpan\s*=\s*this\.isTournamentTable\(\)\s*\?\s*null/);
    // Both report sites carry the table's mode and tournament.
    const reports = src.split('reportCashNextHandBreach({').slice(1);
    expect(reports.length).toBeGreaterThanOrEqual(2);
    for (const r of reports)
      expect(r.slice(0, r.indexOf('});'))).toContain('...this.nextHandBreachIdentity(');
  });
});
