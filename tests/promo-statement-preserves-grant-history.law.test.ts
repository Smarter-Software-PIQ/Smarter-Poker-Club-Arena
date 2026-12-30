import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { PromoStory } from './helpers/promoStory';

let s: PromoStory;
const read = (user: string, section: string, at = 'null', page = 0) =>
  JSON.parse(
    s.play(`
 set request.headers='{"x-ca-promo-request":"explicit"}';
 set request.jwt.claim.sub='${user}';
 select fn_ca_promo_statement(cl(),lu('holder'),'${section}',${at},${page});`)
  );

beforeAll(() => {
  s = PromoStory.start(
    [],
    `
 create or replace function auth.uid() returns uuid language sql as $$ select lu(current_setting('request.jwt.claim.sub',true)) $$;
 create function fn_notify_display_name(uuid) returns text language sql as $$ select username from profiles where id=$1 $$;
 create or replace function fn_caller_session_is_live() returns boolean language sql as $$select current_setting('test.revoked',true) is distinct from 'yes'$$;
 create function ca_club_roster_access(uuid,uuid) returns text language sql as $$ select case when auth.uid()=lu('manager') then 'staff' when auth.uid()=lu('agent') then 'downline' else 'identity' end $$;
 create function fn_ca_promo_rules() returns jsonb language sql as $$ select '{"fee_times":4,"payout_day":15}'::jsonb $$;
 create table ca_browser_definer_allowlist(proname text primary key, reason text);
 create table if not exists rake_attributions(player_id uuid,club_id uuid,hand_id uuid,created_at timestamptz,rake_amount numeric);
 create table if not exists accounting_tournament_fee_sources(player_id uuid,club_id uuid,tournament_id uuid,charged_at timestamptz,source_charge_ledger_id uuid,source_entitlement_id uuid,rake_credit numeric);
 create table if not exists ca_promo_unlock_receipts(grant_id uuid,step text,chips numeric,fees_spent numeric,unlocked_at timestamptz);
 create table if not exists tournaments(id uuid primary key,started_at timestamptz);
 create table if not exists tournament_cancellation_receipts(tournament_id uuid);
 create table if not exists tournament_unregistration_receipts(registration_id uuid,user_id uuid,entitlement_ids uuid[]);
 create table if not exists tournament_refund_entitlements(id uuid,registration_id uuid,user_id uuid,tournament_id uuid,charge_category text,source_ledger_id uuid);
 select l_new('holder'),l_new('other'),l_new('manager'),l_new('agent');
 update club_members set role='admin' where user_id=lu('manager');
 select l_promo('holder',3);
 `
  );
  s.migrate('_promo_statement_records_grant_rules_and_dated_custody_events.sql');
  const fix = readFileSync(
    join(
      __dirname,
      '../supabase/migrations/20261230064342_promo_unlock_recount_includes_embedded_tournament_rake.sql'
    ),
    'utf8'
  );
  s.play(
    fix.slice(
      fix.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_promo_statement'),
      fix.indexOf('-- Enforce the existing caller boundary')
    )
  );
  s.play("select l_promo('holder',42);");
}, 30000);
afterAll(() => s?.stop());

it('refuses implicit, foreign and non-staff audit reads', () => {
  expect(s.play("select fn_ca_promo_statement(cl(),lu('holder'),'grants')->>'success';")).toBe(
    'false'
  );
  expect(read('other', 'grants').success).toBe(false);
  expect(read('holder', 'audit').success).toBe(false);
  expect(read('agent', 'grants').success).toBe(true);
  expect(read('agent', 'audit').success).toBe(false);
  expect(read('agent', 'withdrawals').success).toBe(false);
  expect(
    s.play(`set request.headers='{"x-ca-promo-request":"explicit"}'; set request.jwt.claim.sub='manager'; set test.revoked='yes';
     select fn_ca_promo_statement(cl(),lu('holder'),'audit')->>'success';`)
  ).toBe('false');
  expect(read('manager', 'audit').success).toBe(true);
  expect(read('holder', 'grants', 'null', -1).success).toBe(false);
  expect(read('holder', 'grants', "now()+interval '1 day'").success).toBe(false);
  expect(
    s.refusal('set role authenticated; select * from smarter_private.promo_statement_changes;')
  ).toMatch(/permission denied/);
});
it('keeps grant time rules, protects prior amounts and never invents older policy versions', () => {
  const initial = read('holder', 'grants');
  expect(initial.rows).toHaveLength(2);
  expect(initial.rows[0]).toMatchObject({
    amount: 42,
    remaining: 42,
    rules: { fee_times: 4, payout_day: 15 },
  });
  expect(initial.rows[1].rules).toBeNull();
  s.play(`create or replace function fn_ca_promo_rules() returns jsonb language sql as $$ select '{"fee_times":9}'::jsonb $$;
    begin;
    update ca_promo_play_through_grants set remaining=21 where amount=42;
    update ca_promo_play_through_grants set remaining=0,closed_at=now(),closed_by=lu('manager'),close_reason='override',close_note='Reviewed' where amount=42; commit;`);
  expect(read('manager', 'audit').rows[0]).toMatchObject({
    before: 21,
    remaining: 0,
    reason: 'Reviewed',
    actor: 'manager',
  });
  const older = read('manager', 'grants', "'" + initial.as_of + "'");
  expect(older.rows[0]).toMatchObject({ remaining: 42, state: 'open', rules: { fee_times: 4 } });
  expect(older.rows[1].remaining).toBeNull();
  expect(read('holder', 'activity').rows[0]).toMatchObject({
    before: 21,
    remaining: 0,
    state: 'override',
  });
  expect(read('holder', 'grants').rows[0]).toMatchObject({ remaining: 0, state: 'override' });
});
it('keeps simultaneous fees together and partitions pages without double counting', () => {
  s.play(`insert into lab_fees select cl(),lu('holder'),now()-interval '1 microsecond'*n,1 from generate_series(1,51)n;
    insert into lab_fees values(cl(),lu('holder'),now(),0.25),(cl(),lu('holder'),now(),0.5);`);
  const head = read('holder', 'fees');
  expect(head.more).toBe(true);
  const tail = read('holder', 'fees', "'" + head.as_of + "'", 1);
  expect(tail.more).toBe(false);
  expect([...head.rows, ...tail.rows].reduce((sum, r) => sum + r.credit, 0)).toBe(51.75);
});

it('separates cancelled and unstarted entries from real credits', () => {
  s.play(`insert into tournaments values(lt('cancelled'),null),(lt('waiting'),null);
 insert into tournament_cancellation_receipts values(lt('cancelled'));
 insert into accounting_tournament_fee_sources(player_id,club_id,tournament_id,charged_at,source_charge_ledger_id,rake_credit)
 values(lu('holder'),cl(),lt('cancelled'),now(),gen_random_uuid(),5),(lu('holder'),cl(),lt('waiting'),now()-interval '1 microsecond',gen_random_uuid(),3);`);
  const lines = read('holder', 'fees').rows;
  expect(lines[0]).toMatchObject({ state: 'cancelled', credit: 0, amount: 5 });
  expect(lines[1]).toMatchObject({ state: 'not_started', credit: 0, amount: 3 });
});

it('links embedded rake to its charge once even when the receipt clock differs', () => {
  s.play(`begin; set local session_replication_role=replica; insert into tournaments values(lt('spin'),now());
    insert into tournament_refund_entitlements values(lt('ent'),null,lu('holder'),lt('spin'),'entry',lt('charge'));
    insert into ca_promo_event_fee_consumption_receipts values(lt('charge'),lt('ent'),0,0,93,0,cl(),lu('holder'),now()-interval '1 microsecond');
    insert into accounting_tournament_fee_sources values(lu('holder'),cl(),lt('spin'),now(),lt('charge'),lt('ent'),7.44);
    insert into lab_fees values(cl(),lu('holder'),now(),7.44); commit;`);
  const charge = s.play("select lt('charge');");
  const rows = read('holder', 'fees').rows;
  expect(rows.filter((r: { ref: string }) => r.ref === charge)).toEqual([
    expect.objectContaining({ amount: 7.44, credit: 7.44, state: 'qualifying' }),
  ]);
});
