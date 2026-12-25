/**
 * LAW: a Lightning drive_error alert closes itself once the cluster drive has
 * been quiet past its hysteresis window and holds no frozen or pending-conversion
 * state (2026-12-19).
 *
 * WHY IT BROKE:
 *   On 2026-11-11 (PLO4 1.00/2.00 Lightning Games, alert b87f88e8) and
 *   2026-12-14 22:19Z (PLO4 0.25/0.50 Lightning Games, alert 425e404a, inside
 *   the 4:10-4:27 PM CST migration install window), a 10-second lock contention
 *   burst (SQLSTATE 55P03 across 3 consecutive 5-second ticks of
 *   fn_cash_clusters_tick_all) emitted 3 'lightning_drive_error' events on
 *   begin_pending_on / begin_pending_off and recovered on the next tick.
 *   fn_lightning_alert_sweep (20261009144343) raised 'drive_error' in Section B3
 *   at 3 errors, but omitted 'drive_error' from Section C's re-measurement list.
 *   Both alerts remained permanently open for weeks and silenced fresh
 *   'drive_error' warnings on those clusters via dedupe_key.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIGRATION =
  'supabase/migrations/20261219034930_a_lightning_drive_error_alert_closes_when_the_drive_is_quiet.sql';

describe('a Lightning drive_error alert closes when the drive is quiet', () => {
  const sql = readFileSync(join(ROOT, MIGRATION), 'utf8');

  it('pins pre-image and post-image md5, bounds lock/statement timeouts, and preserves ACL/SECURITY DEFINER', () => {
    expect(sql).toContain("SET LOCAL lock_timeout = '1s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '5s';");
    expect(sql).toContain("'09922b852839b4639d8d3d8b8f9bfd62'");
    expect(sql).toContain("'d19cdb292655e4ae705cdfa607bff71d'");
    expect(sql).toContain('-- @live-proof:');
    expect(sql).toContain('LIGHTNING_ALERT_SWEEP_SECURITY_METADATA_CHANGED');
  });

  it('re-measures drive_error in Section C with >= 15-minute hysteresis, non-frozen, no pending conversion, and zero recent drive errors', () => {
    expect(sql).toContain("'frozen', 'stuck_conversion', 'drive_error', 'latency_regression'");
    expect(sql).toContain("ELSIF a.context ->> 'check' = 'drive_error' THEN");
    expect(sql).toContain("interval '15 minutes'");
    expect(sql).toContain("cg.cluster_mode = 'frozen'");
    expect(sql).toContain("cc.status = 'pending'");
    expect(sql).toContain("e.kind = 'lightning_drive_error'");
  });

  it('remains observation-only and reads no player classification', () => {
    const codeOnly = sql.replace(/--[^\n]*/g, '');
    expect(codeOnly).not.toMatch(/\bis_horse\b|\bhorse_id\b/i);
    expect(codeOnly).not.toMatch(
      /\b(?:UPDATE|DELETE\s+FROM|INSERT\s+INTO)\s+(?:public\.)?(?:cash_games|tables|table_seats|cash_player_session|lightning_pool_session|cash_cluster_conversion|cash_cluster_events)\b/i
    );
  });
});
