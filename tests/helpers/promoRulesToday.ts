import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrationCorpus } from './migrationCorpus';
import {
  installWhole4x,
  PROMO_EVENTS,
  PROMO_NEIGHBOURS,
  PROMO_RULES,
  PROMO_WORLD,
} from './promoRulesInForce';
import { PromoStory } from './promoStory';

const fixture = (path: string) => readFileSync(join(__dirname, '../fixtures', path), 'utf8');

/** The body the newest migration gives production, so a later change is played too. */
export function newestFunction(name: string, before = '99999999999999'): string {
  const body = new RegExp(
    `CREATE (?:OR REPLACE )?FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?AS (\\$\\w*\\$)[\\s\\S]*?\\1;`,
    'g'
  );
  const all = migrationCorpus()
    .filter((m) => m.name < before)
    .flatMap((m) => m.sql.match(body) ?? []);
  if (all.length === 0) throw new Error(`${name} has no migration`);
  return all[all.length - 1].replace(/^CREATE FUNCTION/, 'CREATE OR REPLACE FUNCTION');
}

const WORLD = `
  create table if not exists union_clubs(union_id uuid, club_id uuid);
  alter table ca_club_rake_daily_user add column if not exists day date;
  create or replace function fn_is_union_operator(uuid, uuid) returns boolean language sql as 'select false';
  create table if not exists ca_hand_transfers(hand_id uuid default gen_random_uuid(), winner_id uuid, loser_id uuid,
    amount numeric, played_at timestamptz, club_id uuid, table_id uuid);
  create table if not exists responsible_gaming_limits(user_id uuid primary key, self_excluded_until timestamptz, cooling_off_until timestamptz);
  create table if not exists anti_cheat_exemptions(player_id uuid, flag_type text);
  alter table ca_browser_bindings add column if not exists last_seen timestamptz default now();
  create or replace function fn_anti_cheat_is_staff(uuid) returns boolean language sql as $$select $1=lu('admin')$$;
  create table if not exists ca_browser_definer_allowlist(proname text primary key, reason text);
  create table if not exists promo_notice_expiry_48h(grant_id uuid primary key,
    notification_id uuid unique, sent_at timestamptz not null default clock_timestamp());
  create or replace function l_played(l text, ago interval) returns void language sql as
    $$insert into ca_hand_transfers(winner_id,loser_id,amount,played_at) values(lu(l),lu('someone'),1,now()-ago)$$;`;

/** The follow-up step and its notice kind, as production had them before the 7 day return. */
const FOLLOW_UP = () => `
  alter table ca_promo_rule_notices drop constraint ca_promo_rule_notices_kind_check;
  alter table ca_promo_rule_notices add constraint ca_promo_rule_notices_kind_check
    check (kind in ('idle_7d','idle_48h','can_cash_out','payout_due','weekly_report','follow_up'));
  create or replace function fn_ca_promo_send_follow_up_notices(p_limit integer default 1) returns integer language sql as 'select 0';
  ${newestFunction('public.fn_ca_promo_expire_principal', '20261226')}`;

/** The one step 20261225174709 added to the overdue alert, by the edit that file made. */
const CHIP_DUMP_STEP = () => {
  const file = migrationCorpus().find((m) =>
    m.name.includes('_a_chip_dump_under_20_is_never_flagged')
  );
  const edit =
    /'public\.fn_notify_overdue_cashouts\(integer,integer\)', '\w+',\s+\$o\$([\s\S]*?)\$o\$, \$n\$([\s\S]*?)\$n\$/.exec(
      file?.sql ?? ''
    );
  if (!edit) throw new Error('the chip dump step is missing');
  return `do $do$ declare d text := pg_get_functiondef('public.fn_notify_overdue_cashouts(integer,integer)'::regprocedure);
    begin execute replace(d, $o$${edit[1]}$o$, $n$${edit[2]}$n$); end $do$;`;
};

/**
 * Production's promo rules as they stood on December 27, 2026, in the order they were
 * installed, with the cashier that owns every request, approval and return.
 */
export function promoRulesToday(): PromoStory {
  const s = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  s.play(PROMO_EVENTS + PROMO_WORLD + WORLD);
  for (const step of [
    '_promo_only_cashouts_are_approved_from_the_15th.sql',
    '_players_and_owners_hear_before_a_promo_deadline.sql',
    '_one_person_has_one_promo_limit.sql',
    '_a_deposit_cashed_out_unplayed_is_no_deposit.sql',
    '_owners_see_what_promos_cost_and_what_is_due.sql',
    '_every_step_of_the_promo_job_reports_its_own_failure.sql',
  ])
    s.migrate(step);
  installWhole4x(s);
  s.migrate('_promo_notices_say_what_the_cashier_will_do.sql');
  s.migrate('_a_deposit_keeps_the_promo_rules_and_100_ends_the_ten_times_l.sql');
  s.play(fixture('one-promo-message-a-day/world-hub.sql') + FOLLOW_UP());
  for (const step of [
    '_unplayed_promo_chips_go_back_and_owners_see_who_deposits.sql',
    '_every_way_out_follows_the_promo_chips_after_a_deposit.sql',
    '_promo_notices_keep_the_day_and_name_the_payout_date.sql',
    '_promo_limits_are_the_same_for_everyone_and_the_return_job_as.sql',
    '_promo_rules_start_now_and_the_limit_is_100_times.sql',
  ])
    s.migrate(step);
  // Tickets are not played here; the refund fix only needs the function it also rewrites.
  s.play(
    'set check_function_bodies = off;' +
      newestFunction('public.fn_ca_promo_returned_ticket_principal_fee', '20261227023219')
  );
  s.migrate('_a_refund_of_spent_promo_chips_never_reads_a_date.sql');
  // The part of 20261227002853 that no open promo escapes.
  s.play(`alter table ca_promo_play_through_settings alter column expiry_days drop not null;
    update ca_promo_play_through_settings set expiry_days = null;
    alter table ca_promo_play_through_grants alter column expires_at drop not null;
    alter table ca_promo_play_through_grants add constraint ca_promo_open_grants_never_expire
      check (closed_at is not null or expires_at is null);`);
  // The neighbours stand in an empty table for this view, which let a refunded loss come back free.
  s.play(`drop table ca_promo_original_entry_loss_basis;
    create view ca_promo_original_entry_loss_basis as
      select lot_id, grant_id, charge_ledger_id, amount from ca_promo_event_entry_loss_slices;`);
  s.play(CHIP_DUMP_STEP());
  s.play(
    fixture('promo-scenarios/cashier-desk.sql') +
      newestFunction('public.fn_cashier_cashout_transition') +
      newestFunction('public.fn_ca_accept_terms_revision', '20261227201943') +
      `create or replace function fn_notify_display_name(uuid) returns text language sql as
        $$select username from profiles where id=$1$$;`
  );
  return s;
}
