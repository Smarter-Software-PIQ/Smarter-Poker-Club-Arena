/**
 * LAW: omahaCardImpactRiverBetIsPriced (PLO / Horse strategy lane lead-20 worker cardimpact20, 2026-12-13; default
 * OFF, read `=== true`).
 *
 * Card impact (omahaCardImpact, HorseOmahaCardImpact.ts) replaces a cash river bet that is not a value bet with the
 * best of the check and the value bets whatever the bet's own price: the categorical branch. Audit evoverride20
 * (Dec 8-12, 30 card-impact checks of the engine's bet): 4 came from that branch, and in 3 of them card impact's own
 * figures put the bet about 20bb above the check. With the option on, that bet is a candidate priced by the same model
 * (fold equity, the chips won when called, the cost of being raised): it stands when its EV is at least every
 * candidate's, and anything worth more replaces it, exactly as before.
 *
 * The law: (1) off (unset, false) the decision is byte-identical; (2) on, a river non-value bet is never checked when
 * its own EV is at least the check's, and it is replaced by exactly what the option-off decision picks otherwise;
 * (3) on, nothing else changes: the turn, a value bet, a check, a tournament; (4) on, the answer is the same on every
 * seed; (5) the receipt names the kept bet.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedFastRandom } from './HorseEval.js';
import { harnessStreamSeed } from './harnessStreamSeed.js';
import { HorseLogic, type HorseDecideOpts } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  omahaCardImpactDecision,
  omahaCardImpactResetCache,
  type OmahaCardImpactDecision,
} from './HorseOmahaCardImpact.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { replayProfiles, stateAt, type ComplaintFixture } from './HorseComplaintReplay.js';
import type { Card, CardRank, CardSuit, HorseDecision } from '../types.js';
import ACES from './horseComplaints/plo5-aces-up-leads-the-board-pairing-river-into-a-two-street-caller.fixture.json';
import STRAIGHT from './horseComplaints/plo5-straight-barrels-the-board-pairing-turn-then-folds-the-river.fixture.json';

const SUIT: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (spec: string): Card[] =>
  (spec.match(/../g) ?? []).map((x) => ({ rank: x[0] as CardRank, suit: SUIT[x[1]] }));
const LIVE = replayProfiles('cash').find((p) => p.live)!;
const SEEDS = [1, 7, 42, 99, 2026, 3, 11, 17];
const HERO = 5;

type Node = ReturnType<typeof stateAt>;
const node =
  (fx: unknown, ord: number, edit: { hole?: string; board?: string } = {}) =>
  (): Node => {
    const f = JSON.parse(JSON.stringify(fx)) as ComplaintFixture;
    if (edit.hole) f.hole[String(HERO)] = cards(edit.hole);
    const n = f.actions.find((a) => a.ord === ord)!;
    if (edit.board) n.publicNode!.boards = [edit.board];
    return stateAt(f, n);
  };

const HOLES = ['7c7d4s3h2c', 'KdKc9s8c3d', 'AsQd6c5d2h', 'JsTs9d8c7h', '6d5d4c3s2s', '8s8d7c6c5h'];
const BOARDS = ['Th9h4c2s3s', 'Th9h4c2s8h', 'Kd8c3s6h2s', 'QdJh5c5s9d', 'AcKs7d4h2c'];
const RIVERS: Array<() => Node> = [];
const TURNS: Array<() => Node> = [];
for (const fx of [ACES, STRAIGHT])
  for (const h of HOLES)
    for (const b of BOARDS) {
      RIVERS.push(node(fx, 18, { hole: h, board: b }));
      TURNS.push(node(fx, 16, { hole: h, board: b.slice(0, 8) }));
    }
const FRACTIONS = [0.25, 0.33, 0.5, 0.75, 1];

afterEach(() => {
  vi.restoreAllMocks();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
  omahaCardImpactResetCache();
});

const bet = (amount: number): HorseDecision => ({ action: 'bet', amount, thinkTime: 0 });
const check: HorseDecision = { action: 'check', thinkTime: 0 };
function pair(build: () => Node, legacy: (pot: number) => HorseDecision) {
  let st: Node;
  try {
    st = build();
  } catch {
    return null;
  }
  const d = legacy(st.gs.pot);
  const off = omahaCardImpactDecision(d, st.hero, st.gs, null);
  const offFalse = omahaCardImpactDecision(d, st.hero, st.gs, null, undefined, false);
  const on = omahaCardImpactDecision(d, st.hero, st.gs, null, undefined, true);
  return { st, off, offFalse, on };
}
const worth = (r: OmahaCardImpactDecision, a: 'legacy' | 'chosen') => r[a].ev;

describe('LAW: omahaCardImpactRiverBetIsPriced', () => {
  it('off (absent or false): the card-impact verdict is identical', () => {
    let n = 0;
    for (const b of [...RIVERS, ...TURNS])
      for (const f of FRACTIONS) {
        const p = pair(b, (pot) => bet(Math.round(f * pot)));
        if (!p) continue;
        expect(JSON.stringify(p.offFalse)).toBe(JSON.stringify(p.off));
        n++;
      }
    expect(n).toBeGreaterThan(50);
  });

  it('on: a river bet that is not a value bet is checked only when a candidate is worth more; otherwise it stands', () => {
    let kept = 0;
    let replaced = 0;
    for (const b of RIVERS)
      for (const f of FRACTIONS) {
        const p = pair(b, (pot) => bet(Math.round(f * pot)));
        if (!p || !p.off || !p.on) continue;
        if (p.off.legacy.value || p.off.legacy.action === 'check') {
          // a value bet: the option is not consulted
          expect(JSON.stringify(p.on)).toBe(JSON.stringify(p.off));
          continue;
        }
        // the categorical branch off: always replaced
        expect(p.off.changed).not.toBeNull();
        const best = Math.max(
          ...p.on.impact.options.filter((o) => o.action === 'check' || o.value).map((o) => o.ev)
        );
        if (worth(p.on, 'legacy') >= best) {
          expect(p.on.changed).toBeNull();
          expect(p.on.riverBetPricedKept).toBe(true);
          expect(p.on.decision.action).not.toBe('check');
          kept++;
        } else {
          // replaced by exactly what the option-off decision picks
          expect(p.on.riverBetPricedKept).toBeUndefined();
          expect(JSON.stringify(p.on.decision)).toBe(JSON.stringify(p.off.decision));
          expect(p.on.chosen.ev).toBeGreaterThan(p.on.legacy.ev);
          replaced++;
        }
        // nothing checks a bet its own price prefers
        if (p.on.decision.action === 'check')
          expect(p.on.impact.options[0].ev).toBeGreaterThan(p.on.legacy.ev);
      }
    expect(kept).toBeGreaterThan(0);
    expect(replaced).toBeGreaterThan(0);
  });

  it('on: the turn, a check and a tournament are untouched', () => {
    for (const b of TURNS)
      for (const f of FRACTIONS) {
        const p = pair(b, (pot) => bet(Math.round(f * pot)));
        if (!p) continue;
        expect(JSON.stringify(p.on)).toBe(JSON.stringify(p.off));
      }
    for (const b of RIVERS) {
      const p = pair(b, () => check);
      if (!p) continue;
      expect(JSON.stringify(p.on)).toBe(JSON.stringify(p.off));
    }
    // a tournament hand: card impact's scope is cash unless omahaStrategyInTournaments opens it; the option itself
    // never prices a tournament river bet
    for (const b of RIVERS.slice(0, 10)) {
      const st = b();
      const gs = { ...st.gs, gameMode: 'tournament' } as typeof st.gs;
      for (const f of FRACTIONS) {
        const d = bet(Math.round(f * st.gs.pot));
        const off = omahaCardImpactDecision(d, st.hero, gs, null);
        const on = omahaCardImpactDecision(d, st.hero, gs, null, undefined, true);
        expect(JSON.stringify(on)).toBe(JSON.stringify(off));
      }
    }
  });

  it('a kept river bet: off checks it, on keeps it; same answer on every seed; the receipt names it', () => {
    const kept = node(ACES, 18, { hole: '6d5d4c3s2s', board: 'QdJh5c5s9d' });
    const st0 = kept();
    const d = bet(Math.round(0.25 * st0.gs.pot));
    const r = omahaCardImpactDecision(d, st0.hero, st0.gs, null, undefined, true)!;
    expect(r.legacy.value).toBe(false);
    expect(r.legacy.ev).toBeGreaterThan(r.impact.options[0].ev);
    expect(r.riverBetPricedKept).toBe(true);
    expect(omahaCardImpactDecision(d, st0.hero, st0.gs, null)!.decision.action).toBe('check');
    // the whole decision, on every seed: identical across seeds with the option on
    enableBrainTelemetry();
    const run = (opts: HorseDecideOpts) =>
      SEEDS.map((s) => {
        HorseMind.reset();
        vi.spyOn(HorseMind, 'omahaReadConditionalOf').mockImplementation((() => null) as never);
        drainFires();
        seedFastRandom(harnessStreamSeed('card-impact-river-kept', s));
        const st = kept();
        const out = HorseLogic.decide(st.hero, st.gs, LIVE.style, LIVE.mods, {
          telemetry: true,
          omahaCardImpact: true,
          ...opts,
        } as never);
        const fires = drainFires().map((f) => f.feature);
        vi.restoreAllMocks();
        return { a: out.action, amt: out.amount ?? 0, fires };
      });
    const on = run({ omahaCardImpactRiverBetIsPriced: true });
    const off = run({});
    // where the engine's own decision is a non-value bet the option keeps it; the receipt fires exactly there
    on.forEach((x, i) => {
      if (x.fires.includes('omaha_card_impact_river_bet_priced_kept_stands'))
        expect(['bet', 'all_in']).toContain(x.a);
      if (!x.fires.some((f) => f.startsWith('omaha_card_impact_river_bet_priced_kept')))
        expect([x.a, x.amt]).toEqual([off[i].a, off[i].amt]);
    });
  });

  it('decide: off (absent or false) is byte-identical on every river and turn node and seed', () => {
    enableBrainTelemetry();
    const bytes = (opts: HorseDecideOpts, b: () => Node, s: number) => {
      HorseMind.reset();
      vi.spyOn(HorseMind, 'omahaReadConditionalOf').mockImplementation((() => null) as never);
      drainFires();
      seedFastRandom(harnessStreamSeed('card-impact-river-node', s));
      const st = b();
      const d = HorseLogic.decide(st.hero, st.gs, LIVE.style, LIVE.mods, {
        telemetry: true,
        omahaCardImpact: true,
        ...opts,
      } as never);
      const f = drainFires().map((x) => x.feature);
      vi.restoreAllMocks();
      return JSON.stringify([d.action, d.amount ?? null, f]);
    };
    for (const b of [...RIVERS.slice(0, 12), ...TURNS.slice(0, 6)])
      for (const s of SEEDS.slice(0, 3))
        expect(bytes({ omahaCardImpactRiverBetIsPriced: false }, b, s)).toBe(bytes({}, b, s));
  });
});
