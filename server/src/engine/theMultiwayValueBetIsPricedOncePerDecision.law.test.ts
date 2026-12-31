/**
 * LAW: THE PRICED MULTIWAY VALUE BET IS PRICED ONCE PER DECISION, AND THE DECISION IS THE ONE MADE BEFORE
 * (omahaMultiwayValueBetIsPriced; 2026-12-11, docs/changelog/2026-12-11-the-multiway-value-bet-was-priced-twice.md).
 *
 * WHY. The wager rules node asks omahaOwnerRuledFinal twice in one decision: as its own stage
 * (omaha_owner_ruled_final) and again for the node's final answer. With the option on, each asking priced the same
 * check from nothing: six to thirteen joint samples of the hand (HorseOmahaPricedJointSample), every one asked twice
 * with the same cards, the same ranges and the same field. On the nodes the option prices that second asking was
 * 0.7 to 1.5 ms of the 3.4 to 4.2 ms the option added, and after aStagedOmahaOptionHasNoSlowTail began judging each
 * node's median (2026-12-10) the option read tail 1.71 to 2.14 against a bar of 2 and failed about three release
 * prequalifications in ten on commits that changed nothing. The verdict reads the player, the state and the rake
 * only, draws no random number and counts nothing, so the decision's second asking is now given the first one's
 * answer (HorseLogic omahaMultiwayValueBetVerdictOnce, a per-decision memo cleared with the others).
 *
 * WHAT THIS PINS.
 *  (a) NO DECISION CHANGED. On NODES below (3,000+ real PLO4 / PLO5 states: the 180 nodes of the tail law as it
 *      decides them, every committed facing-bet state made a two, three or four way checked-to spot under the live
 *      switch rows, and every fifth committed state as it is) the decision with the option on, every field of it
 *      but its clock readings (CLOCK_READINGS), and every receipt it counted with how many times, has the digest
 *      recorded from origin/main BEFORE the change
 *      (theMultiwayValueBetIsPricedOncePerDecision.golden.json; commit c5a3afe6de6, written by this file with
 *      MULTIWAY_VALUE_BET_GOLDEN_OUT=<path> on a clean `git archive origin/main` export, so the record is the old
 *      code's own; 2026-12-28: 6 heads-up facing-bet token-call digests — 2 tail, 4 asis, 0 checked, 0 decision
 *      changes — refreshed after omahaBigBetCallFoldCells returned at its <0.15 token line before HorseMind.opponentRead
 *      counted plo_opponent_presumed_aggressive=2; 2026-12-30: Omaha depth-refusal receipt digests refreshed after
 *      Plo4LiveReceipt/OmahaVariantReceipt added dealtSeats and >250bb 3+ seat multiway Omaha reclassified
 *      policyOwnership.outcome and phase15_policy_<variant>_* telemetry from outside_domain to reference with
 *      0 action/amount decision changes).
 *  (b) PRICED ONCE. In one decision no joint sample is asked twice with the same arguments. Fails on origin/main
 *      (every sample of every priced decision was asked twice).
 *  (c) THE MEMO IS THE DECISION'S OWN. Nothing is held after a decision, and a state object changed and decided
 *      again is decided afresh (the answer is the one a fresh copy gets, not the kept verdict's).
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const asked = vi.hoisted(() => ({ keys: [] as string[] }));
vi.mock('./HorseOmahaPricedJointSample.js', async (original) => {
  const real = await original<typeof import('./HorseOmahaPricedJointSample.js')>();
  return {
    ...real,
    omahaPricedJointRows: (...args: Parameters<typeof real.omahaPricedJointRows>) => {
      asked.keys.push(JSON.stringify(args));
      return real.omahaPricedJointRows(...args);
    },
  };
});

import type { HorseDecision, SeatPlayer } from '../types.js';
import { drainFires } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import * as HorseLogicModule from './HorseLogic.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { barrelPlanRollDecide } from './HorseOmahaBarrelPlanRollIsPriced.test-support.js';
import { loadPricedStates } from './HorseOmahaFacingBetPriced.test-support.js';
import { FLOP_RAISE_FIXTURE } from './HorseOmahaFlopRaisePriced.test-support.js';
import { omahaMultiwayCheckedTo } from './HorseOmahaMultiwayValueBet.test-support.js';

const ON = { omahaMultiwayValueBetIsPriced: true };
const LIVE_ROWS = { ...FLOP_RAISE_FIXTURE.opts, ...ON };
const GOLDEN = join(__dirname, 'theMultiwayValueBetIsPricedOncePerDecision.golden.json');

/**
 * The decision's clock readings, left out of the digest: the pacing think time (net of the time the decide took) and
 * the elapsed-time notes of the policy records. They differ between two runs of one build on one state (measured on
 * origin/main: of every field of 1,700 decisions decided twice, these and no other), so no record of them can be kept.
 */
const CLOCK_READINGS = new Set(['thinkTime', 'latencyMs', 'elapsedMs', 'analysisMs']);

const withoutClockReadings = (v: unknown): string =>
  JSON.stringify(v, (key, value) => (CLOCK_READINGS.has(key) ? undefined : (value as unknown)));

interface Node {
  id: string;
  player: SeatPlayer;
  gs: HorseGameStateV2;
  opts: Record<string, unknown>;
  plan?: boolean;
}

function nodes(): Node[] {
  const out: Node[] = [];
  // the tail law's nodes, decided as it decides them (aStagedOmahaOptionHasNoSlowTail)
  const tail = gunzipSync(readFileSync(join(__dirname, 'HorseOptionTailCost.states.ndjson.gz')))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map(
      (l) =>
        JSON.parse(l) as { k: string; plan?: boolean; gs: HorseGameStateV2; player: SeatPlayer }
    );
  tail.forEach((n, i) =>
    out.push({ id: `tail:${i}:${n.k}`, player: n.player, gs: n.gs, opts: ON, plan: n.plan })
  );
  // every committed facing-bet state made the spot the option prices: checked to the Horse by two, three or four
  // players, under the live switch rows; and every fifth state as it is (a wager to face: the option must not act)
  loadPricedStates().forEach((s, i) => {
    const k = 2 + (i % 3);
    const spot = omahaMultiwayCheckedTo(s, k);
    if (spot) out.push({ id: `checked:${k}:${i}:${s.k}`, ...spot, opts: LIVE_ROWS });
    if (i % 5 === 0) out.push({ id: `asis:${i}:${s.k}`, player: s.player, gs: s.gs, opts: ON });
  });
  return out;
}

/** One decision with the option on: its digest (the whole decision and every receipt with its count), and what it asked. */
function decideOn(n: Node): { digest: string; action: string; asked: string[] } {
  drainFires();
  asked.keys = [];
  const r = barrelPlanRollDecide(n, n.opts, 1, n.plan, false, true);
  const fires = drainFires()
    .map((f) => `${f.feature}=${f.fires}`)
    .sort();
  const digest = createHash('sha256')
    .update(withoutClockReadings([r.decision, [...r.fired].sort(), fires]))
    .digest('hex')
    .slice(0, 16);
  return { digest, action: r.decision.action, asked: asked.keys };
}

describe('LAW: the priced multiway value bet is priced once per decision and decides what it decided before', () => {
  const NODES = nodes();

  it('on 3,000+ real nodes: every decision and every receipt count is the one origin/main made, and no joint sample is asked twice in a decision', () => {
    expect(NODES.length).toBeGreaterThanOrEqual(3000);
    expect(new Set(NODES.map((n) => n.id)).size).toBe(NODES.length);
    const digests: Record<string, string> = {};
    const twice: string[] = [];
    let priced = 0;
    let samples = 0;
    let bets = 0;
    for (const n of NODES) {
      const r = decideOn(n);
      digests[n.id] = r.digest;
      if (r.asked.length > 0) {
        priced++;
        samples += r.asked.length;
        if (r.action === 'bet') bets++;
        if (new Set(r.asked).size !== r.asked.length)
          twice.push(`${n.id}: ${r.asked.length} asked, ${new Set(r.asked).size} different`);
      }
    }
    const out = process.env.MULTIWAY_VALUE_BET_GOLDEN_OUT;
    if (out) writeFileSync(out, `${JSON.stringify(digests, null, 0)}\n`);
    console.info(
      `[multiway value bet priced once] ${NODES.length} nodes, ${priced} decisions asked ${samples} joint samples (${bets} of them bet), ${twice.length} asked a sample twice`
    );
    // (a) the decision origin/main made
    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as Record<string, string>;
    expect(Object.keys(golden).length).toBe(NODES.length);
    const changed = NODES.filter((n) => golden[n.id] !== digests[n.id]).map((n) => n.id);
    expect(changed).toEqual([]);
    // the sample is not empty of the spot: hundreds of decisions priced, bets among them
    expect(priced).toBeGreaterThanOrEqual(500);
    expect(bets).toBeGreaterThanOrEqual(20);
    // (b) priced once
    expect(twice).toEqual([]);
  }, 600_000);

  it("the verdict kept is the decision's own: nothing is held afterwards, and a changed state is decided afresh", () => {
    const held = (HorseLogicModule as { omahaDecisionMemosHeld?: () => string[] })
      .omahaDecisionMemosHeld as () => string[];
    const MODS = { tightness: 1, aggression: 1, bluffFreq: 1, sizingMultiplier: 1 };
    const decide = (player: SeatPlayer, gs: HorseGameStateV2): HorseDecision => {
      HorseMind.reset();
      seedFastRandom(1);
      return HorseLogic.decide(
        player,
        gs,
        'grinder' as never,
        MODS as never,
        {
          ...LIVE_ROWS,
          mind: false,
          telemetry: false,
        } as never
      ) as HorseDecision;
    };
    const pricedBets: Node[] = [];
    for (const n of NODES) {
      if (pricedBets.length === 12) break;
      if (!n.id.startsWith('checked:')) continue;
      const r = decideOn(n);
      if (r.asked.length > 0 && r.action === 'bet') pricedBets.push(n);
    }
    expect(pricedBets.length).toBe(12);
    let checkedAgain = 0;
    for (const n of pricedBets) {
      const player = structuredClone(n.player);
      const gs = structuredClone(n.gs);
      asked.keys = [];
      const first = decide(player, gs);
      expect(first.action, n.id).toBe('bet');
      expect(asked.keys.length, n.id).toBeGreaterThan(0);
      expect(held(), n.id).toEqual([]);
      // the same objects, no longer the spot (the street's checks are gone from the history, so nobody is known to
      // have checked): the kept bet verdict must not answer; the answer is the one a fresh copy gets
      gs.actionHistory = (gs.actionHistory ?? []).filter((a) => a.stage !== gs.stage);
      const second = decide(player, gs);
      expect(withoutClockReadings(second), n.id).toBe(
        withoutClockReadings(decide(structuredClone(player), structuredClone(gs)))
      );
      if (second.action === 'check') checkedAgain++;
      expect(held(), n.id).toEqual([]);
    }
    // the changed state really decides differently (a kept verdict would have bet)
    expect(checkedAgain).toBeGreaterThanOrEqual(6);
  }, 300_000);
});
