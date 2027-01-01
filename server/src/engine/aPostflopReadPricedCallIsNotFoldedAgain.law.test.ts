/**
 * LAW: AFTER THE FLOP, A CALL PRICED ON HOW OFTEN THIS BETTOR BETS IS NOT FOLDED AGAIN BY THE ALL-IN CALL PRICE
 * (2026-12-28, PLO/NLH lane worker gate3; option holdemTournamentPostflopAllInPriceKeepsTheOpponentReadCall, read === true,
 * default OFF; root cause
 * docs/horse-root-causes.d/after-the-flop-the-all-in-price-folded-a-call-priced-on-the-bettors-own-betting.md).
 * Through HorseLogic.decide: RED with the option off (the maniac call-down calls, the all-in price folds it again), GREEN
 * on; and the option changes nothing else: not a fold the read left, not a player with no record, not with memory off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind } from './HorseMind.js';
import { READ_PRICE_CHANGED_RECEIPT } from './HorseStepOrder.js';
import { OPTION, ask, spot } from './aPostflopReadPricedCall.test-support.js';

const KEPT = 'opponent_read_postflop_call_kept_over_all_in_price';
const HANDS = ['As4s', 'Ah6s', 'Ac9h', 'Qc9c', 'JsTs', '7h7d', '9d6c', 'Ad5c', 'QhJh'];
const calls = (a: string) => a === 'call' || a === 'all_in';
const grid = () =>
  (['flop', 'turn'] as const).flatMap((street) =>
    ['Ks8d3c2h', 'Qh8s4c2d'].flatMap((board) =>
      HANDS.flatMap((cards) =>
        [14, 17, 20, 24].map((bb) => ({
          id: `${street} ${board} ${cards} ${bb}bb`,
          s: spot(street, board, cards, bb),
        }))
      )
    )
  );

describe('the postflop all-in price keeps the call priced on the bettor', () => {
  afterEach(() => {
    HorseMind.reset();
    HorseMind.setDecisionScope(null);
  });
  it('RED off / GREEN on, and the only change is that fold becoming the call the read made', () => {
    let kept = 0;
    for (const { id, s } of grid()) {
      const off = ask(s, 0.95, {});
      const on = ask(s, 0.95, { [OPTION]: true });
      if (on.action === off.action) {
        expect(on.fires[KEPT] ?? 0, id).toBe(0);
        continue;
      }
      expect(off.action, id).toBe('fold');
      expect(calls(on.action), id).toBe(true);
      expect(off.fires.maniac_call_down ?? 0, id).toBe(1);
      expect(off.fires[READ_PRICE_CHANGED_RECEIPT] ?? 0, id).toBe(1);
      expect(on.fires[KEPT] ?? 0, id).toBe(1);
      // the worker's receipt gate admits the kept call as it admitted the fold
      expect(off.refused, id).toBeNull();
      expect(on.refused, id).toBeNull();
      expect(on.fires[READ_PRICE_CHANGED_RECEIPT] ?? 0, id).toBe(0);
      kept++;
    }
    // the fault exists on the old order
    expect(kept).toBeGreaterThan(0);
  }, 300_000);
  it('no change against a player with no record, a player who bets as others do, or with the opponent memory off', () => {
    for (const { id, s } of grid())
      for (const [share, opts] of [
        [null, {}],
        [0.45, {}],
        [0.95, { mind: false }],
      ] as const) {
        const off = ask(s, share, opts);
        const on = ask(s, share, { ...opts, [OPTION]: true });
        expect(on.action, `${id} ${share}`).toBe(off.action);
        expect(on.fires[KEPT] ?? 0, `${id} ${share}`).toBe(0);
      }
  }, 300_000);
  it('off equals absent and a truthy non-boolean', () => {
    for (const { id, s } of grid().slice(0, 24)) {
      const base = ask(s, 0.95, {}).action;
      expect(ask(s, 0.95, { [OPTION]: false }).action, id).toBe(base);
      expect(ask(s, 0.95, { [OPTION]: 'yes' }).action, id).toBe(base);
    }
  }, 300_000);
});
