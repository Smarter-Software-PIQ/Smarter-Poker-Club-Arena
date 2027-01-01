import { describe, expect, it } from 'vitest';
import { PromoStory } from '../helpers/promoStory';

/**
 * A MONEY CHECK THAT STOPS STARTING IS HEARD (2026-12-30).
 *
 * fn_ca_cron_failure_watch reads runs, so a job that no longer starts has
 * nothing for it to read. The fee, Spin, tournament and promo recount checks
 * were not on ca_guard_inventory either, so removing one raised nothing. The
 * existing hourly guard check now covers both. No job, table or repair is added.
 */
const neighbours = `
create schema cron;
create table cron.job(jobid bigint, jobname text, schedule text, active bool);
create table cron.job_run_details(jobid bigint, status text, start_time timestamptz);
create table ca_guard_inventory(id serial primary key, kind text, object_a text, object_b text, note text, active bool default true);
create table ca_detector_runs(detector text, ran_at timestamptz default clock_timestamp(), detail jsonb);
create table ca_drift_incidents(id int generated always as identity, source text, dedupe_key text, severity text, cause text, metadata jsonb,
  status text default 'open', created_at timestamptz default clock_timestamp(), last_seen_at timestamptz default clock_timestamp(),
  resolved_at timestamptz, resolved_by uuid, closure_basis text, root_cause text, correction_ref text, resolution text);
create function fn_ca_governance_eco_proven(jsonb) returns bool language sql as $$select false$$;
create function fn_ca_raise_drift_incident(a text,b text,c text,d text,e numeric,f numeric,g numeric,h text,i text,j uuid,k uuid,l uuid,
  m uuid,n uuid,o uuid,p uuid,q uuid[],r uuid[],s text,t bool,u jsonb) returns uuid language sql as $$
  insert into ca_drift_incidents(source,dedupe_key,severity,cause,metadata) values(a,d,c,s,u) returning null::uuid $$;
insert into cron.job values
  (1,'rake-bbj-invariant-audit-hourly','9 * * * *',true),
  (2,'reconcile-ledger-integrity-6h','55 */6 * * *',true),
  (3,'rake-law-wide-daily','50 7 * * *',true),
  (4,'promo-principal-product-expiry','5,20,35,50 * * * *',true),
  (5,'ca-alarm-drill-weekly','7 11 * * 1',true),
  (6,'spin_chip_conservation_hourly','49 * * * *',false),
  (7,'unlisted','* * * * *',true);
insert into ca_guard_inventory(kind,object_a) values ('cron','ca-alarm-drill-weekly');
insert into cron.job_run_details
  select j, 'succeeded', now() - (h||' hours')::interval - interval '1 minute'
    from unnest(array[1,2,3,4,7]) j, generate_series(0,72) h
   where j in (1,4,7) or (j=2 and h%6=0) or (j=3 and h%24=0);
`;

describe('a money check that stops starting is heard', () => {
  it('tells a stopped check from a late, new, weekly or healthy one, and closes only when measured clean twice', () => {
    const s = PromoStory.start([], neighbours);
    try {
      s.migrate('_a_money_check_that_stops_starting_is_heard.sql');
      const bad = () =>
        s.play(
          "select coalesce(string_agg(object_a, ',' order by object_a),'none') from fn_ca_guard_integrity_check() where not ok"
        );
      const quiet = (job: number, hours: number) =>
        s.play(
          `delete from cron.job_run_details where jobid=${job} and start_time > now()-interval '${hours} hours'`
        );

      // Only jobs that are really scheduled join the list.
      expect(
        s.play("select string_agg(object_a, ',' order by object_a) from ca_guard_inventory")
      ).toBe(
        'ca-alarm-drill-weekly,promo-principal-product-expiry,rake-bbj-invariant-audit-hourly,rake-law-wide-daily,reconcile-ledger-integrity-6h'
      );
      expect(bad()).toBe('none');
      expect(s.play('select count(*) from ca_drift_incidents')).toBe('0');

      // One or two missed turns are late, not stopped.
      quiet(1, 2);
      quiet(2, 11);
      quiet(3, 40);
      expect(bad()).toBe('none');

      quiet(1, 4);
      expect(bad()).toBe('rake-bbj-invariant-audit-hourly');
      expect(
        s.play(
          "select severity||' '||(metadata->'missing'->0->>'why') from ca_drift_incidents limit 1"
        )
      ).toBe('critical scheduled but no longer starting');
      quiet(2, 14);
      quiet(3, 50);
      expect(bad()).toBe(
        'rake-bbj-invariant-audit-hourly,rake-law-wide-daily,reconcile-ledger-integrity-6h'
      );

      // No history at all: stopped if later jobs have long been running, new otherwise.
      s.play('delete from cron.job_run_details where jobid=4');
      expect(bad()).toContain('promo-principal-product-expiry');
      s.play(
        "insert into cron.job values (9,'brand-new','3 * * * *',true); insert into ca_guard_inventory(kind,object_a) values ('cron','brand-new')"
      );
      expect(bad()).not.toContain('brand-new');

      // Removed and switched off are still heard, as before.
      s.play(
        "update cron.job set active=false where jobid=7; insert into ca_guard_inventory(kind,object_a) values ('cron','unlisted'),('cron','gone')"
      );
      expect(bad()).toContain('gone');
      expect(bad()).toContain('unlisted');

      // Recovery: open while it still fails, closed after two clean runs.
      const open = () => s.play("select count(*) from ca_drift_incidents where status='open'");
      s.play('select fn_ca_resolve_cleared_incidents()');
      expect(Number(open())).toBeGreaterThan(0);
      s.play(`delete from ca_guard_inventory where object_a in ('unlisted','gone');
        insert into cron.job_run_details select j,'succeeded',now() from unnest(array[1,2,3,4]) j`);
      expect(bad()).toBe('none');
      s.play('select fn_ca_resolve_cleared_incidents()');
      expect(Number(open())).toBeGreaterThan(0);
      expect(bad()).toBe('none');
      s.play('select fn_ca_resolve_cleared_incidents()');
      expect(open()).toBe('0');

      for (const role of ['anon', 'authenticated'])
        expect(s.refusal(`set role ${role}; select * from fn_ca_guard_integrity_check()`)).toMatch(
          /permission denied/
        );
    } finally {
      s.stop();
    }
  }, 60000);
});
