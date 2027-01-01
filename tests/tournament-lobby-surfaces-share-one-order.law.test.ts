/**
 * LAW: every tournament lobby surface shares one canonical order (Dan 2026-12-26).
 *
 * 1. `/tournaments` (`TournamentLobbyPage`) uses `compareTournamentLobbyRow` and
 *    `isClosedRunningTournamentRow`, ranking:
 *      Locked Pins (today) → Late Reg Open (start time ASC) → Starting Soon
 *      (start time ASC) → Registering/Announced (start time ASC) → Closed
 *      Running / Bagged at the very bottom under the `Running` group.
 * 2. The Club Lobby `ALL` tab refreshes tournament cache entries whenever
 *    `tournamentStatus(row, scheduleNow).key` transitions (e.g. Registering ->
 *    Starting Soon or Late Reg -> Running), so imminent tournaments appear
 *    immediately without waiting for a background poll.
 * 3. The `ALL` tab 10-MTT cap (`ALL_TAB_MTT_CAP`) never slices off an active
 *    pinned, Late Reg, or Starting Soon tournament.
 * 4. The live production E2E filter audit (`production-lobby-filter-audit.spec.ts`)
 *    enforces the same `late_reg (0) -> scheduled by start (1) -> no start time (2) ->
 *    running (3)` rank contract so future drift fails production audits too.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  compareTournamentLobbyRow,
  isClosedRunningTournamentRow,
  tournamentLobbyPhaseRank,
  type TournamentLobbyOrderRow,
} from '../src/pages/tournament/tournamentLobbyOrder';
import {
  isLateRegistrationTournament,
  isStartingSoonTournament,
  prioritizeTournamentFavorites,
} from '../src/components/lobby/tournamentFavoriteOrder';
import { tournamentEntry, type LobbyTournamentRow } from '../src/components/lobby/lobbyEntries';
import { sliceBlockAfter } from './helpers/sourceWindow';

const NOW = Date.UTC(2026, 11, 26, 20, 0, 0);
const MINUTE = 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

function lobbyRow(
  id: string,
  overrides: Partial<TournamentLobbyOrderRow> & {
    startsInMs?: number;
    startedAgoMs?: number;
  } = {}
): TournamentLobbyOrderRow & { id: string } {
  const { startsInMs = 120 * MINUTE, startedAgoMs, ...rest } = overrides;
  const startMs = startedAgoMs != null ? NOW - startedAgoMs : NOW + startsInMs;
  return {
    id,
    isPinned: false,
    status: 'REGISTERING',
    startTime: new Date(startMs).toISOString(),
    started_at: startedAgoMs != null ? new Date(startMs).toISOString() : null,
    current_level: 0,
    late_reg_levels: 10,
    late_reg_mins: 60,
    prize_pool_finalized: false,
    ...rest,
  };
}

describe('TournamentLobbyPage (/tournaments) shares the exact club lobby order', () => {
  it('ranks locked pins, then Late Reg (time ASC), then Starting Soon (time ASC), then Registering (time ASC), then closed Running/Bagged at the bottom', () => {
    const pinned35k = lobbyRow('nightly-35k', { isPinned: true, startsInMs: 300 * MINUTE });
    const pinned100 = lobbyRow('100-chip-bounty', { isPinned: true, startsInMs: 420 * MINUTE });
    const lateRegEarlier = lobbyRow('late-reg-earlier', {
      status: 'RUNNING',
      startedAgoMs: 25 * MINUTE,
      current_level: 3,
      late_reg_levels: 10,
      late_reg_mins: 60,
      prize_pool_finalized: false,
    });
    const lateRegLater = lobbyRow('late-reg-later', {
      status: 'RUNNING',
      startedAgoMs: 10 * MINUTE,
      current_level: 1,
      late_reg_levels: 10,
      late_reg_mins: 60,
      prize_pool_finalized: false,
    });
    const startingSoon15 = lobbyRow('afternoon-deep-stack-15', { startsInMs: 15 * MINUTE });
    const startingSoon50 = lobbyRow('starting-soon-25m', { startsInMs: 25 * MINUTE });
    const registeringLater = lobbyRow('registering-3h', { startsInMs: 180 * MINUTE });
    const closedRunningPinned = lobbyRow('closed-running-even-if-pinned', {
      isPinned: true,
      status: 'RUNNING',
      startedAgoMs: 90 * MINUTE,
      current_level: 12,
      late_reg_levels: 10,
      late_reg_mins: 60,
      prize_pool_finalized: true,
    });
    const bagged = lobbyRow('multi-day-bagged', {
      status: 'BAGGED',
      startedAgoMs: 240 * MINUTE,
    });

    expect(tournamentLobbyPhaseRank(lateRegEarlier, NOW)).toBe(0);
    expect(tournamentLobbyPhaseRank(startingSoon15, NOW)).toBe(1);
    expect(tournamentLobbyPhaseRank(registeringLater, NOW)).toBe(2);
    expect(tournamentLobbyPhaseRank(closedRunningPinned, NOW)).toBe(3);
    expect(isClosedRunningTournamentRow(closedRunningPinned, NOW)).toBe(true);
    expect(isClosedRunningTournamentRow(bagged, NOW)).toBe(true);
    expect(isClosedRunningTournamentRow(lateRegEarlier, NOW)).toBe(false);

    const rows = [
      bagged,
      closedRunningPinned,
      registeringLater,
      startingSoon50,
      lateRegLater,
      startingSoon15,
      pinned100,
      lateRegEarlier,
      pinned35k,
    ];
    rows.sort((a, b) => compareTournamentLobbyRow(a, b, NOW));

    expect(rows.map((r) => r.id)).toEqual([
      'nightly-35k',
      '100-chip-bounty',
      'late-reg-earlier',
      'late-reg-later',
      'afternoon-deep-stack-15',
      'starting-soon-25m',
      'registering-3h',
      'multi-day-bagged',
      'closed-running-even-if-pinned',
    ]);
  });

  it('ALL tab urgent-count floor never slices off active pinned, late-reg, or starting-soon MTTs', () => {
    const makeMtt = (id: string, extra: Partial<LobbyTournamentRow>) =>
      tournamentEntry(
        {
          id,
          name: id,
          game_type: 'NLH',
          format_contract: 'mtt-v2',
          current_players: 10,
          max_players: null,
          buy_in_amount: 15,
          buy_in_fee: 0,
          status: 'REGISTERING',
          start_time: new Date(NOW + 30 * MINUTE).toISOString(),
          is_pinned: false,
          ...extra,
        } as LobbyTournamentRow,
        'mtt'
      );

    // 12 active Starting Soon MTTs (within 30m) + 3 later Registering MTTs: all 12 urgent survive.
    const urgent = Array.from({ length: 12 }, (_, i) =>
      makeMtt(`starting-soon-${i}`, {
        start_time: new Date(NOW + (i + 1) * 2 * MINUTE).toISOString(),
      })
    );
    const later = Array.from({ length: 3 }, (_, i) =>
      makeMtt(`later-${i}`, {
        start_time: new Date(NOW + (i + 3) * 60 * MINUTE).toISOString(),
      })
    );

    const prioritized = prioritizeTournamentFavorites([...later, ...urgent], new Set());
    const urgentCount = prioritized.filter(
      (e) =>
        (e.kind !== 'cash' && e.featured) ||
        isLateRegistrationTournament(e) ||
        isStartingSoonTournament(e)
    ).length;
    expect(urgentCount).toBe(12);
    const selected = prioritized.slice(0, Math.max(10, urgentCount));
    expect(selected).toHaveLength(12);
    expect(selected.every((e) => e.id.startsWith('starting-soon-'))).toBe(true);
  });

  it('pins the TournamentLobbyPage, ClubHomePage, and E2E audit source contracts', () => {
    const tourneyPage = readFileSync('src/pages/tournament/TournamentLobbyPage.tsx', 'utf8');
    expect(tourneyPage).toContain('compareTournamentLobbyRow');
    expect(tourneyPage).toContain('isClosedRunningTournamentRow');
    expect(tourneyPage).toContain("{ label: 'Running', order: 999 }");

    const clubTourneyPage = readFileSync('src/pages/TournamentPage.tsx', 'utf8');
    expect(clubTourneyPage).toContain('compareTournamentLobbyRow');

    const clubHome = readFileSync('src/pages/ClubHomePage.tsx', 'utf8');
    expect(clubHome).toContain('const liveStatusKey = tournamentStatus(row, scheduleNow).key;');
    const allBranch = sliceBlockAfter(clubHome, "if (gameType === 'ALL') {");
    expect(allBranch).toContain('Math.max(ALL_TAB_MTT_CAP, urgentCount)');

    const e2eAudit = readFileSync('tests/e2e/production-lobby-filter-audit.spec.ts', 'utf8');
    // 2027-01-01: the audit's Recommended and Starting Time expectation is the
    // shared start order (src/lib/tournamentStartOrder.ts), one rank for both.
    expect(e2eAudit).toContain('const startOrderRank = lateOpen(row)');
  });
});
