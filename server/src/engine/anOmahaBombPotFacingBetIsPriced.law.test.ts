/**
 * LAW: A PLO5 TWO-BOARD BOMB-POT WAGER IS PRICED AGAINST ITS CONTENDERS, NEVER ROLLED (PLO-OWNER lead-14 worker
 * BOMBPOT 2026-12-03, omahaBombPotFacingBetIsPriced, default OFF, read `=== true`).
 *
 * The owner's hand (#61913728, a timed PLO5 bomb pot on two boards): the seat-4 Horse folded the nut flush draw on
 * board one with a wrap and a flush draw on board two to a pot bet (62% heads-up, 51% three-way against a 33% price),
 * because the V38 verdict took its equity against every live opponent, the three still to act included, and priced it
 * against a heads-up pot; and the river raise was a V36 coin flip after a "lock" read against the whole dealt range.
 *
 * The laws, on the real recorded nodes of that hand (public state and the deciding Horses' own cards only; the fast
 * look and the second look): on, the seat-4 flop fold is priced into a continue and the river answer is never a fold
 * nor a V36/V86 roll; every change carries the option's receipts and the per-hand receipt; off or false nothing
 * changes and the receipts never fire; outside the scope (PLO4, one board, no bomb pot) on equals off; the price is
 * deterministic given the sampler's stream and leaves that stream where it found it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind } from './HorseMind.js';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import { bombPotFacingBetPrice, bombPotPricedInScope } from './HorseOmahaBombPotFacingBetPriced.js';
import { fastRandom, seedFastRandom } from './HorseEval.js';
import FIXTURE from './anOmahaBombPotFacingBetIsPriced.fixture.json';

const FX = FIXTURE as unknown as ComplaintFixture;
const OPTION = 'omahaBombPotFacingBetIsPriced';
const SEEDS = [1, 7, 42, 99, 2026];
const LOOKS = { fast: {}, second: { deepEquity: 6 } } as const;
const node = (ord: number) => FX.actions.find((a) => a.ord === ord)!;
const prof = () => replayProfiles('cash').find((p) => p.live)!;
const run = (ord: number, opts: Record<string, unknown>, st = stateAt(FX, node(ord))) =>
  replayAt(st, prof(), SEEDS, opts);
const optionReceipts = (r: { receipts: Record<string, number> }) =>
  Object.keys(r.receipts).filter((k) => k.startsWith('omaha_bomb_pot_priced_'));

describe('LAW: a PLO5 two-board bomb-pot wager is priced against its contenders, never rolled', () => {
  afterEach(() => HorseMind.reset());

  it('the fixture is the owner hand: a PLO5 bomb pot on two boards, the nodes face a wager', () => {
    expect(FX.handId).toBe('11f6c841-eda2-441b-a0ff-d56515bc77c5');
    for (const ord of [12, 20]) {
      const st = stateAt(FX, node(ord));
      expect(st.pn.bombPot).toBe(true);
      expect(st.pn.boards?.length).toBe(2);
      expect(st.pn.toCall).toBeGreaterThan(0);
      expect(bombPotPricedInScope(st.hero, st.gs as never, true, false)).toBe(true);
    }
  });

  for (const [look, extra] of Object.entries(LOOKS))
    it(`on (${look} look): the seat-4 flop fold is priced into a continue; the river is never a fold`, () => {
      const off = run(12, { ...extra });
      const on = run(12, { ...extra, [OPTION]: true });
      expect(off.kinds.fold ?? 0).toBe(SEEDS.length);
      expect(on.kinds.fold ?? 0).toBe(0);
      expect(optionReceipts(on).length).toBeGreaterThan(0);
      const river = run(20, { ...extra, [OPTION]: true });
      expect(river.kinds.fold ?? 0).toBe(0);
      expect(optionReceipts(river).length).toBeGreaterThan(0);
    }, 120_000);

  it('on: in scope the V36 freeroll raise and the V86 hash raise never roll', () => {
    for (const ord of [12, 20]) {
      const on = run(ord, { [OPTION]: true });
      expect(on.receipts.v36_freeroll_raise ?? 0).toBe(0);
      expect(on.receipts.v36_freeroll_call ?? 0).toBe(0);
      expect(on.receipts.v86_multiboard_or_plo8 ?? 0).toBe(0);
    }
  }, 120_000);

  it('off or false: nothing changes and the receipts never fire', () => {
    for (const ord of [12, 20]) {
      const a = run(ord, {});
      const b = run(ord, { [OPTION]: false });
      expect(b.kinds).toEqual(a.kinds);
      expect(b.sizesBb).toEqual(a.sizesBb);
      expect(optionReceipts(a)).toEqual([]);
      expect(optionReceipts(b)).toEqual([]);
    }
  }, 120_000);

  it('outside the scope (PLO4, one board, no bomb pot) on equals off', () => {
    const base = stateAt(FX, node(12));
    const variants = [
      { ...base, gs: { ...base.gs, gameVariant: 'plo4' } },
      { ...base, gs: { ...base.gs, communityCards2: undefined } },
      { ...base, gs: { ...base.gs, bombPot: false } },
    ];
    for (const st of variants) {
      expect(bombPotPricedInScope(st.hero, st.gs as never, true, false)).toBe(false);
      const a = run(12, {}, st as never);
      const b = run(12, { [OPTION]: true }, st as never);
      expect(b.kinds).toEqual(a.kinds);
      expect(optionReceipts(b)).toEqual([]);
    }
  }, 120_000);

  it('the price is deterministic given the stream and leaves the stream where it found it', () => {
    const st = stateAt(FX, node(12));
    const inp = {
      enabled: true,
      tournament: false,
      inPosition: true,
      deduction: 0.05,
      telemetry: false,
    };
    seedFastRandom(5);
    const a = bombPotFacingBetPrice(st.hero, st.gs as never, inp);
    const next = fastRandom();
    seedFastRandom(5);
    const b = bombPotFacingBetPrice(st.hero, st.gs as never, inp);
    expect(b).toEqual(a);
    expect(fastRandom()).toBe(next);
    seedFastRandom(5);
    expect(fastRandom()).toBe(next);
    expect(a!.contenders).toBe(1);
    expect(a!.stillToAct).toBe(3);
    expect(a!.evCall).toBeGreaterThan(a!.se);
  });
});
