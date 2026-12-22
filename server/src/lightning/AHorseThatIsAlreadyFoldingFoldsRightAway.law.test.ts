/**
 * A HORSE THAT IS ALREADY FOLDING FOLDS RIGHT AWAY (Dan 2026-10-24, verbatim:
 * "YES, HORSES SHOULD FOLD RIGHT AWAY IF THEY WERE ALREADY FOLDING.")
 *
 * Measured 2026-10-24: Lightning horses never used the fast fold. They folded
 * only on their own turn (UTG p50 6.3 s after the deal, the button 15.6 s), so
 * their seats freed last and the pool waited for them.
 *
 * The law, as lightningHorseIsAlreadyFolding states it:
 *   - at the street's FIRST priced look (the moment the fast fold is open to it
 *     with chips owed, or its own turn if that comes first) a horse whose own
 *     policy answers fold folds right away: with no think time, but after a
 *     PERSON'S look-and-press time (CLAUDE.md 10.5, "TIMING IS PART OF THE
 *     TREATMENT"), a fresh draw per fold from lightningHorseFastFoldReactionMs,
 *     always inside [FLOOR, MAX], measured from when the horse started looking;
 *   - while that press is pending the look stays open: its own turn arriving
 *     first takes it over (one fold, never two, at the same press time), the
 *     street, the hand, the account's own client or the operator's switch
 *     moving on cancels it, and the door re-reads legality when it lands;
 *   - through the SAME door a person's Lightning Fold uses
 *     (handlePlayerAction 'fast_fold'), recorded as 'horse_policy' with
 *     fold_type 'fast';
 *   - a free check is never fast folded (the big blind unraised, any seat
 *     checked to);
 *   - a horse whose first answer was not a fold decides afresh at its turn, on
 *     its ordinary clock, and that later fold is an ordinary one;
 *   - a liveness fallback (worker down, brain exception) is not a decision to
 *     fold and never fast folds;
 *   - the operator's fast-fold switch stops horses exactly as it stops people.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: vi.fn(() => {
      throw Error('Unexpected database access in the Lightning host fixture');
    }),
    rpc: vi.fn(() => {
      throw Error('Unexpected database RPC in the Lightning host fixture');
    }),
  },
  maintenanceSupabase: {},
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
// The exact-nuts river rule (HorseRiverNuts) correctly turns a river check
// into a value bet for whoever holds the nuts. These hands deal unseeded
// cards, so the free-check case below failed intermittently in CI (PR #9739,
// run 42293682343: board 3s Ks 6s As 8c, the nut flush bet 6 on the river)
// while asserting that nobody bets. That case is about free checks, not the
// nuts rule (pinned in HorsePremiumBoardStrength.test.ts), so it switches the
// rule off for itself only; every other case keeps the real rule.
const nutsRule = vi.hoisted(() => ({ neutral: false }));
vi.mock('../engine/HorseRiverNuts.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../engine/HorseRiverNuts.js')>();
  return {
    ...real,
    riverNutsRaise: (...args: Parameters<typeof real.riverNutsRaise>) =>
      nutsRule.neutral ? args[0] : real.riverNutsRaise(...args),
  };
});
const kit = await import('../testing/lightningHostTestKit.js');
const {
  lightningHorseIsAlreadyFolding,
  lightningHorseFastFoldReactionMs,
  lightningHorseFastFoldTempo,
  LIGHTNING_HORSE_FAST_FOLD_FLOOR_MS: FLOOR,
  LIGHTNING_HORSE_FAST_FOLD_MAX_MS: MAX,
  LIGHTNING_HORSE_FAST_FOLD_TEMPO_MIN,
  LIGHTNING_HORSE_FAST_FOLD_TEMPO_MAX,
} = await import('./LightningHorse.js');
const { buildHost, formedHand, flush } = kit;
const { drainFires, enableBrainTelemetry } = await import('../engine/BrainTelemetry.js');
const receipts = (): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const r of drainFires()) out[r.feature] = r.fires;
  return out;
};

const hosts: any[] = [];
afterEach(async () => {
  nutsRule.neutral = false;
  for (const h of hosts.splice(0)) await h.abort('test_complete').catch(() => undefined);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function fake() {
  // setImmediate stays real so flush() lets promises settle WITHOUT any clock
  // time passing: a fold seen after flush() alone had no think time.
  vi.useFakeTimers({
    now: Date.UTC(2026, 11, 11, 18, 0, 0),
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
}

type Act = 'fold' | 'call' | 'check' | 'raise';
type Script = (snap: any, early: boolean) => Act | { action: Act; thinkTime: number } | null;

/** A seeded uniform source (mulberry32), so every timing draw is reproducible. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Step the fake clock until `done`, returning the elapsed ms (or -1). */
async function stepUntil(done: () => boolean, limitMs: number, stepMs = 10): Promise<number> {
  const t0 = Date.now();
  while (!done()) {
    if (Date.now() - t0 > limitMs) return -1;
    await vi.advanceTimersByTimeAsync(stepMs);
    await flush(4);
  }
  return Date.now() - t0;
}

/** Three horses; the lane answers with the brain, then the script's action. */
let start = 0;
async function scriptedHand(base: number, script: Script, deps: Record<string, unknown> = {}) {
  const formed = formedHand(3, base);
  const t = buildHost(formed, [100, 100, 100], {
    horses: new Set(formed.players),
    deps: { sleep: () => Promise.resolve(), ...deps },
  });
  hosts.push(t.host);
  const brain = t.horseLane.raw.decideFast.getMockImplementation()!;
  t.horseLane.raw.decideFast.mockImplementation(async (snap: any) => {
    const result = await brain(snap);
    const early = String(snap.fence).endsWith(':early');
    const scripted = script(snap, early);
    if (!scripted) return result;
    const want = typeof scripted === 'string' ? scripted : scripted.action;
    const thinkTime = typeof scripted === 'string' ? 4_000 : scripted.thinkTime;
    const amount =
      want === 'raise'
        ? snap.gameState.minRaiseTo
        : want === 'call'
          ? snap.gameState.toCall
          : undefined;
    return {
      ...result,
      // The script owns this decision. Brain receipts describe a different
      // wager and can legitimately restore its baseline at the host door.
      // Keep the lane envelope, but never attach those receipts to a script.
      decision: { action: want, amount, thinkTime },
    };
  });
  start = Date.now();
  await t.host.start();
  await flush();
  const h = t.host as any;
  return { ...t, h, formed };
}

const actionsBy = (t: { h: any }, user: string) =>
  (
    t.h.actions as Array<{ userId?: string; action: string; origin?: string; stage?: string }>
  ).filter((a) => a.userId === user && a.origin !== 'forced');
const lookCalls = (t: { horseLane: { calls: any[] } }, user: string, early: boolean) =>
  t.horseLane.calls.filter(
    (c) => c.player.user_id === user && String(c.fence).endsWith(':early') === early
  ).length;

describe('the already-folding rule (lightningHorseIsAlreadyFolding)', () => {
  const fold = { action: 'fold', workerFallback: false, fast: { decision: {} } };
  it('a policy fold facing a price with no free check is already folding', () => {
    expect(
      lightningHorseIsAlreadyFolding({
        decision: fold,
        legalActions: ['fold', 'call', 'raise'],
        toCall: 2,
      })
    ).toBe(true);
  });
  it('a free check is never fast folded', () => {
    expect(
      lightningHorseIsAlreadyFolding({
        decision: fold,
        legalActions: ['fold', 'check', 'raise'],
        toCall: 0,
      })
    ).toBe(false);
    // Even a price of zero with a menu that somehow lacks check is no fold.
    expect(
      lightningHorseIsAlreadyFolding({ decision: fold, legalActions: ['fold'], toCall: 0 })
    ).toBe(false);
  });
  it('a liveness fallback is not a decision to fold', () => {
    expect(
      lightningHorseIsAlreadyFolding({
        decision: { ...fold, workerFallback: true },
        legalActions: ['fold', 'call'],
        toCall: 2,
      })
    ).toBe(false);
    expect(
      lightningHorseIsAlreadyFolding({
        decision: { ...fold, fast: { decision: { policyFallback: 'brain_exception' } } },
        legalActions: ['fold', 'call'],
        toCall: 2,
      })
    ).toBe(false);
  });
  it('anything but a fold waits for the turn', () => {
    for (const action of ['call', 'raise', 'all_in', 'check'])
      expect(
        lightningHorseIsAlreadyFolding({
          decision: { ...fold, action },
          legalActions: ['fold', 'call', 'raise'],
          toCall: 2,
        })
      ).toBe(false);
  });
});

describe('the menu a seat would hold (HandController asIfToAct, read-only)', () => {
  it('off the turn: the price and menu of the seat, with no power to act', async () => {
    fake();
    const formed = formedHand(3, 4050);
    const t = buildHost(formed, [100, 100, 100], {
      horses: new Set(formed.players),
      deps: { sleep: () => Promise.resolve() },
    });
    hosts.push(t.host);
    // The lane never answers: nobody acts while the menus are read.
    t.horseLane.raw.decideFast.mockImplementation(() => new Promise(() => undefined) as never);
    await t.host.start();
    await flush();
    const hc = (t.host as any).hc;
    const sbSeat = hc.getState().players.find((p: any) => p.user_id === formed.sb).seat;
    const real = hc.getAuthoritativeActionState(formed.sb);
    expect(real.canAct).toBe(false);
    expect(real.legalActions).toEqual([]);
    const sb = hc.getAuthoritativeActionState(formed.sb, { asIfToAct: true });
    expect(sb.canAct).toBe(true);
    expect(sb.currentPlayerSeat).toBe(sbSeat);
    expect(sb.toCall).toBe(1);
    expect(sb.legalActions).toEqual(expect.arrayContaining(['fold', 'call', 'raise']));
    expect(sb.legalActions).not.toContain('check');
    const bb = hc.getAuthoritativeActionState(formed.bb, { asIfToAct: true });
    expect(bb.toCall).toBe(0);
    expect(bb.legalActions).toContain('check');
    // Reading it changed nothing: the turn is still the button's.
    expect(hc.getState().currentPlayerSeat).not.toBe(sbSeat);
    expect(hc.performAction(sbSeat, 'fold', undefined, 'horse_policy')).toBe(false);
  });
});

describe('a Lightning horse that is already folding folds right away (the host)', () => {
  it("folds at the deal at a person's look-and-press time, through the Lightning Fold door, as the horse", async () => {
    fake();
    enableBrainTelemetry();
    drainFires();
    const random = () => 0.5;
    const t = await scriptedHand(4100, () => 'fold', { random });
    const { sb, bb, btn } = t.formed;
    // No clock time has passed: the lane answered, and nobody has pressed yet.
    // A fold the instant the lane answers is the tell this law forbids.
    expect(t.calls.fastFold).toEqual([]);
    expect(actionsBy(t, sb)).toEqual([]);
    expect(actionsBy(t, btn)).toEqual([]);
    // Each fold lands at its own look's press time (a constant random still
    // gives each horse its own tempo), never before FLOOR, never after MAX,
    // and long before the scripted 4 s think time.
    const landedAt = new Map<string, number>();
    const elapsed = await stepUntil(() => {
      for (const user of [sb, btn])
        if (!landedAt.has(user) && actionsBy(t, user).length > 0)
          landedAt.set(user, Date.now() - start);
      return landedAt.size === 2;
    }, MAX + 100);
    expect(elapsed).toBeGreaterThan(0);
    for (const user of [sb, btn]) {
      const expected = lightningHorseFastFoldReactionMs({ userId: user, random });
      expect(expected).toBeGreaterThanOrEqual(FLOOR);
      expect(expected).toBeLessThanOrEqual(MAX);
      expect(Math.abs(landedAt.get(user)! - expected)).toBeLessThanOrEqual(20);
    }
    for (const user of [sb, btn]) {
      const acts = actionsBy(t, user);
      expect(acts.map((a) => a.action)).toEqual(['fold']);
      expect(acts[0].origin).toBe('horse_policy');
      expect(acts[0].stage).toBe('preflop');
    }
    // The small blind chose early, but its action followed the button's turn.
    expect(lookCalls(t, sb, true)).toBe(1);
    expect(t.h.actions.filter((a: any) => a.action === 'fold').map((a: any) => a.userId)).toEqual([
      btn,
      sb,
    ]);
    // The button's public opponents never change from a private intent.
    expect(lookCalls(t, btn, false)).toBeGreaterThanOrEqual(1);
    expect(lookCalls(t, btn, true)).toBe(0);
    // The big blind could check for free: no look, no fold, it wins the blinds.
    expect(lookCalls(t, bb, true)).toBe(0);
    expect(actionsBy(t, bb).filter((a) => a.action === 'fold')).toEqual([]);
    await flush();
    // The original fold door recorded both as fast folds, and settlement
    // carries the same fold types and the uncontested pot to the big blind.
    expect(t.calls.fastFold.map((f) => `${f.playerId}:${f.foldType}`).sort()).toEqual(
      [`${sb}:fast`, `${btn}:fast`].sort()
    );
    const settle = t.calls.settle[0];
    expect(settle).toBeTruthy();
    const byPlayer = new Map(settle.results.map((r) => [r.playerId, r]));
    expect(byPlayer.get(sb)?.foldType).toBe('fast');
    expect(byPlayer.get(btn)?.foldType).toBe('fast');
    expect(byPlayer.get(bb)?.foldType).toBe('none');
    expect(byPlayer.get(bb)?.won).toBeGreaterThan(0);
    expect(byPlayer.get(btn)?.contributed).toBe(0);
    // Layer receipts (2026-11-05): both fast folds and every bound decision counted.
    const fired = receipts();
    expect(fired.lightning_horse_fast_fold).toBe(2);
    expect(fired.lightning_horse_fast_fold_considered).toBeUndefined();
    expect(fired.lightning_original_hand_bound).toBeGreaterThanOrEqual(2);
  });

  // 2026-12-22 (bugtrace25). Production: every Horse fold with no decision record since December 18 was a Lightning
  // fast fold (hand 73a385bc: seat 1 folds 3 ms after the action before it, no record; a847bdd4: the flop fold has
  // none and the same Horse's preflop call has two). The fold was pressed off the turn, so it was only queued; the
  // record looked for "this player's latest action" before the fold was one.
  it('a fold pressed off the turn keeps its record on its own action, written when the fold lands', async () => {
    fake();
    const random = () => 0.5;
    // The button (it owes the whole big blind) thinks for four seconds and calls; the small blind (it owes half)
    // is already folding and presses long before that, off its turn: its fold is queued until the button has acted.
    const t = await scriptedHand(
      4150,
      (snap) => {
        const owed = Number(snap.gameState.toCall);
        if (!(owed > 0)) return 'check';
        return owed >= Number(snap.gameState.bigBlind)
          ? { action: 'call', thinkTime: 4_000 }
          : 'fold';
      },
      { random }
    );
    const { sb, btn } = t.formed;
    const pressAt = lightningHorseFastFoldReactionMs({ userId: sb, random });
    await stepUntil(() => Date.now() - start > pressAt + 50, MAX + 100);
    // Pressed, and not an action yet: the button is still thinking.
    expect(t.h.pendingFolds.has(sb)).toBe(true);
    expect(actionsBy(t, sb)).toEqual([]);
    expect(actionsBy(t, btn)).toEqual([]);
    const elapsed = await stepUntil(() => actionsBy(t, sb).length > 0, 8_000);
    expect(elapsed).toBeGreaterThan(0);
    const acts = t.h.actions as Array<{ userId?: string; action: string }>;
    const records = t.h.horseDecisionRecords as Array<{
      userId: string;
      entry: { o: number; a: string };
    }>;
    const ordinal = acts.findIndex((a) => a.userId === sb && a.action === 'fold');
    expect(ordinal).toBeGreaterThan(acts.findIndex((a) => a.userId === btn && a.action === 'call'));
    // Exactly one record for the small blind, on its fold's own place in the hand's action list.
    expect(records.filter((r) => r.userId === sb).map((r) => [r.entry.o, r.entry.a])).toEqual([
      [ordinal, 'fold'],
    ]);
    // And the button's record is its own call, not displaced.
    const btnOrdinal = acts.findIndex((a) => a.userId === btn && a.action === 'call');
    expect(records.filter((r) => r.userId === btn).map((r) => [r.entry.o, r.entry.a])).toEqual([
      [btnOrdinal, 'call'],
    ]);
  });

  it('uses the same door a person uses: handlePlayerAction fast_fold with the hand context', async () => {
    fake();
    const formed = formedHand(3, 4150);
    const t = buildHost(formed, [100, 100, 100], {
      horses: new Set(formed.players),
      deps: { sleep: () => Promise.resolve() },
    });
    hosts.push(t.host);
    const brain = t.horseLane.raw.decideFast.getMockImplementation()!;
    t.horseLane.raw.decideFast.mockImplementation(async (snap: any) => {
      const r = await brain(snap);
      return { ...r, decision: { ...r.decision, action: 'fold', amount: undefined } };
    });
    const door = vi.spyOn(t.host, 'handlePlayerAction');
    await t.host.start();
    await flush();
    await vi.advanceTimersByTimeAsync(MAX);
    await flush();
    const handId = (t.host as any).handId;
    const fastFolds = door.mock.calls.filter((c) => c[1] === 'fast_fold');
    expect(fastFolds.length).toBe(2);
    for (const c of fastFolds) {
      expect(c[3]).toBe(`lightning-hand:${handId}`);
      expect((c[4] as { origin?: string } | undefined)?.origin).toBe('horse_policy');
    }
  });

  it('a free check is never folded: checked-to streets are checked, not folded', async () => {
    fake();
    nutsRule.neutral = true;
    // A scripted action must not inherit an unrelated policy receipt: the
    // real host correctly withdraws a stale receipt to its own baseline.
    const { HorseLogic } = await import('../engine/HorseLogic.js');
    const decide = HorseLogic.decide;
    vi.spyOn(HorseLogic, 'decide').mockImplementation(
      (...args) =>
        ({
          ...decide(...args),
          ...(args[1].stage === 'preflop'
            ? {}
            : {
                correctivePolicy: {
                  applied: true,
                  domain: 'unavailable-fixture-policy',
                  baseline: { action: 'raise', amount: args[1].minRaiseTo ?? 4 },
                },
              }),
        }) as any
    );
    // Preflop everybody calls or checks; after that the policy says fold
    // everywhere, and nobody ever bets.
    const t = await scriptedHand(4200, (snap) =>
      snap.gameState.stage === 'preflop' ? (snap.gameState.toCall > 0 ? 'call' : 'check') : 'fold'
    );
    for (let i = 0; i < 40 && t.h.state === 'dealing'; i++) {
      await vi.advanceTimersByTimeAsync(5_000);
      await flush();
    }
    for (const user of t.formed.players) {
      const post = actionsBy(t, user).filter((a) => a.stage !== 'preflop');
      expect(post.length).toBeGreaterThan(0);
      expect(
        post.every((a) => a.action === 'check'),
        JSON.stringify(post)
      ).toBe(true);
    }
    // No early look ever happened after preflop: nobody owed anything.
    const earlyAfterPreflop = t.horseLane.calls.filter(
      (c) => String(c.fence).endsWith(':early') && c.gameState.stage !== 'preflop'
    );
    expect(earlyAfterPreflop).toEqual([]);
    expect(t.calls.fastFold.length).toBe(0);
  });

  it('a horse whose first look was not a fold decides afresh at its turn, on its own clock', async () => {
    fake();
    enableBrainTelemetry();
    drainFires();
    const formed = formedHand(3, 4300);
    const t = await scriptedHand(4300, (snap, early) => {
      const me = snap.player.user_id;
      if (me === formed.btn) return 'raise';
      if (me === formed.sb) return early ? 'call' : 'fold';
      return 'fold';
    });
    const { sb } = t.formed;
    // The early look said call: the small blind is still in the hand.
    expect(lookCalls(t, sb, true)).toBe(1);
    expect(actionsBy(t, sb)).toEqual([]);
    // The button's raise lands after its think time; then the small blind's
    // turn decision folds on the ordinary clock, as an ordinary fold.
    await vi.advanceTimersByTimeAsync(4_100);
    await flush();
    expect(t.h.turnUser).toBe(sb);
    expect(actionsBy(t, sb)).toEqual([]);
    // Measure the whole think from its actual turn, not the remainder after
    // the 4.1-second setup advance. Private intents no longer restart it.
    const turnAt = t.h.turnStartMs;
    await stepUntil(() => actionsBy(t, sb).length > 0, 15_000, 50);
    expect(Date.now() - turnAt).toBeGreaterThanOrEqual(4_000);
    const acts = actionsBy(t, sb);
    expect(acts.map((a) => a.action)).toEqual(['fold']);
    expect(acts[0].origin).toBe('horse_policy');
    expect(t.h.foldTypes.get(sb)).toBe('normal');
    expect(t.calls.fastFold.find((f) => f.playerId === sb)?.foldType).toBe('normal');
    // Layer receipt (2026-11-05): the small blind's early look was priced and
    // did not fold, so the fast fold was considered and not acted.
    expect(receipts().lightning_horse_fast_fold_considered).toBeGreaterThanOrEqual(1);
  });

  it("a horse account's own client taking the seat stops an early look's fold", async () => {
    fake();
    const formed = formedHand(3, 4350);
    const controlled = new Set<string>();
    let release: (() => void) | null = null;
    const gate = new Promise<void>((r) => (release = r));
    const t2 = buildHost(formed, [100, 100, 100], {
      horses: new Set(formed.players),
      deps: {
        sleep: () => Promise.resolve(),
        isClientControlling: (p: string) => controlled.has(p),
      },
    });
    hosts.push(t2.host);
    const brain = t2.horseLane.raw.decideFast.getMockImplementation()!;
    t2.horseLane.raw.decideFast.mockImplementation(async (snap: any) => {
      const r = await brain(snap);
      if (snap.player.user_id === formed.sb) await gate;
      const action = snap.player.user_id === formed.btn ? 'call' : 'fold';
      const amount = action === 'call' ? snap.gameState.toCall : undefined;
      return { ...r, decision: { ...r.decision, action, amount, thinkTime: 4_000 } };
    });
    await t2.host.start();
    await flush();
    expect(
      t2.horseLane.calls.filter(
        (c: any) => c.player.user_id === formed.sb && String(c.fence).endsWith(':early')
      ).length
    ).toBe(1);
    controlled.add(formed.sb);
    release!();
    await flush();
    await vi.advanceTimersByTimeAsync(MAX);
    await flush();
    const sbFolds = ((t2.host as any).actions as Array<{ userId?: string; action: string }>).filter(
      (a) => a.userId === formed.sb && a.action === 'fold'
    );
    expect(sbFolds).toEqual([]);
    expect(t2.calls.fastFold.find((f) => f.playerId === formed.sb)).toBeUndefined();
  });

  it("the operator's fast-fold switch stops horses as it stops people", async () => {
    fake();
    const t = await scriptedHand(4400, () => 'fold', {
      foldFlags: () => ({ fastFold: false, foldWatch: false }),
    });
    // No early look is asked, and the button's turn fold waits its think time.
    expect(t.horseLane.calls.filter((c) => String(c.fence).endsWith(':early'))).toEqual([]);
    expect(actionsBy(t, t.formed.btn)).toEqual([]);
    await vi.advanceTimersByTimeAsync(4_100);
    await flush();
    const acts = actionsBy(t, t.formed.btn);
    expect(acts.map((a) => a.action)).toEqual(['fold']);
    expect(t.h.foldTypes.get(t.formed.btn)).toBe('normal');
  });

  it('the turn arriving during the press takes the look over: one fold, at the same press time', async () => {
    fake();
    const random = () => 0.5;
    const formed = formedHand(3, 4500);
    // The button calls quickly (250 ms), before the small blind's press lands
    // (never under FLOOR): the small blind's turn arrives with its fold pending.
    const t = await scriptedHand(
      4500,
      (snap) => (snap.player.user_id === formed.btn ? { action: 'call', thinkTime: 250 } : 'fold'),
      { random }
    );
    const { sb } = t.formed;
    expect(lookCalls(t, sb, true)).toBe(1);
    const at = await stepUntil(() => actionsBy(t, sb).length > 0, MAX + 100);
    expect(t.h.turnUser === sb || actionsBy(t, sb).length > 0).toBe(true);
    // The turn asked its own decision (the look it superseded) ...
    expect(lookCalls(t, sb, false)).toBeGreaterThanOrEqual(1);
    // ... and folded once, at the press time drawn when it started looking.
    const expected = lightningHorseFastFoldReactionMs({ userId: sb, random });
    expect(expected).toBeGreaterThan(250);
    expect(Math.abs(at - expected)).toBeLessThanOrEqual(20);
    await vi.advanceTimersByTimeAsync(MAX);
    await flush();
    const acts = actionsBy(t, sb);
    expect(acts.map((a) => a.action)).toEqual(['fold']);
    expect(acts[0].origin).toBe('horse_policy');
    expect(t.calls.fastFold.filter((f) => f.playerId === sb).map((f) => f.foldType)).toEqual([
      'fast',
    ]);
  });

  it("the account's own client taking the seat during the press cancels the fold", async () => {
    fake();
    const formed = formedHand(3, 4550);
    const controlled = new Set<string>();
    const t = await scriptedHand(
      4550,
      (snap) => (snap.player.user_id === formed.btn ? 'call' : 'fold'),
      { isClientControlling: (p: string) => controlled.has(p), random: seeded(4550) }
    );
    const { sb } = t.formed;
    // The look answered fold; the press has not landed.
    expect(lookCalls(t, sb, true)).toBe(1);
    expect(actionsBy(t, sb)).toEqual([]);
    controlled.add(sb);
    await vi.advanceTimersByTimeAsync(MAX + 50);
    await flush();
    expect(actionsBy(t, sb)).toEqual([]);
    expect(t.calls.fastFold.find((f) => f.playerId === sb)).toBeUndefined();
  });

  it("the door re-reads the fold when the press lands: the operator's switch turned off meanwhile stops it", async () => {
    fake();
    let fastFold = true;
    const t = await scriptedHand(4600, () => 'fold', {
      foldFlags: () => ({ fastFold, foldWatch: false }),
      random: seeded(4600),
    });
    const { sb, btn } = t.formed;
    expect(lookCalls(t, sb, true)).toBe(1);
    expect(t.calls.fastFold).toEqual([]);
    fastFold = false;
    const took = await stepUntil(
      () => actionsBy(t, sb).length > 0 && actionsBy(t, btn).length > 0,
      20_000,
      50
    );
    expect(took).toBeGreaterThanOrEqual(4_000);
    // Both folded later, as ordinary folds on their own turns' think time.
    for (const user of [sb, btn]) {
      expect(actionsBy(t, user).map((a) => a.action)).toEqual(['fold']);
      expect(t.h.foldTypes.get(user)).toBe('normal');
    }
    expect(t.calls.fastFold.filter((f) => f.foldType === 'fast')).toEqual([]);
  });

  it('the end of the hand cancels a pending press', async () => {
    fake();
    const t = await scriptedHand(4650, () => 'fold', { random: seeded(4650) });
    expect(t.calls.fastFold).toEqual([]);
    await t.host.abort('test_complete');
    await vi.advanceTimersByTimeAsync(MAX + 50);
    await flush();
    expect(t.calls.fastFold).toEqual([]);
    for (const user of t.formed.players) expect(actionsBy(t, user)).toEqual([]);
  });
});

describe("a person's look-and-press time (lightningHorseFastFoldReactionMs)", () => {
  it('is always inside [FLOOR, MAX], quick, and well short of an ordinary think', () => {
    expect(FLOOR).toBeGreaterThanOrEqual(400);
    expect(MAX).toBeLessThanOrEqual(3_000);
    const random = seeded(7);
    for (let i = 0; i < 20_000; i++) {
      const ms = lightningHorseFastFoldReactionMs({ userId: `horse-${i % 97}`, random });
      expect(Number.isInteger(ms)).toBe(true);
      expect(ms).toBeGreaterThanOrEqual(FLOOR);
      expect(ms).toBeLessThanOrEqual(MAX);
    }
    // Hostile sources still land inside the bounds.
    for (const r of [() => 0, () => 1 - 1e-12, () => 0.5, () => Number.MIN_VALUE]) {
      const ms = lightningHorseFastFoldReactionMs({ userId: 'h', random: r });
      expect(ms).toBeGreaterThanOrEqual(FLOOR);
      expect(ms).toBeLessThanOrEqual(MAX);
    }
  });

  it('is a person-shaped spread, not one uniform beat (the 10.5 tell)', () => {
    const random = seeded(11);
    const xs: number[] = [];
    for (let h = 0; h < 200; h++)
      for (let i = 0; i < 100; i++)
        xs.push(lightningHorseFastFoldReactionMs({ userId: `00000000-horse-${h}`, random }));
    xs.sort((a, b) => a - b);
    const q = (p: number) => xs[Math.floor(p * (xs.length - 1))];
    expect(q(0.05)).toBeGreaterThan(600);
    expect(q(0.05)).toBeLessThan(850);
    expect(q(0.5)).toBeGreaterThan(900);
    expect(q(0.5)).toBeLessThan(1_250);
    expect(q(0.95)).toBeGreaterThan(1_500);
    expect(q(0.95)).toBeLessThan(2_300);
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
    expect(sd).toBeGreaterThan(200);
    // Almost nothing piles up at either bound.
    expect(xs.filter((x) => x === MAX).length / xs.length).toBeLessThan(0.005);
    expect(xs.filter((x) => x === FLOOR).length / xs.length).toBeLessThan(0.005);
  });

  it('is reproducible from its random source, fresh per draw, and each horse has its own stable tempo', () => {
    const a = seeded(3);
    const b = seeded(3);
    const draws = Array.from({ length: 50 }, () =>
      lightningHorseFastFoldReactionMs({ userId: 'x', random: a })
    );
    expect(draws).toEqual(
      Array.from({ length: 50 }, () => lightningHorseFastFoldReactionMs({ userId: 'x', random: b }))
    );
    expect(new Set(draws).size).toBeGreaterThan(30);
    const tempos = Array.from({ length: 50 }, (_, i) => lightningHorseFastFoldTempo(`horse-${i}`));
    for (const t of tempos) {
      expect(t).toBeGreaterThanOrEqual(LIGHTNING_HORSE_FAST_FOLD_TEMPO_MIN);
      expect(t).toBeLessThanOrEqual(LIGHTNING_HORSE_FAST_FOLD_TEMPO_MAX);
    }
    expect(new Set(tempos.map((t) => t.toFixed(3))).size).toBeGreaterThan(40);
    expect(lightningHorseFastFoldTempo('horse-1')).toBe(lightningHorseFastFoldTempo('horse-1'));
  });
});
