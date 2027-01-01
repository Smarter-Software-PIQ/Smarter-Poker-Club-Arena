/**
 * LAW: Lightning cash tables honor clubs.bbj_rake_enabled = false end-to-end.
 *
 * PR #14925 wired clubs.bbj_rake_enabled into regular tableMetadataCache,
 * ServerTableEngineBase/Dealing/Settlement, and fn_effective_bbj_drop, but
 * loadTable() did not embed bbj_rake_enabled and LightningHandHost /
 * LightningJackpot did not check clubBbjRakeEnabled. This law locks all three
 * layers so a Lightning table in a club with bbj_rake_enabled = false can never
 * drop BBJ rake or trigger BBJ hit payouts.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8');

describe('Lightning BBJ club switch law', () => {
  it('loadTable embeds clubs.bbj_rake_enabled into club_rake_defaults', () => {
    const src = read('server/src/services/supabase/tables.ts');
    expect(src).toContain(
      'arena:clubs!fk_tables_club_id(id, asset, is_platform, union_id, default_rake_percent, rake_cap, bbj_rake_enabled)'
    );
    expect(src).toMatch(/bbjRakeEnabled\?:\s*boolean\s*\|\s*null/);
    expect(src).toContain('club.bbj_rake_enabled');
  });

  it('LightningHandHost gates bbjConfig and passes clubBbjRakeEnabled to jackpot detection', () => {
    const src = read('server/src/lightning/LightningHandHost.ts');
    expect(src).toContain('club?.bbjRakeEnabled !== false');
    expect(src).toContain('clubBbjRakeEnabled: club?.bbjRakeEnabled ?? null');
  });

  it('LightningJackpot refuses detection when clubBbjRakeEnabled is false', () => {
    const src = read('server/src/lightning/LightningJackpot.ts');
    expect(src).toContain('hand.clubBbjRakeEnabled === false');
  });
});
