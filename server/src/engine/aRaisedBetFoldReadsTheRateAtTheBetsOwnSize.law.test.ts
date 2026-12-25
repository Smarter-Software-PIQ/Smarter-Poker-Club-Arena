/**
 * LAW: A FOLD TO A RAISE OF THE HORSE'S OWN BET READS THE RAISER'S RATE AT THE BET'S OWN SIZE, WEIGHED BY HOW PEOPLE DIFFER
 * (PLO/NLH Strategy lane lead-25 worker smallbet27 2026-12-23, omahaBetRaiseReplyReadsRateAtBetSize, default OFF, read
 * `=== true`; successor of omahaSmallBetRaiseReplyReadsRaiseRate).
 *
 * The first option stopped at a step: a bet of 39% of the pot was priced and one of exactly 40% (hand 102e3069, 4 into 10)
 * was not; and it weighed the population rate as 254 to 400 faced bets, a weight fitted on Horses, who hardly differ. The laws:
 *  - THE EDGE: 4 into 10 is at the node, and a bet of 39.9% and one of 40.1% read the same rate and decide the same;
 *  - on the flop the rate and the share move without a step over every size up to 75% of the pot, where the node ends;
 *  - THE WEIGHT: the stored weight of the packet is not an input; a new frequent raiser is read within tens of faced bets;
 *  - THE TURN IS NOT ITS STREET: whatever the record and the size, a turn decision is the one made with the option off;
 *  - WHAT THE RECORD ADDS carries the call: a long record a hair above the population's overturns no fold;
 *  - a raiser at the population rate, a rare one, a thin record, no record or no packet decide exactly as off;
 *  - every change is a fold that becomes a call short of the whole stack; identity never enters; off is off.
 */
import { describe, expect, it } from 'vitest';
import { flopCapDecide, flopCapKey } from './HorseOmahaFlopPressureCap.test-support.js';
import {
  loadRaisedOwnBetNodes,
  type RaisedOwnBetNode,
} from './HorseOmahaRaisedOwnBetRecord.test-support.js';
import { omahaRaisedOwnBetSpotOf } from './HorseOmahaRaisedOwnBetRecord.js';
import {
  OMAHA_BET_RAISE_REPLY_MAX_FRAC,
  omahaBetRaiseReplyShareAtSize,
} from './HorseOmahaBetRaiseReplyAtSize.js';
import { HUD_PACKET_VERSION, installDecisionHud } from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import type { SeatPlayer } from '../types.js';

const OPTION = 'omahaBetRaiseReplyReadsRateAtBetSize';
const ASKED = 'omaha_bet_raise_reply_at_size_record_asked';
const STAND_DOWN = 'omaha_bet_raise_reply_at_size_stand_down';
const FOLD = 'omaha_bet_raise_reply_at_size_fold';
const CALL = 'omaha_bet_raise_reply_at_size_call';
/** production's population rows of the cells (opponent_hud_profiles '*', Dec 23 2026): [rate, stored weight] */
const POPULATION: Record<string, [number, number]> = {
  'f.rBet.s': [0.12, 253.82],
  't.rBet.s': [0.108, 400],
  'f.rBet.m': [0.1, 370.14],
  't.rBet.m': [0.1, 400],
};
type Counts = Record<string, [number, number]>;
const cells = (faced: number, rate: number): Counts =>
  Object.fromEntries(
    Object.keys(POPULATION).map((k) => [k, [faced, Math.round(faced * rate * 100) / 100]])
  );
const FREQUENT = cells(2000, 0.3);

const packetOf = (
  n: RaisedOwnBetNode,
  eff: Counts | null,
  pri: Record<string, [number, number]> = POPULATION,
  id?: string
) => {
  const raiser = n.gs.players.find((p) => p.seat === n.raiserSeat);
  return {
    v: HUD_PACKET_VERSION,
    family: (n.player.cards ?? []).length === 5 ? 'plo5' : 'plo4',
    pv: HUD_PROFILE_VERSION,
    pri,
    opp: eff ? { [id ?? raiser?.user_id ?? 'none']: { hands: 1, eff, rc: {} } } : {},
  };
};
type State = { gs: HorseGameStateV2; player: SeatPlayer };
const decide = (
  n: RaisedOwnBetNode,
  opts: Record<string, unknown>,
  packet: unknown,
  state: State = n
) => {
  installDecisionHud(packet);
  try {
    return flopCapDecide(state.player, state.gs, { ...n.opts, ...opts }, 1, true);
  } finally {
    installDecisionHud(null);
  }
};
/** the same hand with the Horse's own first wager moved to `frac` of the pot; the raise and the money behind stay */
const resized = (n: RaisedOwnBetNode, frac: number): State | null => {
  const spot = omahaRaisedOwnBetSpotOf(n.player, n.gs);
  if (!spot) return null;
  const gs = structuredClone(n.gs);
  const own = (gs.actionHistory ?? []).find(
    (a) => String(a.stage) === spot.street && a.seat === n.player.seat && (a.amount ?? 0) > 0
  );
  const me = gs.players.find((p) => p.seat === n.player.seat);
  if (!own || !me) return null;
  const before = own.amount ?? 0;
  const pot = before / spot.frac;
  const move = frac * pot - before;
  own.amount = before + move;
  me.bet += move;
  me.stack -= move;
  me.totalInvested = (me.totalInvested ?? 0) + move;
  gs.pot += move;
  gs.toCall = (gs.toCall ?? 0) - move;
  if (!(me.stack > (gs.toCall ?? 0) + 0.01) || !((gs.toCall ?? 0) > 0.01)) return null;
  return {
    gs,
    player: { ...n.player, bet: me.bet, stack: me.stack, totalInvested: me.totalInvested },
  };
};
const share = (frac: number, faced: number, rate: number) => {
  const c = cells(faced, rate);
  const cell = (b: 's' | 'm') => ({
    n: c[`f.rBet.${b}`]![0],
    hits: c[`f.rBet.${b}`]![1],
    prior: POPULATION[`f.rBet.${b}`]![0],
  });
  return omahaBetRaiseReplyShareAtSize({ s: cell('s'), m: cell('m') }, frac, 0.15);
};

describe('LAW: a raised bet fold reads the raiser rate at the bet own size', () => {
  const all = loadRaisedOwnBetNodes();
  const fracOf = (n: RaisedOwnBetNode) => omahaRaisedOwnBetSpotOf(n.player, n.gs)?.frac ?? 9;
  const flop = all.filter((n) => n.gs.stage === 'flop');
  const turn = all.filter((n) => n.gs.stage === 'turn');
  const node = flop.filter((n) => fracOf(n) < OMAHA_BET_RAISE_REPLY_MAX_FRAC);
  const outside = flop.filter((n) => fracOf(n) >= OMAHA_BET_RAISE_REPLY_MAX_FRAC);
  const runs = node.map((n) => ({
    n,
    off: decide(n, {}, packetOf(n, FREQUENT)),
    on: decide(n, { [OPTION]: true }, packetOf(n, FREQUENT)),
  }));
  const changed = (r: (typeof runs)[number]) =>
    flopCapKey(r.on.decision) !== flopCapKey(r.off.decision);

  it('the fixture holds real flop nodes under and over 40% of the pot, and turn folds beside them', () => {
    for (const over of [false, true])
      expect(node.some((n) => fracOf(n) >= 0.4 === over)).toBe(true);
    expect(turn.length).toBeGreaterThanOrEqual(10);
  });

  it('THE TURN NEVER CHANGES: every turn decision is the one made with the option off, and nothing is asked', () => {
    let folds = 0;
    let firstOption = 0;
    for (const n of turn)
      for (const extra of [{}, { deepEquity: 6 }])
        for (const record of [FREQUENT, cells(60, 0.5)]) {
          const off = decide(n, extra, packetOf(n, record));
          if (off.decision.action === 'fold') folds++;
          for (const other of [{}, { omahaSmallBetRaiseReplyReadsRaiseRate: true }]) {
            const on = decide(n, { ...extra, ...other, [OPTION]: true }, packetOf(n, record));
            expect(flopCapKey(on.decision)).toBe(flopCapKey(off.decision));
            for (const k of [ASKED, STAND_DOWN, FOLD, CALL]) expect(on.fired.has(k)).toBe(false);
          }
          const first = decide(
            n,
            { ...extra, omahaSmallBetRaiseReplyReadsRaiseRate: true },
            packetOf(n, record)
          );
          if (flopCapKey(first.decision) !== flopCapKey(off.decision)) firstOption++;
        }
    // the test has something to hold shut: real turn folds, some of which the first option does turn into calls
    expect(folds).toBeGreaterThanOrEqual(10);
    expect(firstOption).toBeGreaterThanOrEqual(1);
  });

  it('a frequent raiser turns folds into calls under and over 40% of the pot, every one a call short of the stack', () => {
    const c = runs.filter(changed);
    console.info(
      `[bet raise reply at size] ${c.length} fold -> call of ${runs.filter((r) => r.off.decision.action === 'fold').length} folds (under 40%: ${c.filter((r) => fracOf(r.n) < 0.4).length}, 40-75%: ${c.filter((r) => fracOf(r.n) >= 0.4).length})`
    );
    expect(c.some((r) => fracOf(r.n) < 0.4)).toBe(true);
    expect(c.some((r) => fracOf(r.n) >= 0.4)).toBe(true);
    for (const r of runs) {
      expect(r.on.fired.has(CALL)).toBe(changed(r));
      if (!changed(r)) continue;
      expect(r.off.decision.action).toBe('fold');
      expect(r.on.decision.action).toBe('call');
      expect(r.n.player.stack).toBeGreaterThan((r.n.gs.toCall ?? 0) + 0.005);
    }
  });

  it('THE EDGE: a bet of exactly 40% (4 into 10) is asked like one of 39%, and 39.9% decides as 40.1%', () => {
    let asked = 0;
    for (const n of node) {
      const at = (f: number) => {
        const st = resized(n, f);
        return st && decide(n, { [OPTION]: true }, packetOf(n, FREQUENT), st);
      };
      const [below, edge, above] = [at(0.399), at(0.4), at(0.401)];
      if (!below || !edge || !above) continue;
      expect(edge.fired.has(ASKED)).toBe(below.fired.has(ASKED));
      expect(edge.fired.has(ASKED)).toBe(above.fired.has(ASKED));
      if (edge.fired.has(ASKED)) asked++;
    }
    expect(asked).toBeGreaterThanOrEqual(5);
    const a = share(0.399, 400, 0.25)!;
    const b = share(0.401, 400, 0.25)!;
    expect(Math.abs(a.rho - b.rho)).toBeLessThan(0.005);
    expect(Math.abs(a.q - b.q)).toBeLessThan(0.01);
  });

  it('no step anywhere: the rate moves smoothly from the small cell to the middle cell, and ends at 75%', () => {
    const at = (frac: number) =>
      omahaBetRaiseReplyShareAtSize(
        {
          s: { n: 2000, hits: 700, prior: POPULATION['f.rBet.s']![0] },
          m: { n: 2000, hits: 300, prior: POPULATION['f.rBet.m']![0] },
        },
        frac,
        0.15
      )!;
    let last = at(0.05);
    expect(last.rho).toBeCloseTo(0.35, 1);
    for (let f = 0.06; f < OMAHA_BET_RAISE_REPLY_MAX_FRAC; f += 0.01) {
      const now = at(f);
      expect(Math.abs(now.rho - last.rho)).toBeLessThan(0.012);
      expect(now.rho).toBeLessThanOrEqual(last.rho + 1e-12);
      last = now;
    }
    expect(last.rho).toBeCloseTo(0.15, 1);
    expect(at(OMAHA_BET_RAISE_REPLY_MAX_FRAC)).toBeNull();
    for (const n of outside) {
      const on = decide(n, { [OPTION]: true }, packetOf(n, FREQUENT));
      expect(on.fired.has(ASKED)).toBe(false);
      expect(flopCapKey(on.decision)).toBe(
        flopCapKey(decide(n, {}, packetOf(n, FREQUENT)).decision)
      );
    }
  });

  it('THE WEIGHT: the stored weight is not an input, and a new frequent raiser is read within tens of faced bets', () => {
    expect(share(0.28, 40, 0.3)).not.toBeNull();
    expect(share(0.28, 4, 0.25)).toBeNull();
    let last = 0;
    for (const faced of [5, 20, 50, 100, 200, 400, 800, 1600]) {
      const q = share(0.35, faced, 0.25)?.q ?? 0;
      expect(q).toBeGreaterThanOrEqual(last);
      last = q;
    }
    const heavier = Object.fromEntries(
      Object.entries(POPULATION).map(([k, [p]]) => [k, [p, 20] as [number, number]])
    );
    for (const r of runs) {
      const a = decide(r.n, { [OPTION]: true }, packetOf(r.n, cells(60, 0.3)));
      const b = decide(r.n, { [OPTION]: true }, packetOf(r.n, cells(60, 0.3), heavier));
      expect(b.fired.has(STAND_DOWN)).toBe(a.fired.has(STAND_DOWN));
      expect(b.fired.has(CALL)).toBe(a.fired.has(CALL));
    }
  });

  it('WHAT THE RECORD ADDS: a long record a hair above the population rate overturns no fold', () => {
    // 2,000 faced bets, 0.9 points over the population: just above it at the narrow side, worth almost nothing at the price.
    const hair = Object.fromEntries(
      Object.entries(POPULATION).map(([k, [p]]) => [
        k,
        [2000, 2000 * (p + 0.009)] as [number, number],
      ])
    );
    let priced = 0;
    let firstOption = 0;
    for (const r of runs) {
      const on = decide(r.n, { [OPTION]: true }, packetOf(r.n, hair));
      expect(on.fired.has(CALL)).toBe(false);
      if (on.fired.has(FOLD)) priced++;
      const first = decide(
        r.n,
        { omahaSmallBetRaiseReplyReadsRaiseRate: true },
        packetOf(r.n, hair)
      );
      if (first.fired.has('omaha_small_bet_raise_reply_call')) firstOption++;
    }
    expect(priced).toBeGreaterThanOrEqual(5);
    // the first option did overturn folds on such a record: this is the defect the law holds shut
    expect(firstOption).toBeGreaterThanOrEqual(1);
  });

  it('it stands down, never guesses: no packet, no population rate, no record, a normal, rare or thin record = off', () => {
    const normal = Object.fromEntries(
      Object.entries(POPULATION).map(([k, [p]]) => [k, [2000, 2000 * p] as [number, number]])
    );
    for (const { n } of runs) {
      const cases: [string, unknown][] = [
        ['no packet', null],
        ['no population rate', packetOf(n, FREQUENT, {})],
        ['no record of him', packetOf(n, null)],
        ['at the population rate', packetOf(n, normal)],
        ['a rare raiser', packetOf(n, cells(2000, 0.03))],
        ['a thin record', packetOf(n, cells(3, 0.34))],
      ];
      for (const [name, packet] of cases) {
        const off = decide(n, {}, packet);
        const on = decide(n, { [OPTION]: true }, packet);
        expect(`${name}: ${flopCapKey(on.decision)}`).toBe(`${name}: ${flopCapKey(off.decision)}`);
        expect(on.fired.has(CALL) || on.fired.has(FOLD)).toBe(false);
      }
    }
  });

  it('identity never enters, and off or explicitly false nothing changes and no receipt fires', () => {
    for (const r of runs) {
      const f = decide(r.n, { [OPTION]: false }, packetOf(r.n, FREQUENT));
      expect(flopCapKey(f.decision)).toBe(flopCapKey(r.off.decision));
      for (const x of [f, r.off])
        for (const k of [ASKED, STAND_DOWN, FOLD, CALL]) expect(x.fired.has(k)).toBe(false);
      if (!changed(r)) continue;
      for (const horse of [true, false]) {
        const gs = structuredClone(r.n.gs);
        const old = gs.players.find((p) => p.seat === r.n.raiserSeat)!.user_id;
        for (const p of gs.players)
          if (p.user_id === old) {
            p.user_id = 'someone-else';
            (p as { is_horse?: boolean }).is_horse = horse;
          }
        const d = decide(
          r.n,
          { [OPTION]: true },
          packetOf(r.n, FREQUENT, POPULATION, 'someone-else'),
          { gs, player: r.n.player }
        );
        expect(flopCapKey(d.decision)).toBe(flopCapKey(r.on.decision));
      }
    }
  });
}, 900_000);
