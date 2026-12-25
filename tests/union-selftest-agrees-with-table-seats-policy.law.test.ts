/**
 * LAW: fn_union_law_selftest agrees with the covering policy on public.table_seats (2026-12-18).
 *
 * Root cause hardened:
 *   Migration 20261217193516 dropped redundant `union_overseer_read` from
 *   `public.table_seats` (subsumed by `seat_read_with_table_or_own` +
 *   restrictive `seat_identity_stays_anonymous`), without updating
 *   `public.fn_union_law_selftest()`, which still concatenated
 *   `ARRAY['table_seats']` onto `fn_union_oversight_tables()` and demanded
 *   `policyname = 'union_overseer_read'`. That caused a false CRITICAL
 *   `financial_alerts` + `ca_drift_incidents` breach at 00:20 UTC.
 *
 *   This law pins that:
 *     1. `20261219040640` removes `|| ARRAY['table_seats']` from the
 *        `union_overseer_read` check and verifies `seat_read_with_table_or_own`
 *        + `seat_identity_stays_anonymous` on `table_seats` instead.
 *     2. No later migration re-adds `ARRAY['table_seats']` to a
 *        `union_overseer_read` check or drops `seat_read_with_table_or_own` /
 *        `seat_identity_stays_anonymous` without updating `fn_union_law_selftest`.
 */
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const FIX_MIGRATION = '20261219040640_union_selftest_recognizes_table_seats_covering_policy.sql';

describe('LAW: fn_union_law_selftest agrees with public.table_seats covering policy', () => {
  it('amends fn_union_law_selftest to require seat_read_with_table_or_own + seat_identity_stays_anonymous on table_seats and keeps service_role-only grants', () => {
    const corpus = migrationCorpus();
    const fix = corpus.find((m) => m.name === FIX_MIGRATION);
    expect(fix, `${FIX_MIGRATION} must exist`).toBeDefined();
    expect(fix!.sql).toContain(
      "md5(pg_get_functiondef(p.oid)) = '87921d182209b869bffce27a35317ee3'"
    );
    expect(fix!.sql).toContain("p.policyname='seat_read_with_table_or_own'");
    expect(fix!.sql).toContain("p.policyname='seat_identity_stays_anonymous'");
    expect(fix!.sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_union_law_selftest() FROM PUBLIC, anon, authenticated;'
    );
    expect(fix!.sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_union_law_selftest() TO service_role;'
    );
  });

  it('no migration after 20261219040640 demands union_overseer_read on table_seats or drops its covering policies silently', () => {
    const later = migrationCorpus().filter((m) => m.name > FIX_MIGRATION);
    for (const m of later) {
      expect(
        m.sql,
        `${m.name} must not demand retired union_overseer_read on table_seats`
      ).not.toMatch(/fn_union_oversight_tables\(\)\s*\|\|\s*ARRAY\['table_seats'\]/);
      if (
        /DROP\s+POLICY[^;]*(seat_read_with_table_or_own|seat_identity_stays_anonymous)\s+ON\s+(public\.)?table_seats/i.test(
          m.sql
        )
      ) {
        expect(
          m.sql,
          `${m.name} drops a covering table_seats policy and must update fn_union_law_selftest in the same migration`
        ).toContain('fn_union_law_selftest');
      }
    }
  });
});
