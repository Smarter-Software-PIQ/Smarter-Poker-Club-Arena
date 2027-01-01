/** A closed grant is insufficient evidence that the cashier will accept a request.
 * Exercise the actual daytime notice writer, including its uniqueness constraint,
 * against the same fee receipts and limits that determine the member summary. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { memberPromoStory } from './helpers/memberPromoStory';
import type { PromoStory } from './helpers/promoStory';

let s: PromoStory, body: string;
beforeAll(() => {
  s = memberPromoStory();
  s.migrate('_notify_members_once_per_promo_status_milestone_on_fee_snapsh.sql');
  s.play(`update ca_promo_only_policy set profit_inactivity_counts_from=now()-interval '1 day';`);
  body = s.play(
    "select pg_get_functiondef('public.fn_ca_promo_send_rule_notices(integer)'::regprocedure);"
  );
}, 240000);
afterAll(() => s?.stop());
const job = (hour = 12) => {
  const definition = body.replace(
    "v_local timestamp := v_now AT TIME ZONE 'America/Chicago';",
    `v_local timestamp := date_trunc('day',v_now AT TIME ZONE 'America/Chicago')+interval '${hour} hours';`
  );
  expect(definition).not.toBe(body);
  return s.play(definition + ';select fn_ca_promo_send_rule_notices(50);');
};
const notices = (name: string) =>
  s
    .play(
      `select kind from ca_promo_rule_notices where user_id=lu('${name}') and (kind like 'fees_%' or kind in ('account_age','can_cash_out')) order by kind;`
    )
    .split('\n')
    .filter(Boolean);
const fee = (name: string, value: number) =>
  s.play(
    `select l_fee('${name}',${value}); select l_settle('${name}'); select fn_ca_promo_fee_state_refresh(cl(),lu('${name}'));`
  );
const grant = (name: string, age = 30) =>
  s.play(`select l_new('${name}',${age});select l_promo('${name}',60);`);
it('sends each crossed mark once, never during quiet hours, and keeps 100% distinct from payout', () => {
  grant('advance');
  fee('advance', 59.99);
  job();
  expect(notices('advance')).toEqual([]);
  fee('advance', 0.01);
  expect(job(20)).toContain('night');
  expect(notices('advance')).toEqual([]);
  job();
  job();
  expect(notices('advance')).toEqual(['fees_25']);
  fee('advance', 60);
  job();
  job();
  expect(notices('advance')).toEqual(['fees_25', 'fees_50']);
  fee('advance', 60);
  job();
  job();
  expect(notices('advance')).toEqual(['fees_25', 'fees_50', 'fees_75']);
  fee('advance', 60);
  job();
  job();
  expect(notices('advance')).toEqual(['can_cash_out', 'fees_25', 'fees_50', 'fees_75']);
});
it('reports only the highest mark after a jump and ignores a stale snapshot after another grant', () => {
  grant('jump');
  fee('jump', 190);
  job();
  job();
  expect(notices('jump')).toEqual(['fees_75']);
  grant('stale');
  fee('stale', 190);
  s.play("select l_promo('stale',200);");
  job();
  expect(notices('stale')).toEqual([]);
});
it('reports account age once when the fees are still pending, without promising a cashout', () => {
  grant('age', 13);
  s.play("delete from ca_promo_fee_state_cache where user_id=lu('age');");
  job();
  expect(notices('age')).toEqual([]);
  s.play("update profiles set created_at=now()-interval '14 days 2 hours' where id=lu('age');");
  job();
  job();
  expect(notices('age')).toEqual(['account_age']);
  expect(
    s.play(
      `select message from notifications where user_id=lu('age') and data->>'milestone'='account_age';`
    )
  ).toContain('240.00 in fees remain');
});
it('withholds ready notices on a pending cashout or a missing cashier, and excludes inactive accounts', () => {
  grant('asked');
  fee('asked', 240);
  s.play("select d_ask('asked',60);");
  grant('missing');
  fee('missing', 240);
  s.play("update club_members set agent_id=lu('missing') where user_id=lu('missing');");
  grant('inactive');
  fee('inactive', 120);
  s.play("update club_members set is_active=false where user_id=lu('inactive');");
  job();
  expect(notices('asked')).toEqual([]);
  expect(notices('missing')).toEqual([]);
  expect(notices('inactive')).toEqual([]);
  expect(
    s.play(
      "select has_function_privilege('authenticated','public.fn_ca_promo_send_rule_notices(integer)','execute');"
    )
  ).toBe('f');
});
