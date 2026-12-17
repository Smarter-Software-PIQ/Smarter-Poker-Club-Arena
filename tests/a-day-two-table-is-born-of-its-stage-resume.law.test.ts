/**
 * LAW (MULTI-DAY-DESIGN.md section 6, 2026-12-17): a multi-day event's next
 * day can be seated. The engine inserts the next day's tables while the event
 * is BAGGED, between fn_begin_stage_resume and fn_complete_stage_resume
 * (TournamentManagerBase.seatStageEntitlements). Until 20261217165246 the table
 * origin classifier refused every table of a BAGGED event as a stale launch
 * table, so no resume could seat anybody.
 *
 * Executed through production's real triggers by
 * scripts/dev/rehearsals/20261217152718_a_resumed_multi_day_event_settles_with_funded_entries.verify.sql
 * (step 5a); this law pins the shape of the patch.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIG = join(ROOT, 'supabase', 'migrations');
const migration = (version: string) => {
  const name = readdirSync(MIG).find((file) => file.startsWith(version + '_'));
  if (!name) throw new Error('migration ' + version + ' is missing');
  return readFileSync(join(MIG, name), 'utf8');
};
const FIX = migration('20261217165246');

describe('a day two table is born of its stage resume', () => {
  it('the classifier records a BAGGED event table as stage_resume only while a resume is in progress', () => {
    expect(FIX).toMatch(
      /ELSIF upper\(v_parent_status\) = 'BAGGED'\s+AND EXISTS \(\s+SELECT 1\s+FROM public\.tournament_stage_resume_receipts rr\s+WHERE rr\.tournament_id = NEW\.tournament_id\s+AND rr\.completed_at IS NULL\s+\) THEN/
    );
    expect(FIX).toMatch(/NEW\.id, NEW\.tournament_id, 'stage_resume'/);
  });

  it('the validator proves the origin at the insert commit', () => {
    expect(FIX).toMatch(/ELSIF NEW\.origin_kind = 'stage_resume' THEN/);
    expect(FIX).toMatch(/STALE_TOURNAMENT_STAGE_TABLE/);
  });

  it('both functions are patched in place over pinned production bodies, and the CHECK is widened NOT VALID', () => {
    expect(FIX).toContain("'d6dee7feba0b911c6ade99ce7e4c2b72'");
    expect(FIX).toContain("'ea9869f2a0661038f2ad95572eb12433'");
    expect(FIX).toMatch(/'stage_resume'\)\s+AND launch_id IS NULL AND launch_lease_generation IS NULL\)\s+\) NOT VALID;/);
    expect(FIX).toMatch(/^-- @install-window: daily-maintenance$/m);
  });

  it('the engine still inserts the next day tables between resume begin and complete', () => {
    const engine = readFileSync(join(ROOT, 'server/src/tournament/TournamentManagerBase.ts'), 'utf8');
    expect(engine).toMatch(/name: `\$\{tournament\.name\} - Day \$\{stageNo\} Table/);
  });
});
