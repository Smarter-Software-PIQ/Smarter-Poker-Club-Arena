/**
 * A RECOVERING TOURNAMENT TABLE SAYS PAUSED, AND ONLY THEN (owner order, 2026-12-30).
 *
 * On December 30 the Nightly 35K was rebuilt in a loop. Players sat at frozen
 * tables for up to ten minutes with no explanation, a "Hand Settlement Is
 * Being Verified" popup came up after hands, and the level clock read 0:00.
 * The felt now prints one calm line while a tournament table is not dealing
 * because its event is being recovered.
 *
 * The law has two halves. The line appears for the three recovery signals the
 * table already receives. And it never appears over a stop that has its own
 * card or that players are never told to wait for: a scheduled break, the
 * add-on break, the maintenance break, hand-for-hand, a table move, a final
 * table deal, the chests opening, the closeout, before the first deal, or at
 * a table with one stack left.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TOURNAMENT_IDLE_NOTICE_MS,
  TOURNAMENT_PAUSED_SEATED_COPY,
  TOURNAMENT_PAUSED_WATCHING_COPY,
  selectTournamentPausedNotice,
  tournamentHoldsSettlementPopup,
  type TournamentPausedInput,
} from '../src/utils/tournamentPausedNotice';

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8');

/** Every recovery signal raised at once on a table that should say Paused. */
const recovering: TournamentPausedInput = {
  isTournament: true,
  tournamentRunning: true,
  heroSeated: true,
  isHandInProgress: false,
  breakActive: false,
  handForHand: false,
  pauseOwners: [],
  tableHasDealt: true,
  seatsWithChips: 6,
  connected: true,
  enginePausedTable: true,
  handNotRecorded: true,
  msSinceProgress: 10 * 60_000,
};

/** Every hold the engine names except the one an unscheduled drain shares. */
const NAMED_HOLDS = [
  'maintenance',
  'final_table_deal',
  'weekly_payout',
  'dealing_halt',
  'operator_floor',
  'deal_hold',
  'fsm_paused',
  'terminal_closeout',
  'tournament_move',
  'mystery_bounty_hold',
];

describe('a recovering tournament table says paused, and only then', () => {
  it('says it for each recovery signal on its own', () => {
    const quiet = { ...recovering, enginePausedTable: false, handNotRecorded: false };
    expect(selectTournamentPausedNotice({ ...quiet, enginePausedTable: true })?.cause).toBe(
      'table_has_no_dealer'
    );
    expect(selectTournamentPausedNotice({ ...quiet, handNotRecorded: true })?.cause).toBe(
      'hand_not_recorded'
    );
    expect(selectTournamentPausedNotice(quiet)?.cause).toBe('no_hand_dealt');
    // The engine's unscheduled drain parks a table under this owner alone.
    expect(selectTournamentPausedNotice({ ...quiet, pauseOwners: ['hand_for_hand'] })?.cause).toBe(
      'no_hand_dealt'
    );
  });

  it('never shows over a scheduled break, an add-on break or the maintenance break', () => {
    expect(selectTournamentPausedNotice({ ...recovering, breakActive: true })).toBeNull();
    expect(
      selectTournamentPausedNotice({ ...recovering, pauseOwners: ['maintenance'] })
    ).toBeNull();
  });

  it('never shows during hand-for-hand', () => {
    expect(selectTournamentPausedNotice({ ...recovering, handForHand: true })).toBeNull();
    expect(
      selectTournamentPausedNotice({
        ...recovering,
        handForHand: true,
        pauseOwners: ['hand_for_hand'],
      })
    ).toBeNull();
  });

  it('never announces a table move or any other named hold as a pause', () => {
    for (const owner of NAMED_HOLDS) {
      expect(selectTournamentPausedNotice({ ...recovering, pauseOwners: [owner] })).toBeNull();
      expect(
        selectTournamentPausedNotice({ ...recovering, pauseOwners: ['hand_for_hand', owner] })
      ).toBeNull();
    }
    // A hold this selector has never heard of is someone else's to name.
    expect(selectTournamentPausedNotice({ ...recovering, pauseOwners: ['a_new_hold'] })).toBeNull();
  });

  it('every hold the engine can name is covered by this law', () => {
    const engine = read('server/src/engine/ServerTableEngineBase.ts');
    const body = engine.slice(engine.indexOf('describePauseOwners(): string[] {'));
    const named = [
      ...body.slice(0, body.indexOf('return owners;')).matchAll(/push\('([a-z_]+)'\)/g),
    ]
      .map((m) => m[1])
      .filter((owner) => owner !== 'hand_for_hand');
    expect(named.length).toBeGreaterThan(5);
    for (const owner of named) expect(NAMED_HOLDS).toContain(owner);
  });

  it('an ordinary gap between hands, a live hand and a quiet seat say nothing', () => {
    const idleOnly = { ...recovering, enginePausedTable: false, handNotRecorded: false };
    expect(
      selectTournamentPausedNotice({ ...idleOnly, msSinceProgress: TOURNAMENT_IDLE_NOTICE_MS - 1 })
    ).toBeNull();
    expect(selectTournamentPausedNotice({ ...idleOnly, isHandInProgress: true })).toBeNull();
    // Pre-seating marks the event RUNNING before its first deal.
    expect(selectTournamentPausedNotice({ ...idleOnly, tableHasDealt: false })).toBeNull();
    // One stack cannot be dealt a hand: the table is breaking or the event is won.
    expect(selectTournamentPausedNotice({ ...idleOnly, seatsWithChips: 1 })).toBeNull();
    expect(selectTournamentPausedNotice({ ...idleOnly, tournamentRunning: null })).toBeNull();
    expect(selectTournamentPausedNotice({ ...idleOnly, tournamentRunning: false })).toBeNull();
    // A broken link belongs to the connection line.
    expect(selectTournamentPausedNotice({ ...idleOnly, connected: false })).toBeNull();
    expect(
      selectTournamentPausedNotice({ ...idleOnly, handNotRecorded: true, connected: false })
    ).toBeNull();
  });

  it('is never shown at a cash table', () => {
    expect(selectTournamentPausedNotice({ ...recovering, isTournament: false })).toBeNull();
    expect(tournamentHoldsSettlementPopup(false, { reason: 'settlement_delayed' })).toBe(false);
  });

  it('the copy is calm, Title Case and has no em dash', () => {
    expect(TOURNAMENT_PAUSED_SEATED_COPY).toBe(
      'Tournament Paused. Your Chips Are Safe. Play Will Resume Shortly.'
    );
    expect(selectTournamentPausedNotice(recovering)?.message).toBe(TOURNAMENT_PAUSED_SEATED_COPY);
    // Someone watching holds no chips at this table.
    expect(selectTournamentPausedNotice({ ...recovering, heroSeated: false })?.message).toBe(
      TOURNAMENT_PAUSED_WATCHING_COPY
    );
    for (const copy of [TOURNAMENT_PAUSED_SEATED_COPY, TOURNAMENT_PAUSED_WATCHING_COPY]) {
      expect(copy).not.toMatch(/[\u2013\u2014!]/);
      for (const word of copy.split(/\s+/)) expect(word[0]).toBe(word[0].toUpperCase());
    }
  });

  it('replaces the settlement popup on a tournament table, except for a voided hand', () => {
    expect(tournamentHoldsSettlementPopup(true, { reason: 'settlement_delayed' })).toBe(true);
    expect(tournamentHoldsSettlementPopup(true, { reason: 'settlement_refused' })).toBe(true);
    expect(
      tournamentHoldsSettlementPopup(true, { reason: 'settlement_refused', voided: true })
    ).toBe(false);
    expect(tournamentHoldsSettlementPopup(true, { reason: 'other' })).toBe(false);
    const page = read('src/pages/TablePage.tsx');
    const branch = page.slice(page.indexOf("case 'SETTLEMENT_STATUS': {"));
    const held = branch.indexOf('tournamentHoldsSettlementPopup(');
    const popup = branch.indexOf('settlementNotice(');
    expect(held).toBeGreaterThan(0);
    expect(popup).toBeGreaterThan(held);
    expect(branch.slice(held, popup)).toContain('setHandNotRecordedAtMs(Date.now());');
    expect(branch.slice(held, popup)).toContain('break;');
  });

  it("prints in the connection line's place, in quiet silver, and takes no tap", () => {
    const page = read('src/pages/TablePage.tsx');
    expect(page).toMatch(
      /\{tournamentPausedNotice \? \(\s*<TournamentPausedNotice message=\{tournamentPausedNotice\.message\} \/>\s*\) : \(\s*<TableConnectionBanner/
    );
    const css = read('src/components/table/TournamentPausedNotice.css');
    const rule = css.slice(css.indexOf('.tournament-paused-notice {'), css.indexOf('@keyframes'));
    expect(rule).toContain('pointer-events: none;');
    expect(rule).toContain('color: #a3b2be;');
    expect(rule).toMatch(/font-weight: (400|500);/);
    expect(rule).not.toMatch(/#fff\b|#ffffff|\bwhite;|background/i);
    // Anchored to the wordmark inside the felt: it moves no seat and covers no control.
    expect(rule).toContain('top: calc(var(--sp-brand-top, 56%) - 0.5%);');
    expect(rule).not.toContain('position: fixed');
  });
});
