import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { liftFunction } from './helpers/liftFunction';
import { migrationCorpus } from './helpers/migrationCorpus';

describe('Promo cash-hand investment never double-subtracts returned_uncalled', () => {
  /* THE REAL REFUND RUNS (2026-12-24). This looked for two lines of source, which
     a refund that ran twice, or credited the wrong seat, still contained. */
  it('the engine reports only what was matched, and returns the rest exactly once', () => {
    const player = (seat: number, stack: number, bet: number): Record<string, unknown> => ({
      seat,
      user_id: `user-${seat}`,
      stack,
      bet,
      totalInvested: bet,
    });
    const events: unknown[] = [];
    const hand = {
      state: { pot: 140, players: [player(1, 0, 100), player(2, 60, 40)] },
      emit: (event: unknown) => events.push(event),
    };
    const refund = liftFunction<() => number>(
      'server/src/engine/HandController.ts',
      'returnUncalledBet',
      {}
    );

    expect(refund.call(hand)).toBe(60);
    expect(hand.state.players[0]).toMatchObject({
      stack: 60,
      totalInvested: 40,
      returnedUncalled: 60,
      bet: 40,
    });
    expect(hand.state.players[1]).toMatchObject({ stack: 60, totalInvested: 40 });
    expect(hand.state.pot).toBe(80);
    expect(events).toHaveLength(1);

    // It runs on the fast-fold path and again at completion: the second is free.
    expect(refund.call(hand)).toBe(0);
    expect(hand.state.players[0]).toMatchObject({ stack: 60, returnedUncalled: 60 });
    expect(hand.state.pot).toBe(80);
  });

  it('the 20261223023638 migration removes the second returned_uncalled subtraction and guards zero-contribution wins', () => {
    const migration = readFileSync(
      'supabase/migrations/20261223023638_promo_cash_contributions_are_already_net_of_returned_uncalle.sql',
      'utf8'
    );
    expect(migration).toContain('public.fn_ca_promo_profit_capture_cash');
    expect(migration).toContain('public.fn_ca_promo_accept_cash_hand');
    expect(migration).toContain('public.fn_ca_promo_integrity_accept_hand');
    expect(migration).toContain(
      "IF investment=0 AND (s->>''stack'')::numeric>base AND base>0 THEN investment:=base;END IF;"
    );
    expect(migration).toContain('-- @live-proof:');
    expect(migration).toContain('-- @probe-for: public.fn_ca_promo_profit_capture_cash');
    expect(migration).toContain('-- @probe-for: public.fn_ca_promo_accept_cash_hand');
    expect(migration).toContain('-- @probe-for: public.fn_ca_promo_integrity_accept_hand');
  });

  it('no migration after 20261223023638 re-introduces double subtraction of returned_uncalled in promo cash functions', () => {
    for (const m of migrationCorpus()) {
      if (m.name.slice(0, 14) <= '20261223023638') continue;
      if (
        !/fn_ca_promo_(profit_capture_cash|accept_cash_hand|integrity_accept_hand)/i.test(m.sql)
      ) {
        continue;
      }
      expect(m.sql, m.name).not.toMatch(
        /contributions['"]?->>[^;]+-\s*COALESCE\s*\(\s*\(p_facts->['"]returned_uncalled['"]/i
      );
    }
  });
});
