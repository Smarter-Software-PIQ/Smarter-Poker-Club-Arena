/**
 * Unit + schema + determinism tests for `PublicCountEventSink.ts` and its wiring in
 * `IntegrityFeed.analyzeAsync` (2026-12-05, lane HUD-OPS).
 *
 * Clocks are strictly pinned (zero Date.now / Math.random calls in test source).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { IntegrityFeed } from './IntegrityFeed.js';
import type { HandHistoryRow } from './HandEventAdapter.js';
import { PublicCountReview, type PublicCountReader } from './PublicCountReview.js';
import {
  PLAYER_HUD_INTEGRITY_PUBLISH_COMPILED,
  PLAYER_HUD_INTEGRITY_PUBLISH_SETTING,
  PUBLIC_COUNT_SINK_DEDUPE_MS,
  PUBLIC_COUNT_SINK_FAILURE_COOLDOWN_MS,
  PUBLIC_COUNT_TRIGGERED_BY,
  PublicCountEventSink,
  playerHudIntegrityPublishFrom,
} from './PublicCountEventSink.js';
import type { AntiCheatEventInsert, IntegrityFlag } from './types.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const CLUB = '44444444-4444-4444-8444-444444444444';
const TABLE = '55555555-5555-4555-8555-555555555555';

const UNIFORM_LIFE = Object.fromEntries(
  ['BTN', 'CO', 'EP', 'SB', 'BB'].flatMap((p) => [
    [`pf.vpip@${p}`, [400, 200] as const],
    [`pf.pfr@${p}`, [400, 200] as const],
  ])
);

function handRow(index: number, players: string[]): HandHistoryRow {
  return {
    id: `hand-${index}`,
    table_id: TABLE,
    club_id: CLUB,
    hand_number: index,
    pot_size: 40,
    started_at: 1_700_000_000_000 + index * 10_000,
    ended_at: 1_700_000_005_000 + index * 10_000,
    players: players.map((userId, i) => ({ user_id: userId, seat: i + 1, stack: 1000 })),
    actions: [],
    winners: [{ user_id: players[0], amount: 40 }],
  };
}

const feeds: IntegrityFeed[] = [];
afterEach(() => {
  for (const f of feeds.splice(0)) f.dispose();
});

describe('PublicCountEventSink', () => {
  it('compiled default of playerHud.integrityPublish is 0 (OFF) and snapshot parser fails closed', () => {
    expect(PLAYER_HUD_INTEGRITY_PUBLISH_SETTING).toBe('playerHud.integrityPublish');
    expect(PLAYER_HUD_INTEGRITY_PUBLISH_COMPILED).toBe(0);
    expect(playerHudIntegrityPublishFrom(null)).toBe(0);
    expect(playerHudIntegrityPublishFrom({})).toBe(0);
    expect(playerHudIntegrityPublishFrom({ values: { 'playerHud.integrityPublish': 0 } })).toBe(0);
    expect(playerHudIntegrityPublishFrom({ values: { 'playerHud.integrityPublish': 2 } })).toBe(0);
    expect(playerHudIntegrityPublishFrom({ values: { 'playerHud.integrityPublish': 1 } })).toBe(1);
  });

  it('does ZERO work unless INTEGRITY_FEED=on AND playerHud.rollout > 0 AND playerHud.integrityPublish === 1', async () => {
    const soloFlag: IntegrityFlag = {
      type: 'play_pattern',
      userIds: [A],
      score: 0.9,
      severity: 'high',
      reasons: [
        { code: 'publicCounts.nlh.uniformity.vpipByPosition', detail: 'uniform', weight: 0.9 },
      ],
      handsAnalyzed: 2000,
      evidence: {},
    };

    const cases: Array<[boolean, 0 | 1 | 2, 0 | 1]> = [
      [false, 2, 1],
      [true, 0, 1],
      [true, 1, 0],
      [true, 2, 0],
    ];

    for (const [feedOn, rollout, publish] of cases) {
      let insertCalls = 0;
      const sink = new PublicCountEventSink({
        feedEnabled: () => feedOn,
        rollout: () => rollout,
        publishSetting: () => publish,
        now: () => 1_800_000_000_000,
        insertEvent: async () => {
          insertCalls += 1;
          return { error: null };
        },
      });
      expect(sink.active()).toBe(false);
      expect(await sink.publish([soloFlag])).toBe(0);
      expect(insertCalls).toBe(0);
      expect(sink.remembered()).toBe(0);
    }
  });

  it('publishes fired public-count solo and pair flags once per 24h per (user_id, event_type, pair_key)', async () => {
    let clock = 1_800_000_000_000;
    const inserted: AntiCheatEventInsert[] = [];
    const sink = new PublicCountEventSink({
      feedEnabled: () => true,
      rollout: () => 2,
      publishSetting: () => 1,
      now: () => clock,
      insertEvent: async (row) => {
        inserted.push(row);
        return { error: null };
      },
    });

    const reader: PublicCountReader = {
      recording: () => true,
      lifetime: (id, family) => {
        if (id === A && family === 'plo5') return { life: { 'pf.3bet': [1090, 80] } };
        if (id === C && family === 'nlh') return { life: UNIFORM_LIFE };
        return null;
      },
      versus: (viewer, opponent, family) =>
        viewer === B && opponent === A && family === 'plo5'
          ? [{ id: 'vs.threeBet', n: 90, hits: 0 }]
          : null,
    };

    const review = new PublicCountReview(reader, {
      now: () => clock,
      yieldTurn: async () => {},
    });
    const feed = new IntegrityFeed({
      analyzeEvery: 1_000_000,
      logger: { warn: () => undefined },
      publicCounts: () => review,
      publicCountSink: () => sink,
    });
    feeds.push(feed);

    // Settlement call (`ingestRow`) never invokes the sink
    feed.ingestRow(handRow(1, [A, B, C]));
    expect(inserted).toHaveLength(0);

    // First background pass inserts one play_pattern_review (C) and one collusion_suspicion (A:B)
    await feed.analyzeAsync();
    expect(inserted).toHaveLength(2);
    expect(inserted.map((r) => r.event_type).sort()).toEqual([
      'collusion_suspicion',
      'play_pattern_review',
    ]);
    for (const row of inserted) {
      expect(row.club_id).toBe(CLUB);
      expect(row.table_id).toBe(TABLE);
      expect(row.triggered_by).toBe(PUBLIC_COUNT_TRIGGERED_BY);
    }

    // Advance 7 hours (> 6h review recheck, < 24h sink dedupe): review fires again, sink suppresses duplicate!
    clock += 7 * 60 * 60_000;
    await feed.analyzeAsync();
    expect(inserted).toHaveLength(2);
    expect(sink.counters.deduplicated).toBe(2);

    // Advance past 24h from first insert: sink publishes once more
    clock += PUBLIC_COUNT_SINK_DEDUPE_MS;
    await feed.analyzeAsync();
    expect(inserted).toHaveLength(4);
  });

  it('never throws on insert errors or rejected promises, and cools down failed keys for 5 minutes', async () => {
    let clock = 1_800_000_000_000;
    let attempts = 0;
    let shouldFail = true;
    const sink = new PublicCountEventSink({
      feedEnabled: () => true,
      rollout: () => 1,
      publishSetting: () => 1,
      now: () => clock,
      insertEvent: async () => {
        attempts += 1;
        if (shouldFail) throw new Error('network down');
        return { error: null };
      },
    });

    const flag: IntegrityFlag = {
      type: 'play_pattern',
      userIds: [A],
      score: 0.85,
      severity: 'high',
      reasons: [
        { code: 'publicCounts.nlh.uniformity.pfrByPosition', detail: 'uniform', weight: 0.85 },
      ],
      handsAnalyzed: 2000,
      evidence: {},
    };

    expect(await sink.publish([flag])).toBe(0);
    expect(attempts).toBe(1);
    expect(sink.counters.errors).toBe(1);

    // Within 5-minute failure cooldown, does not hammer insert
    clock += PUBLIC_COUNT_SINK_FAILURE_COOLDOWN_MS - 1;
    expect(await sink.publish([flag])).toBe(0);
    expect(attempts).toBe(1);

    // After 5-minute cooldown, retries cleanly and succeeds
    shouldFail = false;
    clock += 2;
    expect(await sink.publish([flag])).toBe(1);
    expect(attempts).toBe(2);
  });

  it('inserts only verified anti_cheat_events columns and carries zero player-kind words in code', () => {
    const manifest = JSON.parse(
      readFileSync(join(REPO, 'scripts/ci/supabase-columns-manifest.json'), 'utf8')
    ) as { columns: Record<string, string[]> };
    const allowedColumns = new Set(manifest.columns.anti_cheat_events ?? []);
    for (const col of [
      'event_type',
      'player_id',
      'club_id',
      'table_id',
      'details',
      'triggered_by',
    ]) {
      expect(allowedColumns.has(col), `anti_cheat_events must hold ${col}`).toBe(true);
    }

    const code = readFileSync(join(HERE, 'PublicCountEventSink.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    const forbidden =
      /horse|is_?horse|(^|[^a-z])bots?([^a-z]|$)|[a-z]Bots?([A-Z_]|$)|isHuman|human|simulated|synthetic/i;
    expect(forbidden.test(code)).toBe(false);
  });
});
