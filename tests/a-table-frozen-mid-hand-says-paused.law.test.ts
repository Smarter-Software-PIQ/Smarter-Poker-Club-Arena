/**
 * A TABLE FROZEN IN THE MIDDLE OF A HAND SAYS PAUSED, AND NEVER DURING A
 * LEGITIMATE WAIT (owner order, 2026-12-30).
 *
 * The calm "Tournament Paused" line had three signals, all between hands.
 * Mid-hand the client could not tell a table whose engine is not advancing
 * from a player using a time bank, so a table frozen with cards in the air
 * said nothing. The engine now publishes its own verdict on every snapshot
 * (`engine_no_progress_since_ms`), and the line reads it.
 *
 * The law: the line appears mid-hand only when the engine says the hand has
 * not advanced for the stall window AND nothing has changed on this felt for
 * the quiet window AND nobody is being waited for on purpose. It never
 * appears during a decision clock, a time bank, a Run It Twice or insurance
 * offer, a run-out animation, a break, hand-for-hand or a table move, and an
 * engine older than the field shows nothing.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MID_HAND_FROZEN_NOTICE_MS,
  MID_HAND_QUIET_MS,
  TOURNAMENT_PAUSED_SEATED_COPY,
  TOURNAMENT_PAUSED_WATCHING_COPY,
  selectTournamentPausedNotice,
  type TournamentPausedInput,
} from '../src/utils/tournamentPausedNotice';
import { mapEngineNoProgressSince } from '../src/utils/mapEngineSnapshot';

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8');
const SINCE = Date.UTC(2026, 11, 31, 2, 45, 0);

/** A tournament table the engine says is frozen with a hand in the air. */
const frozen: TournamentPausedInput = {
  isTournament: true,
  tournamentRunning: true,
  heroSeated: true,
  isHandInProgress: true,
  breakActive: false,
  handForHand: false,
  pauseOwners: [],
  tableHasDealt: true,
  seatsWithChips: 6,
  connected: true,
  enginePausedTable: false,
  handNotRecorded: false,
  msSinceProgress: 5 * 60_000,
  engineNoProgressSinceMs: SINCE,
  msEngineNoProgress: 90_000,
  msSinceTableChange: 90_000,
  decisionClockLive: false,
};

describe('a table frozen mid-hand says paused', () => {
  it('says the same calm line, seated or watching', () => {
    expect(selectTournamentPausedNotice(frozen)).toEqual({
      cause: 'hand_not_advancing',
      message: TOURNAMENT_PAUSED_SEATED_COPY,
    });
    expect(selectTournamentPausedNotice({ ...frozen, heroSeated: false })?.message).toBe(
      TOURNAMENT_PAUSED_WATCHING_COPY
    );
    // The event row has not reported yet: the engine's verdict is enough.
    expect(selectTournamentPausedNotice({ ...frozen, tournamentRunning: null })?.cause).toBe(
      'hand_not_advancing'
    );
  });

  it('waits out the engine stall window and the quiet window, to the millisecond', () => {
    expect(MID_HAND_FROZEN_NOTICE_MS).toBe(45_000);
    expect(
      selectTournamentPausedNotice({ ...frozen, msEngineNoProgress: MID_HAND_FROZEN_NOTICE_MS - 1 })
    ).toBeNull();
    expect(
      selectTournamentPausedNotice({ ...frozen, msEngineNoProgress: MID_HAND_FROZEN_NOTICE_MS })
    ).not.toBeNull();
    expect(
      selectTournamentPausedNotice({ ...frozen, msSinceTableChange: MID_HAND_QUIET_MS - 1 })
    ).toBeNull();
    expect(
      selectTournamentPausedNotice({ ...frozen, msSinceTableChange: MID_HAND_QUIET_MS })
    ).not.toBeNull();
  });
});

describe('never during a legitimate wait', () => {
  it('an engine older than the field, or one that says the hand is advancing, shows nothing', () => {
    for (const engineNoProgressSinceMs of [undefined, null, 0, Number.NaN, -1]) {
      expect(
        selectTournamentPausedNotice({ ...frozen, engineNoProgressSinceMs }),
        String(engineNoProgressSinceMs)
      ).toBeNull();
    }
    const { engineNoProgressSinceMs: _absent, ...older } = frozen;
    expect(selectTournamentPausedNotice(older)).toBeNull();
    // However long a player takes, a hand in progress alone never selects it.
    expect(selectTournamentPausedNotice({ ...older, msSinceProgress: 60 * 60_000 })).toBeNull();
  });

  it('a decision clock, time bank or offer open on this client holds it back', () => {
    expect(selectTournamentPausedNotice({ ...frozen, decisionClockLive: true })).toBeNull();
    // Not knowing is not permission.
    const { decisionClockLive: _unknown, ...unknown } = frozen;
    expect(selectTournamentPausedNotice(unknown)).toBeNull();
  });

  it('a run-out animation is a change on the felt', () => {
    expect(selectTournamentPausedNotice({ ...frozen, msSinceTableChange: 1_500 })).toBeNull();
    const { msSinceTableChange: _unknown, ...unknown } = frozen;
    expect(selectTournamentPausedNotice(unknown)).toBeNull();
  });

  it('a break, hand-for-hand, a table move and every other named hold select nothing', () => {
    expect(selectTournamentPausedNotice({ ...frozen, breakActive: true })).toBeNull();
    expect(selectTournamentPausedNotice({ ...frozen, handForHand: true })).toBeNull();
    for (const owner of [
      'tournament_move',
      'maintenance',
      'final_table_deal',
      'mystery_bounty_hold',
      'terminal_closeout',
      'fsm_paused',
      'deal_hold',
    ]) {
      expect(selectTournamentPausedNotice({ ...frozen, pauseOwners: [owner] }), owner).toBeNull();
    }
  });

  it('a cash table, a finished event and a broken connection select nothing', () => {
    expect(selectTournamentPausedNotice({ ...frozen, isTournament: false })).toBeNull();
    expect(selectTournamentPausedNotice({ ...frozen, tournamentRunning: false })).toBeNull();
    expect(selectTournamentPausedNotice({ ...frozen, connected: false })).toBeNull();
  });
});

describe('the field is read as the engine sends it', () => {
  it('maps a moment, an explicit null and an absent or malformed field apart', () => {
    expect(mapEngineNoProgressSince(SINCE)).toBe(SINCE);
    expect(mapEngineNoProgressSince(null)).toBeNull();
    for (const raw of [undefined, 0, -5, Number.NaN, Number.POSITIVE_INFINITY, '1767149100000', {}])
      expect(mapEngineNoProgressSince(raw), String(raw)).toBeUndefined();
  });

  it("is wired from the snapshot to the felt line, with this client's own waits", () => {
    const mapper = read('src/utils/mapEngineSnapshot.ts');
    expect(mapper).toContain('engine_no_progress_since_ms');
    const page = read('src/pages/TablePage.tsx');
    expect(page).toContain('engineNoProgressSinceMs: mapped.engineNoProgressSinceMs');
    const call = page.slice(
      page.indexOf('const tournamentPausedNotice = useTournamentPausedNotice({')
    );
    const args = call.slice(0, call.indexOf('\n  });'));
    for (const wired of [
      'engineNoProgressSinceMs: tableState.engineNoProgressSinceMs',
      'tableChangeKey:',
      'tableState.communityCards',
      'tableState.currentPlayerSeat',
      'decisionClockEndsAtMs:',
      'tableState.actionTimerDeadline',
      'tableState.discardDeadline',
      'decisionOfferOpen:',
      'showRIT',
      'insuranceOffer !== null',
      'insuranceWaitingOn !== null',
      'tableState.isTimeBankActive',
    ])
      expect(args, wired).toContain(wired);
    const hook = read('src/hooks/useTournamentPausedNotice.ts');
    // The server's clock judges the engine's moment; a deadline still ahead is a live clock.
    expect(hook).toContain('serverNowMs - engineSince');
    expect(hook).toContain('clockEndsAt > serverNowMs');
    // One bounded timer, armed only while the engine has given its verdict.
    expect(hook).toContain('if (!waitingMidHand || engineSince === null) return undefined;');
    expect(hook).not.toMatch(/setInterval/);
  });

  it('uses the same quiet silver line as every other cause', () => {
    const page = read('src/pages/TablePage.tsx');
    expect(page.match(/<TournamentPausedNotice /g)).toHaveLength(1);
    for (const copy of [TOURNAMENT_PAUSED_SEATED_COPY, TOURNAMENT_PAUSED_WATCHING_COPY]) {
      expect(copy).not.toMatch(/[\u2013\u2014]/);
    }
  });
});
