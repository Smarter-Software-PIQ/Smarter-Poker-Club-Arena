import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PromoStory } from '../helpers/promoStory';

const neighbours = `
create function auth.role() returns text language sql as $$select current_setting('request.jwt.claim.role',true)$$;
create function fn_ca_can_view_drift_console() returns boolean language sql as $$select auth.role() = 'service_role'$$;
create function fn_is_platform_admin() returns boolean language sql as $$select false$$;
create table ca_incident_recipients(user_id uuid, active bool,scope text);
create table ca_gate_runs(run_at timestamptz,pass bool,window_hours int,failing text[],result jsonb);
create table ca_supply_snapshots(taken_at timestamptz, unexplained numeric,total numeric,cert_wallets numeric,leaderboard_liability numeric);
create table ca_diamond_snapshots(taken_at timestamptz, unexplained numeric,total numeric);
create table ca_drift_incidents(status text,severity text,deadline_at timestamptz,classification text,detected_at timestamptz,dedupe_key text);
create table financial_alerts(created_at timestamptz default now(),severity text,source text,message text,context jsonb,resolved bool default false,resolved_at timestamptz,resolution text);
create table ca_ledger_write_failures(occurred_at timestamptz);
create table ca_settlements(id uuid,state text,updated_at timestamptz);
create table ca_guard_inventory(id int,active bool, kind text, object_a text);
create schema cron;
create table cron.job(jobname text,active bool);
create table declarations(name text, ref text, body text);
create function fn_ca_declare_guard_redefinition(text,text) returns text language sql as $$
  insert into declarations values($1,$2,pg_get_functiondef(('public.'||$1||'(integer)')::regprocedure)) returning name
$$;
create table chain(checked int,breaks int);
create function fn_ca_verify_ledger_chain(integer) returns setof chain language sql as $$select * from chain$$;
create function fn_ca_money_rpc_drift() returns setof int language sql as $$select 1 where false$$;
create function fn_bbj_meter_read_moved_pools() returns jsonb language sql as $$select '{}'::jsonb$$;
create table ca_rake_rules(id int,bbj_min_players_dealt int,bbj_ineligible_variants text[]);
insert into ca_rake_rules values (1,3,array['plo6','short_deck']);
create table findings(check_name text,violations bigint default 0,detail jsonb default '{"private":true}');
insert into findings(check_name) values ('I1_drop_under_3_dealt'),
('I2_drop_on_ineligible_variant'),
('I3_deductions_exceed_pot'),
('I4_eligible_flop_no_drop'),
('I5_drop_not_banked_to_pool'),
('I6_ledger_not_reconciled'),
('I7_raked_hand_never_banked'),
('I8_rake_banked_late'),
('I9_rake_owed_by_a_pending_envelope');
create function fn_rake_bbj_invariants(integer) returns setof findings language sql as $$select * from findings$$;
`;

describe('Financial integrity evidence', () => {
  it('requires all receipts before clearing and only exposes aggregate counts to global reviewers', () => {
    const s = PromoStory.start([], neighbours);
    try {
      s.migrate('financial_integrity_dashboard_verifies_audit_evidence_and_ch.sql');
      s.migrate('require_real_chain_and_supply_evidence_at_burnin.sql');
      expect(
        s.play(
          "select count(*) from declarations where name='fn_ca_midway_burnin_gate' and ref like 'migration 20261230173746%' and body like '%v_chain.checked > 0%'"
        )
      ).toBe('1');
      expect(s.refusal('select fn_ca_gate_panel()')).toContain('reviewer required');
      expect(s.refusal('set role authenticated; select fn_rake_bbj_audit(2)')).toContain(
        'permission denied'
      );
      expect(
        s.refusal('set role authenticated; select * from smarter_private.ca_fee_audit_latest')
      ).toContain('permission denied');
      const read = () =>
        JSON.parse(s.play("set request.jwt.claim.role='service_role';select fn_ca_gate_panel()"));
      expect(read().fee_audit).toBeNull();
      s.play(
        "update findings set violations=1 where check_name like 'I7%'; select fn_rake_bbj_audit(2)"
      );
      expect(read().fee_audit.counts.I7_raked_hand_never_banked).toBe(1);
      expect(JSON.stringify(read())).not.toContain('private');
      expect(s.refusal('begin; delete from ca_rake_rules; select fn_rake_bbj_audit(2)')).toContain(
        'missing jackpot eligibility rules'
      );
      for (const change of [
        "delete from findings where check_name like 'I1%'",
        'update findings set violations=null',
        'update findings set violations=-1',
        "update findings set check_name='I2_drop_on_ineligible_variant' where check_name like 'I1%'",
      ]) {
        expect(s.refusal('begin; ' + change + ';select fn_rake_bbj_audit(2)')).toContain(
          'incomplete rake audit evidence'
        );
      }
      s.play('update findings set violations=0; select fn_rake_bbj_audit(1)');
      expect(s.play('select count(*) from financial_alerts where not resolved')).toBe('1');
      expect(read().fee_audit.counts.I7_raked_hand_never_banked).toBe(1);
      s.play('select fn_rake_bbj_audit(2)');
      expect(s.play('select count(*) from financial_alerts where not resolved')).toBe('0');
      expect(read().fee_audit.counts.I7_raked_hand_never_banked).toBe(0);
      for (const code of ['40P01', '40001', '55P03', '57014']) {
        expect(
          s.refusal(`begin; update findings set violations=1;
          create or replace function fn_bbj_meter_read_moved_pools() returns jsonb language plpgsql as $$
          begin raise exception 'meter interrupted' using errcode='${code}'; end $$;
          select fn_rake_bbj_audit(2)`)
        ).toContain('meter interrupted');
        expect(read().fee_audit.counts.I7_raked_hand_never_banked).toBe(0);
      }
      const gate = () => JSON.parse(s.play('select fn_ca_midway_burnin_gate(24)'));
      expect(gate().checks.ledger_chain_clean.pass).toBe(false);
      expect(gate().checks.last_supply_snapshot_explained.pass).toBe(false);
      s.play(
        "insert into chain values(1,0); insert into ca_supply_snapshots values(now()-interval '3 hours',0,0,0,0)"
      );
      expect(gate().pass).toBe(false);
      s.play('update ca_supply_snapshots set taken_at=now()');
      expect(gate().pass).toBe(true);
      s.play(
        "insert into ca_drift_incidents(status,severity,deadline_at) values('open','critical',now()-interval '1 minute')"
      );
      expect(read().overdue_criticals).toBe(1);
      expect(gate().pass).toBe(false);

      // Proven false alarms are shown apart, and the gate still fails on them.
      const dir = join(__dirname, '../../supabase/migrations');
      const file = readdirSync(dir).find((f) =>
        f.endsWith('_a_promo_recount_rule_gap_is_not_a_money_loss.sql')
      )!;
      const sql = readFileSync(join(dir, file), 'utf8');
      const start = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_midway_burnin_gate(');
      s.play(sql.slice(start, sql.indexOf('$function$;', start) + '$function$;'.length));
      s.play(`truncate ca_drift_incidents;
        alter table ca_drift_incidents add source text, add closure_basis text, add auto_repair_status text,
          add root_cause text, add correction_ref text;
        create schema supabase_migrations;
        create table supabase_migrations.schema_migrations(version text, statements text[]);
        insert into supabase_migrations.schema_migrations values
          ('20261230064342', array['CREATE OR REPLACE FUNCTION public.fn_ca_promo_recount_unlocks(p int)']),
          ('20261230064343', array['CREATE OR REPLACE FUNCTION public.fn_ca_promo_recount_unlocks(p int)',
                                   'CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_events(p int)']),
          ('20261230064344', array['CREATE OR REPLACE FUNCTION public.fn_something_else(p int)']);`);
      const criticals = () => gate().checks.no_new_criticals_in_window;
      const alarm = (over: Record<string, string> = {}) => {
        const row = {
          status: 'resolved',
          source: 'promo_job:unlock_recount',
          closure_basis: 'verified_remeasured',
          auto_repair_status: 'not_applicable',
          root_cause: 'The recount left out a fee',
          correction_ref: 'migration 20261230064342 the recount counts it',
          ...over,
        };
        s.play(`insert into ca_drift_incidents(severity,detected_at,${Object.keys(row).join(',')})
          values('critical',now(),${Object.values(row)
            .map((v) => (v === '' ? 'null' : `'${v}'`))
            .join(',')});`);
      };
      expect(gate().pass).toBe(true);
      expect(criticals()).toEqual({ pass: true, value: 0, proven_false: 0 });
      alarm();
      expect(criticals()).toEqual({ pass: false, value: 1, proven_false: 1 });
      expect(gate().pass).toBe(false);
      // Each of these is only a claim, so none of them is proven.
      const unproven: Record<string, string>[] = [
        { status: 'open' },
        { source: 'ledger_invariant.refused' },
        { closure_basis: 'operator' },
        { closure_basis: 'aged_out_unverified' },
        { closure_basis: '' },
        { auto_repair_status: 'manual_needed' },
        { root_cause: '' },
        { correction_ref: 'verified: false alarm' },
        { correction_ref: 'migration 20261230999999 never installed' },
        { correction_ref: 'migration 20261230064343 changed the unlock code too' },
        { correction_ref: 'migration 20261230064344 never touched the recount' },
      ];
      for (const over of unproven) alarm(over);
      expect(criticals()).toEqual({
        pass: false,
        value: 1 + unproven.length,
        proven_false: 1,
      });
    } finally {
      s.stop();
    }
  }, 60000);
});
