/**
 * THE REFERRAL REWARD PAYS ITSELF, ONCE, FROM ONE PLACE.
 *
 * Dan, 2026-12-21: "pay it when they sign up and verify there phone and email."
 * The first version waited for the inviter to come back and tap, said nothing
 * when a friend did not count, and could only be changed by a release.
 *
 * Read from the LATEST definition of each function in the migrations, so a
 * later migration that quietly drops a rule fails here. The behaviour itself
 * (three payments, every refusal) is proved on production's schema by
 * scripts/dev/rehearsals/20261222012853_referral_reward_pays_itself.verify.sql.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const DIR = 'supabase/migrations/';
const sources = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql') && f >= '20261221135926')
  .sort()
  .map((f) => readFileSync(DIR + f, 'utf8').replace(/--[^\n]*/g, ''));

function latest(name: string): string {
  const pattern = new RegExp(
    `CREATE (?:OR REPLACE )?FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?AS (\\$\\w*\\$)[\\s\\S]*?\\1;`,
    'g'
  );
  const found = sources.flatMap((s) => s.match(pattern) ?? []);
  expect(found.length, name).toBeGreaterThan(0);
  return found[found.length - 1].replace(/\s+/g, ' ');
}

it('pays from the friend own live events, with no schedule', () => {
  expect(latest('public.ca_record_device_sighting')).toContain(
    'midway_referral_settle_friend(v_uid)'
  );
  // The inviter's own app open pays what was held back.
  expect(latest('public.ca_record_device_sighting')).toContain(
    'midway_referral_settle_inviter(v_uid)'
  );
  expect(latest('smarter_private.midway_referral_on_verified')).toContain(
    'midway_referral_settle_friend(NEW.id)'
  );
  expect(latest('smarter_private.midway_referral_on_attributed')).toContain(
    'midway_referral_settle_friend(NEW.user_id)'
  );
  const all = sources.join('\n');
  expect(all).toMatch(
    /CREATE TRIGGER zzz_midway_referral_pays_on_verification\s+AFTER UPDATE OF email_verified, phone_verified ON public\.profiles/
  );
  expect(all).toMatch(
    /CREATE TRIGGER zzz_midway_referral_pays_on_attribution\s+AFTER UPDATE OF verified_at ON public\.club_invite_attributions/
  );
  expect(all).not.toMatch(/DROP TRIGGER[^;]*zzz_midway_referral_pays_on_/);
  expect(all).not.toMatch(/cron\.schedule[^;]*midway_referral/);
});

it('has one verdict and one function that moves the chips', () => {
  const pay = latest('smarter_private.midway_referral_pay');
  // The wallet row serializes payments, before the verdict, and never waits.
  expect(pay).toMatch(/FROM public\.union_wallets w WHERE [^;]* FOR UPDATE NOWAIT;/);
  expect(pay.indexOf('FOR UPDATE NOWAIT')).toBeLessThan(pay.indexOf('midway_referral_verdict'));
  expect(pay).not.toContain('advisory');
  expect(pay.indexOf('midway_referral_closed')).toBeLessThan(pay.indexOf('fn_promo_disburse'));
  expect(pay).toContain("fn_promo_disburse('union', v_union, 'player', v.inviter_id, v_amount");
  expect(pay).toContain("'fade0000-0000-0000-0000-000000000001'");
  for (const door of [
    'public.fn_ca_promo_referral',
    'smarter_private.midway_referral_settle_friend',
    'smarter_private.midway_referral_settle_inviter',
  ]) {
    expect(latest(door)).toContain('smarter_private.midway_referral_try(');
    expect(latest(door)).not.toContain('fn_promo_disburse');
  }
  expect(latest('public.fn_ca_promo_referral_status')).toContain('midway_referral_verdict');
});

it('requires a new signup, a verified phone, a verified email, an own device and the join', () => {
  const verdict = latest('smarter_private.midway_referral_verdict');
  for (const state of ['waiting_phone', 'waiting_email', 'waiting_app', 'waiting_join'])
    expect(verdict.indexOf(state)).toBeLessThan(verdict.indexOf("ELSE state := 'earned'"));
  // Each rule with its condition: a state that is only named decides nothing.
  expect(verdict).toContain(
    "ELSIF NOT v_phone OR phone_hash IS NULL THEN state := 'waiting_phone'; " +
      "ELSIF NOT v_email THEN state := 'waiting_email'; " +
      "ELSIF devices IS NULL THEN state := 'waiting_app'; "
  );
  // Owner rule, 2026-12-22: nothing is released until the friend has joined.
  expect(verdict).toMatch(
    /ELSIF a\.status <> 'joined' OR NOT EXISTS \(SELECT 1 FROM public\.club_members cm WHERE cm\.club_id = a\.club_id AND cm\.user_id = a\.user_id AND cm\.status IN \('active', 'approved'\)\) THEN state := 'waiting_join'; ELSE state := 'earned';/
  );
  expect(sources.join('\n')).toMatch(
    /CREATE TRIGGER zzz_midway_referral_pays_on_join\s+AFTER INSERT OR UPDATE OF status ON public\.club_invite_attributions/
  );
  // 10 Promo Chips from the Midway Union promo wallet, to the inviter.
  expect(latest('smarter_private.midway_referral_pay')).toMatch(
    /fn_promo_disburse\('union', v_union, 'player', v\.inviter_id, v_amount,/
  );
  expect(readFileSync('scripts/ci/test-midway-referral-verdict.py', 'utf8')).toContain(
    '_a_referral_reward_waits_for_the_friend_to_join_the_club.sql'
  );
  for (const reason of [
    'before_launch',
    'existing_player',
    'not_eligible',
    'another_inviter',
    'already_rewarded',
    'shared_phone',
    'phone_already_used',
    'shared_device',
    'device_already_used',
  ])
    expect(verdict).toContain(`'${reason}'`);
  const receipts = sources.join('\n');
  expect(receipts).toContain('referee_id uuid PRIMARY KEY');
  expect(receipts).toContain('phone_hash text NOT NULL UNIQUE');
  expect(receipts).toContain('device_hash text PRIMARY KEY');
});

it('is a player only promo: no agent, staff or owner account earns it or is offered it', () => {
  /* Owner, 2026-12-22: "AGENTS DO NOT RECIVE THE 10 CHIP BONUS FOR REFERRING
     AND SIGNING UP PLAYERS, THAT IS A PLAYER ONLY PROMO." */
  const verdict = latest('smarter_private.midway_referral_verdict');
  const rule =
    "ELSIF NOT smarter_private.midway_referral_is_player(a.inviter_id) THEN reason := 'players_only';";
  expect(verdict).toContain(rule);
  expect(verdict.indexOf(rule)).toBeLessThan(verdict.indexOf("'waiting_phone'"));
  const player = latest('smarter_private.midway_referral_is_player');
  expect(player).toContain("COALESCE(m.role, 'player') <> 'player'");
  expect(player).toContain('u.owner_id = p_user_id');
  expect(latest('public.fn_ca_promo_referral_status')).toMatch(
    /IF NOT smarter_private\.midway_referral_is_player\(v_actor\) THEN RETURN jsonb_build_object\('offered', false/
  );
});

it('never pays for a friend an agent signed up, even after the agent is a player again', () => {
  /* Owner, 2026-12-23: "make sure they do not get 10 chips when referring a
     player as there downline". The role is read as it was when the friend
     signed up and joined, from the append-only history, not only as it is now. */
  const verdict = latest('smarter_private.midway_referral_verdict');
  const rule =
    'ELSIF NOT smarter_private.midway_referral_was_player(a.inviter_id, a.claimed_at) ' +
    "OR NOT smarter_private.midway_referral_was_player(a.inviter_id, a.joined_at) THEN reason := 'players_only';";
  expect(verdict).toContain(rule);
  expect(verdict.indexOf(rule)).toBeLessThan(verdict.indexOf("'waiting_phone'"));
  const was = latest('smarter_private.midway_referral_was_player');
  expect(was).toContain('public.accounting_agreement_history');
  expect(was).toContain("COALESCE(then_was.terms ->> 'role', 'player') <> 'player'");
  expect(readFileSync('scripts/ci/test-midway-referral-verdict.py', 'utf8')).toContain(
    '_an_agents_invite_never_pays_the_ten_chip_reward.sql'
  );
});

it('stops at the switch, the wallet, the weekly budget and the daily hold without a monthly ceiling', () => {
  const closed = latest('smarter_private.midway_referral_closed');
  for (const stop of ['paused', 'wallet', 'weekly_budget', 'daily_limit'])
    expect(closed).toContain(`'${stop}'`);
  expect(closed).not.toMatch(/monthly_limit|date_trunc\('month'/);
  expect(latest('public.fn_ca_promo_referral_owner')).not.toContain('inviter_monthly_limit');
  expect(latest('public.fn_ca_promo_referral_status')).not.toContain('monthly_limit');
  expect(closed).toContain("c.singleton IS NULL OR NOT c.enabled THEN 'paused'");
  expect(latest('public.fn_ca_promo_referral_owner')).toContain('u.owner_id = v_actor');
});

it('never lets the reward undo a verification or an app open', () => {
  /* Found in review, 2026-12-21: four waits on a held lock outlasted the 8s
     statement limit, and the friend's email verification was rolled back. */
  const attempt = latest('smarter_private.midway_referral_try');
  expect(attempt).toContain("interval '1500 milliseconds'");
  expect(attempt).toContain('WHEN OTHERS THEN');
  /* fn_promo_disburse brings its own 5s lock_timeout, so each row it waits on
     is taken first, without waiting. */
  const pay = latest('smarter_private.midway_referral_pay');
  for (const row of [
    /FROM public\.clubs c WHERE c\.id = v\.club_id FOR KEY SHARE NOWAIT;/,
    /FROM smarter_private\.midway_referral_campaign c WHERE c\.singleton FOR SHARE NOWAIT;/,
    /FROM public\.club_members cm WHERE [^;]* FOR UPDATE NOWAIT;/,
  ]) {
    expect(pay).toMatch(row);
    expect(pay.search(row)).toBeLessThan(pay.indexOf('midway_referral_closed'));
  }
  expect(latest('smarter_private.midway_referral_settle_friend')).toMatch(
    /EXCEPTION WHEN OTHERS THEN RAISE WARNING [^;]*; END \$fn\$;$/
  );
});

it('tells the inviter they were paid, and asks the friend for a missing email', () => {
  const pay = latest('smarter_private.midway_referral_pay');
  expect(pay).toMatch(/INSERT INTO public\.notifications[^;]*VALUES \(v\.inviter_id/);
  expect(pay).toContain("' Chips Added For Your Referral'");
  const reminder = latest('smarter_private.midway_referral_on_verified');
  expect(reminder).toMatch(/INSERT INTO public\.notifications[^;]*VALUES \(NEW\.id/);
  expect(reminder).toContain("'One Step Left: Verify Your Email'");
});

it('never puts a reward into a running 25 To 1K Bankroll Challenge', () => {
  /* Dan, 2026-12-02: organic earned chips only, and an added credit ends the
     run. An automatic reward would have ended it without the player acting. */
  expect(latest('smarter_private.midway_referral_closed')).toMatch(
    /FROM public\.ca_bankroll_challenge_entries e WHERE e\.user_id = p_inviter_id AND e\.status = 'active' [^;]*THEN 'bankroll_challenge'/
  );
});

it('asks only an invite that can pay, so another cannot stand in front of it', () => {
  const verdict = latest('smarter_private.midway_referral_verdict');
  expect(verdict).toMatch(
    /uc\.club_id = a\.club_id AND cm\.user_id = a\.inviter_id[^;]*'not_eligible'/
  );
  expect(verdict.indexOf("'not_eligible'")).toBeLessThan(verdict.indexOf("'waiting_phone'"));
});
