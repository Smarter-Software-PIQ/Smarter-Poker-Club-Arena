/**
 * SIGNUP CHIPS SURVIVE A FREEZE, AND THE REFERRAL FUNNEL HOLDS (2026-12-24).
 *
 * drahma86 verified a phone at 04:04:31, inside the 04:00 engine break. The
 * bonus door answered 'frozen', which was right, and nothing ever asked again.
 * The behaviour is executed in scripts/ci/test-signup-chips-survive-a-freeze.py;
 * this reads the LATEST definition of each body, so a later migration that
 * drops a rule fails here.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const DIR = 'supabase/migrations/';
const sources = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql') && f >= '20261224141647')
  .sort()
  .map((f) => readFileSync(DIR + f, 'utf8'));

function latest(name: string): string {
  const pattern = new RegExp(
    `CREATE (?:OR REPLACE )?FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?AS (\\$\\w*\\$)[\\s\\S]*?\\1;`,
    'g'
  );
  const found = sources.flatMap((s) => s.match(pattern) ?? []);
  expect(found.length, name).toBeGreaterThan(0);
  return found[found.length - 1].replace(/--[^\n]*/g, '').replace(/\s+/g, ' ');
}

it('settles chips an engine break swallowed when the player opens the app', () => {
  const settle = latest('smarter_private.settle_owed_signup_chips');
  expect(settle).toContain('public.fn_ca_signup_bonus(p_user_id)');
  expect(settle).toContain('public.fn_sp_vip_signup_promo_claim_chips(p_user_id)');
  // The doors own the money. A settle that paid by itself could pay twice.
  expect(settle).not.toContain('fn_promo_disburse');
  expect(latest('public.ca_record_device_sighting')).toContain(
    'smarter_private.settle_owed_signup_chips(v_uid)'
  );
});

it('never pays a player another door already paid', () => {
  const owed = latest('smarter_private.december_signup_chips_unclaimed');
  for (const door of [
    'sp_signup_welcome_back_awards',
    'club_invite_ticket_queue',
    'promo_wallet_send',
  ])
    expect(owed).toContain(door);
});

it('opened the offer to midnight Chicago on January 1, the dates 20261226185312 moved', () => {
  // Since then both bodies read smarter_private.free_signup_chips_from() and _until():
  // tests/the-free-signup-chips-window-has-one-source.law.test.ts.
  for (const name of ['december_signup_chips_unclaimed', 'signup_promo_summary'])
    expect(latest(`smarter_private.${name}`)).toMatch(
      />= '2026-12-23 06:00:00\+00'::timestamptz[\s\S]*< '2027-01-01 06:00:00\+00'::timestamptz/
    );
});

it('holds the daily limit inside the payment, where every door passes', () => {
  expect(latest('smarter_private.midway_referral_closed')).toMatch(
    /interval '24 hours'\) >= 10 THEN 'daily_limit'/
  );
  expect(latest('public.fn_ca_promo_referral_status')).toContain("'daily_limit'");
  expect(readFileSync('src/lib/clubPromoReady.ts', 'utf8')).toContain('daily_limit:');
});

it('calls it play only when a hand or a tournament was played', () => {
  const quality = latest('smarter_private.referral_quality');
  expect(quality).toContain('d.hands > 0');
  expect(quality).not.toContain('chip_transactions');
});

it('an approved agent receives the players they brought', () => {
  /* Every signup is placed under the club owner. The approval looked only for
     players under nobody and wrote agents.id into a user id column. */
  const review = latest('public.fn_review_club_referral_agent_request');
  expect(review).toContain('cm.agent_id = v_club.owner_id');
  expect(review).toContain('public.fn_reassign_club_members(');
  expect(review).not.toMatch(/SET agent_id = v_agent_id/);
});
