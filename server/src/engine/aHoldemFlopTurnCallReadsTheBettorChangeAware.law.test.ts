/**
 * LAW: holdemFlopTurnCallReadsTheBettorChangeAware READS THE BETTOR FROM HIS OWN DATA, KEEPS HIS LONG-RUN RECORD, CATCHES A
 * STYLE CHANGE AS FAST AS THE EVIDENCE ALLOWS, BORROWS A THIN TABLE SIZE, AND CHANGES A FLOP/TURN FOLD OR CALL ONLY WHERE
 * HIS READ SUPPORTS IT (lead-20 holdemreads20, 2026-12-13; HorseHoldemChangeAwareRead.ts).
 *  C1 the change detector pools two layers that agree, follows the recent layer when they differ beyond noise, and the
 *     long record's weight grows with its evidence;
 *  C2 a thin table size borrows his other sizes (moved by the measured shift); a rich one does not;
 *  C3 the HUD packet's two layers are recovered exactly from its lifetime and blended counts;
 *  C4 an unread bettor: every decision is the option-off decision (fires _unread);
 *  C5 one rule for every opponent: the same evidence under another account id, marked person or Horse, decides the same;
 *  C6 direction: against a bettor whose shown wagers are weak no call becomes a fold; against a value-heavy one no fold
 *     becomes a call; and against each it does act;
 *  C7 off / undefined identical, tournaments untouched, never a raise, the same answer on every seed;
 *  C8 COST LAW: decide() with the option on costs at most COST_RATIO x off on the spots it prices.
 *  C9 the region equities are the plain definition's, to the bit: every holding scored, sorted and cut one by one.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import {
  holdemCardId,
  packHoldemBoardBits,
  scoreHoldemPlus2Ids,
  seedFastRandom,
} from './HorseEval.js';
import {
  HOLDEM_CHANGE_AWARE_FLOP_RUNOUTS,
  HOLDEM_CHANGE_AWARE_REGION_FROM,
  HOLDEM_CHANGE_AWARE_REGION_SAMPLE,
  HOLDEM_CHANGE_AWARE_THIN_OPPS,
  holdemChangeAwareRead,
  holdemChangeAwareRegionEquities,
  holdemHudLayers,
  holdemWindowWithBorrow,
  relativeOf,
} from './HorseHoldemChangeAwareRead.js';
import {
  T0,
  cards,
  changeAwareSpot,
  hudEntryOf,
  hudPacketOf,
  type RecordEvent,
  type Spot,
} from './HorseHoldemChangeAwareRead.test-support.js';
import { HAND_OPTION_RULE_RECEIPTS } from './HorseHandOptionReceipts.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

const OPTION = 'holdemFlopTurnCallReadsTheBettorChangeAware';
const COST_RATIO = 3;
const BLUFFER = '20000000-0000-4000-8000-0000bluffer01';
const VALUE = '20000000-0000-4000-8000-00000value01';
const OTHER = '20000000-0000-4000-8000-00000other01';
const decide = (s: Spot, on: boolean | undefined, seed = 11) => {
  HorseMind.reset();
  seedFastRandom(seed);
  return withDecisionFireScope(() =>
    HorseLogic.decide(structuredClone(s.hero), structuredClone(s.gs), 'balanced', {}, {
      mind: true,
      telemetry: true,
      decisionTimeMs: T0,
      ...(on === undefined ? {} : { [OPTION]: on }),
    } as never)
  );
};
/** The definition of holdemChangeAwareRegionEquities, holding by holding (the engine shares scores between holdings). */
function plainRegionEquities(hero: string, board: string): number[] {
  const at = cards(board).map(holdemCardId);
  const [h0, h1] = cards(hero).map(holdemCardId) as [number, number];
  const live = Array.from({ length: 52 }, (_, c) => c).filter((c) => ![h0, h1, ...at].includes(c));
  const pairs = live.flatMap((a, i) => live.slice(i + 1).map((b) => [a, b] as [number, number]));
  const score = (ids: number[], a: number, b: number) =>
    scoreHoldemPlus2Ids(packHoldemBoardBits(ids, ids.length), a, b, false);
  const now = pairs.map(([a, b]) => score(at, a, b));
  const sorted = [...now].sort((x, y) => x - y);
  const regionOf = now.map((v) => {
    const p = (sorted.indexOf(v) + sorted.lastIndexOf(v)) / 2 / (now.length - 1);
    return HOLDEM_CHANGE_AWARE_REGION_FROM.findIndex((from) => p >= from);
  });
  const stride = <X>(list: X[], m: number): X[] =>
    Array.from({ length: m }, (_, k) => {
      const step = list.length / m;
      return list[Math.floor(k * step + step / 2)]!;
    });
  const runouts =
    at.length === 4 ? live.map((c) => [c]) : stride(pairs, HOLDEM_CHANGE_AWARE_FLOP_RUNOUTS);
  return HOLDEM_CHANGE_AWARE_REGION_FROM.map((_, r) => {
    const all = pairs.filter((_p, i) => regionOf[i] === r);
    const m = HOLDEM_CHANGE_AWARE_REGION_SAMPLE;
    let won = 0;
    let n = 0;
    for (const run of runouts)
      for (const [a, b] of all.length > m ? stride(all, m) : all) {
        if (run.includes(a) || run.includes(b)) continue;
        const mine = score([...at, ...run], h0, h1);
        const his = score([...at, ...run], a, b);
        won += mine > his ? 1 : mine === his ? 0.5 : 0;
        n++;
      }
    return n > 0 ? won / n : 0;
  });
}
const act = (d: { action: string; amount?: number }) => ({
  action: d.action,
  amount: d.amount ?? null,
});
const mine = (fired: ReadonlySet<string>) =>
  [...fired].filter((f) => f.startsWith('holdem_change_aware_read_')).sort();

/** A bettor's record: `n` shown flop and turn wagers of each line and size (strong at `strong`), and his next-street
 *  wager frequency `freq`, spread over 60 days. */
function record(strong: number, freq: number, n = 40): RecordEvent[] {
  const out: RecordEvent[] = [];
  for (let i = 0; i < n; i++) {
    const age = (i * 60) / n;
    for (const st of ['f', 't'])
      for (const ln of ['stab', 'lead'])
        for (const z of ['sm', 'bg'])
          out.push({
            stat: `vs.${st}.${ln}.${z}`,
            hit: (i * 7) % 100 < strong * 100,
            ageDays: age,
          });
    for (const st of ['t', 'r'])
      for (const ln of ['stab', 'lead'])
        out.push({ stat: `${st}.${ln}.hu`, hit: (i * 13) % 100 < freq * 100, ageDays: age });
  }
  return out;
}
function install(entries: Record<string, RecordEvent[]>): void {
  const opp: Record<string, ReturnType<typeof hudEntryOf>> = {};
  for (const [id, ev] of Object.entries(entries)) opp[id] = hudEntryOf(ev);
  installDecisionHud(hudPacketOf(HUD_PACKET_VERSION, HUD_PROFILE_VERSION, opp));
}
const BOARDS = ['Kh9h4c2h7s', 'Qd8d3s2c5h', 'Ts7s6d2s9c', 'AcJh5h3d8c', 'KsQc7c4c2d', '9d8c5s3h2h'];
const HOLES = [
  'Ah5d',
  'Jc9c',
  '8s8d',
  'QhTh',
  '6c6s',
  'Kd3d',
  'AdQs',
  'Ts9s',
  'Kc8c',
  'As4s',
  '7h6h',
  'Jd2d',
];
function spotsAgainst(
  villainId: string,
  opts: { villainIsHorse?: boolean; dealt?: number } = {}
): Spot[] {
  const out: Spot[] = [];
  for (const board of BOARDS)
    for (const hole of HOLES) {
      const used = new Set([...(board.match(/../g) ?? []), ...(hole.match(/../g) ?? [])]);
      if (used.size !== 7) continue;
      for (const street of ['flop', 'turn'] as const)
        for (const betFrac of [0.33, 0.66, 1.0])
          out.push(changeAwareSpot({ villainId, hole, board, street, betFrac, ...opts }));
    }
  return out;
}

afterEach(() => {
  drainFires();
  clearDecisionHud();
  HorseMind.reset();
});

describe('LAW: holdemFlopTurnCallReadsTheBettorChangeAware', () => {
  enableBrainTelemetry();

  it('C1: the change detector pools agreeing layers, follows a recent change beyond noise, weighs evidence', () => {
    const p = 0.3;
    const older = relativeOf({ s: 60, n: 200 }, p)!;
    const same = holdemChangeAwareRead(relativeOf({ s: 9, n: 30 }, p), older);
    expect(same.pSame!).toBeGreaterThan(0.9);
    // pooled: closer to the long record than the recent layer is, and more precise than either
    expect(Math.abs(same.r - older.r)).toBeLessThan(
      Math.abs(relativeOf({ s: 9, n: 30 }, p)!.r - older.r) + 1e-12
    );
    expect(same.v).toBeLessThan(older.v);
    // a clear switch: 27 of 30 recent vs 30% lifetime -> follows the recent layer
    const recent = relativeOf({ s: 27, n: 30 }, p)!;
    const sw = holdemChangeAwareRead(recent, older);
    expect(sw.pSame!).toBeLessThan(0.01);
    expect(Math.abs(sw.r - recent.r)).toBeLessThan(0.05);
    // the same gap on 4 recent hands is noise: the long record keeps most of its weight
    const thin = holdemChangeAwareRead(relativeOf({ s: 4, n: 4 }, p), older);
    expect(thin.pSame!).toBeGreaterThan(0.5);
    // the long record's weight grows with its evidence
    const r6 = relativeOf({ s: 1, n: 6 }, p)!;
    const small = holdemChangeAwareRead(r6, relativeOf({ s: 6, n: 20 }, p));
    const big = holdemChangeAwareRead(r6, relativeOf({ s: 60, n: 200 }, p));
    expect(Math.abs(big.r - r6.r)).toBeGreaterThan(Math.abs(small.r - r6.r));
    // no evidence at all
    expect(holdemChangeAwareRead(null, null).evidence).toBe(false);
  });

  it('C2: a thin table size borrows his other sizes, moved by the measured shift; a rich one does not', () => {
    const thin = holdemWindowWithBorrow({ hu: { s: 1, n: 3 }, full: { s: 30, n: 40 } }, 'hu');
    expect(thin.borrowed).toBe(true);
    expect(thin.opps).toBeGreaterThan(3);
    const alone = holdemWindowWithBorrow({ hu: { s: 1, n: 3 } }, 'hu');
    expect(alone.borrowed).toBe(false);
    expect(thin.read!.r).toBeGreaterThan(alone.read!.r);
    const rich = holdemWindowWithBorrow(
      { hu: { s: 6, n: HOLDEM_CHANGE_AWARE_THIN_OPPS + 5 }, full: { s: 30, n: 40 } },
      'hu'
    );
    expect(rich.borrowed).toBe(false);
    expect(holdemWindowWithBorrow({}, 'short').read).toBeNull();
  });

  it('C3: the HUD packet layers are recovered from lifetime and blended counts', () => {
    const e = hudEntryOf([
      { stat: 'x', hit: true, ageDays: 0 },
      { stat: 'x', hit: false, ageDays: 7 },
      { stat: 'x', hit: true, ageDays: 70 },
    ]);
    const L = holdemHudLayers(e.lc.x, e.eff.x);
    // recency weights 1 + 0.5 + 2^-10 = 1.501; hits 1 + 2^-10
    expect(L.recent!.n).toBeCloseTo(1.501, 1);
    expect(L.recent!.s).toBeCloseTo(1.001, 1);
    expect(L.older!.n).toBeCloseTo(3 - 1.501, 1);
    expect(holdemHudLayers(undefined, undefined)).toEqual({ recent: null, older: null });
  });

  it('C3b: region equities are deterministic and order the hands', () => {
    const a = holdemChangeAwareRegionEquities(cards('AhAd'), cards('Ac7d2s'))!;
    const b = holdemChangeAwareRegionEquities(cards('AhAd'), cards('Ac7d2s'))!;
    expect(a).toEqual(b);
    const weak = holdemChangeAwareRegionEquities(cards('3h4d'), cards('Ac7d2s'))!;
    expect(a[5]!).toBeGreaterThan(weak[5]!);
    expect(holdemChangeAwareRegionEquities(cards('AhAd'), cards('Ac7d'))).toBeNull();
  });

  it('C4: an unread bettor changes nothing', () => {
    install({});
    for (const s of spotsAgainst(OTHER).slice(0, 60)) {
      const off = decide(s, undefined);
      const on = decide(s, true);
      expect(act(on.value)).toEqual(act(off.value));
      if (off.value.action === 'fold' || off.value.action === 'call')
        expect(mine(on.fired)).toEqual(['holdem_change_aware_read_unread']);
    }
  });

  it('C5 + C6: one rule for every opponent, and only the way his read points', () => {
    install({
      [BLUFFER]: record(0.02, 0.1),
      [VALUE]: record(0.7, 0.6),
      [OTHER]: record(0.02, 0.1),
    });
    let foldToCall = 0;
    let callToFold = 0;
    for (const s of spotsAgainst(BLUFFER)) {
      const off = decide(s, undefined);
      const on = decide(s, true);
      if (on.value.action === 'raise') expect(act(on.value)).toEqual(act(off.value));
      if (off.value.action === 'call') expect(on.value.action).toBe('call');
      if (off.value.action === 'fold' && on.value.action === 'call') foldToCall++;
      // the same record under another id, and marked a Horse, decides the same
      const twin = structuredClone(s);
      const v = twin.gs.players[1] as unknown as { user_id: string; is_horse: boolean };
      v.user_id = OTHER;
      v.is_horse = !v.is_horse;
      for (const h of twin.gs.actionHistory ?? [])
        if ((h as { seat: number }).seat === 2) (h as { userId: string }).userId = OTHER;
      expect(act(decide(twin, true).value)).toEqual(act(on.value));
    }
    for (const s of spotsAgainst(VALUE)) {
      const off = decide(s, undefined);
      const on = decide(s, true);
      if (off.value.action === 'fold') expect(on.value.action).toBe('fold');
      if (off.value.action === 'call' && on.value.action === 'fold') callToFold++;
    }
    expect(foldToCall).toBeGreaterThan(0);
    expect(callToFold).toBeGreaterThan(0);
  });

  it('C7: off and undefined identical, tournaments untouched, the same answer on every seed, receipts registered', () => {
    install({ [BLUFFER]: record(0.02, 0.1) });
    const spots = spotsAgainst(BLUFFER).slice(0, 48);
    for (const s of spots) {
      expect(act(decide(s, false).value)).toEqual(act(decide(s, undefined).value));
      // the option's answer does not depend on the seed: every seed whose option-off decision is a fold (or a call)
      // gets the same option-on answer
      const bySeed = [1, 7, 42].map((seed) => ({
        off: decide(s, undefined, seed).value.action,
        on: act(decide(s, true, seed).value),
      }));
      for (const kind of ['fold', 'call']) {
        const same = bySeed.filter((x) => x.off === kind).map((x) => x.on);
        for (const x of same) expect(x).toEqual(same[0]);
      }
      const t = structuredClone(s);
      (t.gs as unknown as { gameMode: string }).gameMode = 'tournament';
      expect(act(decide(t, true).value)).toEqual(act(decide(t, undefined).value));
    }
    const rules = HAND_OPTION_RULE_RECEIPTS as Record<string, string>;
    expect(rules.holdem_change_aware_read_call).toBe(OPTION);
    expect(rules.holdem_change_aware_read_fold).toBe(OPTION);
  });

  it('C9 the region equities are the plain definition, to the bit', () => {
    // rainbow, paired, two of a suit, three, four; with and without the Horse holding the suit
    for (const board of ['Kh9d4c', 'KhKd4c', 'Kh9h4c', 'Kh9h4h', 'QsJsTs', '7d7c7h'])
      for (const river of ['', '2h', '2c', 'Kc'])
        for (const hero of ['AhQd', 'Ah3h', '8s8d', '5c2d']) {
          const b = board + river;
          if (new Set((b + hero).match(/../g)).size !== (b.length + 4) / 2) continue;
          expect(holdemChangeAwareRegionEquities(cards(hero), cards(b)), `${hero} on ${b}`).toEqual(
            plainRegionEquities(hero, b)
          );
        }
  }, 120_000);

  it('C8 COST LAW: on costs at most COST_RATIO x off on the spots it prices', () => {
    install({ [BLUFFER]: record(0.02, 0.1), [VALUE]: record(0.7, 0.6) });
    const spots = [...spotsAgainst(BLUFFER).slice(0, 40), ...spotsAgainst(VALUE).slice(0, 40)];
    const cost = measureRelativeCost(
      () => {
        for (const s of spots) decide(s, true);
      },
      () => {
        for (const s of spots) decide(s, undefined);
      },
      { warmupRounds: 1, rounds: 3 }
    );
    console.info(
      `[holdemFlopTurnCallReadsTheBettorChangeAware] on ${(cost.subjectMs / spots.length).toFixed(2)} ms, off ` +
        `${(cost.referenceMs / spots.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} ` +
        `(limit ${COST_RATIO}, fastest of ${cost.rounds})`
    );
    expect(cost.ratio).toBeLessThanOrEqual(COST_RATIO);
  }, 300_000);
});
