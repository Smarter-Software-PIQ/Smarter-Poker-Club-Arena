/**
 * DEC 28, 2026 BATCH 2 REGRESSION GUARDS
 * ═══════════════════════════════════════════════════════════════════════════
 * Pins three permanent root-cause fixes so none can regress:
 *
 * 1. /cron/commander-daily-aggregate is registered in ca_retired_cron_jobs so
 *    OpenClawJobStale never re-pages on the retired Dec 25 job.
 *
 * 2. Both the engine (ServerTableEngineBase/Dealing/Settlement) and
 *    public.fn_effective_bbj_drop honor clubs.bbj_rake_enabled = false,
 *    preventing bbj_club_switch_ignored drift incidents.
 *
 * 3. public.fn_union_treasury_selftest auto-closes lapsed_week_unclosed alerts
 *    once the lapsed week has closed cleanly, while keeping balance and
 *    conservation drift breaches manual-close.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const MIGRATION = join(
  ROOT,
  'supabase/migrations/20261228154241_retire_commander_daily_aggregate_autoclose_lapsed_week_and_b.sql'
);
const BASE = join(ROOT, 'server/src/engine/ServerTableEngineBase.ts');
const DEALING = join(ROOT, 'server/src/engine/ServerTableEngineDealing.ts');
const SETTLEMENT = join(ROOT, 'server/src/engine/ServerTableEngineSettlement.ts');
const CACHE = join(ROOT, 'server/src/engine/tableMetadataCache.ts');

describe('Dec 28 Batch 2: retired cron, club BBJ switch, and lapsed_week_unclosed auto-close', () => {
  const sql = readFileSync(MIGRATION, 'utf8');
  const base = readFileSync(BASE, 'utf8');
  const dealing = readFileSync(DEALING, 'utf8');
  const settlement = readFileSync(SETTLEMENT, 'utf8');
  const cache = readFileSync(CACHE, 'utf8');

  it('registers retired /cron/commander-daily-aggregate in ca_retired_cron_jobs', () => {
    expect(sql).toContain('INSERT INTO public.ca_retired_cron_jobs');
    expect(sql).toContain("'/cron/commander-daily-aggregate'");
  });

  it('enforces clubs.bbj_rake_enabled in fn_effective_bbj_drop and across all engine BBJ sites', () => {
    expect(sql).toContain('SELECT c.bbj_rake_enabled INTO v_club_bbj FROM public.clubs c');
    expect(sql).toContain('IF v_club_bbj IS FALSE THEN RETURN 0; END IF;');
    expect(cache).toContain('bbj_rake_enabled?: boolean | null;');
    expect(base).toContain('protected isClubBbjEnabled(): boolean');
    expect(base).toContain('this.clubRakeDefaults?.bbjRakeEnabled !== false');
    expect(base).toContain('this.isClubBbjEnabled()');
    expect(dealing).toContain('this.isClubBbjEnabled()');
    expect(settlement).toContain('!this.isClubBbjEnabled()');
  });

  it('auto-closes only lapsed_week_unclosed in fn_union_treasury_selftest once cleared', () => {
    expect(sql).toContain("fa.context->>'check' = 'lapsed_week_unclosed'");
    expect(sql).toContain(
      'Auto-closed by fn_union_treasury_selftest: lapsed_week_unclosed cleared'
    );
  });
});
