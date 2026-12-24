import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The staff VIP funnel is read by the World Hub from a function installed here.
 * The World Hub proves its arithmetic on PostgreSQL against the same text, so the
 * two copies must not drift apart: change both, then this hash.
 */
const SQL = readFileSync('supabase/migrations/20261224142705_the_vip_funnel_report.sql', 'utf8');
const BODY = SQL.slice(SQL.indexOf('AS $function$') + 13, SQL.indexOf('$function$;'));
const PROVEN_BY_THE_WORLD_HUB = '1d85c9c19bffef08e329cc5110764514';

describe('the VIP funnel report', () => {
  it('is the text the World Hub proves', () => {
    expect(createHash('md5').update(BODY).digest('hex')).toBe(PROVEN_BY_THE_WORLD_HUB);
  });

  it('writes nothing and answers only the server', () => {
    expect(BODY).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE|LOCK)\b/);
    expect(SQL).toMatch(/\nSTABLE\nSECURITY DEFINER\nSET search_path = pg_catalog, pg_temp\n/);
    expect(SQL).toContain('REVOKE ALL ON FUNCTION public.fn_vip_funnel_report() FROM PUBLIC, anon, authenticated;');
  });

  it('returns no player: the answer is built from counts', () => {
    const answer = BODY.slice(BODY.lastIndexOf("SELECT jsonb_build_object(\n    'as_of'"));
    expect(answer).not.toMatch(/'(user_id|player|email|username|display_name)'/);
  });
});
