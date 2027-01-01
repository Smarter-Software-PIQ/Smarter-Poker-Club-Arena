import { newestFunction, promoRulesToday } from './promoRulesToday';
import type { PromoStory } from './promoStory';

/** Load the real cashier, active fee calculation and roster scope on a private PostgreSQL. */
export function memberPromoStory(): PromoStory {
  const s = promoRulesToday();
  try {
    s.migrate('_promo_cashouts_wait_for_the_owner_and_the_last_chip_stays.sql');
    s.play(`alter table club_members alter column role set default 'player';select l_new('boss'); update clubs set owner_id=lu('boss') where id=cl();
    select l_new('other'); select l_new('rep'); select l_new('player');
    alter table profiles add column if not exists is_admin boolean default false;
    update club_members set role='owner' where user_id=lu('boss');
    update club_members set role='agent' where user_id=lu('rep');
    update club_members set agent_id=lu('rep') where user_id=lu('player');
    create or replace function fn_club_cashier_scope(uuid) returns text language sql as 'select ''club''::text';
    create or replace function fn_can_read_club_member_data(uuid,uuid) returns boolean language sql as 'select false';
    create or replace function fn_is_union_overseer(uuid,uuid) returns boolean language sql as 'select false';
    ${newestFunction('public.ca_club_roster_access')}`);
    installMemberPromoStatus(s);
    return s;
  } catch (error) {
    s.stop();
    throw error;
  }
}

function installMemberPromoStatus(s: PromoStory) {
  s.play(newestFunction('smarter_private.promo_side_door_guard', '20261228014147'));
  s.play('alter table union_clubs add column if not exists joined_at timestamptz;');
  s.migrate('_no_cashout_before_the_promo_rake_unless_deposits_pass_the_pr.sql');
  for (const f of [
    'fn_ca_promo_pool_start',
    'fn_ca_promo_fee_state_signature',
    'fn_ca_promo_cashout_block',
    'fn_ca_promo_shared_fee_state_live',
    'fn_ca_promo_play_through_summary',
    'fn_ca_promo_cashout_eligibility_guard',
  ])
    s.play(newestFunction('public.' + f, '20261229204414'));
  s.migrate('_member_promo_status_combines_eligibility_limits_timing_and_p.sql');
}
