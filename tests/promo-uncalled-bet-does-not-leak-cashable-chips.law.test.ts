import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

describe('Promo cash-hand investment never double-subtracts returned_uncalled', () => {
  it('HandController decrements totalInvested by uncalled before emitting contributions', () => {
    const controller = readFileSync('server/src/engine/HandController.ts', 'utf8');
    expect(controller).toContain(
      'top.p.totalInvested = Math.round(((top.p.totalInvested ?? 0) - uncalled) * 100) / 100;'
    );
    expect(controller).toContain(
      'top.p.returnedUncalled = Math.round(((top.p.returnedUncalled ?? 0) + uncalled) * 100) / 100;'
    );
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
