import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetTournamentHudRegistryForTests,
  areTournamentHudWireSnapshotsEqual,
  computePaidPlacesForHud,
  forgetTournamentHudSnapshot,
  normalizeTournamentHudWireSnapshot,
  publishTournamentHudSnapshot,
  tournamentHudSnapshotFor,
  type TournamentHudWireSnapshot,
} from './tournamentHudRegistry.js';
import { forgetTournamentLevel, publishTournamentLevel } from './tournamentLevelRegistry.js';
import { TableStateHub } from '../transport/TableStateHub.js';
import { ServerTableEngine } from '../engine/ServerTableEngine.js';

describe('Item #14b: tournamentHudRegistry — shared public tournament_hud_snapshot wire contract', () => {
  beforeEach(() => {
    __resetTournamentHudRegistryForTests();
    forgetTournamentLevel('t-1');
  });

  it('normalizes exact snake_case wire contract, 0/1-based levels, whole chips, and never leaks private/hero keys', () => {
    const raw = {
      tournament_id: 't-1',
      level_index: 4,
      small_blind: 500,
      big_blind: 1000,
      ante: 100,
      level_ends_at_ms: 1_800_000_000_123.9,
      is_break: false,
      break_phase: null,
      break_ends_at_ms: null,
      tables_finishing: 0,
      is_clock_paused: false,
      players_remaining: 42.9,
      average_stack: 37_500.8,
      prize_pool: 12500.555,
      prize_pool_finalized: true,
      hand_for_hand: false,
      paid_places: 9,
      is_addon_period: false,
      mystery_top_bounty_cents: 50_000,
      mystery_remaining_envelopes: 7,
      // Adversarial private keys that MUST NEVER enter shared SNAPSHOT
      user_id: 'secret-hero-uuid',
      hero_rank: 3,
      hero_rebuys: 2,
      cards: [{ rank: 'A', suit: 's' }],
    } as unknown as TournamentHudWireSnapshot;

    const clean = normalizeTournamentHudWireSnapshot(raw)!;
    expect(clean.tournament_id).toBe('t-1');
    expect(clean.level_index).toBe(4);
    expect(clean.level_number).toBe(5);
    expect(clean.small_blind).toBe(500);
    expect(clean.big_blind).toBe(1000);
    expect(clean.ante).toBe(100);
    expect(clean.level_ends_at_ms).toBe(1_800_000_000_123);
    expect(clean.players_remaining).toBe(42);
    expect(clean.average_stack).toBe(37_500);
    expect(clean.prize_pool).toBe(12500.56);
    expect(clean.paid_places).toBe(9);
    expect(clean.mystery_top_bounty_cents).toBe(50_000);
    expect(clean.mystery_remaining_envelopes).toBe(7);

    const keys = Object.keys(clean);
    expect(keys).not.toContain('user_id');
    expect(keys).not.toContain('hero_rank');
    expect(keys).not.toContain('hero_rebuys');
    expect(keys).not.toContain('cards');
  });

  it('enforces break_ends_at_ms === null strictly during last_hand phase (never invents countdown)', () => {
    const clean = normalizeTournamentHudWireSnapshot({
      tournament_id: 't-1',
      is_break: true,
      break_phase: 'last_hand',
      break_ends_at_ms: 1_800_000_300_000,
      tables_finishing: 3,
    })!;
    expect(clean.is_break).toBe(true);
    expect(clean.break_phase).toBe('last_hand');
    expect(clean.break_ends_at_ms).toBeNull();
    expect(clean.tables_finishing).toBe(3);
  });

  it('computePaidPlacesForHud mirrors client tournamentPaidPlaces rules (satellites, unfinalized MTTs, Spins, sparse ladders)', () => {
    const mttLadder = [
      { place: 1, percentage: 50 },
      { place: 2, percentage: 30 },
      { place: 3, percentage: 20 },
    ];
    // Missing format_contract fails closed (never throws on hot broadcast path)
    expect(
      computePaidPlacesForHud({
        tournament_type: 'MTT',
        payout_structure: mttLadder,
        prize_pool_finalized: true,
      })
    ).toBeUndefined();
    // Unfinalized non-Spin MTT -> undefined
    expect(
      computePaidPlacesForHud({
        format_contract: 'mtt-v2',
        tournament_type: 'MTT',
        payout_structure: mttLadder,
        prize_pool_finalized: false,
      })
    ).toBeUndefined();
    // Finalized MTT -> 3
    expect(
      computePaidPlacesForHud(
        {
          format_contract: 'mtt-v2',
          tournament_type: 'MTT',
          payout_structure: mttLadder,
          prize_pool_finalized: false,
        },
        true
      )
    ).toBe(3);
    // Satellite -> ALWAYS undefined even when finalized
    expect(
      computePaidPlacesForHud(
        {
          format_contract: 'seat-first-satellite-v1',
          tournament_type: 'SATELLITE',
          payout_structure: mttLadder,
          prize_pool_finalized: true,
        },
        true
      )
    ).toBeUndefined();
    // Sparse/non-contiguous ladder -> undefined
    expect(
      computePaidPlacesForHud(
        {
          format_contract: 'mtt-v2',
          tournament_type: 'MTT',
          payout_structure: [
            { place: 1, percentage: 60 },
            { place: 3, percentage: 40 },
          ],
          prize_pool_finalized: true,
        },
        true
      )
    ).toBeUndefined();
    // Spin (unfinalized row still has canonical multiplier tier) -> positive integer
    expect(
      computePaidPlacesForHud({
        format_contract: 'spin-v1',
        tournament_type: 'SPIN',
        variant: 'spin',
        spin_multiplier: 2,
        prize_pool_finalized: false,
      })
    ).toBe(1);
  });

  it('publishTournamentHudSnapshot preserves reference identity and updated_at_ms on unchanged publishes, and purges on forgetTournamentLevel', () => {
    const base: TournamentHudWireSnapshot = {
      tournament_id: 't-1',
      level_index: 2,
      small_blind: 100,
      big_blind: 200,
      ante: 25,
      players_remaining: 18,
      average_stack: 12_000,
      is_break: false,
      hand_for_hand: false,
      is_addon_period: false,
    };

    expect(publishTournamentHudSnapshot('t-1', base, 1_700_000_000_000)).toBe(true);
    const first = tournamentHudSnapshotFor('t-1')!;
    expect(first.updated_at_ms).toBe(1_700_000_000_000);
    expect(Object.isFrozen(first)).toBe(true);

    // Repeating same semantic values later MUST NOT churn updated_at_ms or object identity
    expect(publishTournamentHudSnapshot('t-1', { ...base }, 1_700_000_050_000)).toBe(false);
    expect(tournamentHudSnapshotFor('t-1')).toBe(first);
    expect(
      areTournamentHudWireSnapshotsEqual(first, normalizeTournamentHudWireSnapshot(base))
    ).toBe(true);

    // Semantic change updates reference and stamps new updated_at_ms
    expect(
      publishTournamentHudSnapshot(
        't-1',
        { ...base, players_remaining: 17, hand_for_hand: true },
        1_700_000_060_000
      )
    ).toBe(true);
    const second = tournamentHudSnapshotFor('t-1')!;
    expect(second).not.toBe(first);
    expect(second.players_remaining).toBe(17);
    expect(second.hand_for_hand).toBe(true);
    expect(second.updated_at_ms).toBe(1_700_000_060_000);

    // forgetTournamentLevel automatically purges HUD snapshot too (zero memory leak)
    publishTournamentLevel('t-1', 2, { small_blind: 100, big_blind: 200, ante: 25 });
    forgetTournamentLevel('t-1');
    expect(tournamentHudSnapshotFor('t-1')).toBeNull();

    // Direct forget also works cleanly
    publishTournamentHudSnapshot('t-1', base, 1_700_000_070_000);
    forgetTournamentHudSnapshot('t-1');
    expect(tournamentHudSnapshotFor('t-1')).toBeNull();
  });

  it('TableStateHub emits SNAPSHOT with tournament_hud_snapshot, 0 spurious DELTAs on repeat publish, and compact DELTA on transition (plus anonymous table safety)', () => {
    const hub = new TableStateHub();
    const sentViewer: string[] = [];
    const sentSpectator: string[] = [];
    const tableId = 'tbl-tourn-1';
    const tournamentId = '11111111-1111-4111-8111-111111111111';
    const heroUuid = '22222222-2222-4222-8222-222222222222';
    const villainUuid = '33333333-3333-4333-8333-333333333333';
    const spectatorUuid = '44444444-4444-4444-8444-444444444444';

    const makeSub = (userId: string, bucket: string[]) => ({
      id: `sock-${userId}`,
      readyState: 1,
      userId,
      send: (msg: string) => {
        bucket.push(msg);
      },
    });

    hub.subscribe(tableId, makeSub(heroUuid, sentViewer));
    hub.subscribe(tableId, makeSub(spectatorUuid, sentSpectator));

    publishTournamentHudSnapshot(
      tournamentId,
      {
        tournament_id: tournamentId,
        level_index: 3,
        small_blind: 200,
        big_blind: 400,
        ante: 50,
        players_remaining: 25,
        average_stack: 15_000,
        is_break: false,
        hand_for_hand: false,
        is_addon_period: false,
      },
      1_700_000_100_000
    );

    const makeState = (serverTimeMs: number) => ({
      table_id: tableId,
      hand_number: 10,
      stage: 'waiting',
      pot: 0,
      community_cards: [],
      server_time_ms: serverTimeMs,
      is_anonymous: true,
      players: [
        { seat: 1, user_id: heroUuid, stack: 15_000 },
        { seat: 2, user_id: villainUuid, stack: 15_000 },
      ],
      tournament_hud_snapshot: tournamentHudSnapshotFor(tournamentId),
    });

    // 1. Initial publish -> SNAPSHOT delivered to both seated viewer and spectator
    hub.publish(tableId, makeState(1_700_000_100_000));
    expect(sentViewer).toHaveLength(1);
    expect(sentSpectator).toHaveLength(1);
    const snapViewer = JSON.parse(sentViewer[0]);
    const snapSpectator = JSON.parse(sentSpectator[0]);
    expect(snapViewer.type).toBe('SNAPSHOT');
    expect(snapViewer.state.tournament_hud_snapshot.tournament_id).toBe(tournamentId);
    expect(snapSpectator.state.tournament_hud_snapshot).toEqual(
      snapViewer.state.tournament_hud_snapshot
    );
    // Anonymous safety: spectator MUST NOT see villain or hero real UUIDs anywhere in frame
    expect(sentSpectator[0]).not.toContain(heroUuid);
    expect(sentSpectator[0]).not.toContain(villainUuid);

    // 2. Identical publish with advancing server_time_ms -> 0 spurious DELTAs
    hub.publish(tableId, makeState(1_700_000_105_000));
    expect(sentViewer).toHaveLength(1);
    expect(sentSpectator).toHaveLength(1);

    // 3. Level-up / break transition -> compact DELTA frame containing only changed paths
    publishTournamentHudSnapshot(
      tournamentId,
      {
        tournament_id: tournamentId,
        level_index: 4,
        small_blind: 300,
        big_blind: 600,
        ante: 75,
        players_remaining: 24,
        average_stack: 15_625,
        is_break: true,
        break_phase: 'last_hand',
        break_ends_at_ms: null,
        tables_finishing: 2,
        hand_for_hand: false,
        is_addon_period: false,
      },
      1_700_000_110_000
    );
    hub.publish(tableId, makeState(1_700_000_110_000));
    expect(sentViewer).toHaveLength(2);
    const delta = JSON.parse(sentViewer[1]);
    expect(delta.type).toBe('DELTA');
    const ops = (delta.patch ?? delta.ops ?? []) as Array<{ path: string }>;
    expect(ops.some((op) => op.path === '/tournament_hud_snapshot/players_remaining')).toBe(true);
    expect(ops.some((op) => op.path === '/tournament_hud_snapshot/is_break')).toBe(true);
  });

  it('ServerTableEngine attaches tournament_hud_snapshot ONLY on tournament tables and guards refreshHudSnapshotBroadcast on subscribers & action latency', () => {
    publishTournamentHudSnapshot(
      't-engine',
      {
        tournament_id: 't-engine',
        level_index: 1,
        small_blind: 50,
        big_blind: 100,
        ante: 10,
        players_remaining: 10,
        average_stack: 5000,
      },
      1_700_000_200_000
    );

    const proto = ServerTableEngine.prototype as unknown as {
      tournamentHudSnapshotFields: (this: any) => Record<string, unknown>;
      refreshHudSnapshotBroadcast: (this: any) => void;
    };

    // Cash table -> empty object (0 bytes overhead, key omitted)
    expect(proto.tournamentHudSnapshotFields.call({ tableInfo: { tournament_id: null } })).toEqual(
      {}
    );

    // Tournament table -> exact frozen snapshot
    const fields = proto.tournamentHudSnapshotFields.call({
      tableInfo: { tournament_id: 't-engine' },
    });
    expect(fields).toEqual({
      tournament_hud_snapshot: tournamentHudSnapshotFor('t-engine'),
    });

    // refreshHudSnapshotBroadcast skips unwatched tables and active action-latency samples
    const broadcastMock = vi.fn().mockResolvedValue(undefined);
    proto.refreshHudSnapshotBroadcast.call({
      tableId: 'tbl-1',
      tableInfo: { tournament_id: 't-engine' },
      hub: { hasSubscribers: () => false },
      lastActionAcceptedAtMs: 0,
      broadcastCurrentState: broadcastMock,
    });
    expect(broadcastMock).not.toHaveBeenCalled();

    proto.refreshHudSnapshotBroadcast.call({
      tableId: 'tbl-1',
      tableInfo: { tournament_id: 't-engine' },
      hub: { hasSubscribers: () => true },
      lastActionAcceptedAtMs: 1_700_000_000_000,
      broadcastCurrentState: broadcastMock,
    });
    expect(broadcastMock).not.toHaveBeenCalled();

    proto.refreshHudSnapshotBroadcast.call({
      tableId: 'tbl-1',
      tableInfo: { tournament_id: 't-engine' },
      hub: { hasSubscribers: () => true },
      lastActionAcceptedAtMs: 0,
      broadcastCurrentState: broadcastMock,
    });
    expect(broadcastMock).toHaveBeenCalledOnce();
  });
});
