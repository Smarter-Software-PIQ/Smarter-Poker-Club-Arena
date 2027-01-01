/**
 * LAW: A READER NEVER BELIEVES WHO THE CALLER SAYS IT IS (2026-12-31).
 *
 * fn_notice_cashout_card(p_actor, p_cashout) shows one cashout as p_actor may see it.
 * 20261230164000 granted it to every signed-in account, so anybody could name a club's
 * owner as the actor and read a player's cashout. check-definer-authorization.mjs
 * judged writers and anon readers only, so it passed; the live telemetry check failed
 * that evening. Rule 6 refuses the shape on the pull request.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as gate from '../scripts/ci/check-definer-authorization.mjs';

const { borrowedIdentityReaders } = gate as any;
const DIR = resolve(__dirname, '../supabase/migrations');
const migration = (version: string) =>
  readFileSync(join(DIR, readdirSync(DIR).find((name) => name.startsWith(version))!), 'utf8');

const reader = (args: string, body: string, grant: string) => `
CREATE OR REPLACE FUNCTION public.fn_x(${args}) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
BEGIN ${body} END; $f$;
REVOKE ALL ON FUNCTION public.fn_x(uuid, uuid) FROM PUBLIC, anon, authenticated;
${grant}`;
const OPEN = 'GRANT EXECUTE ON FUNCTION public.fn_x(uuid, uuid) TO authenticated, service_role;';
const CLOSED = 'GRANT EXECUTE ON FUNCTION public.fn_x(uuid, uuid) TO service_role;';

describe('a parameter that names who is asking', () => {
  it('is refused in the migration that opened the cashout card, and not in the one before', () => {
    expect(borrowedIdentityReaders(migration('20261230164000'))).toEqual([
      'fn_notice_cashout_card',
    ]);
    expect(borrowedIdentityReaders(migration('20261225162013'))).toEqual([]);
  });

  it('is refused only when a browser can call it and the body never asks who is calling', () => {
    const args = 'p_actor uuid, p_id uuid';
    expect(borrowedIdentityReaders(reader(args, 'RETURN NULL;', OPEN))).toEqual(['fn_x']);
    expect(borrowedIdentityReaders(reader(args, 'RETURN NULL;', CLOSED))).toEqual([]);
    const asks = "IF auth.uid() <> p_actor THEN RAISE EXCEPTION 'no'; END IF; RETURN NULL;";
    expect(borrowedIdentityReaders(reader(args, asks, OPEN))).toEqual([]);
  });

  it('leaves a parameter that names the person asked about alone', () => {
    expect(
      borrowedIdentityReaders(reader('p_player uuid, p_id uuid', 'RETURN NULL;', OPEN))
    ).toEqual([]);
  });

  it('is closed again on the cashout card', () => {
    const closing = readdirSync(DIR).find((name) =>
      name.endsWith('_a_cashout_card_is_read_only_through_its_own_doors.sql')
    );
    expect(closing).toBeDefined();
    const later = readdirSync(DIR).filter((name) => name >= closing!);
    for (const name of later)
      expect(borrowedIdentityReaders(readFileSync(join(DIR, name), 'utf8')), name).toEqual([]);
    expect(readFileSync(join(DIR, closing!), 'utf8')).toContain(
      'REVOKE ALL ON FUNCTION public.fn_notice_cashout_card(uuid, uuid) FROM PUBLIC, anon, authenticated;'
    );
  });
});
