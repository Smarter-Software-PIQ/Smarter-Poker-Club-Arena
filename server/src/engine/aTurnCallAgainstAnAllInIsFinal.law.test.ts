/**
 * LAW (guard) aTurnCallAgainstAnAllInIsFinal (option omahaTurnCallAgainstAnAllInIsFinal, default OFF; PLO lead-18
 * worker turn-gap 2026-12-10; docs/horse-option-authority.d/omahaTurnCallAgainstAnAllInIsFinal.md; root cause
 * docs/horse-root-causes.d/a-turn-call-against-an-all-in-was-priced-as-if-betting-continued.md).
 *
 * The PLO4/PLO5 facing-bet verdict discounts a turn call that is not final by a realization factor (0.85 / 0.92, or
 * the paired-turn and unimproved caps) because the bettor may still bet the river. A call is final only when it is the
 * river, the Horse's own stack is in, or almost nothing is left behind. When every OTHER live player is all in (the
 * bettor included), nobody can bet after the Horse's call either: the hand is dealt out. With the option on that spot
 * is final; with it off nothing changes. The arithmetic is the same for every bettor: it reads public stacks only.
 *  1. ships dark; the seat test: every other live player all in (a zero stack counts), somebody else in the hand;
 *  2. on real turn nodes made all in for the bettor: with the option the spot is final, marked, the bettor cannot
 *     barrel, the verdict's realization is 1 and its win share is the not-final one divided by that realization;
 *     without it the spot is byte-identical to today's;
 *  3. the same node with another live player holding chips is NOT final (somebody can still bet);
 *  4. river nodes and nodes where the Horse's call is its whole stack are unchanged with the option on;
 *  5. on real PLO4/PLO5 decisions, decide with the option on equals decide with it off wherever the seat test fails
 *     or the street is not the turn, and absent decides exactly as off.
 * Remove the seat test (make every turn final) and (3) and (5) fail; drop the scope read and (2) fails.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  omahaFacingBetEvSpot,
  omahaFacingBetEvVerdict,
  omahaNobodyCanBetAfterTheCall,
} from './HorseOmahaFacingBetEv.js';
import { turnPotDecide } from './HorseOmahaTurnPotPrior.test-support.js';
import { PEOPLE_TABLES_LIVE_BASE } from './HorseOmahaPeopleTables.test-support.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';

const OPTION = 'omahaTurnCallAgainstAnAllInIsFinal';
/** Production's people-priced options with omahaFacingBetPriorIsPeopleMeasured OFF (its state since 2026-12-08). */
const OFF: Readonly<Record<string, boolean>> = Object.freeze({
  ...PEOPLE_TABLES_LIVE_BASE,
  omahaFacingBetPriorIsPeopleMeasured: false,
});
const ON = Object.freeze({ ...OFF, [OPTION]: true });
const SCOPE = Object.freeze({ callEndsTheBettingIsFinal: true });
type Node = { gs: any; player: any };
const load = (f: string, every = 1): Node[] =>
  gunzipSync(readFileSync(join(__dirname, `${f}.states.ndjson.gz`)))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Node)
    .filter((_, i) => i % every === 0);
const NODES: Node[] = [
  ...load('HorseOmahaTurnPotPrior'),
  ...load('HorseOmahaBluffRollIsPriced'),
  ...load('HorseOmahaPeopleRaiseFold'),
  ...load('HorseOptionTailCost'),
  ...load('HorseOmahaTurnLinePeoplePrior'),
  ...load('HorseOmahaFacingBetPriced', 2),
].filter((n) => ['plo4', 'plo5'].includes(String(n.gs.gameVariant ?? '').toLowerCase()));
const same = (a: { decision: any }, b: { decision: any }): boolean =>
  a.decision.action === b.decision.action &&
  (a.decision.amount ?? null) === (b.decision.amount ?? null);
/** The node with the bettor (the faced wager's seat) all in: stack 0, flagged all in. */
const bettorAllIn = (n: Node, bettorSeat: number): Node => {
  const gs = structuredClone(n.gs);
  for (const p of gs.players)
    if (p.seat === bettorSeat) Object.assign(p, { stack: 0, is_all_in: true });
  return { gs, player: structuredClone(n.player) };
};
/** Turn nodes facing a wager the verdict prices as not final today, heads-up after the bettor (nobody else live). */
const TURN = NODES.flatMap((n) => {
  if (String(n.gs.stage) !== 'turn') return [];
  const s = omahaFacingBetEvSpot(n.player, n.gs);
  if (!s || s.final) return [];
  const others = (n.gs.players ?? []).filter(
    (p: any) => p.seat !== n.player.seat && !p.is_folded && !p.is_sitting_out
  );
  return others.length === 1 ? [{ n, bettorSeat: s.bettorSeat }] : [];
});

describe('LAW aTurnCallAgainstAnAllInIsFinal', () => {
  it('ships dark: release default off', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPTION);
  });

  it('the seat test: every other live player all in, and somebody else in the hand', () => {
    const p = (seat: number, stack: number, extra: Record<string, unknown> = {}) => ({
      seat,
      stack,
      bet: 0,
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      ...extra,
    });
    const hero = p(1, 100) as any;
    const gs = (players: any[]) => ({ players }) as any;
    expect(omahaNobodyCanBetAfterTheCall(hero, gs([hero, p(2, 0, { is_all_in: true })]))).toBe(
      true
    );
    // a zero stack is all in even without the flag
    expect(omahaNobodyCanBetAfterTheCall(hero, gs([hero, p(2, 0)]))).toBe(true);
    // the bettor all in, a caller with chips: somebody can still bet
    expect(
      omahaNobodyCanBetAfterTheCall(hero, gs([hero, p(2, 0, { is_all_in: true }), p(3, 50)]))
    ).toBe(false);
    // folded and sitting-out players do not count
    expect(
      omahaNobodyCanBetAfterTheCall(
        hero,
        gs([
          hero,
          p(2, 0, { is_all_in: true }),
          p(3, 50, { is_folded: true }),
          p(4, 9, { is_sitting_out: true }),
        ])
      )
    ).toBe(true);
    // the bettor with chips behind
    expect(omahaNobodyCanBetAfterTheCall(hero, gs([hero, p(2, 40)]))).toBe(false);
    // nobody else in the hand
    expect(omahaNobodyCanBetAfterTheCall(hero, gs([hero, p(2, 0, { is_folded: true })]))).toBe(
      false
    );
  });

  it('real turn nodes, bettor all in: final with the option, today without it', () => {
    expect(TURN.length).toBeGreaterThanOrEqual(30);
    let compared = 0;
    for (const { n, bettorSeat } of TURN) {
      const m = bettorAllIn(n, bettorSeat);
      const off = omahaFacingBetEvSpot(m.player, m.gs);
      const on = omahaFacingBetEvSpot(m.player, m.gs, SCOPE);
      if (!off || !on || off.final) continue;
      expect(on.final).toBe(true);
      expect(on.callEndsTheBetting).toBe(true);
      expect(on.bettorCanBarrelRiver).toBe(false);
      // without the scope the spot is exactly today's: no marker
      expect('callEndsTheBetting' in off).toBe(false);
      const { final: _f1, callEndsTheBetting: _c, bettorCanBarrelRiver: _b1, ...restOn } = on;
      const { final: _f2, bettorCanBarrelRiver: _b2, ...restOff } = off;
      expect(restOn).toEqual(restOff);
      const vOff = omahaFacingBetEvVerdict(off, m.player.cards, m.gs.communityCards, [], null, {
        realization: 0.85,
      });
      const vOn = omahaFacingBetEvVerdict(on, m.player.cards, m.gs.communityCards, [], null, {
        realization: 0.85,
      });
      if (!vOff || !vOn) continue;
      expect(vOn.realization).toBe(1);
      expect(vOff.realization).toBeLessThan(1);
      expect(vOn.pWin).toBeCloseTo(vOff.pWin / vOff.realization, 9);
      expect(vOn.ev).toBeGreaterThanOrEqual(vOff.ev - 1e-9);
      compared++;
    }
    expect(compared).toBeGreaterThanOrEqual(30);
  });

  it('another live player with chips: not final', () => {
    let checked = 0;
    for (const { n, bettorSeat } of TURN) {
      const m = bettorAllIn(n, bettorSeat);
      const extra = structuredClone(m.gs.players.find((p: any) => p.seat === bettorSeat));
      Object.assign(extra, { seat: 99, stack: 500, is_all_in: false, bet: 0, user_id: 'x99' });
      m.gs.players.push(extra);
      const on = omahaFacingBetEvSpot(m.player, m.gs, SCOPE);
      if (!on) continue;
      expect(on.callEndsTheBetting).toBeUndefined();
      expect(on).toEqual(omahaFacingBetEvSpot(m.player, m.gs));
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(10);
  });

  it('river nodes and whole-stack calls: unchanged with the option', () => {
    let river = 0;
    for (const n of NODES) {
      const off = omahaFacingBetEvSpot(n.player, n.gs);
      if (!off) continue;
      const on = omahaFacingBetEvSpot(n.player, n.gs, SCOPE);
      if (off.street === 'river' || off.allIn) {
        expect(on).toEqual(off);
        river++;
      }
    }
    expect(river).toBeGreaterThanOrEqual(30);
  });

  it('decide: on equals off wherever the seat test fails or it is not the turn; absent is off', () => {
    let held = 0;
    for (const n of NODES) {
      const ends = String(n.gs.stage) === 'turn' && omahaNobodyCanBetAfterTheCall(n.player, n.gs);
      if (ends) continue;
      const a = turnPotDecide(n, OFF);
      const b = turnPotDecide(n, ON);
      expect(same(a, b)).toBe(true);
      expect([...b.fired].filter((r) => r.startsWith('omaha_turn_all_in_call_final'))).toEqual([]);
      held++;
    }
    expect(held).toBeGreaterThanOrEqual(300);
    for (const n of NODES.slice(0, 60))
      expect(same(turnPotDecide(n, OFF), turnPotDecide(n, { ...OFF, [OPTION]: false }))).toBe(true);
  }, 600_000);

  it('decide on bettor-all-in turn nodes: every change carries its receipt', () => {
    let changed = 0;
    let priced = 0;
    for (const { n, bettorSeat } of TURN) {
      const m = bettorAllIn(n, bettorSeat);
      const a = turnPotDecide(m, OFF);
      const b = turnPotDecide(m, ON);
      if (b.fired.has('omaha_turn_all_in_call_final_priced')) priced++;
      if (!same(a, b)) {
        changed++;
        expect(b.fired.has('omaha_turn_all_in_call_final_priced')).toBe(true);
      }
      expect(a.fired.has('omaha_turn_all_in_call_final_priced')).toBe(false);
    }
    console.info(
      `[${OPTION}] bettor-all-in turn nodes ${TURN.length}, priced ${priced}, changed ${changed}`
    );
    expect(priced).toBeGreaterThanOrEqual(10);
  }, 600_000);
});
