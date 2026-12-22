/**
 * LAW - LIGHTNING ENGINE & FLEET POOL HARDENING (2026-12-21).
 *
 * Pins every root-cause source fix in Track B so none can silently regress:
 *  1. Active 1-2 AM taper exit pacing: when a ruled pool sits above its live
 *     target and zero humans are seated, Horses step out one by one through
 *     LightningPoolHandoff (respecting floor, 3-minute spacing, owed hands, and
 *     big-pot orbit) instead of clumping 9-11 exits at 02:00 AM. Humans present
 *     halt taper exits immediately.
 *  2. 3-hour marathon Lightning session cap (LIGHTNING_MAX_SESSION_MINUTES=180):
 *     bypasses holdsFull on full Lightning anchors with p=1 (still obeying
 *     handoff floor/spacing & owed-hand rules) so 5-6h marathon Horses rotate.
 *  3. LightningBankTheWin retry cooldown (RETRY_COOLDOWN_MS = 5 min): transient
 *     leave refusals cool down instead of permanently setting finished=true and
 *     stranding 1,000bb+ Horse stacks.
 *  4. Connected-AFK consecutive timeout auto-sit-out: tracks consecutive forced
 *     timeouts across Lightning hands per poolSessionId (threshold 3), resets on
 *     any voluntary action, and sits the player out through their anchor engine
 *     (Law 10.5 identical for all players; zero DB/seat writes in src/lightning).
 *  5. Mid-taper human re-boost & on-demand dormant seeding: any Lightning game
 *     with a playing human joins the starter set and lifts its pool target to
 *     >= 18 so dormant stakes seed rapidly and tapering pools re-boost.
 *  6. Empty-pool Horse think-time throttling: scales ordinary Horse think time
 *     strictly below actionTimeMs - 3000 ONLY when zero human participants and
 *     zero human spectators are present; fast-fold and human hands untouched.
 *  7. Mid-day engine restart auto-recovery: a fresh process immediately reloads
 *     fn_lightning_prime_time_targets, prioritizes .50/1.00 starter rings to
 *     target, and enforces hand-off floor & spacing on cycle 1.
 *
 * docs/changelog/2026-12-21-lightning-engine-pool-hardening.md
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LIGHTNING_HANDOFF_SPACING_MS,
  LightningPoolHandoff,
  LightningPrimeRuleRead,
  lightningTaperOverTarget,
} from './HorseLightningHandoff.js';
import { LIGHTNING_MAX_SESSION_MINUTES } from './HorseSessionRotator.js';
import {
  LIGHTNING_HORSE_SEEDED,
  LIGHTNING_HUMAN_REBOOST_TARGET,
  lightningEffectiveSeededAndTargets,
  lightningStarterGameSeats,
  type CashPlanTable,
} from './HorseUnionCashPlan.js';
import {
  MAX_LEAVE_ATTEMPTS,
  RETRY_COOLDOWN_MS,
  noteLightningHandForBankTheWin,
  onLightningBankTheWin,
  resetLightningBankTheWin,
} from '../lightning/LightningBankTheWin.js';
import {
  LIGHTNING_CONSECUTIVE_TIMEOUTS_SITOUT,
  LightningConsecutiveTimeouts,
  type LightningTimeoutSitOutRequest,
} from '../lightning/LightningConsecutiveTimeouts.js';
import { executeLightningTimeoutSitOut } from './LightningTimeoutSitOutDoor.js';
import {
  LIGHTNING_EMPTY_POOL_CLOCK_MARGIN_MS,
  LIGHTNING_EMPTY_POOL_THINK_SCALE,
  lightningEmptyPoolThinkTimeMs,
} from '../lightning/LightningHorse.js';
import { LightningObserverProjection } from '../lightning/LightningObserverProjection.js';

const REPO_ROOT = resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(resolve(REPO_ROOT, p), 'utf8');

const NLH_HALF_ONE = '57ca90e4-815e-4081-a5d2-1f10522d95c7';
const PLO4_HALF_ONE = 'f26f6efa-2470-49e7-8e96-6128f4d0cdb5';
const DORMANT_STAKE = '11111111-2222-3333-4444-555555555555';

afterEach(() => {
  resetLightningBankTheWin();
});

describe('1. Active 1-2 AM Lightning taper exit pacing', () => {
  it('identifies pools above live target and paces 18 -> 0 smoothly without a 2 AM clump', () => {
    expect(lightningTaperOverTarget({ target: 14, floor: 11 }, 18)).toBe(true);
    expect(lightningTaperOverTarget({ target: 14, floor: 11 }, 14)).toBe(false);
    expect(lightningTaperOverTarget(undefined, 18)).toBe(false);

    // Simulate a 60-minute taper from target 18 down to 0 with 90s rotator cycles.
    const lastExit = new Map<string, number>();
    let seated = 18;
    const exitsByMinute: number[] = [];
    for (let min = 0; min < 60; min += 1.5) {
      const target = Math.max(0, Math.round(18 * (1 - min / 60)));
      const floor = Math.max(0, target - 3);
      const rules = new Map([[NLH_HALF_ONE, { target, floor }]]);
      const nowMs = min * 60_000;
      const handoff = new LightningPoolHandoff(
        rules,
        new Map([[NLH_HALF_ONE, seated]]),
        lastExit,
        () => nowMs
      );
      if (handoff.taperOverTarget(NLH_HALF_ONE) && handoff.mayLeave(NLH_HALF_ONE, false)) {
        handoff.noteLeft(NLH_HALF_ONE, true);
        seated -= 1;
        exitsByMinute.push(min);
      }
    }
    // Horses departed steadily across the taper hour rather than sitting at 18 until minute 60.
    expect(exitsByMinute.length).toBeGreaterThanOrEqual(12);
    expect(seated).toBeLessThanOrEqual(4);
    for (let i = 1; i < exitsByMinute.length; i++) {
      expect((exitsByMinute[i] - exitsByMinute[i - 1]) * 60_000).toBeGreaterThanOrEqual(
        LIGHTNING_HANDOFF_SPACING_MS
      );
    }
  });

  it('rotator checks taperOverTarget, blocks when humans are present, and honors handoff.mayLeave', () => {
    const src = read('server/src/services/HorseSessionRotator.ts');
    expect(src).toContain('handoff.taperOverTarget(tableRow?.cluster_id ?? null)');
    expect(src).toContain('!lightningHumanGames?.has(String(tableRow.cluster_id))');
    expect(src).toContain('!occupiedHumanGames.has(String(tableRow.cluster_id))');
    expect(src).toContain('if (marathonLightning || (lightningTaperHere && !shiftChangedHere))');
    expect(src).toContain('handoff.mayLeave(tableRow?.cluster_id ?? null, certainDeparture)');
  });
});

describe('2. 3-hour marathon Lightning session cap', () => {
  it('caps Lightning Horse sessions at 180 minutes while still obeying handoff floor & spacing', () => {
    expect(LIGHTNING_MAX_SESSION_MINUTES).toBe(180);
    const src = read('server/src/services/HorseSessionRotator.ts');
    expect(src).toContain(
      'const marathonLightning =\n          isLightningTable && minutes >= LIGHTNING_MAX_SESSION_MINUTES && !shiftChangedHere;'
    );
    expect(src).toContain('p = Math.max(p, 1);');
  });
});

describe('3. LightningBankTheWin bounded retry cooldown', () => {
  it('cools down for 5 minutes after 3 transient refusals instead of permanently abandoning the stack', () => {
    expect(RETRY_COOLDOWN_MS).toBe(5 * 60_000);
    let settle: ((o: 'not_ready' | 'done' | 'attempt_failed', b?: number) => void) | null = null;
    onLightningBankTheWin((req) => {
      settle = req.settle;
    });
    const feed = (nowMs: number) =>
      noteLightningHandForBankTheWin(
        {
          clusterId: PLO4_HALF_ONE,
          maxBuyIn: 100,
          participants: [
            {
              playerId: 'horse-deep-1',
              poolSessionId: 'ps-deep-1',
              isHorse: true,
              blindRole: 'none',
              stackBefore: 1200,
            },
          ],
          stacksAfter: new Map([['horse-deep-1', 1200]]),
        },
        nowMs
      );

    for (let i = 0; i < MAX_LEAVE_ATTEMPTS; i++) {
      expect(feed(100_000 + i * 2_000)).toEqual(['horse-deep-1']);
      settle!('attempt_failed', 100);
    }
    const lastAsk = 100_000 + (MAX_LEAVE_ATTEMPTS - 1) * 2_000;
    expect(feed(lastAsk + RETRY_COOLDOWN_MS - 1)).toEqual([]);
    expect(feed(lastAsk + RETRY_COOLDOWN_MS)).toEqual(['horse-deep-1']);
    settle!('done', 100);
    expect(feed(lastAsk + RETRY_COOLDOWN_MS + 10_000)).toEqual([]);
  });
});

describe('4. Connected-AFK consecutive timeout auto-sit-out', () => {
  it('triggers anchor sit-out at 3 consecutive timeouts and resets on any voluntary action', async () => {
    expect(LIGHTNING_CONSECUTIVE_TIMEOUTS_SITOUT).toBe(3);
    const asks: LightningTimeoutSitOutRequest[] = [];
    const tracker = new LightningConsecutiveTimeouts(() => async (req) => {
      asks.push(req);
      return 'sat_out' as const;
    });

    expect(
      tracker.recordTimeout({
        clusterId: NLH_HALF_ONE,
        poolSessionId: 'ps-afk',
        playerId: 'user-afk',
        nowMs: 1_000,
      })
    ).toEqual({ consecutiveTimeouts: 1, triggered: false });
    expect(
      tracker.recordTimeout({
        clusterId: NLH_HALF_ONE,
        poolSessionId: 'ps-afk',
        playerId: 'user-afk',
        nowMs: 2_000,
      })
    ).toEqual({ consecutiveTimeouts: 2, triggered: false });

    // A voluntary action resets the streak cleanly.
    tracker.recordVoluntaryAction('ps-afk');
    expect(tracker.streakFor('ps-afk')).toBe(0);

    // 3 consecutive timeouts dispatch exactly one sit-out ask.
    tracker.recordTimeout({
      clusterId: NLH_HALF_ONE,
      poolSessionId: 'ps-afk',
      playerId: 'user-afk',
      nowMs: 3_000,
    });
    tracker.recordTimeout({
      clusterId: NLH_HALF_ONE,
      poolSessionId: 'ps-afk',
      playerId: 'user-afk',
      nowMs: 4_000,
    });
    const third = tracker.recordTimeout({
      clusterId: NLH_HALF_ONE,
      poolSessionId: 'ps-afk',
      playerId: 'user-afk',
      nowMs: 5_000,
    });
    expect(third).toEqual({ consecutiveTimeouts: 3, triggered: true });
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({
      clusterId: NLH_HALF_ONE,
      poolSessionId: 'ps-afk',
      playerId: 'user-afk',
      consecutiveTimeouts: 3,
    });

    // Anchor door routes through engine.sitOut(userId, true) and respects maintenance freeze.
    const sitOut = vi.fn(() => ({ success: true }));
    const emitted: unknown[] = [];
    const anchor = {
      anchorTableId: 'anchor-1',
      clusterId: NLH_HALF_ONE,
      occupancyId: 'occ-1',
      seatNumber: 2,
      tableId: 'anchor-1',
      userId: 'user-afk',
      poolSessionId: 'ps-afk',
    };
    expect(
      await executeLightningTimeoutSitOut(asks[0], {
        getEngine: () => ({ sitOut }),
        readAnchorSeat: async () => anchor as any,
        frozen: () => true,
      })
    ).toBe('deferred');
    expect(sitOut).not.toHaveBeenCalled();

    expect(
      await executeLightningTimeoutSitOut(asks[0], {
        getEngine: () => ({ sitOut }),
        readAnchorSeat: async () => anchor as any,
        emitRoomEvent: (_r, p) => emitted.push(p),
        frozen: () => false,
        now: () => 9_999,
      })
    ).toBe('sat_out');
    expect(sitOut).toHaveBeenCalledWith('user-afk', true, {
      completedLightningOccupancyId: 'occ-1',
    });
    expect(emitted).toHaveLength(1);
  });

  it('obeys Law 10.5 (no horse identity check), stays pure under src/lightning, and is wired in index.ts', () => {
    const trackerSrc = read('server/src/lightning/LightningConsecutiveTimeouts.ts');
    expect(trackerSrc).not.toMatch(/isHorse|is_horse|horseId|horse_id|table_seats|fn_cash_/);
    const indexSrc = read('server/src/index.ts');
    expect(indexSrc).toContain('startLightningTimeoutSitOutDoor(');
    expect(indexSrc).toContain("['LightningTimeoutSitOutDoor', stopLightningTimeoutSitOutDoor]");
    const hostSrc = read('server/src/lightning/LightningHandHost.ts');
    expect(hostSrc).toContain('this.consecutiveTimeouts?.recordTimeout(');
    expect(hostSrc).toContain('this.consecutiveTimeouts?.recordVoluntaryAction(');
  });
});

describe('5. Mid-taper human re-boost & on-demand dormant Lightning seeding', () => {
  it('adds human-occupied dormant stakes to starters and lifts tapering pools back to 18', () => {
    expect(LIGHTNING_HUMAN_REBOOST_TARGET).toBe(18);
    const primeTargets = new Map([
      [NLH_HALF_ONE, 10], // mid-taper target dropped to 10
      [PLO4_HALF_ONE, 22], // evening peak stays 22 (never lowered)
    ]);
    const humanGames = new Set([NLH_HALF_ONE, DORMANT_STAKE]);
    const eff = lightningEffectiveSeededAndTargets(
      LIGHTNING_HORSE_SEEDED,
      primeTargets,
      humanGames
    );
    expect(eff.seeded.has(DORMANT_STAKE)).toBe(true);
    expect(eff.targets.get(NLH_HALF_ONE)).toBe(18);
    expect(eff.targets.get(DORMANT_STAKE)).toBe(18);
    expect(eff.targets.get(PLO4_HALF_ONE)).toBe(22);

    const tables: CashPlanTable[] = [
      {
        id: 'dormant-m1',
        cluster_id: DORMANT_STAKE,
        role: 'main',
        main_index: 1,
        lifecycle: 'live',
        max_players: 6,
      },
      {
        id: 'nlh-m1',
        cluster_id: NLH_HALF_ONE,
        role: 'main',
        main_index: 1,
        lifecycle: 'live',
        max_players: 6,
      },
      {
        id: 'nlh-m2',
        cluster_id: NLH_HALF_ONE,
        role: 'main',
        main_index: 2,
        lifecycle: 'live',
        max_players: 6,
      },
    ];
    const counts = new Map([
      ['dormant-m1', 1],
      ['nlh-m1', 6],
      ['nlh-m2', 4],
    ]);
    const starters = lightningStarterGameSeats(
      tables,
      (id) => counts.get(id) ?? 0,
      eff.seeded,
      eff.targets
    );
    expect(starters.get('dormant-m1')).toBe(1);
    expect(starters.get('nlh-m2')).toBe(10);

    const fleetSrc = read('server/src/services/HorseFleetManager.ts');
    expect(fleetSrc).toContain('lightningEffectiveSeededAndTargets(');
  });
});

describe('6. Empty-pool Horse think-time throttling', () => {
  it('scales only empty all-Horse hands strictly below actionTimeMs - 3000 and leaves human/watched hands identical', () => {
    expect(LIGHTNING_EMPTY_POOL_THINK_SCALE).toBeGreaterThan(1.2);
    expect(LIGHTNING_EMPTY_POOL_CLOCK_MARGIN_MS).toBeGreaterThanOrEqual(3_000);

    // Human participant or viewer present -> byte-identical.
    expect(
      lightningEmptyPoolThinkTimeMs({
        baseThinkMs: 3_000,
        actionTimeMs: 15_000,
        workerFallback: false,
        emptyPool: false,
      })
    ).toBe(3_000);

    // Worker fallback -> never delayed.
    expect(
      lightningEmptyPoolThinkTimeMs({
        baseThinkMs: 0,
        actionTimeMs: 15_000,
        workerFallback: true,
        emptyPool: true,
      })
    ).toBe(0);

    // Empty all-Horse hand -> gently scaled, strictly below turn clock - margin.
    const scaled = lightningEmptyPoolThinkTimeMs({
      baseThinkMs: 3_000,
      actionTimeMs: 15_000,
      workerFallback: false,
      emptyPool: true,
    });
    expect(scaled).toBe(Math.round(3_000 * LIGHTNING_EMPTY_POOL_THINK_SCALE));
    expect(scaled).toBeLessThanOrEqual(15_000 - LIGHTNING_EMPTY_POOL_CLOCK_MARGIN_MS);

    // Near clock ceiling -> clamped safely below clock margin.
    expect(
      lightningEmptyPoolThinkTimeMs({
        baseThinkMs: 11_000,
        actionTimeMs: 15_000,
        workerFallback: false,
        emptyPool: true,
      })
    ).toBe(12_000);

    // Observer projection detects public viewers accurately.
    const hub = { hasSubscribers: (id: string) => id === 'anchor-watched' } as any;
    const observers = new LightningObserverProjection(hub, (cid) =>
      cid === NLH_HALF_ONE ? ['anchor-watched'] : ['anchor-empty']
    );
    expect(observers.hasViewers(NLH_HALF_ONE)).toBe(true);
    expect(observers.hasViewers(PLO4_HALF_ONE)).toBe(false);

    const regSrc = read('server/src/lightning/LightningRegistry.ts');
    expect(regSrc).toContain('emptyPoolThrottle: true');
    expect(regSrc).toContain('hasPublicObservers:');
  });
});

describe('7. Mid-day engine restart auto-recovery', () => {
  it('cold-booted process immediately reloads DB prime-time targets, prioritizes starters, and enforces floor', async () => {
    const reader = new LightningPrimeRuleRead(
      async () => ({
        data: [
          { game_id: NLH_HALF_ONE, target_players: 22, min_players: 12 },
          { game_id: PLO4_HALF_ONE, target_players: 22, min_players: 12 },
        ],
        error: null,
      }),
      () => 1_000_000
    );
    const rules = await reader.read();
    expect(rules.get(NLH_HALF_ONE)).toEqual({ target: 22, floor: 12 });
    expect(rules.get(PLO4_HALF_ONE)).toEqual({ target: 22, floor: 12 });

    // On cycle 1 after restart, a pool at 12 is held at floor while starter seeding fills it back to 22.
    const handoff = new LightningPoolHandoff(
      rules,
      new Map([
        [NLH_HALF_ONE, 12],
        [PLO4_HALF_ONE, 14],
      ]),
      new Map(),
      () => 1_000_000
    );
    expect(handoff.verdict(NLH_HALF_ONE, false)).toBe('hold_floor');
    expect(handoff.verdict(PLO4_HALF_ONE, false)).toBe('leave');

    const targets = new Map([
      [NLH_HALF_ONE, 22],
      [PLO4_HALF_ONE, 22],
    ]);
    const tables: CashPlanTable[] = [
      {
        id: 'nlh-1',
        cluster_id: NLH_HALF_ONE,
        role: 'main',
        main_index: 1,
        lifecycle: 'live',
        max_players: 6,
      },
      {
        id: 'nlh-2',
        cluster_id: NLH_HALF_ONE,
        role: 'main',
        main_index: 2,
        lifecycle: 'live',
        max_players: 6,
      },
      {
        id: 'nlh-3',
        cluster_id: NLH_HALF_ONE,
        role: 'feeder',
        main_index: 3,
        lifecycle: 'live',
        max_players: 6,
      },
    ];
    const counts = new Map([
      ['nlh-1', 6],
      ['nlh-2', 6],
      ['nlh-3', 0],
    ]);
    const starters = lightningStarterGameSeats(
      tables,
      (id) => counts.get(id) ?? 0,
      LIGHTNING_HORSE_SEEDED,
      targets
    );
    expect(starters.get('nlh-3')).toBe(12);
  });
});
