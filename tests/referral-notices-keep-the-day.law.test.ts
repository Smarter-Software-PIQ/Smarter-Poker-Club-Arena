/**
 * LAW: A REFERRAL NOTICE NEVER RINGS A PHONE AT NIGHT (2026-12-26).
 *
 * WHY THIS BROKE: the 9 AM to 8 PM rule was built into the World Hub senders and into the
 * bells their laws could see. This notice is raised inside the database by an hourly job, so
 * no law listed it, and one rang at 3:37 AM on December 25.
 *
 * Runs production's function on a real PostgreSQL at every hour of a Chicago day.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { PromoStory } from './helpers/promoStory';

const DIR = 'supabase/migrations/';
const NAME = 'smarter_private.notify_unverified_referrals_batch';
const body = (file: string) =>
  new RegExp(
    `CREATE OR REPLACE FUNCTION ${NAME.replace('.', '\\.')}\\([\\s\\S]*?AS (\\$\\w*\\$)[\\s\\S]*?\\1;`
  ).exec(readFileSync(DIR + file, 'utf8'))?.[0];
const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql') && body(f))
  .sort();
const BEFORE = body(files.find((f) => f.includes('a_referral_notice_never_stops_a_payout'))!)!;
/** Whichever migration defined it last: a later one that drops the hours fails here. */
const NOW = body(files.at(-1)!)!;
const ZONE = "AT TIME ZONE 'America/Chicago'";
const at = (sql: string, hour: number) =>
  sql.replace(ZONE, `AT TIME ZONE interval '${hour - new Date().getUTCHours()} hours'`);

let story: PromoStory;
const toldAt = (sql: string, hour: number) => {
  story.play(`truncate told; ${at(sql, hour)}`);
  return Number(story.play(`select ${NAME}(100)`));
};

beforeAll(() => {
  story = PromoStory.start([]);
  story.play(`CREATE SCHEMA IF NOT EXISTS smarter_private;
    CREATE TABLE IF NOT EXISTS public.club_invite_attributions (club_id uuid, inviter_id uuid, user_id uuid);
    CREATE TABLE public.club_referral_verification_notices (club_id uuid, upline_id uuid, downline_id uuid, notice_kind text);
    ALTER TABLE public.club_members ADD COLUMN IF NOT EXISTS invited_by uuid;
    CREATE TABLE IF NOT EXISTS public.clubs (id uuid, owner_id uuid);
    CREATE TABLE told (upline uuid);
    CREATE FUNCTION smarter_private.referral_notice_is_for_player(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT true';
    CREATE FUNCTION smarter_private.user_email_and_phone_verified(uuid)
      RETURNS TABLE (phone_verified boolean, email_verified boolean, fully_verified boolean) LANGUAGE sql AS 'SELECT false, true, false';
    CREATE FUNCTION smarter_private.notify_upline_verification_status(uuid, uuid, uuid, text, text) RETURNS boolean
      LANGUAGE sql AS 'INSERT INTO public.told VALUES ($2); SELECT true';
    select l_new('host'); select l_new('friend');
    update club_members set invited_by = lu('host') where user_id = lu('friend');`);
}, 120_000);
afterAll(() => story?.stop());

it('the function production held told him at 3 AM', () => {
  expect(toldAt(BEFORE, 3)).toBe(1);
});

it('now it tells him from 9 AM to 8 PM Central, and at no other hour', () => {
  expect(NOW.split(ZONE)).toHaveLength(2);
  const hours = Array.from({ length: 24 }, (_, hour) => hour).filter((h) => toldAt(NOW, h) === 1);
  expect(hours).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
});

it('a night run writes nothing down, so the first run after 9 still finds him', () => {
  toldAt(NOW, 3);
  expect(story.play('select count(*) from club_referral_verification_notices')).toBe('0');
  expect(toldAt(NOW, 9)).toBe(1);
});
