import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A knockout backlog pages while hands are being dealt.
 *
 * On 2026-12-30 the Nightly 35K (8dc7e413) had knocked-out players waiting
 * from 21:02:30 Chicago and public.fn_ca_bust_backlog_page(4) first raised at
 * 21:23:00, counting 6 of 49. public.fn_ca_bust_backlog_stalled forgave the
 * synchronized break by what the tournament row said (on_break hid the event
 * for up to 30 minutes; a recorded break of up to 30 minutes credited each
 * waiting player up to 15), and the row said "on break" from 20:55 to about
 * 21:22 while hands were dealt from 21:01. Migration 20261231054704 forgives a
 * break only until a hand starts after it, and never more than ten minutes.
 * The night is replayed on real PostgreSQL in
 * tests/unit/aKnockoutBacklogPagesWhileHandsAreDealt.pg.test.ts.
 *
 * Registry: docs/laws.d/tests-a-knockout-backlog-pages-while-hands-are-dealt.md
 */
const dir = resolve(__dirname, '..', 'supabase/migrations');
const VERSION = '20261231054704';
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const file = files.find((f) => f.startsWith(VERSION));
const sql = file ? readFileSync(resolve(dir, file), 'utf8') : '';
const body = (text: string) => {
  const from = text.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_bust_backlog_stalled(');
  if (from < 0) return '';
  const open = text.indexOf('AS $', from);
  const tag = text.slice(open + 3, text.indexOf('$', open + 4) + 1);
  return text.slice(open, text.indexOf(tag, open + 4 + tag.length));
};
const later = files
  .filter((f) => f.slice(0, 14) > VERSION)
  .map((f) => [f, readFileSync(resolve(dir, f), 'utf8')] as const);

/** What every definition of the watch from this one on must hold. */
function holds(text: string, name: string) {
  const fn = body(text);
  expect(fn, `${name} defines the watch`).not.toBe('');
  // The row's own break flag never hides a tournament from the watch.
  expect(fn, `${name} hides a tournament whose row says on_break`).not.toMatch(
    /COALESCE\(t\.on_break, false\) IS NOT TRUE/
  );
  expect(fn).not.toMatch(/COALESCE\(t\.break_started_at, t\.updated_at\)/);
  // A break is credited to the first hand that starts after it, ten minutes at most.
  expect(fn).toMatch(/h\.started_at > k\.started \+ interval '1 minute'/);
  expect(fn).toMatch(/k\.started \+ interval '10 minutes'/);
  expect(fn).toMatch(/COALESCE\(r\.resumed_at, 'infinity'::timestamptz\)/);
  expect(fn).not.toMatch(/15\.0::numeric/);
  expect(fn).not.toMatch(/<= interval '30 minutes'/);
  // The read that finds the first hand is bounded.
  expect(fn).toMatch(/h\.created_at <= k\.started \+ interval '12 minutes'/);
  // Both sides are live engine minutes, so a maintenance minute is not forgiven twice.
  expect(fn.match(/public\.fn_ca_engine_live_minutes\(/g)!.length).toBeGreaterThanOrEqual(2);
  // The wall-clock backstop stays.
  expect(fn).toMatch(
    /GREATEST\(make_interval\(mins => 3 \* GREATEST\(p_minutes, 1\)\), interval '30 minutes'\)/
  );
}

describe('a knockout backlog pages while hands are being dealt', () => {
  it('is one transaction, pinned to the body it replaces, with live proofs and a probe', () => {
    expect(file).toBeDefined();
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    expect(sql).toMatch(
      /^-- @replaces-md5: public\.fn_ca_bust_backlog_stalled\(integer\)=9e0366876c2dc57779e69733015c9409$/m
    );
    expect(sql.match(/^-- @live-proof: /gm)!.length).toBeGreaterThanOrEqual(3);
    expect(sql).toMatch(
      /\('public\.fn_ca_bust_backlog_stalled\(integer\)', '9e0366876c2dc57779e69733015c9409', '[0-9a-f]{32}'\)/
    );
    expect(sql).toMatch(/^-- @probe-for: public\.fn_ca_bust_backlog_stalled$/m);
    expect(sql).toMatch(/RAISE EXCEPTION 'probe-unwind'/);
    expect(sql).not.toMatch(/[\u2013\u2014]/);
  });

  it('forgives a break only until a hand starts after it, ten minutes at most', () => {
    holds(sql, file!);
    expect(body(sql)).toContain('A_KNOCKOUT_BACKLOG_PAGES_WHILE_HANDS_ARE_DEALT_20261230');
  });

  it('keeps the signature, the search path and the closed grants', () => {
    expect(sql).toMatch(
      /RETURNS TABLE\(tournament_id uuid, tournament_name text, variant text, backlog bigint, oldest_mins numeric, last_hand_at timestamp with time zone, minutes_no_hand numeric, message text\)/
    );
    expect(sql).toMatch(/STABLE\n SET search_path TO 'public', 'pg_temp'/);
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_bust_backlog_stalled(integer) FROM PUBLIC, anon, authenticated;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ca_bust_backlog_stalled(integer) TO service_role;'
    );
    expect(sql).not.toMatch(/SECURITY DEFINER/);
  });

  it('is never undone by a later redefinition', () => {
    for (const [name, text] of later) {
      if (/CREATE OR REPLACE FUNCTION public\.fn_ca_bust_backlog_stalled\(/.test(text))
        holds(text, name);
    }
  });
});
