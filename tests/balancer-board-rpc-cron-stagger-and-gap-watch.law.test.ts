/**
 * LAW: BALANCER BOARD 1-RTT RPC, CRON DE-COLLISION, PRODUCER ALERT HUMANISATION,
 *      SELF-DIAGNOSING HAND-GAP ATTRIBUTION, & OWNER-PAGE SOURCE PARITY (2026-12-21).
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const MIG_PATH = resolve(
  ROOT,
  'supabase/migrations/20261221125000_balancer_board_rpc_cron_stagger_and_gap_watch.sql'
);
const MIG = readFileSync(MIG_PATH, 'utf8');
const PHASE3_MIG_PATH = resolve(
  ROOT,
  'supabase/migrations/20261221191500_owner_alert_root_payload_entity_attribution.sql'
);
const PHASE3_MIG = readFileSync(PHASE3_MIG_PATH, 'utf8');
const PHASE4_MIG_PATH = resolve(
  ROOT,
  'supabase/migrations/20261222081500_alert_twin_daily_window_and_notif_link_parity.sql'
);
const PHASE4_MIG = readFileSync(PHASE4_MIG_PATH, 'utf8');
const PHASE5_MIG_PATH = resolve(
  ROOT,
  'supabase/migrations/20261223044500_engine_alert_twins_owner_notif_parity_and_cron_balance.sql'
);
const PHASE5_MIG = readFileSync(PHASE5_MIG_PATH, 'utf8');
const ROSTER = readFileSync(resolve(ROOT, 'docs/attestation/cron-roster.tsv'), 'utf8');

// Exact 12 sources handled by World Hub's `OWNER_PAGE_ALERT_SOURCES` in
// `Smarter-Poker-World-Hub/src/lib/notifications/operationalResolution.mjs`.
const PINNED_WORLD_HUB_OWNER_PAGE_SOURCES = [
  'alertmanager',
  'ca-stall-watch',
  'cutover-readiness-watch',
  'daily-window',
  'engine-alerts-backfill',
  'engine-cutover-watch',
  'financial-alerts-backfill',
  'hetzner-network-watch',
  'meta-oauth-canary',
  'migration-install-watch',
  'openclaw',
  'owner-operational-notifications',
];

describe('Phase 2 database optimization, cron stagger, and alert attribution laws', () => {
  it('migration is one bounded transaction ending cleanly at COMMIT with runnable live-proofs and zero typographic dashes', () => {
    expect(MIG.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(MIG.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(MIG.trim().endsWith('COMMIT;')).toBe(true);
    expect(MIG).toContain("SET LOCAL lock_timeout = '3s';");
    expect(MIG).toContain("SET LOCAL statement_timeout = '8s';");
    expect(MIG).not.toContain('\u2014');
    expect(MIG).not.toContain('\u2013');
    expect(MIG.match(/^-- @live-proof: \(/gm)?.length ?? 0).toBeGreaterThanOrEqual(3);
  });

  it('Item 1: fn_ca_read_tournament_balancer_board returns tables, seated players, and active roster in 1 call restricted to service_role', () => {
    expect(MIG).toContain(
      'CREATE OR REPLACE FUNCTION public.fn_ca_read_tournament_balancer_board('
    );
    expect(MIG).toContain("tb.status IN ('running', 'waiting')");
    expect(MIG).toContain('ts.left_at IS NULL');
    expect(MIG).toContain("tp.status IN ('registered', 'playing')");
    expect(MIG).toContain("'truncated', true");
    expect(MIG).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_read_tournament_balancer_board(uuid) FROM PUBLIC, anon, authenticated;'
    );
    expect(MIG).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ca_read_tournament_balancer_board(uuid) TO service_role;'
    );
    expect(MIG).toContain('-- @probe-for: public.fn_ca_read_tournament_balancer_board');
  });

  it('Item 8: fn_ca_a_real_alert_reaches_the_owner humanises snake_case hand_delay shapes at birth and deep-links attributed entities', () => {
    expect(MIG).toContain("WHEN 'all_in_showdown' THEN 'All-In Showdown'");
    expect(MIG).toContain("WHEN 'showdown_river_chips' THEN 'Showdown River Chips'");
    expect(MIG).toContain("WHEN 'showdown_checked_river' THEN 'Showdown Checked River'");
    expect(MIG).toContain("WHEN 'cash_bust' THEN 'Cash Bust'");
    expect(MIG).toContain("WHEN 'rit' THEN 'Run-It-Twice'");
    expect(MIG).toContain(
      "WHEN v_tournament_id IS NOT NULL THEN '/hub/club-arena/tournaments/' || v_tournament_id"
    );
    expect(MIG).toContain(
      "WHEN v_table_id IS NOT NULL THEN '/hub/club-arena/table/' || v_table_id"
    );
    // Preserve all historical live-proof pins on fn_ca_a_real_alert_reaches_the_owner:
    for (const pinned of [
      'Merged Migration Not Installed',
      '4 AM Engine Update At Risk',
      "WHEN 'hand_delay' THEN 'Unintended Delay Between Hands'",
      "'context'->>'attribution'",
      'c_flap_cooldown',
      'pages_in_24h',
      "original_notification'->>'message'",
      'OWNER ALERT SUMMARY NEVER TRUNCATES MID-WORD (20261215024000)',
      "WHEN 'domain_renewal' THEN 'Domain Renewal Due'",
      "WHEN 'hetzner_blocked' THEN 'Hetzner Blocked Our Servers'",
    ]) {
      expect(MIG).toContain(pinned);
    }
  });

  it('Item 9: fn_ca_hand_gap_watch attributes top offending table, tournament, and dominant slow phase without paging directly', () => {
    const watchBody = MIG.split('$f$')[1] ?? '';
    expect(watchBody.length).toBeGreaterThan(200);
    expect(watchBody).toContain("'table_id', v_top_table_id");
    expect(watchBody).toContain("'table_name', v_top_table_name");
    expect(watchBody).toContain("'tournament_id', v_top_tournament_id");
    expect(watchBody).toContain("'tournament_name', v_top_tournament_name");
    expect(watchBody).toContain("'top_phase', v_top_phase");
    expect(watchBody).toContain("'top_phase_ms', v_top_phase_ms");
    expect(watchBody).toContain("nx.cadence->>'top_phase'");
    expect(watchBody).toContain("e.alertname = 'ClubArenaFleetNextHandGapPhaseSlow'");
    expect(watchBody).toContain("'attribution', v_attr");
    expect(watchBody).toContain("'resolved_release_sha', v_release_sha");
    expect(watchBody).toContain("'paged_via', 'operational_alert_events'");
    expect(watchBody).not.toMatch(/fn_raise_notification|\bnotifications\b|push_outbox|send_sms/i);
    expect(watchBody).not.toMatch(/ca_incident_recipients/);
    expect(MIG).toContain("public.fn_ca_hand_gap_watch('2099-01-01 00:00:00+00'::timestamptz)");
  });

  it('Item 6: sp_prune_hand_history_10m and 4 colliding :00 maintenance crons are staggered off :00 in both migration and cron-roster.tsv', () => {
    const expectedSchedules: Array<[string, string]> = [
      ['sp_prune_hand_history_10m', '1-51/10 * * * *'],
      ['promo-principal-product-expiry', '5,20,35,50 * * * *'],
      ['host-heartbeat-check', '2-57/5 * * * *'],
      ['cleanup-hole-cards', '23 */6 * * *'],
      ['home-view-log-prune', '11 3 * * *'],
    ];
    for (const [jobName, sched] of expectedSchedules) {
      expect(MIG).toContain(`('${jobName}', '${sched}')`);
      // 20261226143514 replaced the prune's schedule; the wave 8 law pins the new one.
      if (jobName === 'sp_prune_hand_history_10m') continue;
      expect(ROSTER).toContain(`${jobName}\t${sched}`);
    }
  });

  it('Item 12: newest fn_ca_owner_page_kind migration sources match World Hub OWNER_PAGE_ALERT_SOURCES 1-to-1 (fail-closed cross-repo contract)', () => {
    let candidatePaths: string[];
    try {
      candidatePaths = execFileSync(
        'git',
        ['grep', '-l', '--untracked', 'fn_ca_owner_page_kind', 'supabase/migrations/'],
        { cwd: ROOT, encoding: 'utf8' }
      )
        .trim()
        .split('\n')
        .filter((f) => f.endsWith('.sql'))
        .sort()
        .map((rel) => resolve(ROOT, rel));
    } catch {
      const migDir = resolve(ROOT, 'supabase/migrations');
      candidatePaths = readdirSync(migDir)
        .filter((f) => f.endsWith('.sql'))
        .sort()
        .map((f) => resolve(migDir, f));
    }
    const collectedSources = new Set<string>();
    for (const fullPath of candidatePaths) {
      const content = readFileSync(fullPath, 'utf8');
      if (!content.includes('fn_ca_owner_page_kind')) continue;
      // A file may define other functions that also take a p_source (the money second
      // reading does). Their bodies say nothing about what reaches him, so only they are
      // left out; every other line of the file is still read.
      const aboutThePages = content.replace(
        /CREATE OR REPLACE FUNCTION (?!public\.fn_ca_owner_page_kind\b)[\w.]+\s*\([\s\S]*?\bAS (\$\w*\$)[\s\S]*?\1/g,
        ''
      );
      for (const m of aboutThePages.matchAll(/p_source\s*=\s*''?([a-z0-9-]+)''?/g)) {
        collectedSources.add(m[1]);
      }
    }
    expect([...collectedSources].sort()).toEqual(PINNED_WORLD_HUB_OWNER_PAGE_SOURCES);
  });

  it('Phase 3 (DB-P3-1): fn_ca_a_real_alert_reaches_the_owner extracts root payload table_id/tournament_id (ca-stall-watch) and original_notification.data entity IDs while preserving all historical pins', () => {
    expect(PHASE3_MIG.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(PHASE3_MIG.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(PHASE3_MIG.trim().endsWith('COMMIT;')).toBe(true);
    expect(PHASE3_MIG).toContain("SET LOCAL lock_timeout = '3s';");
    expect(PHASE3_MIG).toContain("SET LOCAL statement_timeout = '8s';");
    expect(PHASE3_MIG).not.toContain('\u2014');
    expect(PHASE3_MIG).not.toContain('\u2013');
    expect(PHASE3_MIG).toContain("NULLIF(btrim(NEW.payload->>'table_id'), '')");
    expect(PHASE3_MIG).toContain("NULLIF(btrim(NEW.payload->>'tournament_id'), '')");
    expect(PHASE3_MIG).toContain(
      "NULLIF(btrim(NEW.payload->'original_notification'->'data'->>'table_id'), '')"
    );
    expect(PHASE3_MIG).toContain(
      "NULLIF(btrim(NEW.payload->'original_notification'->'data'->>'tournament_id'), '')"
    );
    expect(PHASE3_MIG).toContain("NULLIF(NEW.payload->>'summary', '')");
    // Fail-before proof against Phase 2 migration 20261221125000 (which omitted root NEW.payload->>'table_id'):
    expect(MIG).not.toContain("NEW.payload->>'table_id'");
    expect(MIG).not.toContain("NEW.payload->>'tournament_id'");
    for (const pinned of [
      'Merged Migration Not Installed',
      '4 AM Engine Update At Risk',
      "WHEN 'hand_delay' THEN 'Unintended Delay Between Hands'",
      "'context'->>'attribution'",
      'c_flap_cooldown',
      'pages_in_24h',
      "original_notification'->>'message'",
      'OWNER ALERT SUMMARY NEVER TRUNCATES MID-WORD (20261215024000)',
      "WHEN 'domain_renewal' THEN 'Domain Renewal Due'",
      "WHEN 'hetzner_blocked' THEN 'Hetzner Blocked Our Servers'",
      "WHEN 'all_in_showdown' THEN 'All-In Showdown'",
    ]) {
      expect(PHASE3_MIG).toContain(pinned);
    }
  });

  it('Phase 4 (DB-P4-1..3): closes newer-episode Alertmanager twins, resolves cleared daily-window alerts through 06:15 Central, and populates notifications.action_url alongside link', () => {
    expect(PHASE4_MIG.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(PHASE4_MIG.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(PHASE4_MIG.trim().endsWith('COMMIT;')).toBe(true);
    expect(PHASE4_MIG).toContain("SET LOCAL lock_timeout = '3s';");
    expect(PHASE4_MIG).toContain("SET LOCAL statement_timeout = '8s';");
    expect(PHASE4_MIG).not.toContain('\u2014');
    expect(PHASE4_MIG).not.toContain('\u2013');
    expect(PHASE4_MIG.match(/^-- @live-proof: \(/gm)?.length ?? 0).toBe(4);

    // DB-P4-1: Alertmanager newer-episode same-fingerprint twin closure + fail-before proof against 20261031191120
    const prevTwinMig = readFileSync(
      resolve(
        ROOT,
        'supabase/migrations/20261031191120_mirror_alert_receipts_and_resolved_twins_are_informational.sql'
      ),
      'utf8'
    );
    expect(prevTwinMig).toContain(
      "(f.payload -> 'alert') ->> 'startsAt' = (NEW.payload -> 'alert') ->> 'startsAt'"
    );
    expect(PHASE4_MIG).not.toContain(
      "(f.payload -> 'alert') ->> 'startsAt' = (NEW.payload -> 'alert') ->> 'startsAt'"
    );
    expect(PHASE4_MIG).toContain(
      'CREATE OR REPLACE FUNCTION public.fn_operational_alert_mirror_classify()'
    );
    expect(PHASE4_MIG).toContain(
      "(f.payload -> 'alert') ->> 'startsAt' <= (NEW.payload -> 'alert') ->> 'startsAt'"
    );
    expect(PHASE4_MIG).toContain("(NEW.payload -> 'alert') ->> 'fingerprint' <> ''");
    expect(PHASE4_MIG).toContain('f.received_at <= v_resolved_at');
    expect(PHASE4_MIG).toContain('WITH matched_twins AS (');

    // DB-P4-2: Daily-window deterministic resolution + 06:15 Central cron coverage + H10 freeze guard preservation
    expect(PHASE4_MIG).toContain(
      'IF NOT p_dry AND public.fn_platform_frozen() IS DISTINCT FROM false THEN'
    );
    expect(PHASE4_MIG).toContain("AND alertname = 'DailyWindowLobbyCloseFailed'");
    expect(PHASE4_MIG).toContain("AND alertname = 'DailyWindowLobbyStillOpen'");
    expect(PHASE4_MIG).toContain("AND alertname = 'DailyWindowLobbyCloseKeepsFailing'");
    expect(PHASE4_MIG).toContain("PERFORM cron.alter_job(v_job_id, schedule := '*/5 8-12 * * *');");
    expect(ROSTER).toContain('ca-daily-window-lobby-close-page-5m\t*/5 8-12 * * *');

    // DB-P4-3: fn_raise_notification writes both link and action_url
    expect(PHASE4_MIG).toContain(
      'INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)'
    );
    expect(PHASE4_MIG).toContain(
      "VALUES (p_user_id, p_type, p_title, p_message, p_link, p_link, COALESCE(p_data, '{}'::jsonb));"
    );
  });

  it('Phase 5 (DB-P5-1..3): closes engine-alerts episode/fingerprint twins across distinct bigserial event_keys, writes owner-real-alert data.action_url & alert_source, and balances odd-minute 2m/5m pg_cron pileups', () => {
    expect(PHASE5_MIG.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(PHASE5_MIG.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(PHASE5_MIG.trim().endsWith('COMMIT;')).toBe(true);
    expect(PHASE5_MIG).toContain("SET LOCAL lock_timeout = '3s';");
    expect(PHASE5_MIG).toContain("SET LOCAL statement_timeout = '8s';");
    expect(PHASE5_MIG).not.toContain('\u2014');
    expect(PHASE5_MIG).not.toContain('\u2013');
    expect(PHASE5_MIG.match(/^-- @live-proof: \(/gm)?.length ?? 0).toBe(5);

    // Fail-before proof against Phase 4 migration 20261222081500 (which omitted engine-alerts-* from twin triggers):
    expect(PHASE4_MIG).not.toContain("'engine-alerts-backfill'");
    expect(PHASE4_MIG).not.toContain('engine_alert_episode_id');

    // DB-P5-1: Both triggers & functions classify and close engine-alerts-backfill / engine-alerts-updates twins
    expect(PHASE5_MIG).toContain(
      "ELSIF NEW.source IN ('engine-alerts-backfill', 'engine-alerts-updates') THEN"
    );
    expect(PHASE5_MIG).toContain('engine_alert_episode_id');
    expect(PHASE5_MIG).toContain('engine_alert_resolution_receipt_of_captured_firing');
    expect(PHASE5_MIG).toContain('CREATE OR REPLACE TRIGGER a0_operational_alert_mirror_classify');
    expect(PHASE5_MIG).toContain(
      'CREATE OR REPLACE TRIGGER b_operational_alert_resolved_twin_closes_firing'
    );
    expect(PHASE5_MIG).toContain('DO $backfill_engine_alert_twins$');

    // DB-P5-2: fn_ca_a_real_alert_reaches_the_owner populates data.action_url & data.alert_source while preserving all historical pins
    expect(PHASE5_MIG).toContain("'action_url', v_action_url");
    expect(PHASE5_MIG).toContain("'alert_source', NEW.source");
    for (const pinned of [
      'Merged Migration Not Installed',
      '4 AM Engine Update At Risk',
      "WHEN 'hand_delay' THEN 'Unintended Delay Between Hands'",
      "'context'->>'attribution'",
      'c_flap_cooldown',
      'pages_in_24h',
      "original_notification'->>'message'",
      'OWNER ALERT SUMMARY NEVER TRUNCATES MID-WORD (20261215024000)',
      "WHEN 'domain_renewal' THEN 'Domain Renewal Due'",
      "WHEN 'hetzner_blocked' THEN 'Hetzner Blocked Our Servers'",
      "WHEN 'all_in_showdown' THEN 'All-In Showdown'",
      "NULLIF(btrim(NEW.payload->>'table_id'), '')",
      "NULLIF(btrim(NEW.payload->>'tournament_id'), '')",
    ]) {
      expect(PHASE5_MIG).toContain(pinned);
    }

    // DB-P5-3: Rebalances 3 two-minute and 3 five-minute (1-56/5) jobs off the overloaded odd-minute pileup
    const balancedSchedules: Array<[string, string]> = [
      ['sp_prune_hand_state_snapshots_2m', '0-58/2 * * * *'],
      ['daily-missions-outbox-minute-s3', '0-58/2 * * * *'],
      ['reliability-controller-runbooks', '0-58/2 * * * *'],
      ['ca-hand-fact-projection-receipts-retention', '2-57/5 * * * *'],
      ['ca-union-treasury-log-5m', '3-58/5 * * * *'],
      ['lightning-prime-time-check-5m', '0-55/5 * * * *'],
    ];
    const supersededBy20261229191500 = new Set([
      'daily-missions-outbox-minute-s3',
      'reliability-controller-runbooks',
    ]);
    for (const [jobName, sched] of balancedSchedules) {
      expect(PHASE5_MIG).toContain(`('${jobName}', '${sched}')`);
      if (supersededBy20261229191500.has(jobName)) continue;
      expect(ROSTER).toContain(`${jobName}\t${sched}`);
    }
  });
});
