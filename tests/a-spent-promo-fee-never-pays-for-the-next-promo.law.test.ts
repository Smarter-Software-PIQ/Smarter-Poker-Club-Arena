/**
 * LAW: WHAT IS CALLED PAID CAN BE UNLOCKED (2026-12-31).
 *
 * 20261230075000 left closed promos out of the fee requirement, but the unlock
 * still charged the fees they had spent. An account then read "paid", and
 * ca_promo_unlock_is_paid_for refused the unlock inside whatever asked for it: a
 * table close (over 280 times in 20 minutes), a tournament entry, a player's
 * Plinko start (40 times). Played through production's own functions on a scratch
 * PostgreSQL.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installNewest } from './helpers/newestFunctionText';
import { newestFunction, promoRulesToday } from './helpers/promoRulesToday';
import type { PromoStory } from './helpers/promoStory';

let s: PromoStory;
const FIX = '_a_spent_promo_fee_never_pays_for_the_next_promo.sql';

beforeAll(() => {
  s = promoRulesToday();
  s.play(newestFunction('public.fn_ca_promo_fee_state_is_current'));
  s.play(newestFunction('public.fn_ca_promo_fee_state_signature', '20261229204414'));
  s.migrate('_promo_fee_cache_follows_earning_generation.sql');
  // The fixture's own fn_ca_promo_fee_events stays: it reads the fees l_fee pays.
  s.play(newestFunction('public.fn_ca_promo_pool_start'));
  s.play(newestFunction('public.fn_ca_promo_fee_state_signature'));
  s.play(newestFunction('public.fn_ca_promo_shared_fee_state_live', '20261231021218'));
  s.play(`
    create schema if not exists smarter_private;
    create table if not exists smarter_private.reliability_alert_classes(priority int, source_pattern text,
      alertname_pattern text, severity_pattern text, incident_class text, default_severity text,
      escalate_immediately boolean, is_incident boolean, note text);
    create table if not exists heard(id bigserial primary key, status text, payload jsonb);
    create or replace function fn_record_operational_alert(p_source text, p_event_key text, p_alertname text,
      p_status text, p_severity text, p_payload jsonb) returns bigint language sql as $$
      insert into heard(status,payload) values(p_status,p_payload) returning id $$;`);
  s.migrate(FIX);
  // And the body a later migration leaves, so a rewrite that charges a spent fee again is refused.
  s.play(installNewest('fn_ca_promo_shared_fee_state_live'));
}, 240_000);
afterAll(() => s?.stop());

/** `who` gets 25 then 10; the 25 is unlocked by its own 100 while the 10 stays open. */
const olderPromoPaidWhileNewerIsOpen = (who: string) =>
  s.play(`
    select l_new('${who}'); select l_promo('${who}',25);
    select pg_sleep(0.02); select l_promo('${who}',10);
    select pg_sleep(0.02); select l_fee('${who}',100);
    insert into ca_promo_unlock_receipts(grant_id,step,chips,fees_spent,pool_fees,pool_spent_before)
      select id,'final',remaining,100,100,0 from ca_promo_play_through_grants where user_id=lu('${who}') and amount=25;
    update ca_promo_play_through_grants set closed_at=clock_timestamp(),close_reason='met',remaining=0
     where user_id=lu('${who}') and amount=25;`);
const open = (who: string) =>
  s.play(
    `select coalesce(sum(amount),0) from ca_promo_play_through_grants where user_id=lu('${who}') and closed_at is null;`
  );
const due = (who: string) => s.play(`select fn_ca_promo_unlock_is_due(cl(),lu('${who}'),false);`);

describe('a fee pays for one promo', () => {
  it('fees an earlier promo spent do not make the next one look paid, and nothing is refused', () => {
    olderPromoPaidWhileNewerIsOpen('straddle');
    expect(s.refusal(`select l_settle('straddle');`)).toBeNull();
    expect(due('straddle')).toBe('f');
    expect(Number(open('straddle'))).toBe(10);
  });

  it('the next promo is freed at exactly its own 4x', () => {
    olderPromoPaidWhileNewerIsOpen('exact');
    s.play(`select l_fee('exact',39.99); select l_settle('exact');`);
    expect(Number(open('exact'))).toBe(10);
    s.play(`select l_fee('exact',0.01); select l_settle('exact');`);
    expect(Number(open('exact'))).toBe(0);
    expect(
      Number(
        s.play(`select sum(r.fees_spent) from ca_promo_unlock_receipts r
          join ca_promo_play_through_grants g on g.id=r.grant_id where g.user_id=lu('exact');`)
      )
    ).toBe(140);
  });

  it('a lost promo that spent nothing still adds nothing (owner rule, 2026-12-30)', () => {
    s.play(`
      select l_new('lost'); select l_promo('lost',10); select pg_sleep(0.02); select l_promo('lost',25);
      update ca_promo_play_through_grants set closed_at=clock_timestamp(),close_reason='spent',remaining=0
       where user_id=lu('lost') and amount=25;
      select l_fee('lost',40); select l_settle('lost');`);
    expect(Number(open('lost'))).toBe(0);
  });
});

describe('a sweep that is refused is heard', () => {
  const alerts = () =>
    s.play(`select coalesce(string_agg(status,',' order by id),'none') from heard;`);
  const sweep = (who: string, error: string) =>
    s.play(`insert into ca_promo_profit_sweep_state(club_id,user_id,last_swept_at,last_error)
      values(cl(),lu('${who}'),clock_timestamp(),${error})
      on conflict(club_id,user_id) do update set last_error=excluded.last_error;`);

  it('fires under one problem name, and resolves only when no account is failing', () => {
    sweep('straddle', 'null');
    expect(alerts()).toBe('none');
    sweep('straddle', `'violates check constraint'`);
    sweep('exact', `'violates check constraint'`);
    expect(alerts()).toBe('firing,firing');
    expect(
      s.play(`select distinct payload->>'problem_key', payload->>'target_task_id' from heard;`)
    ).toBe('promo-unlock-sweep-failing|01a09b86-5ba8-7290-8657-1041f13dd3ca');
    sweep('straddle', 'null');
    expect(alerts()).toBe('firing,firing');
    sweep('exact', 'null');
    expect(alerts()).toBe('firing,firing,resolved');
  });
});
