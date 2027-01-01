import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { carriedPast } from '../helpers/laterBodies';
import { functionNow } from '../helpers/newestFunctionText';
import { PromoStory } from '../helpers/promoStory';

/**
 * PROMO LEAK RE-CHECK BEFORE CLOSE & PER-AREA DIAMOND INCIDENT ROUTING (2027-01-01).
 *
 * Verifies on real PostgreSQL:
 * 1. fn_ca_promo_run_scheduled_leak_audit() refuses to auto-resolve PromoUntrackedLeakDetected
 *    when previously flagged ledger_ids only aged out of the 2-hour lookback window, and DOES
 *    auto-resolve once those exact ledger_ids reconcile cleanly.
 * 2. fn_ca_diamond_incident_pages() assigns distinct dedupe keys and metadata->'areas' for
 *    different failing areas (trial_balance vs horse_claims) under DR0:health_critical.
 * 3. smarter_private.ca_owner_money_incident_line() surfaces the failing Diamond area/cause
 *    and active claim PR number in the daily owner money summary.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
const FILE = readdirSync(DIR).find((f) =>
  f.endsWith('_promo_recheck_before_close_and_diamond_area_routing.sql')
)!;
const MIGRATION = readFileSync(resolve(DIR, FILE), 'utf8');
const LEAK_ID = '00000000-0000-4000-8000-000000000099';
const INC_ID = '00000000-0000-4000-8000-000000000077';
const DRIFT_ID = '00000000-0000-4000-8000-000000000088';

describe('promo leak re-check before close and per-area diamond incident routing', () => {
  let db: PromoStory;

  beforeAll(() => {
    db = PromoStory.empty();
    db.play(`
      CREATE SCHEMA IF NOT EXISTS smarter_private;

      CREATE TABLE public.ca_promo_leak_audit_runs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        checked_at timestamptz DEFAULT clock_timestamp(),
        window_since timestamptz,
        leak_count integer,
        total_leak_amount numeric,
        status text,
        sample jsonb
      );
      CREATE TABLE public.operational_alert_events (
        id bigserial PRIMARY KEY,
        source text,
        event_key text,
        alertname text,
        status text,
        severity text,
        payload jsonb DEFAULT '{}'::jsonb
      );
      CREATE TABLE public.test_active_leaks (ledger_id uuid PRIMARY KEY, created_at timestamptz, amount numeric);

      CREATE TABLE public.ca_diamond_incidents (
        id bigserial PRIMARY KEY,
        occurred_at timestamptz DEFAULT now(),
        rule text,
        severity text,
        user_id uuid,
        amount numeric,
        writer text,
        detail jsonb
      );
      CREATE TABLE public.ca_drift_incidents (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        source text,
        classification text,
        severity text,
        dedupe_key text,
        status text DEFAULT 'open',
        discrepancy numeric,
        discrepancy_amount numeric,
        expected_amount numeric,
        actual_amount numeric,
        entity_type text,
        entity_id uuid,
        table_id uuid,
        tournament_id uuid,
        club_id uuid,
        union_id uuid,
        hand_id uuid,
        suspected_cause text,
        metadata jsonb DEFAULT '{}'::jsonb,
        created_at timestamptz DEFAULT now(),
        opened_at timestamptz DEFAULT now(),
        detected_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.ca_incident_file_failures (
        source text, dedupe_key text, classification text, severity text,
        discrepancy numeric, sqlstate text, message text
      );

      CREATE TABLE smarter_private.reliability_incidents (
        id uuid PRIMARY KEY,
        fingerprint text,
        source text,
        title text,
        alertname text,
        status text,
        opened_at timestamptz,
        last_resolved_at timestamptz,
        last_firing_received_at timestamptz,
        scope jsonb DEFAULT '{}'::jsonb,
        latest_evidence jsonb DEFAULT '{}'::jsonb
      );
      CREATE TABLE smarter_private.reliability_alert_members (
        fingerprint text, member_key text, status text, last_firing_at timestamptz
      );
      CREATE TABLE smarter_private.reliability_incident_claims (
        incident_id uuid, agent_session text, branch text, pull_request text,
        claimed_at timestamptz DEFAULT now(), expires_at timestamptz
      );
      CREATE TABLE public.financial_alerts (
        id uuid PRIMARY KEY, source text, message text, context jsonb, created_at timestamptz
      );
      CREATE TABLE public.tables (id uuid PRIMARY KEY, name text, club_id uuid, tournament_id uuid);
      CREATE TABLE public.tournaments (id uuid PRIMARY KEY, name text, club_id uuid);
      CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text, owner_id uuid, union_id uuid);
      CREATE TABLE public.unions (id uuid PRIMARY KEY, owner_id uuid);
      CREATE TABLE public.profiles (id uuid PRIMARY KEY, username text, display_name text, is_horse boolean DEFAULT false);
      CREATE TABLE public.notifications (user_id uuid, type text, title text, message text, link text, action_url text, data jsonb, created_at timestamptz DEFAULT now());
      CREATE FUNCTION smarter_private.reliability_one_line(text, integer) RETURNS text LANGUAGE sql IMMUTABLE AS $$
        SELECT left(btrim(regexp_replace(coalesce($1, ''), '\\s+', ' ', 'g')), $2) $$;

      CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
      CREATE FUNCTION public.fn_ca_promo_recount_unlocks(integer) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ok":true}'::jsonb $$;
      CREATE FUNCTION public.fn_ca_promo_step_failed(text, text, text) RETURNS void LANGUAGE sql AS $$ SELECT NULL $$;
      CREATE FUNCTION public.fn_ca_promo_untracked_leak_check(p_since timestamptz) RETURNS jsonb LANGUAGE sql STABLE AS $$
        SELECT jsonb_build_object(
          'ok', count(*) = 0,
          'leak_count', count(*)::int,
          'leaks', COALESCE(jsonb_agg(jsonb_build_object('ledger_id', ledger_id, 'amount', amount)), '[]'::jsonb)
        )
        FROM public.test_active_leaks
        WHERE created_at >= p_since $$;
      CREATE FUNCTION public.fn_record_operational_alert(
        p_source text, p_key text, p_name text, p_status text, p_sev text, p_payload jsonb
      ) RETURNS void LANGUAGE sql AS $$
        INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload)
        VALUES (p_source, p_key, p_name, p_status, p_sev, p_payload) $$;
      CREATE FUNCTION public.fn_ca_raise_drift_incident(
        p_source text DEFAULT NULL,
        p_classification text DEFAULT NULL,
        p_severity text DEFAULT NULL,
        p_dedupe_key text DEFAULT NULL,
        p_discrepancy numeric DEFAULT NULL,
        p_layer text DEFAULT NULL,
        p_entity_type text DEFAULT NULL,
        p_suspected_cause text DEFAULT NULL,
        p_metadata jsonb DEFAULT '{}'::jsonb
      ) RETURNS void LANGUAGE sql AS $$
        INSERT INTO public.ca_drift_incidents (source, classification, severity, dedupe_key, discrepancy, entity_type, suspected_cause, metadata)
        VALUES (p_source, p_classification, p_severity, p_dedupe_key, p_discrepancy, p_entity_type, p_suspected_cause, p_metadata) $$;

      ${functionNow('fn_ca_promo_run_scheduled_leak_audit', FILE).text};
      ${readFileSync(resolve(__dirname, '../fixtures/diamond-incident-pages-preimage-20270101.sql'), 'utf8')}
      ${readFileSync(resolve(__dirname, '../fixtures/owner-money-line-preimage-20270101.sql'), 'utf8')}

      CREATE TRIGGER trg_test_diamond_pages
        AFTER INSERT ON public.ca_diamond_incidents
        FOR EACH ROW WHEN (NEW.severity = 'critical')
        EXECUTE FUNCTION public.fn_ca_diamond_incident_pages();
    `);
  }, 60_000);

  afterAll(() => db?.stop());

  beforeEach(() => {
    db.play(`
      TRUNCATE public.ca_promo_leak_audit_runs, public.operational_alert_events, public.test_active_leaks,
               public.ca_diamond_incidents, public.ca_drift_incidents,
               smarter_private.reliability_incidents, smarter_private.reliability_incident_claims;
    `);
  });

  it('BEFORE: an aged-out promo leak silently auto-resolves even though the ledger row is still untracked', () => {
    db.play(`
      INSERT INTO public.test_active_leaks VALUES ('${LEAK_ID}', clock_timestamp() - interval '3 hours', 5.00);
      INSERT INTO public.ca_promo_leak_audit_runs (checked_at, window_since, leak_count, total_leak_amount, status, sample)
      VALUES (clock_timestamp() - interval '2 hours', clock_timestamp() - interval '4 hours', 1, 5.00, 'alert',
              jsonb_build_array(jsonb_build_object('ledger_id', '${LEAK_ID}', 'amount', 5.00)));
      INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity)
      VALUES ('promo-leak-watch', 'promo_untracked_leak:active', 'PromoUntrackedLeakDetected', 'firing', 'critical');
    `);
    db.play(`SELECT public.fn_ca_promo_run_scheduled_leak_audit(2);`);
    expect(
      Number(
        db.play(
          `SELECT count(*) FROM public.operational_alert_events WHERE source = 'promo-leak-watch' AND status = 'resolved';`
        )
      )
    ).toBe(1);
  });

  describe('after the migration', () => {
    beforeAll(() => {
      db.play(MIGRATION);
      const wave3 = readdirSync(DIR).find((f) =>
        f.endsWith('_promo_recheck_firing_gate_and_summary_line.sql')
      );
      if (wave3) db.play(readFileSync(resolve(DIR, wave3), 'utf8'));
      for (const fn of ['fn_ca_promo_run_scheduled_leak_audit', 'fn_ca_diamond_incident_pages']) {
        const now = db.play(`SELECT pg_get_functiondef(oid) FROM pg_proc WHERE proname = '${fn}'`);
        const later = carriedPast(wave3 ? wave3.slice(0, 14) : FILE.slice(0, 14), fn, now);
        if (later !== now) db.play(`${later};`);
      }
    });

    it('refuses to auto-resolve PromoUntrackedLeakDetected while previously flagged ledger_ids remain untracked, and resolves once fixed', () => {
      db.play(`
        INSERT INTO public.test_active_leaks VALUES ('${LEAK_ID}', clock_timestamp() - interval '3 hours', 5.00);
        INSERT INTO public.ca_promo_leak_audit_runs (checked_at, window_since, leak_count, total_leak_amount, status, sample)
        VALUES (clock_timestamp() - interval '2 hours', clock_timestamp() - interval '4 hours', 1, 5.00, 'alert',
                jsonb_build_array(jsonb_build_object('ledger_id', '${LEAK_ID}', 'amount', 5.00)));
        INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity)
        VALUES ('promo-leak-watch', 'promo_untracked_leak:active', 'PromoUntrackedLeakDetected', 'firing', 'critical');
      `);
      const blocked = JSON.parse(
        db.play(`SELECT public.fn_ca_promo_run_scheduled_leak_audit(2)::text;`)
      ) as { recheck_still_untracked: number };
      expect(blocked.recheck_still_untracked).toBe(1);
      expect(
        Number(
          db.play(
            `SELECT count(*) FROM public.operational_alert_events WHERE source = 'promo-leak-watch' AND status = 'resolved';`
          )
        )
      ).toBe(0);

      // Once the underlying leak is reconciled, re-check sees 0 and auto-resolves cleanly.
      db.play(`DELETE FROM public.test_active_leaks WHERE ledger_id = '${LEAK_ID}';`);
      const cleared = JSON.parse(
        db.play(`SELECT public.fn_ca_promo_run_scheduled_leak_audit(2)::text;`)
      ) as { recheck_still_untracked: number };
      expect(cleared.recheck_still_untracked).toBe(0);
      expect(
        Number(
          db.play(
            `SELECT count(*) FROM public.operational_alert_events WHERE source = 'promo-leak-watch' AND status = 'resolved';`
          )
        )
      ).toBe(1);
    });

    it('routes distinct DR0:health_critical failing areas to separate dedupe keys with metadata.areas', () => {
      db.play(`
        INSERT INTO public.ca_diamond_incidents (rule, severity, writer, detail) VALUES
          ('DR0:health_critical', 'critical', 'fn_ca_diamond_health_watch',
           '{"areas":1,"detail":[{"area":"horse claims","status":"critical","detail":"119 owed"}]}'::jsonb),
          ('DR0:health_critical', 'critical', 'fn_ca_diamond_health_watch',
           '{"areas":1,"detail":[{"area":"trial balance","status":"critical","detail":"1 account(s) do not reconcile: total (+6.00)."}]}'::jsonb);
      `);
      const rows = JSON.parse(
        db.play(
          `SELECT json_agg(json_build_object('dedupe_key', dedupe_key, 'areas', metadata->>'areas') ORDER BY dedupe_key)::text
             FROM public.ca_drift_incidents;`
        )
      ) as Array<{ dedupe_key: string; areas: string }>;
      expect(rows).toEqual([
        { dedupe_key: 'diamond-rule:DR0:health_critical:horse_claims:1', areas: 'horse_claims' },
        { dedupe_key: 'diamond-rule:DR0:health_critical:trial_balance:1', areas: 'trial_balance' },
      ]);
    });

    it('surfaces the Diamond failing area and active claim PR number in ca_owner_money_incident_line', () => {
      db.play(`
        INSERT INTO public.ca_drift_incidents (id, source, classification, severity, dedupe_key, suspected_cause, metadata)
        VALUES ('${DRIFT_ID}', 'ca_diamond_incidents', 'unknown', 'critical',
                'diamond-rule:DR0:health_critical:trial_balance:1',
                'Diamond rule DR0:health_critical: trial balance: 1 account(s) do not reconcile: total (+6.00).',
                '{"rule":"DR0:health_critical","areas":"trial_balance"}'::jsonb);
        INSERT INTO smarter_private.reliability_incidents (id, fingerprint, source, title, alertname, status, opened_at, latest_evidence)
        VALUES ('${INC_ID}', 'fp-1', 'drift-incidents', 'ca_diamond_incidents (money integrity)', 'ca_diamond_incidents', 'escalated', '2027-01-01 12:35:00+00',
                jsonb_build_object('drift_incident_id', '${DRIFT_ID}'));
        INSERT INTO smarter_private.reliability_incident_claims (incident_id, agent_session, branch, pull_request, expires_at)
        VALUES ('${INC_ID}', 'agy', 'fix/diamond', '#15702', now() + interval '4 hours');
      `);
      const line = db.play(`SELECT smarter_private.ca_owner_money_incident_line('${INC_ID}');`);
      expect(line).toContain('Diamond accounting watch flagged trial_balance');
      expect(line).toContain('An agent is working on it (PR #15702).');

      // PromoUntrackedLeakDetected also renders human-readable summary instead of raw alertname.
      db.play(`
        INSERT INTO smarter_private.reliability_incidents (id, fingerprint, source, title, alertname, status, opened_at, latest_evidence)
        VALUES ('00000000-0000-4000-8000-000000000078', 'fp-2', 'promo-leak-watch',
                'PromoUntrackedLeakDetected (money integrity)', 'PromoUntrackedLeakDetected', 'recovered',
                '2026-12-31 16:35:00+00', '{"labels":{"leak_count":"6","total_leak_amount":"6.51"}}'::jsonb);
      `);
      const promoLine = db.play(
        `SELECT smarter_private.ca_owner_money_incident_line('00000000-0000-4000-8000-000000000078');`
      );
      expect(promoLine).toContain(
        'Promo leak watch flagged 6 untracked promo credit(s) totaling 6.51 chips'
      );
    });

    it('skips the 72h re-check scan on clean hours when no promo-leak-watch alert is firing', () => {
      db.play(`
        INSERT INTO public.test_active_leaks VALUES ('${LEAK_ID}', clock_timestamp() - interval '3 hours', 5.00);
        INSERT INTO public.ca_promo_leak_audit_runs (checked_at, window_since, leak_count, total_leak_amount, status, sample)
        VALUES (clock_timestamp() - interval '2 hours', clock_timestamp() - interval '4 hours', 1, 5.00, 'alert',
                jsonb_build_array(jsonb_build_object('ledger_id', '${LEAK_ID}', 'amount', 5.00)));
      `);
      const res = JSON.parse(
        db.play(`SELECT public.fn_ca_promo_run_scheduled_leak_audit(2)::text;`)
      ) as { recheck_still_untracked: number };
      expect(res.recheck_still_untracked).toBe(0);
    });
  });
});
