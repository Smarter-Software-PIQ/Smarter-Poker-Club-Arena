/**
 * LAW: IN A BOUNTY EVENT THE PER-PLAYER STYLE READ STANDS DOWN ONLY WHERE THE BOUNTY ARITHMETIC REPLACES IT
 * (holdemStyleReadsStayInBountyEvents, default OFF, read `=== true`; PLO lead-17 worker nlh-phase2, 2026-12-10).
 *
 * WHY. styleBountyContext switched every style consumer off for the whole of every bounty, PKO and mystery-bounty
 * event (55% of people's No Limit Hold'em tournament hands, Nov 20 to Dec 9). The reason written beside it, "a
 * fold-more adjustment must not forfeit a bounty call", holds only on a decision that can win a bounty: an all-in
 * opponent the Horse covers. Everywhere else in the event no bounty term stands in for the read, so the measured
 * read of the actual opponent was simply dropped. The only unblock sat inside holdemTournamentPostflopParityIsPriced,
 * bundled with ungraded turn and river pricing.
 *
 * WHAT THIS PINS.
 *   1. Off (the release default): a bounty event still stands every gated style read down (unchanged behaviour).
 *   2. On: where the same spot in a regular event engages a gated read, the bounty event engages it too, with the
 *      receipt holdem_style_read_kept_in_bounty_seen.
 *   3. On, an all-in opponent the Horse covers: the decision is the off decision and the read stays down (the
 *      knockout price decides). Removing the styleBountyKnockoutLive branch fails this test.
 *   4. On, a regular event or a cash game: nothing changes and no receipt fires.
 *   5. A second fault found with it: the tournament parity pricing never prices on an assumed equity.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { withDecisionFireScope } from './BrainTelemetry.js';
import { handOptionReceiptsOf } from './HorseHandOptionReceipts.js';
import type { Card } from '../types.js';
import {
  HERO,
  VILLAIN,
  VILLAINS,
  checkedTo,
  decide,
  install,
  preflopOpen,
  preflopThreeBet,
  type Spot,
} from './HorseOpponentStyle.contexts.test-support.js';
import { FX, ON, installFixture, spotOf } from './HorseOpponentStyle.fixtures.test-support.js';
import {
  holdemTourneySmallBetRangeProtection,
  priceHoldemTourneyFacingBetTwoSided,
} from './HorseHoldemTournamentPostflopParity.js';

const OPTION = 'holdemStyleReadsStayInBountyEvents';
const STYLE = {
  ...ON,
  styleTightReRaiserRespect: true,
  styleTightPlayerExploit: true,
  styleValueExtraction: true,
};
const KEPT = 'holdem_style_read_kept_in_bounty_seen';
/** the receipts of the style consumers that stand down in a bounty event while the option is off */
const GATED = [
  'style_big_bet_honesty_seen',
  'style_value_extraction_seen',
  'style_fold_bluff_seen',
  'style_tight_reraiser_respect_seen',
  'style_tight_opener_respect_seen',
] as const;
const gatedOf = (fires: Record<string, number>): string[] =>
  GATED.filter((k) => (fires[k] ?? 0) > 0);

function asBounty(spot: Spot): Spot {
  const gs = spot.gs as Record<string, unknown>;
  gs.gameMode = 'tournament';
  gs.tournament = {
    entrants: 100,
    playersLeft: 40,
    spotsPaid: 15,
    inMoney: true,
    nearBubble: false,
    bountyFactor: 0.3,
    meanBountyCents: 100,
    bountyByUser: { [VILLAIN]: 100, [HERO]: 100 },
    bountyPoolCents: 5000,
  };
  return spot;
}

interface Case {
  name: string;
  spot: () => Spot;
  arm: () => void;
}
const tournamentFixtures = FX.map((f) => ({ ...f, format: 'tournament' as const }));
const CASES: Case[] = [
  ...tournamentFixtures.map((f) => ({
    name: f.id,
    spot: () => spotOf(f),
    arm: () => installFixture(f),
  })),
  ...Object.keys(VILLAINS).flatMap((v) =>
    [
      () => checkedTo('tournament', '7s6s'),
      () => checkedTo('tournament', 'KsQd'),
      () => checkedTo('tournament', '7s6s', 'flop'),
      () => preflopThreeBet('tournament'),
      () => preflopOpen('tournament'),
    ].map((mk) => ({
      name: `${v}:${mk().name}`,
      spot: mk,
      arm: () => install(VILLAINS[v], 'tournament'),
    }))
  ),
];
const run = (c: Case, spot: Spot, opts: Record<string, unknown>) => {
  c.arm();
  return decide(spot, opts);
};

describe('LAW: a bounty event keeps the per-player style read except where the Horse can win a bounty', () => {
  const rows = CASES.map((c) => ({
    c,
    regular: run(c, c.spot(), STYLE),
    bountyOff: run(c, asBounty(c.spot()), STYLE),
    bountyOn: run(c, asBounty(c.spot()), { ...STYLE, [OPTION]: true }),
  }));
  const engaged = rows.filter((r) => gatedOf(r.regular.fires).length > 0);

  it('the cases include spots where a gated style read engages in a regular event', () => {
    expect(engaged.length).toBeGreaterThanOrEqual(8);
    expect(new Set(engaged.flatMap((r) => gatedOf(r.regular.fires))).size).toBeGreaterThanOrEqual(
      4
    );
  });

  it('off (release default): every gated style read stands down in a bounty event, as before', () => {
    for (const r of rows) {
      expect(gatedOf(r.bountyOff.fires), r.c.name).toEqual([]);
      expect(r.bountyOff.fires[KEPT] ?? 0, r.c.name).toBe(0);
    }
  });

  it('on: the read a regular event engages is engaged in the bounty event too, with its receipt', () => {
    for (const r of engaged) {
      expect(gatedOf(r.bountyOn.fires), r.c.name).toEqual(gatedOf(r.regular.fires));
      expect(r.bountyOn.fires[KEPT] ?? 0, r.c.name).toBeGreaterThan(0);
    }
    for (const r of rows.filter((x) => gatedOf(x.regular.fires).length === 0))
      expect(r.bountyOn.fires[KEPT] ?? 0, r.c.name).toBe(0);
  });

  it('on: the value bet against a calling station is the read-sized bet of the regular event, not the unread one', () => {
    const r = rows.find((x) => x.c.name.startsWith('station:checked_to_river_tournament_KsQd'))!;
    expect(r.regular.decision.action).toBe('bet');
    expect(r.bountyOn.decision.amount).toBe(r.regular.decision.amount);
    expect(r.bountyOff.decision.amount).not.toBe(r.regular.decision.amount);
  });

  it('on: an all-in opponent the Horse covers is the knockout price, and the read stays down', () => {
    let covered = 0;
    for (const f of tournamentFixtures) {
      const c: Case = { name: f.id, spot: () => spotOf(f), arm: () => installFixture(f) };
      if (gatedOf(run(c, c.spot(), STYLE).fires).length === 0) continue;
      const allIn = (): Spot => {
        const s = asBounty(c.spot());
        const v = (s.gs.players as Array<Record<string, unknown>>).find(
          (p) => p.user_id === VILLAIN
        )!;
        v.stack = 0;
        v.is_all_in = true;
        return s;
      };
      const probe = allIn();
      const villain = (probe.gs.players as Array<{ user_id: string; bet: number }>).find(
        (p) => p.user_id === VILLAIN
      )!;
      // the Horse covers when its chips reach the all-in bet
      if (probe.hero.stack + probe.hero.bet < villain.bet) continue;
      covered++;
      const off = run(c, allIn(), STYLE);
      const on = run(c, allIn(), { ...STYLE, [OPTION]: true });
      expect(on.digest, f.id).toBe(off.digest);
      expect(on.fires[KEPT] ?? 0, f.id).toBe(0);
      expect(gatedOf(on.fires), f.id).toEqual([]);
    }
    expect(covered).toBeGreaterThanOrEqual(3);
  });

  it('on: a regular tournament and a cash game are untouched, with no receipt', () => {
    for (const c of CASES) {
      const off = run(c, c.spot(), STYLE);
      const on = run(c, c.spot(), { ...STYLE, [OPTION]: true });
      expect(on.digest, c.name).toBe(off.digest);
      expect(on.fires[KEPT] ?? 0, c.name).toBe(0);
    }
    for (const f of FX.filter((x) => x.format === 'cash')) {
      const c: Case = { name: f.id, spot: () => spotOf(f), arm: () => installFixture(f) };
      const off = run(c, c.spot(), STYLE);
      const on = run(c, c.spot(), { ...STYLE, [OPTION]: true });
      expect(on.digest, f.id).toBe(off.digest);
      expect(on.fires[KEPT] ?? 0, f.id).toBe(0);
    }
  });

  it('per hand: a decision in which a read was kept names the option and the action it left; no other decision does', () => {
    const receiptsOf = (c: Case, spot: Spot, opts: Record<string, unknown>) => {
      c.arm();
      const scoped = withDecisionFireScope(() => decide(spot, opts));
      return {
        action: scoped.value.decision.action,
        named: (handOptionReceiptsOf(scoped.ruleReceipts) ?? []).filter((r) => r.option === OPTION),
      };
    };
    let kept = 0;
    for (const r of rows) {
      const on = receiptsOf(r.c, asBounty(r.c.spot()), { ...STYLE, [OPTION]: true });
      const off = receiptsOf(r.c, asBounty(r.c.spot()), STYLE);
      const regular = receiptsOf(r.c, r.c.spot(), { ...STYLE, [OPTION]: true });
      expect(off.named, r.c.name).toEqual([]);
      expect(regular.named, r.c.name).toEqual([]);
      if ((r.bountyOn.fires[KEPT] ?? 0) > 0) {
        kept++;
        expect(on.named.length, r.c.name).toBe(1);
        expect(on.named[0]!.after, r.c.name).toBe(on.action);
      } else expect(on.named, r.c.name).toEqual([]);
    }
    expect(kept).toBeGreaterThanOrEqual(8);
  });

  it('with no style option on, the option changes nothing in a bounty event (it adds no read of its own)', () => {
    for (const c of CASES) {
      const off = run(c, asBounty(c.spot()), {});
      const on = run(c, asBounty(c.spot()), { [OPTION]: true });
      expect(on.digest, c.name).toBe(off.digest);
    }
  });
});

describe('LAW: the tournament parity pricing never prices on an assumed equity', () => {
  const card = (rank: string, suit: Card['suit']): Card => ({ rank, suit }) as Card;
  it('a turn facing-bet price without the decision equity declines (null), never 50%', () => {
    const base = {
      street: 'turn' as const,
      action: 'fold' as const,
      hero: [card('K', 'clubs'), card('9', 'diamonds')],
      board: [card('K', 'spades'), card('8', 'diamonds'), card('4', 'clubs'), card('2', 'hearts')],
      potBeforeBet: 1000,
      winnable: 1500,
      toCall: 500,
      betPotFrac: 0.5,
      isRaise: false,
      line: 'b' as const,
      potType: 'single' as const,
      bubbleFactor: 1,
      bountyChipOverlay: 0,
      handCategory: 1,
      hasStrongDraw: false,
      inPosition: true,
      villainHonesty: { shownCount: 20, valueCount: 4 },
    };
    expect(priceHoldemTourneyFacingBetTwoSided({ ...base, brainEquity: Number.NaN })).toBeNull();
    expect(
      priceHoldemTourneyFacingBetTwoSided({ ...base, brainEquity: undefined as unknown as number })
    ).toBeNull();
    expect(priceHoldemTourneyFacingBetTwoSided({ ...base, brainEquity: 0.5 })).not.toBeNull();
  });
  it('small-bet protection without the decision equity returns the decision untouched', () => {
    const decision = { action: 'bet' as const, amount: 500, thinkTime: 0 };
    const out = holdemTourneySmallBetRangeProtection({
      decision,
      street: 'flop',
      pot: 2000,
      effStack: 20000,
      heroStack: 20000,
      bigBlind: 100,
      inPosition: true,
      handCategory: 1,
      board: [card('K', 'spades'), card('8', 'diamonds'), card('4', 'clubs')],
      brainEquity: Number.NaN,
      boardWetness: 0.2,
      bubbleFactor: 1,
      opponentId: 'v1',
      hud: null,
      snapLegal: (amt) => ({ action: 'bet', amount: amt }),
    });
    expect(out.decision).toBe(decision);
    expect(out.changed).toBeUndefined();
  });
  it('the engine site hands the pricing the captured equity or declines: no fallback literal remains', () => {
    const src = readFileSync(new URL('./HorseLogic.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/matchPending\?\.equity\s*\?\?/);
    expect(src).not.toMatch(/matchPending\?\.cat\s*\?\?/);
    const parity = readFileSync(
      new URL('./HorseHoldemTournamentPostflopParity.ts', import.meta.url),
      'utf8'
    );
    expect(parity).not.toMatch(/fin\(input\.brainEquity\)\s*\?\s*input\.brainEquity[^:]*:\s*0\.\d/);
  });
});
