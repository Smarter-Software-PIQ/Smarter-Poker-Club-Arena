import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

/**
 * AN ABANDONED CLUB CLOSES ITSELF (owner order, Dan, 2026-12-31: "AUTO CLOSE A
 * CLUB AFTER 7 DAYS IF THEY DON'T DO ANYTHING, OR NOBODY JOINS IT").
 *
 * Registry: docs/laws.d/tests-an-abandoned-club-closes-itself.md
 * Behaviour, on real PostgreSQL: tests/unit/anAbandonedClubClosesItself.pg.test.ts
 */
const dir = resolve(__dirname, '..', 'supabase/migrations');
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const newest = (name: string) => {
  for (const file of [...files].reverse()) {
    const text = readFileSync(resolve(dir, file), 'utf8');
    const at = text.lastIndexOf(`CREATE OR REPLACE FUNCTION smarter_private.${name}(`);
    if (at >= 0) return text.slice(at, text.indexOf('$function$;', at));
  }
  throw new Error(`${name} is not defined in any migration`);
};

it('waits seven days and closes only a club nobody joined or used', () => {
  const rule = newest('abandoned_club_reason_at');
  expect(newest('abandoned_club_age')).toContain("SELECT interval '7 days'");
  expect(rule).toContain('c.created_at <= p_at - smarter_private.abandoned_club_age()');
  expect(newest('abandoned_club_reason')).toContain('abandoned_club_reason_at(p_club_id, now())');
  expect(rule).toContain('m.user_id <> c.owner_id');
  expect(rule).toContain('Nobody Joined Within 7 Days');
  expect(rule).toContain('Nothing Happened Within 7 Days');
});

it('never closes a union, a club in one, the platform club or a club of the platform owner', () => {
  const rule = newest('abandoned_club_reason_at');
  for (const guard of [
    'c.union_id IS NULL',
    'c.is_union',
    'c.is_platform',
    'public.union_clubs',
    'r.user_id = c.owner_id',
  ])
    expect(rule).toContain(guard);
});

it('accounts for every chip and leaves through the door that keeps every record', () => {
  const close = newest('close_abandoned_club');
  expect(close).toContain('v_bank + v_owner_chips IS DISTINCT FROM v_before');
  expect(close).toContain('public.atomic_cancel_tournament(');
  expect(close).toContain('public.fn_retire_settled_club(');
  expect(close).not.toMatch(/DELETE FROM/);
});

it('tells the owner after the close, and a failed notice never undoes it', () => {
  const tick = newest('close_abandoned_clubs_tick');
  const closed = tick.indexOf('smarter_private.close_abandoned_club(v_club)');
  const notice = tick.indexOf('INSERT INTO public.notifications');
  expect(closed).toBeGreaterThan(0);
  expect(notice).toBeGreaterThan(closed);
  expect(tick.slice(closed, notice)).toContain('EXCEPTION WHEN OTHERS THEN');
  expect(tick.slice(notice)).toContain('EXCEPTION WHEN OTHERS THEN');
  // Left out, the table fills in a link to the club that just closed.
  expect(tick.slice(notice)).toContain("'/hub/club-arena'");
});
