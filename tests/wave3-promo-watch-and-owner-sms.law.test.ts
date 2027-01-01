/**
 * LAW: WAVE 3 PROMO OPEN-USER INDEX, MINUTE-WATCH HEALTH, AND OWNER SMS IMMUNITY (2027-01-01)
 *
 * Registry: docs/laws.d/wave3-promo-watch-and-owner-sms.md
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { engineObjectsChanged, isNonEngineMigration } from '../scripts/ci/non-engine-migration.mjs';

const MIGRATION_FILE = '20270101014134_wave3_promo_index_watch_health_and_owner_sms_guard.sql';
const MIGRATION_REL = `supabase/migrations/${MIGRATION_FILE}`;
const MIGRATION_SQL = readFileSync(resolve(__dirname, '..', MIGRATION_REL), 'utf8');

describe('Wave 3 promo index, minute-watch health summary, and owner SMS trigger immunity', () => {
  it('stays strictly non-engine and passes the concurrent-preamble transaction shape rule', () => {
    expect(engineObjectsChanged(MIGRATION_SQL)).toEqual([]);
    expect(isNonEngineMigration(MIGRATION_SQL)).toBe(true);
    const shape = migrationTransactionShape(MIGRATION_FILE, MIGRATION_SQL);
    expect(shape.ok ? 'installable' : shape.reason).toBe('installable');
    if (shape.ok) {
      expect(shape.indexes).toHaveLength(1);
      expect(shape.indexes[0]?.name).toBe('idx_ca_promo_play_through_grants_open_user');
    }
  });

  it('uses only real smarter_private.dispatcher_step_telemetry columns and never phantom last_status or last_run_at', () => {
    expect(MIGRATION_SQL).toContain('h.last_duration_ms');
    expect(MIGRATION_SQL).toContain('h.last_ran_at');
    expect(MIGRATION_SQL).toContain('h.last_ok_at');
    expect(MIGRATION_SQL).toContain('h.last_error');
    expect(MIGRATION_SQL).not.toContain('h.last_status');
    expect(MIGRATION_SQL).not.toContain('h.last_run_at');
    expect(MIGRATION_SQL).toContain("'slow_watches', v_slow");
    expect(MIGRATION_SQL).toContain("'failing_cron_jobs', v_failing_crons");
  });

  it('enforces database-level owner handset immunity in fn_sms_receipt_suppresses_refused_number while preserving non-owner suppression', () => {
    expect(MIGRATION_SQL).toContain("public.fn_sms_number_hash('+17088863172')");
    expect(MIGRATION_SQL).toContain("'47965354-0e56-43ef-931c-ddaab82af765'::uuid");
    expect(MIGRATION_SQL).toContain('INSERT INTO smarter_private.sms_suppressed_numbers');
    expect(MIGRATION_SQL).toContain('PERFORM public.fn_sms_scrub_number(NEW.to_number, NEW.sid)');
    expect(MIGRATION_SQL).toContain('-- @probe-exempt: public.fn_ca_minute_watch_health_summary');
    expect(MIGRATION_SQL).toContain(
      '-- @probe-for: public.fn_sms_receipt_suppresses_refused_number'
    );
  });
});
