import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The tournament freeze report only measures, and only staff may read it.
 *
 * After the Nightly 35K restart loop (2026-12-30, 20:45 to 21:25 Chicago)
 * nobody could say which real players sat through it or for how long.
 * Migration 20261231055540 adds public.fn_ca_tournament_freeze_report: per
 * human player of an event, the longest stretch with no cards in a window,
 * the minutes in stretches over two minutes, and whether they were knocked
 * out in it. It is read-only, answers the service role and platform staff
 * only, and never decides or pays compensation. The numbers are checked on
 * real PostgreSQL in tests/unit/tournamentFreezeReport.pg.test.ts.
 *
 * Registry: docs/laws.d/tests-a-tournament-freeze-report-only-measures.md
 */
const dir = resolve(__dirname, '..', 'supabase/migrations');
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const NAME = 'public.fn_ca_tournament_freeze_report(';
const definitions = files
  .map((f) => [f, readFileSync(resolve(dir, f), 'utf8')] as const)
  .filter(([, text]) => text.includes(`CREATE OR REPLACE FUNCTION ${NAME}`));
const body = (text: string) => {
  const from = text.indexOf(`CREATE OR REPLACE FUNCTION ${NAME}`);
  const open = text.indexOf('AS $function$', from);
  return text.slice(from, text.indexOf('$function$;', open));
};

describe('the tournament freeze report only measures', () => {
  it('exists, in one transaction, with live proofs and a probe that unwinds', () => {
    expect(definitions.length).toBeGreaterThanOrEqual(1);
    const [name, sql] = definitions[0];
    expect(name.slice(0, 14)).toBe('20261231055540');
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.match(/^-- @live-proof: /gm)!.length).toBeGreaterThanOrEqual(3);
    expect(sql).toMatch(/^-- @probe-for: public\.fn_ca_tournament_freeze_report$/m);
    expect(sql).toMatch(/RAISE EXCEPTION 'probe-unwind'/);
    expect(sql).not.toMatch(/[\u2013\u2014]/);
  });

  it('every definition is read-only: no write, no payment, no notification', () => {
    for (const [name, sql] of definitions) {
      const fn = body(sql);
      expect(fn, name).toMatch(/STABLE SECURITY DEFINER\n SET search_path TO ''/);
      expect(fn, `${name} writes`).not.toMatch(
        /\b(INSERT\s+INTO|UPDATE\s+\S+\s+SET|DELETE\s+FROM|TRUNCATE|PERFORM|EXECUTE|pg_notify|net\.http)\b/i
      );
      expect(fn, `${name} touches money`).not.toMatch(
        /wallet|ledger|chips_|credit|payout|refund|compensat(?!ion\.)|fn_raise_notification/i
      );
      // Humans only, from hands and the roster.
      expect(fn).toMatch(/pr\.is_horse IS FALSE/);
      expect(fn).toMatch(/FROM public\.hand_history h/);
      expect(fn).toMatch(/FROM public\.tournament_players tp/);
      expect(fn).toContain('It does not decide or pay any compensation.');
    }
  });

  it('every definition answers only the service role, a direct session or live platform staff', () => {
    for (const [name, sql] of definitions) {
      const fn = body(sql);
      expect(fn, name).toMatch(/COALESCE\(auth\.role\(\), ''\) = 'service_role'/);
      expect(fn).toMatch(/ELSIF public\.fn_is_platform_admin\(\) IS TRUE THEN/);
      expect(fn).toMatch(/public\.fn_caller_session_is_live\(\) IS NOT TRUE/);
      expect(fn.match(/USING ERRCODE = '42501'/g)!.length).toBeGreaterThanOrEqual(2);
      // The refusal comes before anything is read.
      expect(fn.indexOf("ERRCODE = '42501'")).toBeLessThan(fn.indexOf('RETURN QUERY'));
      expect(sql).toContain(
        'REVOKE ALL ON FUNCTION public.fn_ca_tournament_freeze_report(uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;'
      );
      expect(sql).toContain(
        'GRANT EXECUTE ON FUNCTION public.fn_ca_tournament_freeze_report(uuid, timestamptz, timestamptz) TO authenticated, service_role;'
      );
      expect(sql).not.toMatch(
        /GRANT EXECUTE ON FUNCTION public\.fn_ca_tournament_freeze_report[^;]*\banon\b/
      );
    }
  });

  it('bounds its read: one event, a window of at most a day, an hour either side', () => {
    for (const [, sql] of definitions) {
      const fn = body(sql);
      expect(fn).toMatch(/p_to - p_from > interval '24 hours'/);
      expect(fn).toMatch(/h\.tournament_id = b\.tid/);
      expect(fn).toMatch(/h\.created_at >= b\.w_from - interval '1 hour'/);
      expect(fn).toMatch(/h\.created_at <= b\.w_to \+ interval '1 hour'/);
    }
  });
});
