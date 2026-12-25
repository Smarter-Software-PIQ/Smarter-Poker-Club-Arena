/**
 * EVERY OLDER MINES AND DONKEY CROSS ROUND READS WITH NO PRICE IN THE PAGE (2026-12-24).
 *
 * tests/fixtures/diamond-spins/choice-older-rounds.json holds what production answered on
 * 2026-12-24 for one round of each contract, game and ending there is, with every id
 * replaced, and where the server says each road ended. The page reads the answer as it
 * was (`before`) and as migration 20261224210457 sends it (`after`), and in both it says
 * only what it checked itself and what the server told it.
 */
import { describe, expect, it } from 'vitest';
import rounds from '../fixtures/diamond-spins/choice-older-rounds.json';
import { parseChoiceRound } from '../../src/services/DiamondChoiceService';
import {
  checkChoiceRound,
  choiceRoundHolds,
  choiceRoundVerified,
  roadRoundLadder,
} from '../../src/utils/diamondChoiceMath';
import { verifyChoiceRoundDetailed } from '../helpers/choiceLaw/diamondChoiceMath';

type Answer = Record<string, unknown> & { proof: Record<string, unknown> };
const cases = (rounds as unknown as { answer: Answer; road_end: number | null }[]).map((r) => ({
  name: `${r.answer.game} version ${r.answer.payout_version} ${r.answer.mode} ${r.answer.status}`,
  before: r.answer,
  after: {
    ...r.answer,
    proof: {
      ...r.answer.proof,
      checked: true,
      ...(r.answer.game === 'crossing' ? { road_end: r.road_end } : {}),
    },
  } as Answer,
  end: r.road_end,
}));
const copy = (a: Answer) => structuredClone(a);

describe('older rounds of Mines and Donkey Cross', () => {
  it('has every contract and both endings', () => {
    expect(new Set(cases.map((c) => `${c.before.game}${c.before.payout_version}`)).size).toBe(12);
    expect(new Set(cases.map((c) => c.before.status))).toEqual(new Set(['cashed', 'lost']));
  });

  it.each(cases)('$name: the law itself agrees with the round', async ({ after }) => {
    expect(await verifyChoiceRoundDetailed(parseChoiceRound(copy(after)))).toEqual({
      seal: true,
      draw: true,
      prizes: true,
      payout: true,
    });
  });

  it.each(cases)('$name: read before the server half, it claims its own checks only', async (c) => {
    const round = parseChoiceRound(copy(c.before));
    const coin = Array.isArray(c.before.proof.coins);
    const verdict = await checkChoiceRound(round);
    expect(verdict).toEqual({ seal: true, draw: coin ? null : true, payout: true, server: null });
    expect(choiceRoundHolds(verdict)).toBe(true);
    expect(choiceRoundVerified(verdict)).toBe(false);
    // The ladder it paints is its own, and a missing road end is missing, not worked out.
    if (round.game === 'crossing') {
      expect(roadRoundLadder(round)).toHaveLength(round.max_steps);
      expect(round.proof!.road_end).toBe(coin ? c.end : undefined);
    }
  });

  it.each(cases)('$name: read after it, the server says so and where the road ended', async (c) => {
    const round = parseChoiceRound(copy(c.after));
    const verdict = await checkChoiceRound(round);
    expect(choiceRoundVerified(verdict)).toBe(true);
    expect(round.proof!.road_end ?? null).toBe(c.end);
    const refused = await checkChoiceRound({
      ...round,
      proof: { ...round.proof!, checked: false },
    });
    expect(choiceRoundHolds(refused)).toBe(false);
  });

  it.each(cases)('$name: what the page checks is really checked', async ({ after }) => {
    const round = parseChoiceRound(copy(after));
    const with_ = (over: object, proof: object = {}) =>
      checkChoiceRound({ ...round, ...over, proof: { ...round.proof!, ...proof } });
    expect((await with_({}, { server_seed: 'f'.repeat(64) })).seal).toBe(false);
    expect((await with_({ payout_chips: round.payout_chips + 0.01 })).payout).toBe(false);
    if (round.game === 'mines')
      expect((await with_({}, { mine_cells: [...round.proof!.mine_cells].reverse() })).draw).toBe(
        false
      );
    else if (!round.proof!.coins) expect((await with_({}, { road_roll: '7' })).draw).toBe(false);
  });

  it('refuses an answer whose road end or check is not one', () => {
    const lost = cases.find((c) => c.before.game === 'crossing' && c.before.status === 'lost')!;
    for (const proof of [{ road_end: lost.end! + 1 }, { road_end: 'far' }, { checked: 'yes' }])
      expect(() =>
        parseChoiceRound({ ...copy(lost.after), proof: { ...lost.after.proof, ...proof } })
      ).toThrow();
  });
});
