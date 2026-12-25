/**
 * Real PostgreSQL 17 behavioral proofs for migration
 * 20261216170723_money_integrity_accounting_timeouts_and_disposal_alerts.sql:
 *   1. detect_multi_account_v3: staff_devices scoped to window_devices yields
 *      exact parity (excludes staff-shared devices, catches player-shared devices,
 *      respects exemptions, enforces statement_timeout=18s).
 *   2. sp_prune_horse_hand_review_receipts: bounded candidate window (LIMIT 5000)
 *      before NOT EXISTS deletes at most 2,000 orphaned >32d receipts, preserves
 *      <=32d receipts and receipts whose horse_hand_reviews row still exists.
 *   3. fn_resolve_settled_financial_alerts Class 4B: resolves disposed zero-chip
 *      refused hand alerts, upgrades aged_out_unverified ca_drift_incidents twins
 *      to verified_remeasured, and refuses any alert with a commit, hand_history,
 *      handoff, active permit, non-zero credit, or non-allowlisted disposal kind.
 *   4. fn_ca_financial_alert_to_incident: classifies rolled_back exact-seat-
 *      generation-missing postHandTasks.hand_history_failed alerts as 'warning'
 *      while keeping stack_mismatch and transport failures as 'critical'.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

const ROOT = resolve(__dirname, '../..');
const MIG_SQL = readFileSync(
  join(
    ROOT,
    'supabase/migrations/20261216170723_money_integrity_accounting_timeouts_and_disposal_alerts.sql'
  ),
  'utf8'
);

const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));

let scratch = '';
let socketDir = '';
let started = false;
const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

function psql(sql: string) {
  const r = spawnSync(
    `${PG_BIN}/psql`,
    [
      '-X',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-h',
      socketDir,
      '-p',
      SCRATCH_POSTGRES_PORT,
      '-U',
      'postgres',
      '-d',
      'postgres',
    ],
    { input: sql, encoding: 'utf8', env }
  );
  if (r.status !== 0) {
    throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  }
  return r.stdout.trim();
}

function extractFunction(sigPrefix: string): string {
  const idx = MIG_SQL.indexOf(`CREATE OR REPLACE FUNCTION ${sigPrefix}`);
  expect(idx, `missing CREATE OR REPLACE FUNCTION ${sigPrefix}`).toBeGreaterThan(-1);
  const end = MIG_SQL.indexOf('$function$;', idx);
  expect(end).toBeGreaterThan(idx);
  return MIG_SQL.slice(idx, end + '$function$;'.length);
}

function extractDoBlock(tag: string): string {
  const open = `DO $${tag}$`;
  const close = `END $${tag}$;`;
  const idx = MIG_SQL.indexOf(open);
  expect(idx, `missing ${open}`).toBeGreaterThan(-1);
  const end = MIG_SQL.indexOf(close, idx);
  expect(end).toBeGreaterThan(idx);
  return MIG_SQL.slice(idx, end + close.length);
}

beforeAll(() => {
  if (!PG_BIN) {
    throw new Error(
      'PostgreSQL binaries required for moneyIntegrityAccountingTimeoutsAndDisposalAlerts.pg.test.ts'
    );
  }
  scratch = mkdtempSync(join(tmpdir(), 'ca-mi-20261216-'));
  socketDir = scratchPostgresSocket();
  const serverLog = join(scratch, 'pg.log');
  execFileSync(
    `${PG_BIN}/initdb`,
    ['-D', join(scratch, 'd'), '-U', 'postgres', '-A', 'trust', '--no-locale'],
    { env, stdio: 'pipe' }
  );
  showServerLogWhenStartFails(serverLog, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      [
        '-D',
        join(scratch, 'd'),
        '-l',
        serverLog,
        '-o',
        scratchPostgresListenOptions(socketDir),
        '-w',
        'start',
      ],
      { env, stdio: 'pipe' }
    )
  );
  started = true;

  psql(`
    CREATE SCHEMA smarter_private;
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN;

    CREATE TABLE public.action_audit_logs (
      user_id uuid, ip_address text, created_at timestamptz NOT NULL
    );
    CREATE TABLE public.anti_cheat_device_sightings (
      user_id uuid NOT NULL, device_id text NOT NULL, ip text, last_seen timestamptz NOT NULL
    );
    CREATE TABLE public.anti_cheat_exemptions (
      player_id uuid NOT NULL, flag_type text NOT NULL
    );
    CREATE TABLE public.anti_cheat_shared_ip_ranges (cidr cidr NOT NULL);
    CREATE TABLE public.hand_history (
      table_id uuid, hand_number bigint, players jsonb DEFAULT '[]'::jsonb, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.hand_atomic_commits (
      hand_id uuid PRIMARY KEY, table_id uuid, hand_number bigint,
      payload_hash text, post_commit_request_hash text, post_commit_payload_hash text,
      post_commit_payload jsonb, post_commit_completed_at timestamptz, post_commit_result jsonb,
      committed_at timestamptz DEFAULT now()
    );
    CREATE TABLE smarter_private.hand_submission_disposals (
      table_id uuid NOT NULL, hand_number bigint NOT NULL, submission_id uuid NOT NULL UNIQUE,
      receipt_id uuid, witness_hand_number bigint, reason text, expected jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (table_id, hand_number)
    );
    CREATE TABLE smarter_private.hand_submission_handoffs (submission_id uuid PRIMARY KEY);
    CREATE TABLE smarter_private.f06_hand_permits (
      table_id uuid NOT NULL, hand_number bigint NOT NULL, state text NOT NULL
    );
    CREATE TABLE public.financial_alerts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      source text NOT NULL,
      severity text NOT NULL DEFAULT 'critical',
      message text NOT NULL DEFAULT '',
      context jsonb DEFAULT '{}'::jsonb,
      resolved boolean DEFAULT false,
      resolved_at timestamptz,
      resolution text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.ca_drift_incidents (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      source text NOT NULL,
      severity text NOT NULL,
      status text NOT NULL DEFAULT 'open',
      closure_basis text,
      root_cause text,
      correction_ref text,
      resolution text,
      dedupe_key text,
      suspected_cause text,
      occurrences integer DEFAULT 1,
      resolved_at timestamptz,
      metadata jsonb DEFAULT '{}'::jsonb
    );
    CREATE TABLE public.ca_incident_events (
      id bigserial PRIMARY KEY, incident_id uuid, at timestamptz, kind text, actor_label text, detail jsonb
    );
    CREATE TABLE public.horse_hand_review_receipts (
      hand_id uuid NOT NULL, horse_user_id uuid NOT NULL, rollup_day date NOT NULL,
      PRIMARY KEY (hand_id, horse_user_id)
    );
    CREATE TABLE public.horse_hand_reviews (
      hand_id uuid NOT NULL, horse_user_id uuid NOT NULL,
      PRIMARY KEY (hand_id, horse_user_id)
    );

    CREATE OR REPLACE FUNCTION public.fn_anti_cheat_never_flag(p_uid uuid) RETURNS boolean
      LANGUAGE sql STABLE AS $$
        SELECT p_uid = 'aaaaaaaa-0000-0000-0000-000000000001'::uuid;
      $$;
    CREATE OR REPLACE FUNCTION public.fn_ca_declare_guard_redefinition(p_fn text, p_reason text) RETURNS void
      LANGUAGE plpgsql AS $$ BEGIN NULL; END $$;
    CREATE OR REPLACE FUNCTION public.fn_ca_normalize_alert_text(t text) RETURNS text
      LANGUAGE sql IMMUTABLE AS $$ SELECT lower(coalesce(t, '')); $$;
    CREATE OR REPLACE FUNCTION public.fn_ca_stable_dedupe_key(t text) RETURNS text
      LANGUAGE sql IMMUTABLE AS $$ SELECT coalesce(t, ''); $$;
    CREATE OR REPLACE FUNCTION public.fn_ca_is_cert_account(u uuid) RETURNS boolean
      LANGUAGE sql IMMUTABLE AS $$ SELECT false; $$;
    CREATE OR REPLACE FUNCTION public.fn_ca_raise_drift_incident(
      p_source text, p_classification text, p_severity text, p_dedupe_key text,
      p_discrepancy numeric, p_layer text, p_club_id uuid, p_tournament_id uuid,
      p_table_id uuid, p_suspected_cause text, p_metadata jsonb
    ) RETURNS void LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO public.ca_drift_incidents (source, severity, dedupe_key, suspected_cause, metadata)
      VALUES (p_source, p_severity, p_dedupe_key, p_suspected_cause, p_metadata);
    END $$;

    ${extractFunction('public.detect_multi_account_v3(')}
    ${extractFunction('public.sp_prune_horse_hand_review_receipts()')}
  `);
});

afterAll(() => {
  if (started) {
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], {
      env,
      stdio: 'pipe',
    });
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socketDir) rmSync(socketDir, { recursive: true, force: true });
});

describe('PostgreSQL 17 behavioral proofs for 20261216170723', () => {
  it('detect_multi_account_v3 excludes staff-shared devices via window_devices and flags player-shared devices', () => {
    const out = psql(`
      INSERT INTO public.anti_cheat_device_sightings (user_id, device_id, ip, last_seen) VALUES
        -- Staff user seen 60 days ago on dev-staff; two players share dev-staff inside window -> must be excluded!
        ('aaaaaaaa-0000-0000-0000-000000000001', 'dev-staff', '198.51.100.1', now() - interval '60 days'),
        ('bbbbbbbb-0000-0000-0000-000000000001', 'dev-staff', '198.51.100.2', now() - interval '1 hour'),
        ('bbbbbbbb-0000-0000-0000-000000000002', 'dev-staff', '198.51.100.3', now() - interval '1 hour'),
        -- Two normal players sharing dev-bad inside window with a shared hand -> must flag critical!
        ('cccccccc-0000-0000-0000-000000000001', 'dev-bad', '203.0.113.10', now() - interval '2 hours'),
        ('cccccccc-0000-0000-0000-000000000002', 'dev-bad', '203.0.113.11', now() - interval '2 hours');
      INSERT INTO public.hand_history (table_id, hand_number, players, created_at) VALUES (
        gen_random_uuid(), 9001,
        '[{"userId":"cccccccc-0000-0000-0000-000000000001"},{"userId":"cccccccc-0000-0000-0000-000000000002"}]'::jsonb,
        now() - interval '2 hours'
      );
      SELECT jsonb_agg(to_jsonb(r) ORDER BY r.user_a)
        FROM public.detect_multi_account_v3(now() - interval '24 hours', now()) r;
    `);
    const rows = JSON.parse(out);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_a: 'cccccccc-0000-0000-0000-000000000001',
      user_b: 'cccccccc-0000-0000-0000-000000000002',
      severity: 'critical',
      shared_devices: 1,
      shared_hands: 1,
    });
    const cfg = psql(
      "SELECT array_to_string(proconfig, ',') FROM pg_proc WHERE oid = 'public.detect_multi_account_v3(timestamptz,timestamptz)'::regprocedure;"
    );
    expect(cfg).toContain('statement_timeout=18s');
  });

  it('sp_prune_horse_hand_review_receipts deletes only orphaned >32d receipts and caps each call at 2000', () => {
    const out = psql(`
      -- 2,100 orphaned >32d receipts -> first call deletes 2000, second deletes 100
      INSERT INTO public.horse_hand_review_receipts (hand_id, horse_user_id, rollup_day)
      SELECT gen_random_uuid(), 'dddddddd-0000-0000-0000-000000000001'::uuid, (now() AT TIME ZONE 'UTC')::date - 40
        FROM generate_series(1, 2100);
      -- 1 retained >32d receipt (has matching horse_hand_reviews row) -> MUST stay
      INSERT INTO public.horse_hand_reviews (hand_id, horse_user_id)
      VALUES ('eeeeeeee-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-000000000001');
      INSERT INTO public.horse_hand_review_receipts (hand_id, horse_user_id, rollup_day)
      VALUES ('eeeeeeee-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-000000000001', (now() AT TIME ZONE 'UTC')::date - 50);
      -- 1 recent 32d receipt (not < UTC-32) -> MUST stay
      INSERT INTO public.horse_hand_review_receipts (hand_id, horse_user_id, rollup_day)
      VALUES ('eeeeeeee-0000-0000-0000-000000000002', 'dddddddd-0000-0000-0000-000000000001', (now() AT TIME ZONE 'UTC')::date - 32);

      SELECT public.sp_prune_horse_hand_review_receipts() AS first_del;
      SELECT public.sp_prune_horse_hand_review_receipts() AS second_del;
      SELECT public.sp_prune_horse_hand_review_receipts() AS third_del;
      SELECT count(*) AS remaining FROM public.horse_hand_review_receipts;
    `);
    const [first, second, third, remaining] = out.split('\n').map(Number);
    expect({ first, second, third, remaining }).toEqual({
      first: 2000,
      second: 100,
      third: 0,
      remaining: 2,
    });
  });

  it('Class 4B closes disposed zero-chip alerts, upgrades aged_out_unverified twins, and refuses alerts with live artifacts', () => {
    // Load minimal pre-patch skeleton of fn_resolve_settled_financial_alerts containing the exact 5 anchors,
    // apply the migration's exact DO $patch_resolve_alerts$ block, and exercise Class 4B end-to-end.
    const patchBlock = extractDoBlock('patch_resolve_alerts');
    const out = psql(`
      CREATE OR REPLACE FUNCTION smarter_private.financial_alerts_proven_over(p_apply boolean, p_limit integer)
        RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb; $$;
      CREATE OR REPLACE FUNCTION public.fn_resolve_settled_financial_alerts(p_apply boolean DEFAULT false, p_limit integer DEFAULT 5000)
        RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
      AS $function$
DECLARE
  v_paid integer := 0; v_overpaid integer := 0; v_settled integer := 0; v_released integer := 0;
  v_rel_ids uuid[] := '{}'; v_ops integer := 0; v_fin integer := 0; v_unk integer := 0;
  v_drift integer := 0; v_receipted integer := 0; v_receipted_ids uuid[] := '{}';
  v_operational integer := 0;
  v_cron_twins integer := 0;
  v_proven_over jsonb;
BEGIN
  v_released := COALESCE(array_length(v_rel_ids, 1), 0);

  -- CLASS 5: a tournament operational alarm whose condition has ended. A
  -- Preserves Tournament.satellite_qualifiers_refused_repeatedly / tournament.real_time_payout_refused / tournament_satellite_settlements.
  IF p_apply THEN
    WITH changed AS (SELECT NULL::uuid AS id WHERE false)
    SELECT COALESCE(array_agg(id), '{}') INTO v_rel_ids FROM changed;
    v_released := COALESCE(array_length(v_rel_ids, 1), 0);
  END IF;

  SELECT COALESCE(array_agg(proof.id), '{}') INTO v_receipted_ids FROM (SELECT NULL::uuid AS id WHERE false) proof;
  v_proven_over := smarter_private.financial_alerts_proven_over(p_apply, p_limit);

  RETURN jsonb_build_object(
    'ok', true,
    'refused_hand_released', v_released,
    'tournament_condition_ended', v_ops,
    'total', v_paid + v_overpaid + v_settled + v_released + v_ops + v_fin + v_unk + v_drift + v_receipted + v_operational,
    'still_unresolved', (SELECT count(*) FROM public.financial_alerts WHERE resolved IS NOT TRUE)
  );
END;
$function$;

      ${patchBlock}

      -- 1. Valid disposed zero-chip cashout-race alert + aged_out_unverified twin -> MUST resolve & upgrade
      INSERT INTO smarter_private.hand_submission_disposals (table_id, hand_number, submission_id, receipt_id, witness_hand_number, reason, expected) VALUES
        ('11111111-1111-1111-1111-111111111111', 62659694, '1dca154e-5205-4581-93bc-f8f4f0d04419', 'b4f11b4a-33bc-4ffc-b644-178d729ba985', 62659694, 'disposed', '{"kind":"request_can_never_apply","disposed_at":"2026-12-15T19:44:38Z"}'::jsonb),
        -- 2. Has a live hand_history row -> MUST NOT resolve
        ('22222222-2222-2222-2222-222222222222', 62659695, '2dca154e-5205-4581-93bc-f8f4f0d04419', 'b4f11b4a-33bc-4ffc-b644-178d729ba986', 62659695, 'bad', '{"kind":"refused_cashout_race_seat_generation_missing","credit":0}'::jsonb),
        -- 3. Non-zero credit -> MUST NOT resolve
        ('33333333-3333-3333-3333-333333333333', 62659696, '3dca154e-5205-4581-93bc-f8f4f0d04419', 'b4f11b4a-33bc-4ffc-b644-178d729ba987', 62659696, 'credited', '{"kind":"refused_cashout_race_seat_generation_missing","credit":50}'::jsonb),
        -- 4. Unknown disposal kind -> MUST NOT resolve
        ('44444444-4444-4444-4444-444444444444', 62659697, '4dca154e-5205-4581-93bc-f8f4f0d04419', 'b4f11b4a-33bc-4ffc-b644-178d729ba988', 62659697, 'unknown', '{"kind":"some_other_kind","credit":0}'::jsonb);

      INSERT INTO public.hand_history (table_id, hand_number) VALUES ('22222222-2222-2222-2222-222222222222', 62659695);

      INSERT INTO public.financial_alerts (id, source, context) VALUES
        ('cb780aa5-9f5c-4310-9c65-0d0ff9961c0d', 'postHandTasks.hand_history_failed',
         '{"channel":"server_rpc","table_id":"11111111-1111-1111-1111-111111111111","hand_number":62659694,"hand_request_identity_v1":{"version":1,"table_id":"11111111-1111-1111-1111-111111111111","hand_id":"1dca154e-5205-4581-93bc-f8f4f0d04419","hand_number":62659694,"post_commit_required":true}}'::jsonb),
        ('fa7fa493-e03c-45eb-9e49-a4d883f3d098', 'ServerTableEngine.authoritative_hand_semantic_refusal',
         '{"channel":"server_rpc","table_id":"11111111-1111-1111-1111-111111111111","hand_number":62659694,"hand_request_identity_v1":{"version":1,"table_id":"11111111-1111-1111-1111-111111111111","hand_id":"1dca154e-5205-4581-93bc-f8f4f0d04419","hand_number":62659694,"post_commit_required":true}}'::jsonb),
        ('00000000-0000-0000-0000-000000000002', 'postHandTasks.hand_history_failed',
         '{"channel":"server_rpc","table_id":"22222222-2222-2222-2222-222222222222","hand_number":62659695,"hand_request_identity_v1":{"version":1,"table_id":"22222222-2222-2222-2222-222222222222","hand_id":"2dca154e-5205-4581-93bc-f8f4f0d04419","hand_number":62659695,"post_commit_required":true}}'::jsonb),
        ('00000000-0000-0000-0000-000000000003', 'postHandTasks.hand_history_failed',
         '{"channel":"server_rpc","table_id":"33333333-3333-3333-3333-333333333333","hand_number":62659696,"hand_request_identity_v1":{"version":1,"table_id":"33333333-3333-3333-3333-333333333333","hand_id":"3dca154e-5205-4581-93bc-f8f4f0d04419","hand_number":62659696,"post_commit_required":true}}'::jsonb),
        ('00000000-0000-0000-0000-000000000004', 'postHandTasks.hand_history_failed',
         '{"channel":"server_rpc","table_id":"44444444-4444-4444-4444-444444444444","hand_number":62659697,"hand_request_identity_v1":{"version":1,"table_id":"44444444-4444-4444-4444-444444444444","hand_id":"4dca154e-5205-4581-93bc-f8f4f0d04419","hand_number":62659697,"post_commit_required":true}}'::jsonb);

      INSERT INTO public.ca_drift_incidents (id, source, severity, status, closure_basis, metadata) VALUES
        ('9fdcd72e-32d9-48a4-8aed-0126d8e4e65f', 'financial_alerts:postHandTasks.hand_history_failed', 'critical', 'resolved', 'aged_out_unverified',
         '{"alert_id":"cb780aa5-9f5c-4310-9c65-0d0ff9961c0d"}'::jsonb);

      SELECT public.fn_resolve_settled_financial_alerts(false, 100);
      SELECT public.fn_resolve_settled_financial_alerts(true, 100);
      SELECT coalesce(jsonb_agg(id ORDER BY id), '[]'::jsonb) FROM public.financial_alerts WHERE resolved IS TRUE;
      SELECT closure_basis FROM public.ca_drift_incidents WHERE id = '9fdcd72e-32d9-48a4-8aed-0126d8e4e65f';
    `);
    const [previewRaw, applyRaw, resolvedRaw, twinBasis] = out.split('\n');
    const preview = JSON.parse(previewRaw);
    const apply = JSON.parse(applyRaw);
    const resolvedIds = JSON.parse(resolvedRaw);
    expect(preview.refused_hand_disposed).toBe(2);
    expect(apply.refused_hand_disposed).toBe(2);
    expect(apply.disposed_hand_incident_twins_upgraded).toBe(1);
    expect(resolvedIds).toEqual([
      'cb780aa5-9f5c-4310-9c65-0d0ff9961c0d',
      'fa7fa493-e03c-45eb-9e49-a4d883f3d098',
    ]);
    expect(twinBasis).toBe('verified_remeasured');
  });

  it('fn_ca_financial_alert_to_incident downgrades only rolled_back exact-seat-generation-missing to warning', () => {
    const patchBlock = extractDoBlock('patch_alert_trigger');
    const out = psql(`
      CREATE OR REPLACE FUNCTION public.fn_ca_financial_alert_to_incident()
        RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
      AS $function$
      DECLARE v_severity text;
      BEGIN
        IF NEW.severity <> 'critical' OR NEW.resolved THEN RETURN NEW; END IF;
        v_severity := CASE
      WHEN NEW.source = 'postHandTasks.hand_history_failed'
           AND split_part(COALESCE(NEW.context->>'error', ''), ')', 1)
               IN ('atomic hand commit refused (lease_proof_expired',
                   'atomic hand commit refused (hand_lease_stale')
        THEN 'warning'
      WHEN NEW.source LIKE 'postHandTasks.%'
        THEN CASE WHEN lower(COALESCE(NEW.context->>'moves_chips','true')) IN ('false','f','0')
                  THEN 'info' ELSE 'critical' END
      ELSE 'critical' END;
        PERFORM public.fn_ca_raise_drift_incident(
          'financial_alerts:' || NEW.source, 'unknown', v_severity, NEW.id::text, 0, 'ledger',
          NULL, NULL, NULL, left(NEW.message, 300), COALESCE(NEW.context,'{}'::jsonb) || jsonb_build_object('alert_id', NEW.id)
        );
        RETURN NEW;
      END $function$;

      ${patchBlock}

      CREATE TRIGGER trg_test_alert_to_incident
        AFTER INSERT ON public.financial_alerts
        FOR EACH ROW EXECUTE FUNCTION public.fn_ca_financial_alert_to_incident();

      DELETE FROM public.ca_drift_incidents;
      INSERT INTO public.financial_alerts (id, source, severity, message, context) VALUES
        ('10000000-0000-0000-0000-000000000001', 'postHandTasks.hand_history_failed', 'critical', 'cashout race',
         '{"error":"atomic hand commit refused (rolled_back): exact seat generation missing or replaced for abc"}'::jsonb),
        ('10000000-0000-0000-0000-000000000002', 'postHandTasks.hand_history_failed', 'critical', 'stack mismatch',
         '{"error":"atomic hand commit refused (stack_mismatch): expected 100 got 90"}'::jsonb),
        ('10000000-0000-0000-0000-000000000003', 'postHandTasks.leave_pending_failed', 'critical', 'leave failed',
         '{"error":"atomic hand commit refused (rolled_back): exact seat generation missing or replaced for abc"}'::jsonb);

      SELECT jsonb_object_agg(metadata->>'alert_id', severity) FROM public.ca_drift_incidents;
    `);
    expect(JSON.parse(out)).toEqual({
      '10000000-0000-0000-0000-000000000001': 'warning',
      '10000000-0000-0000-0000-000000000002': 'critical',
      '10000000-0000-0000-0000-000000000003': 'critical',
    });
  });
});
