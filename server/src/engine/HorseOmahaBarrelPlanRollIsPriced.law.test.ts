/**
 * LAW: THE PERSONA, PLAN AND SEMI-BLUFF RAISE ROLLS ARE PRICED (PLO-OWNER lead-12 lane random 2026-12-01; owner order
 * Nov 29 "IN QUALIFIED SPOTS, IT SHOULD NEVER BE RANDOM"; omahaBarrelPlanRollIsPriced and
 * omahaFlopDrawRaiseRollIsPriced, each default OFF). On 111 real PLO4/PLO5 cash decisions, tables and Lightning (the
 * deciding Horse's own cards only), in the fast look and the second look:
 * - off (absent or false): no option receipt and the decision is the same;
 * - omahaBarrelPlanRollIsPriced, heads-up turn: the drawn barrel plan no longer decides (the decision with a planned
 *   barrel equals the decision with no plan, seed for seed: the continuation and give-up rolls are gone), while off it
 *   does on the same nodes; no V86 persona probe or nut combo-draw pump bet; the river is untouched (the river option's);
 * - omahaFlopDrawRaiseRollIsPriced, heads-up flop facing a wager: whether the Horse raises does not depend on the seed
 *   (the roll no longer decides) and a raise it makes is one the flop raise price put above the call; never a raise out
 *   of position with a draw (the owner bar still runs);
 * - outside PLO4/PLO5 cash (a tournament) both are inert.
 * A return of any site to a roll fails these tests.
 */
import { describe, expect, it } from 'vitest';
import {
  barrelPlanRollDecide,
  decisionKey,
  isWager,
  loadBarrelPlanRollNodes,
} from './HorseOmahaBarrelPlanRollIsPriced.test-support.js';
import {
  OMAHA_BARREL_PLAN_ROLL_SITES,
  OMAHA_BLUFF_ROLL_SITES,
  omahaBluffRollSiteIsOn,
} from './HorseOmahaBluffRollIsPriced.js';

const BASE = { omahaNoDrawRaiseOutOfPosition: true };
const B = { ...BASE, omahaBarrelPlanRollIsPriced: true };
const D = { ...BASE, omahaFlopDrawRaiseRollIsPriced: true };
const SEEDS = [1, 7, 42];
const LOOKS = [false, true];
const PROBE_BETS = /^(v86_range_cbet_or_probe|v86_plo_combo_draw_pump)$/;

describe('LAW: the persona, plan and semi-bluff raise rolls are priced (PLO4/PLO5 cash)', () => {
  const nodes = loadBarrelPlanRollNodes();
  const r6 = nodes.filter((n) => n.tag === 'r6_cont' || n.tag === 'r6_giveup');
  const r6Turn = r6.filter((n) => n.street === 'turn');
  const r6River = r6.filter((n) => n.street === 'river');
  const r8 = nodes.filter((n) => n.tag.startsWith('r8_'));

  it('the fixture holds every site, both games, tables and Lightning', () => {
    expect(r6Turn.length).toBeGreaterThanOrEqual(15);
    expect(r8.length).toBeGreaterThanOrEqual(20);
    expect(nodes.some((n) => n.tag === 'r4')).toBe(true);
    expect(nodes.some((n) => n.tag === 'r5')).toBe(true);
    expect(new Set(nodes.map((n) => n.gv))).toEqual(new Set(['plo4', 'plo5']));
    expect(r6.some((n) => n.lightning) && r6.some((n) => !n.lightning)).toBe(true);
    expect(r8.some((n) => n.lightning) && r8.some((n) => !n.lightning)).toBe(true);
  });

  it('the site table: the option owns the persona and plan sites off the river, never the table or a river site', () => {
    for (const s of OMAHA_BLUFF_ROLL_SITES) {
      expect(omahaBluffRollSiteIsOn({ omahaBarrelPlanRollIsPriced: true }, s, 'turn')).toBe(
        OMAHA_BARREL_PLAN_ROLL_SITES.has(s)
      );
      if (
        s === 'barrel_plan' ||
        s === 'river_table' ||
        s === 'multiway_river_table' ||
        s === 'river_ladder'
      )
        expect(omahaBluffRollSiteIsOn({ omahaBarrelPlanRollIsPriced: true }, s, 'river')).toBe(
          false
        );
    }
  });

  it('off: no option receipt, and false decides exactly as absent', () => {
    for (const n of nodes)
      for (const seed of [1, 42]) {
        const plan = n.plan;
        const a = barrelPlanRollDecide(n, BASE, seed, plan);
        const b = barrelPlanRollDecide(
          n,
          { ...BASE, omahaBarrelPlanRollIsPriced: false, omahaFlopDrawRaiseRollIsPriced: false },
          seed,
          plan
        );
        expect(decisionKey(b.decision)).toBe(decisionKey(a.decision));
        expect(
          [...a.fired, ...b.fired].some(
            (k) =>
              k.startsWith('omaha_bluff_roll_priced_') ||
              k.startsWith('omaha_flop_draw_raise_roll_priced_')
          )
        ).toBe(false);
      }
  });

  for (const second of LOOKS)
    it(`off (${second ? 'second' : 'fast'} look), the drawn plan decides on these turn nodes (the sites are real rolls)`, () => {
      let differ = 0;
      for (const n of r6Turn)
        for (const seed of SEEDS)
          if (
            decisionKey(barrelPlanRollDecide(n, BASE, seed, true, second).decision) !==
            decisionKey(barrelPlanRollDecide(n, BASE, seed, false, second).decision)
          )
            differ++;
      expect(differ).toBeGreaterThan(0);
    });

  for (const second of LOOKS)
    it(`on (${second ? 'second' : 'fast'} look), heads-up turn: the drawn plan no longer decides; it yields to V38`, () => {
      let yielded = 0;
      for (const n of r6Turn)
        for (const seed of SEEDS) {
          const t = barrelPlanRollDecide(n, B, seed, true, second);
          const f = barrelPlanRollDecide(n, B, seed, false, second);
          expect(decisionKey(t.decision)).toBe(decisionKey(f.decision));
          if (t.fired.has('omaha_bluff_roll_priced_barrel_plan')) yielded++;
        }
      expect(yielded).toBeGreaterThan(0);
    });

  it('on: the river barrel plan is the river option, untouched', () => {
    for (const n of r6River)
      for (const plan of [true, false])
        expect(decisionKey(barrelPlanRollDecide(n, B, 7, plan).decision)).toBe(
          decisionKey(barrelPlanRollDecide(n, BASE, 7, plan).decision)
        );
  });

  for (const second of LOOKS)
    it(`on (${second ? 'second' : 'fast'} look): no V86 persona probe or combo-draw pump bet anywhere heads-up`, () => {
      for (const n of nodes.filter((x) => !x.tag.startsWith('r8_') && x.tag !== 'ctrl_facing'))
        for (const seed of SEEDS) {
          const on = barrelPlanRollDecide(n, B, seed, n.plan, second);
          if (isWager(on.decision))
            expect([...on.fired].some((k) => PROBE_BETS.test(k))).toBe(false);
        }
    });

  it('on: the V86 persona probe and combo-draw pump sites yield where they are reached', () => {
    const fired = new Set<string>();
    for (const n of nodes.filter((x) => x.tag === 'r4' || x.tag === 'r5'))
      for (const seed of SEEDS)
        for (const k of barrelPlanRollDecide(n, B, seed, n.plan).fired)
          if (k.startsWith('omaha_bluff_roll_priced_')) fired.add(k);
    expect(
      fired.has('omaha_bluff_roll_priced_v86_probe') ||
        fired.has('omaha_bluff_roll_priced_combo_draw_pump')
    ).toBe(true);
  });

  for (const second of LOOKS)
    it(`flop raise rolls (${second ? 'second' : 'fast'} look): raise or not does not depend on the seed, and only a priced raise`, () => {
      let priced = 0;
      for (const n of r8.filter((x) => x.street === 'flop')) {
        const runs = SEEDS.map((seed) => barrelPlanRollDecide(n, D, seed, undefined, second));
        const raised = runs.map(
          (r) => r.decision.action === 'raise' || r.decision.action === 'all_in'
        );
        const decided = runs.filter((r) =>
          [...r.fired].some((k) => k.startsWith('omaha_flop_draw_raise_roll_priced_'))
        );
        if (decided.length === runs.length) {
          priced++;
          expect(new Set(raised).size).toBe(1);
        }
        for (const r of runs)
          if (
            [...r.fired].some((k) =>
              /^omaha_flop_draw_raise_roll_priced_.*_(no_raise|unpriced)$/.test(k)
            )
          )
            expect(
              [...r.fired].some((k) => /^ft_semibluff_raise_(?!call_or_fold|skip_)/.test(k))
            ).toBe(false);
      }
      expect(priced).toBeGreaterThan(0);
    });

  it('outside PLO4/PLO5 cash (a tournament) both are inert', () => {
    for (const n of nodes.slice(0, 50)) {
      const t = { ...n, gs: { ...structuredClone(n.gs), gameMode: 'tournament' } as typeof n.gs };
      const on = barrelPlanRollDecide(t, { ...B, ...D }, 7, n.plan);
      expect(
        [...on.fired].some(
          (k) =>
            k.startsWith('omaha_bluff_roll_priced_') ||
            k.startsWith('omaha_flop_draw_raise_roll_priced_')
        )
      ).toBe(false);
    }
  });
});
