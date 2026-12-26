import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PromoStory } from './promoStory';

const fixture = (name: string) =>
  readFileSync(join(__dirname, '../fixtures/promo-scenarios', name), 'utf8');

/** The promo rules every later promo migration is installed on top of, oldest first. */
export const PROMO_RULES = [
  '_a_fee_that_paid_for_a_promo_is_never_counted_again_toward_it.sql',
  '_a_promo_unlocks_a_quarter_at_a_time_and_an_entry_fee_counts_.sql',
  '_a_deposit_is_twenty_five_chips_really_bought_and_the_stake_c.sql',
  '_crumbs_close_a_promo_can_be_given_up_and_tiny_prizes_share_a.sql',
  '_staff_see_what_a_cashout_may_pay_and_the_dec_25_terms_accept.sql',
  '_chips_you_bought_say_what_the_promo_still_needs.sql',
];

/** The tables and owners those rules reach. Load before the migrations. */
export const PROMO_NEIGHBOURS = fixture('neighbours.sql') + fixture('staff-card.sql');

/** Real tournament entries, starts, refunds and busts. Load after them. */
export const PROMO_EVENTS = fixture('events-story.sql');

/** What the later laws add: roles, incidents, cron and full notices. */
export const PROMO_WORLD = `
  alter table clubs add column if not exists settings jsonb, add column if not exists union_id uuid;
  alter table notifications add column if not exists actor_id uuid, add column if not exists metadata jsonb,
    add column if not exists read boolean, add column if not exists created_at timestamptz default clock_timestamp();
  create or replace function fn_notify_display_name(uuid) returns text language sql as $$select 'Player'$$;
  create or replace function fn_club_notice_role(uuid,uuid) returns text language sql as $$select 'owner'$$;
  create table if not exists club_invite_promo_offers(user_id uuid, phone_sha256 text, email_sha256 text, claim_ip_sha256 text);
  create table if not exists ca_browser_bindings(browser_token text, user_id uuid);
  create table if not exists incidents(source text, dedupe text, cause text);
  create or replace function fn_ca_raise_drift_incident(p_source text,p_classification text,p_severity text,p_dedupe_key text,
    p_discrepancy numeric default null,p_expected numeric default null,p_actual numeric default null,p_layer text default null,
    p_entity_type text default null,p_entity_id uuid default null,p_club_id uuid default null,p_union_id uuid default null,
    p_table_id uuid default null,p_tournament_id uuid default null,p_hand_id uuid default null,p_settlement_id text default null,
    p_wallet_ids uuid[] default null,p_transaction_ids uuid[] default null,p_suspected_cause text default null,
    p_ledger_balanced boolean default null,p_metadata jsonb default null) returns uuid language sql as
    $$insert into incidents values(p_source,p_dedupe_key,p_suspected_cause) returning gen_random_uuid()$$;
  create schema if not exists cron;
  create table if not exists cron.job(jobid bigint, jobname text, active boolean);
  create table if not exists cron.job_run_details(jobid bigint, runid bigint, status text, end_time timestamptz);
  insert into cron.job values(1,'promo-principal-product-expiry',true);
  insert into cron.job_run_details values(1,1,'succeeded',now());`;

/**
 * The rule in force since Dan's order of 2026-12-25 17:14: a promo is freed when its
 * whole 4x is paid, never in steps. Installed the way production got there, so every
 * later promo law is played on it and not on the steps it replaced.
 */
export const installWhole4x = (story: PromoStory) => {
  const dir = join(__dirname, '../../supabase/migrations');
  const names = readdirSync(dir);
  const sql = (part: string) => {
    const name = names.find((n) => n.includes(part));
    if (!name) throw new Error(`no migration named ${part}`);
    return readFileSync(join(dir, name), 'utf8');
  };
  const winnings =
    /CREATE (?:OR REPLACE )?FUNCTION smarter_private\.promo_winnings_play_through\([\s\S]*?AS (\$\w*\$)[\s\S]*?\1;/.exec(
      sql('_promo_deposits_are_asked_for_reloaded')
    )![0];
  story.play(
    'CREATE SCHEMA IF NOT EXISTS smarter_private;' +
      winnings +
      sql('_promo_notices_name_the_quarters')
  );
  story.migrate('_promo_chips_unlock_five_percent_at_a_time.sql');
  story.migrate('_promo_chips_cash_out_at_4x_in_one_piece.sql');
};
