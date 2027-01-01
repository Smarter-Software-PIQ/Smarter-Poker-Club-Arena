import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/*
 * The creator of a private match pressed Unregister & Close 14 times on 2026-12-31 and was
 * refused 14 times: the function set the event to CANCELLED itself, which production refuses
 * without the lifecycle marker and the cancellation receipt. The behaviour is proved on
 * production's own schema by scripts/ci/cancel-chain/scenarios/private_match_close.sql.
 */
const DIR = 'supabase/migrations';
const FIX = '20261231042409_a_private_match_closes_through_the_receipted_cancellation.sql';
const code = (sql: string) => sql.replace(/^\s*--[^\n]*$/gm, '');

describe('a private match closes through the receipted cancellation', () => {
  it('the installed close ends the event in atomic_cancel_tournament', () => {
    const sql = code(readFileSync(`${DIR}/${FIX}`, 'utf8'));
    const lane = sql.indexOf('PERFORM smarter_private.cancellation_lane(p_tournament_id);');
    const cancel = sql.indexOf(
      'v_cancel := public.atomic_cancel_tournament(p_tournament_id, v_uid);'
    );
    const frozen = sql.indexOf('public.fn_platform_frozen() IS DISTINCT FROM false');
    const restored = sql.indexOf("set_config('request.jwt.claims', v_claims, true)");
    expect(lane).toBeGreaterThan(0);
    // The cancellation runs as the engine, which the freeze guard lets through.
    expect(frozen).toBeGreaterThan(lane);
    expect(cancel).toBeGreaterThan(frozen);
    expect(restored).toBeGreaterThan(cancel);
  });

  it('no later migration writes the whole function again with a plain CANCELLED update', () => {
    const later = readdirSync(DIR).filter((file) => file.endsWith('.sql') && file > FIX);
    for (const file of later) {
      const sql = code(readFileSync(`${DIR}/${file}`, 'utf8'));
      const at = sql.indexOf('FUNCTION public.fn_close_private_seat_first_match(');
      if (at < 0 || !/CREATE\s+OR\s+REPLACE\s*$/i.test(sql.slice(0, at))) continue;
      const body = sql.slice(at, sql.indexOf('$function$;', at));
      expect(body, file).toContain('atomic_cancel_tournament(p_tournament_id');
      expect(body, file).not.toMatch(/SET\s+status\s*=\s*'CANCELLED'/i);
    }
  });

  it('CI closes a private match on production own schema', () => {
    const scenario = readFileSync(
      'scripts/ci/cancel-chain/scenarios/private_match_close.sql',
      'utf8'
    );
    expect(scenario).toContain('public.fn_create_private_seat_first_match(');
    expect(scenario).toContain('public.fn_close_private_seat_first_match(');
    const workflow = readFileSync('.github/workflows/cancel-chain-production-schema.yml', 'utf8');
    expect(workflow).toContain('scripts/ci/cancel-chain/**');
  });
});
